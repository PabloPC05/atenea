// Reenviar: en ningún camino sale dos veces ni el texto del original ni sus adjuntos (encargo «juntar-correo», punto 2).
//
// Ahora meten el original tres sitios: el servidor (`reenviar` con `id`), el comando (que arma el texto con la cabecera, el `citado` de
// `preparar` y los bytes de los adjuntos y llama a `reenviar`) y la web (que pone el `citado` en su ventana y adjuntos por referencia
// y llama a `enviar`). Aquí se recorren todos contra un IMAP y un SMTP de juguete y se cuenta, en lo que de verdad sale por el SMTP,
// cuántas veces va el cuerpo del original y cuántas veces cada adjunto.
//
// Nada real: juguetes de IMAP y de SMTP en 127.0.0.1.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { analizar } from "../mime.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const ANA = { id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Ana" };
const REMITENTES_ANA = [{ name: "", address: ANA.correo }, { name: "Ana", address: "ana.alias@ejemplo.com" }];

const CRLF = "\r\n";
const PDF_EJEMPLO = Buffer.from("%PDF-1.4\nlo que lleva el adjunto de ejemplo\n%%EOF\n");

/** Un correo de juguete con su texto, y (si se pide) un adjunto y un Reply-To. */
function fuenteDe({ id, de = "Luis <luis@ejemplo.com>", para = "Ana <ana@ejemplo.com>", cc = null, responderA = null, asunto, texto = "Hola, Ana.", adjunto = null }) {
    const cabeceras = [
        `From: ${de}`, `To: ${para}`, ...(cc ? [`Cc: ${cc}`] : []), ...(responderA ? [`Reply-To: ${responderA}`] : []),
        `Subject: ${asunto}`, "Date: Mon, 02 Nov 2026 10:00:00 +0100", `Message-ID: <${id}@ejemplo.com>`, "MIME-Version: 1.0"
    ];
    if (!adjunto) return [...cabeceras, "Content-Type: text/plain; charset=utf-8", "", texto, ""].join(CRLF);
    return [
        ...cabeceras, 'Content-Type: multipart/mixed; boundary="limite"', "",
        "--limite", "Content-Type: text/plain; charset=utf-8", "", texto, "",
        "--limite", `Content-Type: ${adjunto.tipo}; name="${adjunto.nombre}"`, "Content-Transfer-Encoding: base64",
        `Content-Disposition: attachment; filename="${adjunto.nombre}"`, "", adjunto.contenido.toString("base64"), "",
        "--limite--", ""
    ].join(CRLF);
}

async function montarConProveedor(correos) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-responder-prov-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: ANA.correo, contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: correos.map(fuente => ({ fuente, flags: [] })) }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { [`${ANA.correo}:clave-de-juguete`]: true } });
    almacen.guardarCuenta({
        ...ANA, remitentes: REMITENTES_ANA,
        config: {
            imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: ANA.correo, clave: { valor: "clave-de-juguete" } },
            smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
        }
    });
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const sincro = crearSincronizador({ almacen, conectores, log: () => {}, ventanaDias: 4000, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9 });
    await sincro.sincronizar(ANA.id);
    const motor = crearMotor({ almacen, conectores, sincronizador: sincro, log: () => {}, retencionMs: 0 });
    const idDe = asunto => almacen.listar({ n: 100 }).find(f => f.asunto === asunto)?.id_c;
    return {
        almacen, motor, smtp, imap, idDe,
        /** Lo último que recibió el SMTP, ya analizado. */
        ultimo: () => {
            const r = smtp.recibidos.at(-1);
            return r ? { ...r, analizado: analizar(r.fuente) } : null;
        },
        cerrar: async () => {
            await sincro.parar();
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

const veces = (texto, frase) => texto.split(frase).length - 1;
const PROPIO = "Esto es lo que dijo Luis, una sola vez.";
const ADJUNTO = { nombre: "informe.pdf", tipo: "application/pdf", contenido: PDF_EJEMPLO };

/** Lo que salió por el SMTP: cuántas veces va el cuerpo del original, cuántos adjuntos (y cuántos con ese nombre) y los bytes. */
function contar(s) {
    const salido = s.ultimo();
    const texto = salido.analizado.texto;
    const adjuntos = salido.analizado.adjuntos.filter(x => !x.incrustado);
    return { texto, original: veces(texto, PROPIO), adjuntos, informes: adjuntos.filter(x => x.nombre === "informe.pdf").length, salidos: s.smtp.recibidos.length };
}

/**
 * El texto de un reenvío tal como lo arma el comando (`textoDeReenvio`, rama `juntar-correo` de `atenea`): lo que dice y debajo el
 * `citado` de `preparar`, que **ya trae** su cabecera («Mensaje reenviado», De, Fecha, Asunto…). Si el comando le pusiera la suya
 * encima, el reenvío saldría con dos cabeceras (el cuerpo y los adjuntos no se repetirían, pero se vería doble).
 */
function comoElComando(dicho, p) {
    return [dicho, p.citado.replace(/^\n+/, "")].filter(Boolean).join("\n\n");
}

test("reenviar: por ningún camino sale dos veces el texto del original ni sus adjuntos", { timeout: 60_000 }, async () => {
    const s = await montarConProveedor([fuenteDe({ id: "uv-1", asunto: "Lo de Luis", texto: PROPIO, adjunto: ADJUNTO })]);
    try {
        const id = s.idDe("Lo de Luis");
        const p = await s.motor.llamar("preparar", { id, modo: "reenviar" });
        const fichas = p.adjuntos;
        assert.equal(fichas.length, 1);
        let salidos = 0;
        const salio = (nombre) => { salidos += 1; const c = contar(s); assert.equal(c.salidos, salidos, `${nombre}: no salió un solo correo`); return c; };

        // 1. El servidor, con solo `id` y `para`: el original y el adjunto, una vez.
        await s.motor.llamar("reenviar", { id, para: ["marta@ejemplo.com"], texto: "Mira." });
        let c = salio("servidor, solo id");
        assert.equal(c.original, 1, `el cuerpo del original va ${c.original} veces:\n${c.texto}`);
        assert.equal(c.informes, 1);
        assert.equal(veces(c.texto, "Mensaje reenviado"), 1, `la cabecera del reenvío va más de una vez:\n${c.texto}`);

        // 2. El servidor, con el `citado` de `preparar` ya puesto por quien llama.
        await s.motor.llamar("reenviar", { id, para: ["marta@ejemplo.com"], texto: `Mira.\n\n${p.citado}` });
        c = salio("servidor, con el citado");
        assert.equal(c.original, 1, c.texto);
        assert.equal(c.informes, 1);
        assert.equal(veces(c.texto, "Mensaje reenviado"), 1, c.texto);

        // 3. El comando: arma su texto (cabecera + citado) y manda los bytes de los adjuntos él mismo.
        const bytes = fichas.map(f => ({ nombre: f.nombre, tipo: f.tipo, base64: PDF_EJEMPLO.toString("base64") }));
        await s.motor.llamar("reenviar", { id, para: ["marta@ejemplo.com"], asunto: p.asunto, texto: comoElComando("Mira.", p), adjuntos: bytes });
        c = salio("comando");
        assert.equal(c.original, 1, `el comando mete el cuerpo ${c.original} veces:\n${c.texto}`);
        assert.equal(c.informes, 1, "el comando manda el adjunto dos veces");
        assert.equal(veces(c.texto, "Mensaje reenviado"), 1, `el comando deja dos cabeceras de reenvío:\n${c.texto}`);

        // 4. La web: `enviar` con el citado en el texto y los adjuntos por referencia (no pasa por `reenviar`).
        await s.motor.llamar("enviar", { para: ["marta@ejemplo.com"], asunto: p.asunto, texto: `Mira.\n\n${p.citado}`, adjuntos: fichas.map(f => ({ de: id, indice: f.indice, nombre: f.nombre })) });
        c = salio("web");
        assert.equal(c.original, 1, c.texto);
        assert.equal(c.informes, 1);
        assert.equal(veces(c.texto, "Mensaje reenviado"), 1, c.texto);
        assert.deepEqual(c.adjuntos[0].contenido, PDF_EJEMPLO);

        // 5. La web, si quien escribe quita el adjunto: no vuelve a aparecer (`adjuntos: []` manda sobre lo calculado, pasando por `reenviar`).
        await s.motor.llamar("reenviar", { id, para: ["marta@ejemplo.com"], texto: `Sin el PDF.\n\n${p.citado}`, adjuntos: [] });
        c = salio("sin adjuntos");
        assert.equal(c.informes, 0);
        assert.equal(c.original, 1, c.texto);
    } finally {
        await s.cerrar();
    }
});
