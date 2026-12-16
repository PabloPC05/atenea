// El modo solo lectura del prototipo (`CORREO_SOLO_LECTURA=1`, el que enciende el módulo por defecto): sincronizar y leer sí, y
// escribir nada de nada, venga por donde venga.
//
//   · la lista blanca (`SOLO_LEER`): leer, buscar, hilo, adjuntos, carpetas, reglas, preparar, salud y los envíos sin confirmar;
//   · una prueba por CADA acción que escribe: contesta «modo solo lectura» con el código 3, no toca la copia y **al proveedor de
//     juguete no le llega ni un comando de escritura** (ni `STORE`, ni `MOVE`, ni `APPEND`, ni un POST a Gmail);
//   · sincronizar y leer no marcan nada: ningún `\Seen` nuevo en el IMAP de juguete, ningún `UNREAD` menos en el Gmail de juguete;
//   · `leer` con `marcar_leido` se rechaza (es una escritura escondida), en vez de marcar en silencio;
//   · la cola de escrituras no corre: lo que hubiera pendiente sigue pendiente y no sale un correo;
//   · las reglas no se aplican al correo nuevo (mueven y marcan);
//   · por la API (firmada como firma la puerta), también con permisos de `gestionar`: el cerrojo no depende de los permisos;
//   · el servicio arranca sin cuentas, sin clave de la puerta y en solo lectura, y lo dice en el journal;
//   · con el modo apagado, lo mismo sí escribe (el antes del fallo: la prueba no pasa por casualidad).
//
// `env -u LD_LIBRARY_PATH node --test servidor/prueba/solo-lectura.test.mjs`

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor, SOLO_LEER } from "../motor.mjs";
import { crearServicio, configuracion } from "../servidor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { pideGestionar, pideMarcarLeido } from "../permisos.mjs";
import { levantarApiDeJuguete, CLAVE_PUERTA } from "./api-juguete.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";
import { levantarGmailJuguete } from "./gmail-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));

/** Los comandos del IMAP que escriben algo en el buzón (todo lo demás es leer). */
const ESCRIBEN_EN_IMAP = new Set(["STORE", "COPY", "MOVE", "EXPUNGE", "APPEND", "CREATE", "RENAME", "DELETE", "SUBSCRIBE", "UNSUBSCRIBE"]);
/** Las peticiones a Gmail que no son de lectura. */
const llavesDeGmail = estado => estado.llamadas.filter(l => l.metodo !== "GET").length;
const llavesDeImap = estado => estado.comandos.filter(c => ESCRIBEN_EN_IMAP.has(String(c.nombre).toUpperCase())).length;

/** Un mensaje de juguete (RFC 822) con lo que hace falta para buscar y leer. */
let mensajesDeJuguete = 0;
function mensaje({ de = "Ana <ana@example.org>", asunto = "Un correo", texto = "Hola, esto es una prueba.", fecha = "Mon, 02 Nov 2026 10:00:00 +0100", id = null } = {}) {
    // Cada mensaje de juguete tiene su `Message-ID`: dos correos distintos no lo comparten (y con él se deriva el `c_` del
    // contrato, así que compartirlo haría que uno se comiera al otro).
    const propio = id ?? `<m${(mensajesDeJuguete += 1)}@example.org>`;
    return `From: ${de}\r\nTo: Ana <ana@example.org>\r\nSubject: ${asunto}\r\nDate: ${fecha}\r\nMessage-ID: ${propio}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${texto}\r\n`;
}

/**
 * Un motor con una cuenta IMAP y una de Gmail de juguete, en una carpeta temporal. `soloLectura` enciende el modo.
 * Se monta el motor a mano (no `crearServicio`) para poder mirar los juguetes y no necesitar secretos: lo que se prueba aquí
 * es el motor y sus cerrojos.
 */
async function montar({ soloLectura = true } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-solo-lectura-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db") });
    const imap = await levantarImapJuguete({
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
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@icloud.example:clave-de-juguete": true } });
    const gmail = await levantarGmailJuguete({
        cuentas: [{
            token: "tok-1",
            correo: "ana@gmail.example",
            mensajes: [{ gid: "g1", hilo: "h1", etiquetas: ["INBOX", "UNREAD"], fecha: Date.parse("2026-11-02T09:00:00Z"), fuente: mensaje({ asunto: "Factura de la luz" }) }]
        }]
    });

    almacen.guardarCuenta({
        id: "aaaa111122", correo: "ana@icloud.example", tipo: "imap", nombre: "iCloud de juguete",
        remitentes: [{ name: "", address: "ana@icloud.example" }],
        config: {
            imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@icloud.example", clave: { valor: "clave-de-juguete" } },
            smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false },
            copia: true
        }
    });
    almacen.guardarCuenta({
        id: "bbbb222233", correo: "ana@gmail.example", tipo: "gmail", nombre: "Gmail de juguete",
        remitentes: [{ name: "", address: "ana@gmail.example" }],
        config: { oauth: { proveedor: "google", cliente: "c", secreto: { valor: "s" }, refresco: { valor: "r" } } }
    });

    const permisos = { tokenDe: async () => "tok-1", olvidar: () => {} };
    const conectores = crearConectores({
        permisos,
        opciones: { base: carpeta, gmailUrl: `${gmail.url}/gmail/v1/users/me` },
        log: () => {}
    });
    const sincronizador = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 400, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9
    });
    const motor = crearMotor({ almacen, conectores, sincronizador, log: () => {}, soloLectura });
    sincronizador.ponerMotor(motor);

    return {
        carpeta, almacen, motor, sincronizador, conectores, imap, smtp, gmail,
        /** Una foto del proveedor de juguete: lo que se escribe no puede cambiar un solo byte de esto. */
        foto: () => ({
            imap: llavesDeImap(imap.estado),
            gmail: llavesDeGmail(gmail.estado),
            smtp: smtp.recibidos.length,
            enviados: gmail.estado.enviados.length,
            borradores: gmail.estado.borradores.length,
            cola: almacen.colaPendiente()
        }),
        /** Los flags del único mensaje de Recibidos del IMAP de juguete. */
        flags: () => imap.estado.cuentas[0].carpetas.get("INBOX").mensajes[0].flags,
        /** Las etiquetas de un mensaje de Gmail, tal como las ve la API del juguete. */
        etiquetas: async gid => {
            const r = await fetch(`${gmail.url}/gmail/v1/users/me/messages/${gid}`, { headers: { Authorization: "Bearer tok-1" } });
            return (await r.json()).labelIds;
        },
        cerrar: async () => {
            sincronizador.parar();
            almacen.cerrar();
            for (const j of [imap, smtp, gmail]) await j.cerrar?.();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/**
 * Cada acción que escribe, con argumentos que valdrían. `c` trae el id del correo sincronizado y el de la cuenta, para armar los
 * que lo necesitan. Una por cada acción del motor que queda fuera de `SOLO_LEER`: si mañana se añade una y no está ni aquí ni
 * allí, la última prueba de la lista se queja.
 */
const ESCRIBEN = [
    ["marcar", c => ({ ids: [c.id], leido: true })],
    ["mover", c => ({ ids: [c.id], destino: "archivo" })],
    ["etiquetar", c => ({ ids: [c.id], carpeta: "Recibos" })],
    ["guardar_adjunto", c => ({ id: c.id, indice: 0 })],
    ["enviar", () => ({ para: ["ana@example.org"], asunto: "Hola", texto: "Un correo de prueba." })],
    ["responder", c => ({ id: c.id, para: ["ana@example.org"], asunto: "Re: Un correo", texto: "Vale." })],
    ["reenviar", c => ({ id: c.id, para: ["luis@example.org"], asunto: "Fwd: Un correo", texto: "Mira esto." })],
    ["guardar_borrador", () => ({ para: ["ana@example.org"], asunto: "Borrador", texto: "Sin enviar." })],
    ["enviar_borrador", () => ({ id: 1 })],
    ["borrar_borrador", () => ({ id: 1 })],
    ["crear_carpeta", () => ({ nombre: "Recibos" })],
    ["renombrar_carpeta", () => ({ carpeta: "Archivo", nombre: "Guardado" })],
    ["borrar_carpeta", () => ({ carpeta: "Archivo" })],
    ["crear_regla", () => ({ nombre: "Al archivo", si: { de: "ana@example.org" }, hacer: { mover: "archivo" } })],
    ["editar_regla", () => ({ id: 1, nombre: "Otra", si: { de: "ana@example.org" }, hacer: { leido: true } })],
    ["borrar_regla", () => ({ id: 1 })],
    ["aplicar_regla", () => ({ id: 1 })],
    ["al_dia", () => ({})],
    ["descartar_sin_confirmar", () => ({ id: 1 })],
    ["deshacer_envio", () => ({ id: "cualquiera" })],
    ["reenviar_envio", () => ({ id: "cualquiera" })],
    ["descartar_envio", () => ({ id: "cualquiera" })],
    ["leer con marcar_leido", c => ({ id: c.id, marcar_leido: true })]
];

/** El mensaje de error del cerrojo, para no repetirlo en cada comprobación. */
const esDeSoloLectura = e => /modo solo lectura/.test(String(e?.message ?? ""));

/**
 * Todas las formas con las que un cliente puede pedir «marca como leído», con lo que tiene que decidir `pideMarcarLeido`. La última
 * columna es la verdad de JavaScript a propósito: lo que no puede pasar es que una forma verdadera pase los permisos como falsa y
 * acabe marcando el correo (revisión del PR #82, punto 1).
 */
const FORMAS_DE_MARCAR = [
    [true, true], ["true", true], [1, true], ["1", true],
    ["TRUE", true], ["si", true], ["sí", true], ["yes", true], [2, true], [-1, true], [{}, true], [[], true], ["false", true],
    [false, false], ["", false], [0, false], [null, false], [undefined, false]
];

/** Cómo enseñar una forma en un mensaje de error (JSON.stringify(undefined) no da texto). */
const comoForma = forma => (forma === undefined ? "sin marcar_leido" : JSON.stringify(forma));

test("el modo solo lectura rechaza cada acción que escribe, y al proveedor no le llega nada", async t => {
    const s = await montar({ soloLectura: true });
    try {
        const { nuevos } = await s.sincronizador.sincronizar("aaaa111122");
        await s.sincronizador.sincronizar("bbbb222233");
        const id = nuevos[0];
        assert.ok(id, "el correo de juguete se ha sincronizado");

        for (const [nombre, argumentos] of ESCRIBEN) {
            await t.test(nombre, async () => {
                const antes = s.foto();
                const accion = nombre === "leer con marcar_leido" ? "leer" : nombre;
                await assert.rejects(
                    () => s.motor.llamar(accion, argumentos({ id, cuenta: "aaaa111122" })),
                    e => {
                        assert.ok(esDeSoloLectura(e), `«${nombre}» no contestó con el modo solo lectura: ${e.message}`);
                        assert.equal(e.codigo, 3, "el código es 3 («no puedes»), como el resto de negativas del correo");
                        return true;
                    }
                );
                assert.deepEqual(s.foto(), antes, `«${nombre}» tocó el proveedor o la cola`);
            });
        }

        // Y no se ha quedado nada a medias: la copia sigue como estaba (ni leído, ni movido, ni carpetas nuevas).
        const enLaCopia = s.almacen.mensaje(id);
        assert.equal(enLaCopia.leido, false, "el correo sigue sin leer en la copia");
        assert.equal(enLaCopia.en_bandeja, true, "y sigue en Recibidos");
        assert.deepEqual(s.flags(), [], "sin \\Seen en el proveedor");
        assert.deepEqual(await s.etiquetas("g1"), ["INBOX", "UNREAD"], "el UNREAD de Gmail sigue puesto");
        assert.equal(s.almacen.colaPendiente(), 0, "no se apuntó nada para después");
    } finally {
        await s.cerrar();
    }
});

test("marcar_leido se decide en una sola función, y ninguna forma se salta los permisos", async () => {
    // 1. La decisión, sola: una función para el permiso de la API, el del socket y el modo solo lectura.
    for (const [forma, esperado] of FORMAS_DE_MARCAR) {
        assert.equal(pideMarcarLeido({ marcar_leido: forma }), esperado, `pideMarcarLeido con ${comoForma(forma)}`);
        assert.equal(pideGestionar("leer", { marcar_leido: forma }), esperado, `pideGestionar con ${comoForma(forma)}`);
        assert.equal(pideGestionar("buscar", { marcar_leido: forma }), false, "solo «leer» pide gestionar por esto");
    }
    assert.equal(pideMarcarLeido({}), false, "un `leer` sin marcar_leido no marca");
    assert.equal(pideMarcarLeido(), false, "ni sin argumentos");

    // 2. Con el modo encendido: las formas verdaderas se rechazan (antes contestaban ok en silencio) y las falsas leen sin marcar.
    const s = await montar({ soloLectura: true });
    try {
        const { nuevos } = await s.sincronizador.sincronizar("aaaa111122");
        const [id] = nuevos;
        const antes = s.foto();
        for (const [forma, esperado] of FORMAS_DE_MARCAR) {
            if (!esperado) {
                const r = await s.motor.llamar("leer", { id, marcar_leido: forma });
                assert.equal(r.id, id, `con ${comoForma(forma)} el correo se lee`);
                continue;
            }
            await assert.rejects(
                () => s.motor.llamar("leer", { id, marcar_leido: forma }),
                e => {
                    assert.match(String(e.message), /modo solo lectura/, `con ${comoForma(forma)}: ${e.message}`);
                    assert.equal(e.codigo, 3);
                    return true;
                },
                `con ${comoForma(forma)} tenía que rechazarse`
            );
        }
        assert.deepEqual(s.foto(), antes, "ninguna forma tocó el proveedor ni la cola");
        assert.deepEqual(s.flags(), [], "sin \\Seen en el IMAP de juguete");
        assert.equal(s.almacen.mensaje(id).leido, false, "ni leído en la copia");
    } finally {
        await s.cerrar();
    }

    // 3. Con el modo APAGADO y una clave de solo `leer`: era el agujero de verdad (una clave de leer marcaba el correo). Ahora
    //    cualquiera de esas formas pide `gestionar` y la API la corta; y con una clave de `gestionar` sigue funcionando.
    const t = await montar({ soloLectura: false });
    const api = await levantarApiDeJuguete({ llamar: t.motor.llamar });
    try {
        const { nuevos } = await t.sincronizador.sincronizar("aaaa111122");
        const [id] = nuevos;
        for (const [forma, esperado] of FORMAS_DE_MARCAR) {
            if (!esperado) continue;
            const escrituras = llavesDeImap(t.imap.estado);
            const r = await api.pedir("POST", "/api/v1/correo/leer", { cuerpo: { id, marcar_leido: forma }, permisos: ["leer"] });
            assert.equal(r.estado, 403, `con ${comoForma(forma)}: una clave de leer marcó (${JSON.stringify(r.json)})`);
            assert.equal(r.json.error.codigo, "sin_permiso");
            assert.equal(llavesDeImap(t.imap.estado), escrituras, `con ${comoForma(forma)} llegó un STORE al proveedor`);
            assert.equal(t.almacen.mensaje(id).leido, false, `con ${comoForma(forma)} la copia se quedó leída`);
        }
        assert.deepEqual(t.flags(), [], "ninguna forma marcó nada en el buzón");

        // La forma de siempre, con los permisos que pueden: sigue marcando (el arreglo no cierra lo que tiene que estar abierto).
        const bueno = await api.pedir("POST", "/api/v1/correo/leer", { cuerpo: { id, marcar_leido: true }, permisos: ["gestionar"] });
        assert.equal(bueno.estado, 200, JSON.stringify(bueno.json));
        assert.equal(bueno.json.id, id, "la respuesta de la acción va tal cual en el cuerpo");
        assert.deepEqual(t.flags(), ["\\Seen"], "con gestionar sí se marca");
        assert.equal(t.almacen.mensaje(id).leido, true, "y la copia lo sabe");
    } finally {
        api.cerrar();
        await t.cerrar();
    }
});

test("aplicar_regla no cuenta lo que escribir() rechazó", async () => {
    // Con el modo encendido, `ACCIONES.aplicar_regla` a pelo (sin pasar por `llamar`, que también la rechaza) decía «aplicada a 2»
    // sin haber tocado nada.
    const s = await montar({ soloLectura: true });
    try {
        const { nuevos } = await s.sincronizador.sincronizar("aaaa111122");
        assert.ok(nuevos.length);
        s.almacen.guardarRegla({ nombre: "Ana, al archivo y leído", cuenta: "aaaa111122", si: { de: "ana@example.org" }, hacer: { mover: "archivo", leido: true }, activa: true });
        const regla = s.almacen.reglas()[0];
        const antes = s.foto();

        const r = await s.motor.motor.aplicar_regla({ id: regla.id });
        assert.equal(r.aplicada_a, 0, `no se aplicó ninguna (${JSON.stringify(r)})`);
        assert.equal(r.aplicados, 0);
        assert.equal(r.revisados, 1, "el correo se miró");
        assert.ok(r.errores?.length, "y se dice por qué no se aplicó");
        assert.match(r.errores[0].error, /modo solo lectura/, JSON.stringify(r.errores));
        assert.deepEqual(s.foto(), antes, "el rechazo no tocó el proveedor");
        assert.equal(s.almacen.mensaje(nuevos[0]).en_bandeja, true, "ni movió el correo en la copia");

        // Las reglas del correo nuevo tampoco se apuntan como aplicadas.
        s.imap.nuevo({ cuenta: "ana@icloud.example", carpeta: "INBOX", fuente: mensaje({ asunto: "Otra de Ana", id: "<m8@example.org>" }) });
        const otra = await s.sincronizador.sincronizar("aaaa111122");
        assert.equal(otra.nuevos.length, 1);
        const enganche = await s.motor.alLlegarCorreo(s.almacen.cuentas()[0], otra.nuevos);
        assert.equal(enganche.reglas, 0, "el enganche no aplicó nada (el modo sale antes)");
    } finally {
        await s.cerrar();
    }

    // Con el modo apagado sí cuenta y sí escribe: la prueba no pasa por casualidad.
    const t = await montar({ soloLectura: false });
    try {
        const { nuevos } = await t.sincronizador.sincronizar("aaaa111122");
        t.almacen.guardarRegla({ nombre: "Ana, al archivo y leído", cuenta: "aaaa111122", si: { de: "ana@example.org" }, hacer: { mover: "archivo", leido: true }, activa: true });
        const regla = t.almacen.reglas()[0];
        const r = await t.motor.motor.aplicar_regla({ id: regla.id });
        assert.equal(r.aplicada_a, 1, JSON.stringify(r));
        assert.equal(r.errores, undefined, "sin errores no hay lista de errores");
        const fila = t.almacen.mensaje(nuevos[0]);
        assert.equal(fila.en_bandeja, false, "la regla movió el correo en la copia");
        assert.equal(fila.leido, true, "y lo marcó");
        assert.ok(llavesDeImap(t.imap.estado) >= 2, "el proveedor de juguete recibió el MOVE y el STORE");
    } finally {
        await t.cerrar();
    }
});

test("por la API, quien llama sin permisos no ve ni el /salud", async () => {
    const s = await montar({ soloLectura: true });
    const api = await levantarApiDeJuguete({
        llamar: s.motor.llamar, salud: async () => ({ cuentas: [], cola: 0, envios_sin_confirmar: 0 })
    });
    try {
        const sin = await api.pedir("GET", "/api/v1/correo/salud", { permisos: [] });
        assert.equal(sin.estado, 403, `sin permisos vio el saludo: ${JSON.stringify(sin.json)}`);
        assert.match(sin.json.error.mensaje, /permiso «leer»/);
        assert.equal(sin.json.cola, undefined, "y no le cuenta la cola");
        const con = await api.pedir("GET", "/api/v1/correo/salud", { permisos: ["leer"] });
        assert.equal(con.estado, 200, JSON.stringify(con.json));
        assert.equal(con.json.cola, 0, "el que puede leer sí ve el saludo");
    } finally {
        api.cerrar();
        await s.cerrar();
    }
});

test("buscar --servidor no fuerza una sincronización en solo lectura, igual que al_dia", async () => {
    const s = await montar({ soloLectura: true });
    try {
        await s.sincronizador.sincronizar("aaaa111122");
        for (const [nombre, accion, argumentos] of [["al_dia", "al_dia", {}], ["buscar --servidor", "buscar", { consulta: "cafeteria", servidor: true }]]) {
            await assert.rejects(
                () => s.motor.llamar(accion, argumentos),
                e => {
                    assert.match(String(e.message), /no se fuerza una sincronización/, `${nombre}: ${e.message}`);
                    assert.match(String(e.message), /modo solo lectura/);
                    assert.equal(e.codigo, 3);
                    return true;
                },
                `${nombre} tenía que rechazarse`
            );
        }
        // Buscar sin `--servidor` y leer la copia, sí.
        const r = await s.motor.llamar("buscar", { consulta: "cafeteria", con_total: true });
        assert.equal(r.total, 1, "buscar en la copia funciona");
    } finally {
        await s.cerrar();
    }
});

test("la lista blanca es la del motor: ninguna acción queda sin decidir", async () => {
    const acciones = new Set([
        ...SOLO_LEER,
        ...ESCRIBEN.map(([nombre]) => (nombre === "leer con marcar_leido" ? "leer" : nombre))
    ]);
    const s = await montar();
    try {
        const todas = new Set(s.motor.accionesDe());
        todas.delete("salud"); // `salud` no es una acción de la API: tiene su propia ruta (/salud)
        const sinDecidir = [...todas].filter(a => !acciones.has(a));
        assert.deepEqual(sinDecidir, [], "hay acciones que no están ni en SOLO_LEER ni en la lista de las que escriben");
        const sobra = [...acciones].filter(a => a !== "salud" && !todas.has(a));
        assert.deepEqual(sobra, [], "la lista de pruebas nombra acciones que el motor ya no tiene");
    } finally {
        await s.cerrar();
    }
});

test("sincronizar y leer funcionan y no marcan nada: ni \\Seen en IMAP ni UNREAD fuera en Gmail", async () => {
    const s = await montar({ soloLectura: true });
    try {
        const imap = await s.sincronizador.sincronizar("aaaa111122");
        const gmail = await s.sincronizador.sincronizar("bbbb222233");
        assert.equal(imap.nuevos.length, 1, "el IMAP de juguete sincroniza");
        assert.equal(gmail.nuevos.length, 1, "el Gmail de juguete sincroniza");
        assert.deepEqual(s.flags(), [], "sincronizar no pone \\Seen (todo va con BODY.PEEK)");

        const leido = await s.motor.llamar("leer", { id: imap.nuevos[0] });
        assert.match(leido.texto, /cafetería a las cinco/, "leer sí baja el cuerpo");
        assert.deepEqual(s.flags(), [], "leer tampoco pone \\Seen");
        assert.equal(s.almacen.mensaje(imap.nuevos[0]).leido, false, "la copia tampoco lo da por leído");

        const deGmail = await s.motor.llamar("leer", { id: gmail.nuevos[0] });
        assert.match(deGmail.asunto, /Factura de la luz/, "el de Gmail también se lee");
        assert.deepEqual(await s.etiquetas("g1"), ["INBOX", "UNREAD"], "el UNREAD sigue en Gmail");

        // Buscar, hilo, carpetas y preparar: las de lectura, sin errores.
        const buscado = await s.motor.llamar("buscar", { consulta: "cafeteria", con_total: true });
        assert.equal(buscado.total, 1, "buscar sigue dando la copia");
        assert.ok(Array.isArray(await s.motor.llamar("hilo", { id: imap.nuevos[0] })));
        assert.ok((await s.motor.llamar("carpetas", {})).length, "carpetas contesta");
        assert.equal((await s.motor.llamar("preparar", { id: imap.nuevos[0], modo: "responder" })).para.length > 0, true);
        assert.deepEqual(await s.motor.llamar("reglas", {}), [], "reglas: no hay ninguna, y no falla");
        assert.equal((await s.motor.llamar("sin_confirmar", {})).cuantos, 0, "los envíos sin confirmar se pueden mirar");
        assert.equal((await s.motor.llamar("salud", {})).ok, true, "salud contesta");
        assert.equal(llavesDeImap(s.imap.estado), 0, "al IMAP no le llegó ni un comando de escritura");
        assert.equal(llavesDeGmail(s.gmail.estado), 0, "a Gmail no le llegó ni un POST");
    } finally {
        await s.cerrar();
    }
});

test("la cola de escrituras no corre: lo pendiente sigue pendiente y no sale nada", async () => {
    const s = await montar({ soloLectura: true });
    try {
        await s.sincronizador.sincronizar("aaaa111122");
        // Una escritura que quedó de antes (por ejemplo, de cuando el modo estaba apagado y el proveedor no respondía).
        s.almacen.encolar({
            cuenta: "aaaa111122",
            accion: "enviar",
            argumentos: { cuenta: "aaaa111122", para: ["ana@example.org"], asunto: "De la cola", texto: "Esto no puede salir." }
        });
        assert.equal(s.almacen.colaPendiente(), 1);

        const r = await s.motor.procesarCola();
        assert.deepEqual(r, { hechas: 0, miradas: 0 }, "la pasada no mira ni hace nada");
        assert.equal(s.almacen.colaPendiente(), 1, "la fila se queda donde estaba, sin reclamar");
        assert.equal(s.smtp.recibidos.length, 0, "y el correo no sale");
    } finally {
        await s.cerrar();
    }
});

test("las reglas no se aplican al correo nuevo (mueven y marcan)", async () => {
    const s = await montar({ soloLectura: true });
    try {
        await s.sincronizador.sincronizar("aaaa111122");
        // Una regla que ya estaba escrita antes del modo solo lectura.
        s.almacen.guardarRegla({ nombre: "Ana, al archivo", cuenta: "aaaa111122", si: { de: "ana@example.org" }, hacer: { mover: "archivo" }, activa: true });

        s.imap.nuevo({
            cuenta: "ana@icloud.example",
            carpeta: "INBOX",
            fuente: mensaje({ asunto: "Con regla", id: "<m9@example.org>", texto: "Esta regla no se puede aplicar." })
        });
        const { nuevos } = await s.sincronizador.sincronizar("aaaa111122");
        assert.equal(nuevos.length, 1, "el correo nuevo llega a la copia");

        const fila = s.almacen.mensaje(nuevos[0]);
        assert.equal(fila.en_bandeja, true, "sigue en Recibidos: la regla no lo movió");
        assert.deepEqual(fila.carpetas, ["INBOX"], "ni se apuntó el Archivo");
        assert.equal(fila.leido, false, "ni se marcó");
        assert.equal(llavesDeImap(s.imap.estado), 0, "al proveedor no le llegó un MOVE/STORE de la regla");
        assert.deepEqual(await s.motor.alLlegarCorreo(s.almacen.cuentas()[0], nuevos), { reglas: 0 }, "el enganche dice que no aplicó ninguna");
    } finally {
        await s.cerrar();
    }
});

test("por la API, el cerrojo no depende de los permisos: con gestionar tampoco se escribe", async () => {
    const s = await montar({ soloLectura: true });
    const api = await levantarApiDeJuguete({
        llamar: s.motor.llamar, eventos: { suscribir: () => () => {}, pasados: () => [] }, salud: async () => ({ cuentas: [] })
    });
    try {
        await s.sincronizador.sincronizar("aaaa111122");
        const { nuevos } = await s.sincronizador.sincronizar("aaaa111122");
        const [id] = s.almacen.listar({ cuenta: "aaaa111122", n: 10 }).map(f => f.id);
        assert.ok(id, `hay un correo en la copia (${JSON.stringify(nuevos)})`);

        const antes = s.foto();
        const marcar = await api.pedir("POST", "/api/v1/correo/marcar", { cuerpo: { ids: [id], leido: true }, permisos: ["gestionar"] });
        assert.equal(marcar.estado, 403, `con gestionar: ${JSON.stringify(marcar.json)}`);
        assert.equal(marcar.json.error.codigo, "no_se_puede");
        assert.match(marcar.json.error.mensaje, /modo solo lectura/, "el motivo es el del modo solo lectura");

        const enviar = await api.pedir("POST", "/api/v1/correo/enviar", {
            cuerpo: { para: ["ana@example.org"], asunto: "Hola", texto: "x" }, permisos: ["gestionar"]
        });
        assert.equal(enviar.estado, 403);
        assert.match(enviar.json.error.mensaje, /modo solo lectura/);

        const buscar = await api.pedir("POST", "/api/v1/correo/buscar", { cuerpo: { consulta: "cafeteria" }, permisos: ["leer"] });
        assert.equal(buscar.estado, 200, "leer sí: buscar contesta");
        assert.equal(buscar.json.length, 1);

        const salud = await api.pedir("GET", "/api/v1/correo/salud", { permisos: ["leer"] });
        assert.equal(salud.estado, 200, "/salud sigue contestando");

        assert.deepEqual(s.foto(), antes, "por la API tampoco llegó nada al proveedor");
    } finally {
        api.cerrar();
        await s.cerrar();
    }
});

test("el servicio arranca sin cuentas, sin clave de la puerta y en solo lectura, y lo dice en el journal", async () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-solo-lectura-servicio-"));
    const lineas = [];
    try {
        const config = {
            ...configuracion({}),
            datos: carpeta,
            cuentas: "",
            base: join(carpeta, "correo.db"),
            secretos: join(carpeta, "secretos"),
            clavePuerta: join(carpeta, "secretos", "clave-puerta"),
            host: "127.0.0.1",
            puerto: 0,
            soloLectura: true
        };
        const servicio = await crearServicio({ config, log: (m, extra = {}) => lineas.push(`${m} ${JSON.stringify(extra)}`), arrancarSincronizacion: false });
        try {
            assert.equal(servicio.config.soloLectura, true, "va en modo solo lectura");
            await servicio.arrancar();
            const enMarcha = lineas.find(l => /atenea-correo en marcha/.test(l));
            assert.ok(enMarcha, `el arranque se anota en el journal (${lineas.join(" · ")})`);
            assert.match(enMarcha, /"solo_lectura":true/, "en solo lectura");
            assert.match(enMarcha, /"clave_puerta":false/, "sin clave de la puerta: no entra ninguna petición hasta que se ponga");
            assert.match(enMarcha, /"cuentas":0/, "y sin cuentas: arranca igual");
        } finally {
            await servicio.parar();
        }
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});
