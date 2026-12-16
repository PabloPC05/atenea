// Pruebas de conjunto del servidor de correo: la sincronización con los proveedores de juguete, las escrituras con cola, la
// búsqueda y la CLI `correo` de punta a punta por el socket (firma buena, firma mala y CLI apagada en el panel).
//
// Nada real: un IMAP y un SMTP de juguete en 127.0.0.1 (`imap-juguete.mjs`, `smtp-juguete.mjs`), un Gmail de juguete
// (`gmail-juguete.mjs`) y una base en una carpeta temporal que se borra al acabar.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor, sinCco } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";
import { levantarGmailJuguete } from "./gmail-juguete.mjs";

const CLAVE = "clave-interna-de-juguete-0123456789abcdef";
const RAIZ = join(import.meta.dirname, "..", "..", "..", "..");
const CLI = join(RAIZ, "kit", "correo-cliente", "correo.mjs");

/** Un mensaje de juguete (RFC 822) con lo que hace falta para buscar y leer. */
function mensaje({ de = "Ana <ana@example.org>", asunto = "Un correo", texto = "Hola, esto es una prueba.", fecha = "Mon, 02 Nov 2026 10:00:00 +0100", id = "<m1@example.org>", extra = "" } = {}) {
    return `From: ${de}\r\nTo: Ana <ana@example.org>\r\nSubject: ${asunto}\r\nDate: ${fecha}\r\nMessage-ID: ${id}\r\n${extra}Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${texto}\r\n`;
}

/** Arranca un servicio en memoria con sus juguetes; devuelve todo lo necesario para la prueba y `cerrar`. */
async function montar({ imap = true, gmail = false, smtp = true } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-prueba-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db") });
    const juguetes = {};
    if (imap) {
        juguetes.imap = await levantarImapJuguete({
            cuentas: [{
                usuario: "ana@icloud.example",
                contrasena: "clave-de-juguete",
                carpetas: {
                    INBOX: { mensajes: [{ fuente: mensaje({ asunto: "Café pendiente", texto: "Quedamos en la cafetería a las cinco." }) }] },
                    Enviados: { mensajes: [] },
                    Borradores: { mensajes: [] },
                    Papelera: { mensajes: [] },
                    Archivo: { mensajes: [] }
                }
            }]
        });
    }
    if (smtp) {
        juguetes.smtp = await levantarSmtpJuguete({ usuarios: { "ana@icloud.example:clave-de-juguete": true } });
    }
    if (gmail) {
        juguetes.gmail = await levantarGmailJuguete({
            cuentas: [{
                token: "tok-1",
                correo: "ana@gmail.example",
                mensajes: [{ gid: "g1", hilo: "h1", etiquetas: ["INBOX", "UNREAD"], fecha: Date.parse("2026-11-02T09:00:00Z"), fuente: mensaje({ asunto: "Factura de la luz" }) }]
            }]
        });
    }
    const cuentas = [];
    if (imap) {
        almacen.guardarCuenta({
            id: "aaaa111122", correo: "ana@icloud.example", tipo: "imap", nombre: "iCloud de juguete",
            remitentes: [{ name: "", address: "ana@icloud.example" }],
            config: {
                imap: { host: "127.0.0.1", puerto: juguetes.imap.puerto, tls: false, usuario: "ana@icloud.example", clave: { valor: "clave-de-juguete" } },
                smtp: { host: "127.0.0.1", puerto: juguetes.smtp.puerto, tls: false, exigirTls: false },
                copia: true
            }
        });
    }
    if (gmail) {
        almacen.guardarCuenta({
            id: "bbbb222233", correo: "ana@gmail.example", tipo: "gmail", nombre: "Gmail de juguete",
            remitentes: [{ name: "", address: "ana@gmail.example" }],
            config: { oauth: { proveedor: "google", cliente: "c", secreto: { valor: "s" }, refresco: { valor: "r" } } }
        });
    }
    // Los conectores apuntan a los juguetes: Gmail por su URL y sus cuentas sin renovar el permiso (el token es fijo).
    const permisos = { tokenDe: async () => "tok-1", olvidar: () => {} };
    const conectores = crearConectores({
        permisos,
        opciones: { base: carpeta, ...(gmail ? { gmailUrl: `${juguetes.gmail.url}/gmail/v1/users/me` } : {}) },
        log: () => {}
    });
    const sincronizador = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 400, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9
    });
    const motor = crearMotor({ almacen, conectores, sincronizador, log: () => {} });
    sincronizador.ponerMotor(motor);
    return {
        carpeta, almacen, motor, sincronizador, conectores, juguetes, cuentas,
        cerrar: async () => {
            sincronizador.parar();
            almacen.cerrar();
            for (const j of Object.values(juguetes)) await j.cerrar?.();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("sincroniza una cuenta IMAP y la búsqueda la encuentra", async () => {
    const s = await montar();
    try {
        const r = await s.sincronizador.sincronizar("aaaa111122");
        assert.equal(r.nuevos.length, 1, "el correo de Recibidos llega como nuevo");
        const [id] = r.nuevos;
        // Los ids que salen por la API son los `c_` del contrato (§6), derivados del `Message-ID`: el de dentro (el que sabe
        // volver al proveedor) sigue siendo `<cuenta>.<carpeta>.<uid>`, pero no sale de aquí.
        assert.match(id, /^c_[0-9a-hjkmnp-tv-z]{12}$/, `el id no es un c_ del contrato: ${id}`);
        assert.equal(s.almacen.mensaje(id).message_id, "<m1@example.org>", "el c_ sale del Message-ID");

        const filas = await s.motor.llamar("buscar", { consulta: "cafeteria", con_total: true });
        assert.equal(filas.total, 1, "la búsqueda sin acentos encuentra «cafetería»");
        assert.equal(filas.correos[0].id, id);
        assert.equal(filas.correos[0].id_c, id, "el id va también como id_c");
        assert.equal(filas.correos[0].leido, false, "sin leer");
        assert.equal(filas.correos[0].cuenta, "ana@icloud.example");

        const leido = await s.motor.llamar("leer", { id });
        assert.match(leido.texto, /cafetería a las cinco/, "el cuerpo se baja del proveedor al leerlo");
        assert.equal(leido.carpetas.includes("INBOX"), true);

        // La carpeta de Enviados tiene su uso (por el nombre, que el juguete no anuncia atributos).
        const carpetas = await s.motor.llamar("carpetas", {});
        assert.equal(carpetas[0].carpetas.find(c => c.ruta === "Enviados").uso, "enviados");
    } finally {
        await s.cerrar();
    }
});

test("lo que llega después entra en la pasada siguiente, y el IDLE lo ve al momento", async () => {
    const s = await montar();
    try {
        await s.sincronizador.sincronizar("aaaa111122");
        s.juguetes.imap.nuevo({ cuenta: "ana@icloud.example", carpeta: "INBOX", fuente: mensaje({ asunto: "Segundo aviso", id: "<m2@example.org>", texto: "El plazo acaba mañana." }) });

        const r = await s.sincronizador.sincronizar("aaaa111122");
        assert.equal(r.nuevos.length, 1, "la segunda pasada trae solo el nuevo");
        const filas = await s.motor.llamar("buscar", { consulta: "plazo", con_total: true });
        assert.equal(filas.total, 1);

        // IDLE: con una vigilancia abierta, un mensaje nuevo despierta al servidor.
        const { ClienteImap } = await import("../imap.mjs");
        const cli = new ClienteImap({ host: "127.0.0.1", port: s.juguetes.imap.puerto, tls: false, usuario: "ana@icloud.example", contrasena: "clave-de-juguete" });
        await cli.conectar();
        await cli.abrir("INBOX", { escritura: false });
        const esperando = cli.vigilar({ duranteMs: 5_000 });
        await new Promise(r => setTimeout(r, 60));
        s.juguetes.imap.nuevo({ cuenta: "ana@icloud.example", carpeta: "INBOX", fuente: mensaje({ asunto: "Tercero", id: "<m3@example.org>" }) });
        const eventos = await esperando;
        assert.ok(eventos.some(e => e.tipo === "existe"), `el IDLE avisa de lo nuevo (${JSON.stringify(eventos)})`);
        await cli.cerrar();
    } finally {
        await s.cerrar();
    }
});

test("marcar y mover van primero al proveedor", async () => {
    const s = await montar();
    try {
        const { nuevos } = await s.sincronizador.sincronizar("aaaa111122");
        const [id] = nuevos;
        const r = await s.motor.llamar("marcar", { ids: [id], leido: true });
        assert.deepEqual(r.hechos, [id]);
        assert.equal(s.almacen.mensaje(id).leido, true, "la copia queda leída");

        const archivar = await s.motor.llamar("mover", { ids: [id], destino: "archivo" });
        assert.deepEqual(archivar.hechos, [id]);
        assert.equal(s.almacen.mensaje(id).en_bandeja, false, "sale de Recibidos en la copia");
        assert.deepEqual(s.almacen.mensaje(id).carpetas, ["Archivo"], "y queda en la carpeta de Archivo de la copia");
        assert.equal(s.almacen.colaPendiente(), 0);
    } finally {
        await s.cerrar();
    }
});

test("enviar con el proveedor caído guarda el envío y sale solo al volver (sin duplicar)", async () => {
    const s = await montar();
    try {
        await s.sincronizador.sincronizar("aaaa111122");
        s.juguetes.smtp.caido(true);
        // Se contesta 200 con el envío guardado y su estado `en_espera`, no un 5xx: el envío está apuntado y sale solo. Un 503
        // aquí dejaba al cliente con el error de un envío que sí existía, y su reintento (con la misma clave) creaba otro
        // (auditoría del PR #2, punto 1.1b).
        const enEspera = await s.motor.llamar("enviar", {
            cuenta: "aaaa111122", para: ["ana@example.org"], asunto: "Prueba de cola",
            texto: "Esto tiene que salir aunque el servidor esté caído unos segundos."
        });
        assert.equal(enEspera.estado, "en_espera", JSON.stringify(enEspera));
        assert.ok(enEspera.envio, "dice qué envío queda guardado");
        assert.match(enEspera.aviso, /Idempotency-Key/, "dice que el reintento con la misma clave no lo duplica");
        const [envio] = s.almacen.enviosDe({ estado: "retenido" });
        assert.ok(envio, "el envío no se quedó guardado esperando al proveedor");
        assert.match(envio.message_id, /^<[^@]+@[^>]+>$/, "el envío guardado tiene su Message-ID");

        s.juguetes.smtp.caido(false);
        // El reloj de los envíos mira los que ya tocaban: como el fallo era de red (no salió), se manda.
        s.almacen.guardarEnvio({ ...envio, retiene_hasta: 0 });
        const r = await s.motor.procesarEnvios();
        assert.equal(r.mandados, 1, "el envío guardado sale al volver el proveedor");
        assert.equal(s.almacen.enviosDe({ estado: "retenido" }).length, 0);
        assert.equal(s.juguetes.smtp.recibidos.length, 1, "sale una sola vez");
        const enviado = s.juguetes.smtp.recibidos[0].fuente.toString("utf8");
        assert.match(enviado, /Subject: Prueba de cola/, "el asunto va tal cual");
        // El cuerpo va en quoted-printable: los acentos se escriben con =XX, así que se comprueba el trozo sin ellos.
        assert.match(enviado, /Esto tiene que salir aunque el servidor est=/);
        assert.equal(s.juguetes.smtp.recibidos[0].para.includes("ana@example.org"), true);
        // Y no se manda otra vez en la vuelta siguiente.
        const otra = await s.motor.procesarEnvios();
        assert.equal(otra.mandados, 0);
        assert.equal(s.juguetes.smtp.recibidos.length, 1);
    } finally {
        await s.cerrar();
    }
});

test("un borrador no se envía, y la Cco no sale a la red", async () => {
    const s = await montar();
    try {
        await s.sincronizador.sincronizar("aaaa111122");
        const borrador = await s.motor.llamar("guardar_borrador", {
            cuenta: "aaaa111122", para: ["ana@example.org"], cco: ["copia@example.org"], asunto: "Borrador de prueba", texto: "Sin enviar."
        });
        assert.ok(borrador.id, "el borrador tiene id");
        assert.equal(s.juguetes.smtp.recibidos.length, 0, "sin --si no se envía nada");

        const leido = await s.motor.llamar("leer_borrador", { id: borrador.id });
        assert.equal(leido.asunto, "Borrador de prueba");
        assert.deepEqual(leido.cco, ["copia@example.org"], "la Cco se queda en la copia");

        const enviado = await s.motor.llamar("enviar", {
            cuenta: "aaaa111122", para: ["ana@example.org"], cco: ["copia@example.org"], asunto: "Con Cco", texto: "Ya."
        });
        assert.ok(enviado.id === null || typeof enviado.id === "string");
        const fuente = s.juguetes.smtp.recibidos[0].fuente.toString("utf8");
        assert.doesNotMatch(fuente, /^Bcc:/im, "lo que sale no lleva Bcc");
        assert.equal(s.juguetes.smtp.recibidos[0].para.includes("copia@example.org"), true, "pero sí va al de la Cco");
    } finally {
        await s.cerrar();
    }
});

test("sinCco quita la cabecera y deja el resto igual", () => {
    const fuente = Buffer.from("From: a@b\r\nBcc: oculto@x\r\n  y-otro@x\r\nSubject: hola\r\n\r\ncuerpo ñ\r\n", "utf8");
    const limpio = sinCco(fuente).toString("utf8");
    assert.doesNotMatch(limpio, /Bcc:/i);
    assert.doesNotMatch(limpio, /oculto@x/);
    assert.match(limpio, /Subject: hola\r\n\r\ncuerpo ñ/);
});

test("Gmail: primera sincronización por historyId y luego solo lo que cambia", async () => {
    const s = await montar({ imap: false, smtp: false, gmail: true });
    try {
        const primera = await s.sincronizador.sincronizar("bbbb222233");
        assert.equal(primera.nuevos.length, 1);
        assert.ok(s.almacen.estado("gmail:historial:bbbb222233"), "se apunta el historyId");

        const buscado = await s.motor.llamar("buscar", { consulta: "factura", con_total: true });
        assert.equal(buscado.total, 1);
        assert.match(buscado.correos[0].id, /^c_[0-9a-hjkmnp-tv-z]{12}$/, "el id de Gmail también es un c_ del contrato");
        assert.equal(s.almacen.mensaje(buscado.correos[0].id).id, "bbbb222233.g.g1", "por dentro, el id de siempre");

        s.juguetes.gmail.nuevo({ token: "tok-1", gid: "g2", hilo: "h2", etiquetas: ["INBOX"], fuente: mensaje({ asunto: "Otra factura", id: "<m9@example.org>" }) });
        const segunda = await s.sincronizador.sincronizar("bbbb222233");
        assert.equal(segunda.nuevos.length, 1, "solo llega el nuevo");
        assert.match(segunda.nuevos[0], /^c_[0-9a-hjkmnp-tv-z]{12}$/, "y llega con su c_");
        assert.equal(s.almacen.mensaje(segunda.nuevos[0]).id, "bbbb222233.g.g2");

        // Ver el correo en el móvil (leído) tiene que notarse en la copia.
        s.juguetes.gmail.ponerEtiquetas({ token: "tok-1", gid: "g1", etiquetas: ["INBOX"] });
        await s.sincronizador.sincronizar("bbbb222233");
        assert.equal(s.almacen.mensaje("bbbb222233.g.g1").leido, true, "las etiquetas nuevas de Gmail se aplican");
    } finally {
        await s.cerrar();
    }
});

test("un hilo de Gmail no pide el cuerpo con un id que no existe", async () => {
    // `almacen.hilo` daba las filas de lista, sin `gid` ni `cuerpo_ok`: el hilo de una conversación de Gmail pedía
    // `GET /messages/undefined` y volvía a bajar cuerpos que ya estaban (revisión del PR #82, punto 4).
    const s = await montar({ imap: false, smtp: false, gmail: true });
    try {
        const { nuevos } = await s.sincronizador.sincronizar("bbbb222233");
        const [id] = nuevos;
        const antes = s.juguetes.gmail.estado.llamadas.length;

        const hilo = await s.motor.llamar("hilo", { id });
        assert.equal(hilo.length, 1, "la conversación tiene su mensaje");
        assert.match(hilo[0].texto, /esto es una prueba/, "con el cuerpo de la copia");

        const pedidas = s.juguetes.gmail.estado.llamadas.slice(antes).map(l => `${l.metodo} ${l.ruta}`);
        assert.deepEqual(pedidas.filter(r => /undefined|null/.test(r)), [], `el hilo pidió un id que no existe: ${JSON.stringify(pedidas)}`);
        assert.deepEqual(pedidas, [], "y no pidió nada: el cuerpo ya estaba en la copia");
    } finally {
        await s.cerrar();
    }
});

/** El id del correo de la salida de `correo buscar` (en su línea de datos). */
function idDeBusqueda(resultado) {
    const linea = resultado.salida.trim().split("\n")[1];
    return /([0-9a-f]{4,16}(?:\.[^\s·]+)+)$/.exec(linea)?.[1] ?? /([0-9a-f]{4,16}\.[0-9a-f]{10}\.\d+)/.exec(linea)?.[1];
}

test("la búsqueda de palabras y la de subcadena", async () => {
    const s = await montar();
    try {
        await s.sincronizador.sincronizar("aaaa111122");
        // La palabra entera (con acento) la encuentra la estricta de palabras.
        const porPalabra = await s.motor.llamar("buscar", { consulta: "cafetería" });
        assert.equal(porPalabra.length, 1);
        // Un trozo («ca») no es una palabra: la estricta no lo ve, la general (subcadena) sí.
        const corta = await s.motor.llamar("buscar", { consulta: "ca" });
        assert.equal(corta.length, 0);
        const cortaSubcadena = await s.motor.llamar("buscar", { consulta: "ca", subcadena: true });
        assert.equal(cortaSubcadena.length, 1);
        const nada = await s.motor.llamar("buscar", { consulta: "hipoteca" });
        assert.equal(nada.length, 0);
    } finally {
        await s.cerrar();
    }
});
