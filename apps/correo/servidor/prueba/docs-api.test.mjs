// `docs/API.md` dice lo que contesta cada acción. Aquí se comprueba que las filas de la tabla de acciones nombran todos los campos
// que de verdad salen (la de `aplicar_regla` decía `{ aplicada, hechos, errores }` y contestaba `{ revisados, aplicada_a, mirados,
// aplicados }`; la de `borrar_borrador`, `{ id, id_c, estado }` y contestaba `{ hechos, errores }`...).
//
// Nada real: el IMAP y el SMTP de juguete, en 127.0.0.1.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const API = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "API.md"), "utf8");
/** La fila de la tabla de acciones de `API.md` de una acción. */
const fila = accion => API.split("\n").find(l => l.startsWith(`| \`${accion}\` |`)) ?? "";

const USUARIO = "ana@ejemplo.com";
const mensaje = n => `From: Luis <luis@ejemplo.com>\r\nTo: Ana <${USUARIO}>\r\nSubject: Factura ${n}\r\nDate: Mon, 02 Nov 2026 10:00:00 +0100\r\nMessage-ID: <docs-${n}@ejemplo.com>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHola ${n}.\r\n`;

async function montar() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-docs-api-"));
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: USUARIO, contrasena: "c",
            carpetas: { INBOX: { mensajes: [1, 2].map(n => ({ fuente: mensaje(n), flags: [] })) }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { [`${USUARIO}:c`]: true } });
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({
        id: "aaaa111122", correo: USUARIO, tipo: "imap", nombre: "Juguete", remitentes: [{ name: "", address: USUARIO }],
        config: {
            copia: true,
            imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: USUARIO, clave: { valor: "c" } },
            smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
        }
    });
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const sincro = crearSincronizador({ almacen, conectores, log: () => {}, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9, ventanaDias: 3650 });
    const motor = crearMotor({ almacen, conectores, sincronizador: sincro, log: () => {}, retencionMs: 60_000 });
    await sincro.sincronizar("aaaa111122");
    return {
        motor, almacen,
        llamar: (accion, args = {}) => motor.llamar(accion, args, { permisos: ["gestionar"] }),
        cerrar: async () => {
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/** Todos los campos de la respuesta, menos los opcionales que esta vez no han salido, aparecen en la fila de la tabla. */
function nombraLosCampos(accion, respuesta, { salvo = [] } = {}) {
    const f = fila(accion);
    assert.ok(f, `«${accion}» no tiene fila en docs/API.md`);
    for (const campo of Object.keys(respuesta)) {
        if (salvo.includes(campo)) continue;
        assert.ok(f.includes(campo), `la fila de «${accion}» no nombra «${campo}», que sí contesta:\n${f}\nrespuesta: ${JSON.stringify(respuesta)}`);
    }
}

test("las filas de API.md nombran lo que contestan las acciones (aplicar_regla, borrar_borrador, preparar, enviar, usos…)", async () => {
    const s = await montar();
    try {
        const [uno, dos] = (await s.llamar("correos")).correos.map(c => c.id);

        const regla = await s.llamar("crear_regla", { nombre: "de Luis", de: "luis", leido: true });
        const aplicada = await s.llamar("aplicar_regla", { id: regla.id });
        // Lo que dice la fila de verdad pasa: los cuatro campos, y la regla se aplicó a los dos correos de Luis.
        for (const campo of ["revisados", "aplicada_a", "mirados", "aplicados"]) assert.ok(campo in aplicada, `aplicar_regla no devuelve «${campo}»`);
        assert.equal(aplicada.aplicados, 2);
        assert.equal(aplicada.aplicada_a, 2);
        assert.equal(aplicada.revisados, aplicada.mirados);
        nombraLosCampos("aplicar_regla", aplicada);
        assert.ok(!/\{ aplicada, hechos, errores \}/.test(fila("aplicar_regla")), "la fila de aplicar_regla sigue con la forma vieja");
        const previa = await s.llamar("aplicar_regla", { id: regla.id, simular: true });
        for (const campo of ["simulado", "revisados", "mirados", "coincidencias", "mostrando", "total"]) {
            assert.ok(campo in previa, `aplicar_regla con simular no devuelve «${campo}»`);
        }
        assert.equal(previa.simulado, true);
        assert.equal(previa.total, 2);
        assert.equal(previa.coincidencias.length, 2);
        nombraLosCampos("aplicar_regla", previa);
        const exclusiva = await s.llamar("previsualizar_regla", { id: regla.id });
        assert.equal(exclusiva.simulado, true);
        assert.deepEqual(exclusiva, previa, "previsualizar_regla da la misma salida que aplicar_regla con simular:true");
        nombraLosCampos("previsualizar_regla", exclusiva);

        const borrador = await s.llamar("guardar_borrador", { para: "luis@ejemplo.com", asunto: "B", texto: "x" });
        nombraLosCampos("guardar_borrador", borrador);
        const borrado = await s.llamar("borrar_borrador", { id: borrador.id });
        assert.deepEqual(borrado, { hechos: [borrador.id_c ?? borrador.id], errores: [] });
        nombraLosCampos("borrar_borrador", borrado);

        nombraLosCampos("preparar", await s.llamar("preparar", { id: uno, modo: "responder" }));
        const enviado = await s.llamar("enviar", { para: "luis@ejemplo.com", asunto: "Hola", texto: "x" });
        nombraLosCampos("enviar", enviado);
        nombraLosCampos("deshacer_envio", await s.llamar("deshacer_envio", { id: enviado.envio }));
        nombraLosCampos("usos", await s.llamar("usos", { id: dos }));
        nombraLosCampos("leer", await s.llamar("leer", { id: uno }));
        nombraLosCampos("hilo", (await s.llamar("hilo", { id: uno }))[0]);
        nombraLosCampos("mover", await s.llamar("mover", { ids: [dos], destino: "Papelera" }));
        nombraLosCampos("sin_confirmar", await s.llamar("sin_confirmar"));
        nombraLosCampos("descartar_sin_confirmar", await s.llamar("descartar_sin_confirmar"));
        nombraLosCampos("borrar_regla", await s.llamar("borrar_regla", { id: regla.id }));
        // `eventos` no es una acción (solo el flujo SSE): la fila lo dice y el servidor no la conoce.
        assert.match(fila("eventos"), /no es una acción/);
        await assert.rejects(s.llamar("eventos"), /acción desconocida/);
    } finally {
        await s.cerrar();
    }
});
