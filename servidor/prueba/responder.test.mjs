// Responder a quien toca (encargo «responder», informe de integración, fallo 1; y reenviar con su original y sus adjuntos, fallo 2).
//
//   1. `preparar` decide a quién va una respuesta: **responder** va a `Reply-To` si lo hay y, si no, a `From`, y a nadie más;
//      **responder a todos**, además, a los de `Para` y `Cc`, menos todas las direcciones propias (de todas las cuentas y sus
//      remitentes) y sin repetir. Un correo que mandaste tú se responde a quien se lo mandaste. Listas, direcciones con nombre
//      (y con coma), mayúsculas, grupos y un `Reply-To` que eres tú.
//   2. `para`, `cc` y `cco` salen **siempre con la misma forma** (`{ name, address }`), vengan como vengan en la copia.
//   3. `enviar`, `responder` y `reenviar` aceptan cadenas («a@x», «Ana <a@x>», «a@x, b@y») y `{ name, address }`, mezcladas.
//   4. `responder` con solo `id` y `texto` se arma solo (a quién, `RE:`, `In-Reply-To`, `References`); `reenviar` con `id` lleva el
//      correo original dentro **con sus adjuntos**; y un adjunto se puede pedir por referencia (`{ de, indice }`) para que la web
//      no tenga que bajar y volver a subir los bytes.
//   5. El `Reply-To` llega de verdad desde el proveedor (se guarda al sincronizar, y se recupera si la copia es de antes).
//
// Nada real: juguetes de IMAP y de SMTP en 127.0.0.1.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen, VERSION_ESQUEMA } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { analizar } from "../mime.mjs";
import { crearSincronizador, partirDe } from "../sincronizador.mjs";
import { idDeCorreo } from "../ids.mjs";
import { levantarApiDeJuguete } from "./api-juguete.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const ANA = { id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Ana" };
const BEA = { id: "bbbb333344", correo: "bea@ejemplo.com", tipo: "imap", nombre: "Bea" };
const REMITENTES_ANA = [{ name: "", address: ANA.correo }, { name: "Ana", address: "ana.alias@ejemplo.com" }];

/* ------------------------------------------------------------------------------------------------------------------ */
/* 1 y 2. A quién va, con la forma de siempre (copia sembrada a mano, sin proveedor)                                    */
/* ------------------------------------------------------------------------------------------------------------------ */

function montarCopia() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-responder-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    for (const [cuenta, remitentes] of [[ANA, REMITENTES_ANA], [BEA, [{ name: "", address: BEA.correo }]]]) {
        almacen.guardarCuenta({ ...cuenta, remitentes, config: { copia: true } });
        for (const [ruta, nombre, uso] of [["INBOX", "Recibidos", "entrada"], ["Enviados", "Enviados", "enviados"]]) almacen.guardarCarpeta(cuenta.id, { ruta, nombre, uso });
    }
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs: 0 });
    let n = 0;
    /** Un correo en la copia de Ana tal como lo guarda el sincronizador: las cabeceras **crudas** en `para`, `cc` y `responder_a`. */
    const sembrar = ({ de, para = [], cc = [], responderA = undefined, cuenta = ANA }) => {
        n += 1;
        const { nombre, correo } = partirDe(de);
        const messageId = `<responder-${n}@ejemplo.com>`;
        almacen.guardarMensaje({
            id: `${cuenta.id}.INBOX.${n}`, cuenta: cuenta.id, message_id: messageId, asunto: `Asunto ${n}`, de_nombre: nombre, de_correo: correo,
            para: para.join(", "), cc: cc.join(", "), ...(responderA === undefined ? {} : { responder_a: responderA }),
            fecha: Date.now(), cuerpo_texto: `Cuerpo ${n}.`, cuerpo_ok: 1, id_c: idDeCorreo({ messageId }),
            carpetas: JSON.stringify(["INBOX"]), en_bandeja: 1
        });
        return idDeCorreo({ messageId });
    };
    return { almacen, motor, sembrar, cerrar: () => { almacen.cerrar(); rmSync(carpeta, { recursive: true, force: true }); } };
}

/** Las direcciones (en minúsculas no: tal cual) de una lista de `preparar`. */
const correos = lista => lista.map(x => x.address);

/**
 * Cada caso dice qué entra en la copia y a quién debe ir el responder y el responder a todos. Las direcciones propias son
 * `ana@` (con su alias `ana.alias@`) y `bea@`: las dos cuentas.
 */
const CASOS = [
    {
        nombre: "el del informe: de Luis, para un grupo y para mí → responder va a Luis, no al grupo",
        de: "Luis <luis@ejemplo.com>", para: ["grupo@ejemplo.com", "ana@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com", "grupo@ejemplo.com"], cc: [] }
    },
    {
        nombre: "con Reply-To ajeno: responder va solo al Reply-To (no al From), y a todos suma el resto de Para y Cc",
        de: "Luis <luis@ejemplo.com>", responderA: "Soporte <soporte@ejemplo.com>", para: ["ana@ejemplo.com", "marta@ejemplo.com"], cc: ["pepe@ejemplo.com"],
        responder: { para: ["soporte@ejemplo.com"], cc: [] },
        todos: { para: ["soporte@ejemplo.com", "marta@ejemplo.com"], cc: ["pepe@ejemplo.com"] }
    },
    {
        nombre: "una lista de correo: el Reply-To es la lista y no se repite aunque también esté en Para",
        de: "Luis <luis@ejemplo.com>", responderA: "lista@listas.ejemplo.com", para: ["lista@listas.ejemplo.com"], cc: ["ana@ejemplo.com"],
        responder: { para: ["lista@listas.ejemplo.com"], cc: [] },
        todos: { para: ["lista@listas.ejemplo.com"], cc: [] }
    },
    {
        nombre: "un Reply-To que soy yo (o mi alias) se ignora: se responde a quien lo escribió",
        de: "Luis <luis@ejemplo.com>", responderA: "Ana <ana.alias@ejemplo.com>", para: ["ana@ejemplo.com", "marta@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com", "marta@ejemplo.com"], cc: [] }
    },
    {
        nombre: "un Reply-To con varias direcciones, una mía: van las otras",
        de: "Luis <luis@ejemplo.com>", responderA: "ana@ejemplo.com, otro@ejemplo.com", para: ["ana@ejemplo.com"],
        responder: { para: ["otro@ejemplo.com"], cc: [] },
        todos: { para: ["otro@ejemplo.com"], cc: [] }
    },
    {
        nombre: "mayúsculas: las direcciones propias y los repetidos se reconocen sin mirar mayúsculas, y se conserva cómo venían",
        de: "LUIS@Ejemplo.COM", para: ["Ana@EJEMPLO.com", "MARTA@ejemplo.com"], cc: ["luis@ejemplo.com", "marta@EJEMPLO.COM", "BEA@ejemplo.com"],
        responder: { para: ["LUIS@Ejemplo.COM"], cc: [] },
        todos: { para: ["LUIS@Ejemplo.COM", "MARTA@ejemplo.com"], cc: [] }
    },
    {
        nombre: "un correo que mandé yo: responder va a quien se lo mandé; a todos, también a los de Cc",
        de: "Ana <ana@ejemplo.com>", para: ["Luis <luis@ejemplo.com>", "marta@ejemplo.com"], cc: ["pepe@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com", "marta@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com", "marta@ejemplo.com"], cc: ["pepe@ejemplo.com"] }
    },
    {
        nombre: "un correo que mandé desde mi alias, con un Reply-To que soy yo: igual, a quien se lo mandé",
        de: "Ana <ana.alias@ejemplo.com>", responderA: "ana@ejemplo.com", para: ["luis@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com"], cc: [] }
    },
    {
        nombre: "un correo que mandé desde mi otra cuenta: también es mío",
        de: "Bea <bea@ejemplo.com>", para: ["luis@ejemplo.com", "ana@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com"], cc: [] }
    },
    {
        nombre: "un correo que me mandé a mí misma: no hay a quién responder",
        de: "Ana <ana@ejemplo.com>", para: ["ana@ejemplo.com"],
        responder: { para: [], cc: [] },
        todos: { para: [], cc: [] }
    },
    {
        nombre: "todas mis cuentas se quitan al responder a todos, no solo la del buzón",
        de: "Luis <luis@ejemplo.com>", para: ["ana@ejemplo.com", "bea@ejemplo.com"], cc: ["ana.alias@ejemplo.com", "pepe@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com"], cc: ["pepe@ejemplo.com"] }
    },
    {
        nombre: "nombres con coma y con comillas: no parten la dirección y se conserva el nombre",
        de: "\"Pérez, Luis\" <luis@ejemplo.com>", para: ["\"Gómez, Marta\" <marta@ejemplo.com>", "ana@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com", "marta@ejemplo.com"], cc: [] },
        nombres: { "luis@ejemplo.com": "Pérez, Luis", "marta@ejemplo.com": "Gómez, Marta" }
    },
    {
        nombre: "un grupo de direcciones (`Amigos: a@x, b@y;`) se reparte en sus direcciones, sin la etiqueta; «undisclosed-recipients» no es nadie",
        de: "Luis <luis@ejemplo.com>", para: ["Amigos: marta@ejemplo.com, pepe@ejemplo.com;", "ana@ejemplo.com"], cc: ["undisclosed-recipients:;"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com", "marta@ejemplo.com", "pepe@ejemplo.com"], cc: [] }
    },
    {
        nombre: "repetidos entre Para y Cc, y dentro de Para: cada uno una sola vez, y quien está en Para no se repite en Cc",
        de: "Luis <luis@ejemplo.com>", para: ["marta@ejemplo.com", "Marta <marta@ejemplo.com>", "luis@ejemplo.com"], cc: ["marta@ejemplo.com", "pepe@ejemplo.com", "pepe@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com", "marta@ejemplo.com"], cc: ["pepe@ejemplo.com"] }
    },
    {
        nombre: "un Reply-To vacío o ilegible no manda a ninguna parte: se responde a quien lo escribió",
        de: "Luis <luis@ejemplo.com>", responderA: "", para: ["ana@ejemplo.com"],
        responder: { para: ["luis@ejemplo.com"], cc: [] },
        todos: { para: ["luis@ejemplo.com"], cc: [] }
    }
];

for (const caso of CASOS) {
    test(`preparar: ${caso.nombre}`, { timeout: 30_000 }, async () => {
        const s = montarCopia();
        try {
            const id = s.sembrar({ de: caso.de, para: caso.para ?? [], cc: caso.cc ?? [], responderA: caso.responderA });
            const uno = await s.motor.llamar("preparar", { id, modo: "responder" });
            assert.deepEqual(correos(uno.para), caso.responder.para, `responder: Para ${JSON.stringify(uno.para)}`);
            assert.deepEqual(correos(uno.cc), caso.responder.cc, `responder: Cc ${JSON.stringify(uno.cc)}`);
            const todos = await s.motor.llamar("preparar", { id, modo: "responder", a_todos: true });
            assert.deepEqual(correos(todos.para), caso.todos.para, `a todos: Para ${JSON.stringify(todos.para)}`);
            assert.deepEqual(correos(todos.cc), caso.todos.cc, `a todos: Cc ${JSON.stringify(todos.cc)}`);
            // Sin el `modo` es responder (lo que hacía la acción de antes).
            assert.deepEqual(correos((await s.motor.llamar("preparar", { id })).para), caso.responder.para);
            // Nadie propio en ninguna lista, ni una dirección dos veces (sin mirar mayúsculas), y el que escribe va en Para.
            const propias = new Set([ANA.correo, "ana.alias@ejemplo.com", BEA.correo]);
            const vistas = [...correos(todos.para), ...correos(todos.cc)].map(x => x.toLowerCase());
            assert.equal(new Set(vistas).size, vistas.length, `hay repetidos: ${vistas}`);
            if (!caso.de.toLowerCase().includes("ana")) for (const x of vistas) assert.ok(!propias.has(x), `una dirección propia en las listas: ${x}`);
            for (const [correo, nombre] of Object.entries(caso.nombres ?? {})) {
                const entrada = [...todos.para, ...todos.cc].find(x => x.address.toLowerCase() === correo);
                assert.equal(entrada?.name, nombre, `el nombre de ${correo}`);
            }
        } finally {
            s.cerrar();
        }
    });
}

test("preparar: para, cc y cco salen siempre como { name, address }, en responder, en a todos y en reenviar, también vacíos", { timeout: 30_000 }, async () => {
    const s = montarCopia();
    try {
        // Una copia con las direcciones de las tres formas que se guardan: la lista de objetos, la lista de cadenas y la cabecera cruda.
        const conObjetos = s.sembrar({ de: "Luis <luis@ejemplo.com>" });
        s.almacen.actualizarMensaje(s.almacen.mensajePorC(conObjetos).id, {
            para: JSON.stringify([{ name: "", address: "marta@ejemplo.com" }, { nombre: "Pepe", correo: "pepe@ejemplo.com" }]),
            cc: JSON.stringify(["Julia <julia@ejemplo.com>", "ana@ejemplo.com"])
        });
        const crudo = s.sembrar({ de: "luis@ejemplo.com", para: ["Marta <marta@ejemplo.com>", "pepe@ejemplo.com"], cc: ["julia@ejemplo.com"] });
        const solo = s.sembrar({ de: "Ana <ana@ejemplo.com>", para: ["ana@ejemplo.com"] });
        const formaOk = lista => {
            assert.ok(Array.isArray(lista), `no es una lista: ${JSON.stringify(lista)}`);
            for (const x of lista) {
                assert.equal(typeof x, "object", `una entrada que no es objeto: ${JSON.stringify(x)}`);
                assert.deepEqual(Object.keys(x).sort(), ["address", "name"], `claves de una entrada: ${JSON.stringify(x)}`);
                assert.equal(typeof x.name, "string");
                assert.match(x.address, /^[^\s@<>]+@[^\s@<>]+$/, `la dirección: ${JSON.stringify(x)}`);
            }
        };
        for (const id of [conObjetos, crudo, solo]) {
            for (const peticion of [{ modo: "responder" }, { modo: "responder", a_todos: true }, { modo: "reenviar" }, { modo: "reenviar", a_todos: true }]) {
                const p = await s.motor.llamar("preparar", { id, ...peticion });
                for (const campo of ["para", "cc", "cco"]) formaOk(p[campo]);
            }
        }
        const todos = await s.motor.llamar("preparar", { id: conObjetos, modo: "responder", a_todos: true });
        assert.deepEqual(correos(todos.para), ["luis@ejemplo.com", "marta@ejemplo.com", "pepe@ejemplo.com"]);
        assert.deepEqual(correos(todos.cc), ["julia@ejemplo.com"]);
        const rv = await s.motor.llamar("preparar", { id: crudo, modo: "reenviar" });
        assert.deepEqual([rv.para, rv.cc, rv.cco], [[], [], []], "reenviar no rellena a quién: lo pone el dueño");
    } finally {
        s.cerrar();
    }
});

test("preparar: la migración añade la columna del Reply-To a una base de la versión 9, y las copias de antes quedan «sin saber»", { timeout: 30_000 }, () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-responder-migra-"));
    const ruta = join(carpeta, "correo.db");
    let almacen = null;
    try {
        almacen = abrirAlmacen({ ruta, log: () => {} });
        assert.ok(VERSION_ESQUEMA >= 10, "el esquema es el 10 o más: el 9 más la columna `responder_a`");
        // Una base de la 9: sin la columna.
        almacen.db.exec("ALTER TABLE mensajes DROP COLUMN responder_a");
        almacen.db.exec("PRAGMA user_version = 9");
        almacen.cerrar();
        almacen = abrirAlmacen({ ruta, log: () => {} });
        const columnas = almacen.db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name);
        assert.ok(columnas.includes("responder_a"), "falta la columna del Reply-To");
        assert.equal(almacen.db.prepare("PRAGMA user_version").get().user_version, VERSION_ESQUEMA);
    } finally {
        almacen?.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 3, 4 y 5. Con proveedor: enviar, responder y reenviar de verdad contra un IMAP y un SMTP de juguete                  */
/* ------------------------------------------------------------------------------------------------------------------ */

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

const direccionesDe = lista => (lista ?? []).map(x => x.correo ?? x.address).sort();

test("el Reply-To llega al sincronizar y responder va a él; con la copia de antes (sin saberlo) se recupera del proveedor", { timeout: 60_000 }, async () => {
    const s = await montarConProveedor([
        fuenteDe({ id: "rt-1", asunto: "Con Reply-To", responderA: "Soporte <soporte@ejemplo.com>", cc: "pepe@ejemplo.com" }),
        fuenteDe({ id: "rt-2", asunto: "Sin Reply-To" })
    ]);
    try {
        const con = s.idDe("Con Reply-To");
        const p = await s.motor.llamar("preparar", { id: con, modo: "responder" });
        assert.deepEqual(correos(p.para), ["soporte@ejemplo.com"], JSON.stringify(p.para));
        assert.equal(p.para[0].name, "Soporte");
        const todos = await s.motor.llamar("preparar", { id: con, modo: "responder", a_todos: true });
        assert.deepEqual(correos(todos.para), ["soporte@ejemplo.com"]);
        assert.deepEqual(correos(todos.cc), ["pepe@ejemplo.com"]);
        assert.deepEqual(correos((await s.motor.llamar("preparar", { id: s.idDe("Sin Reply-To") })).para), ["luis@ejemplo.com"]);

        // Una copia de antes de que se guardara el Reply-To: la columna está a NULL y el cuerpo ya estaba bajado.
        const fila = s.almacen.mensajePorC(con);
        s.almacen.db.prepare("UPDATE mensajes SET responder_a = NULL, cuerpo_ok = 1, cuerpo_texto = 'Hola' WHERE id = ?").run(fila.id);
        const otra = await s.motor.llamar("preparar", { id: con, modo: "responder" });
        assert.deepEqual(correos(otra.para), ["soporte@ejemplo.com"], "con la copia sin el Reply-To, responde a quien lo escribió");
        // …y se queda guardado: a la segunda ya no hace falta preguntar al proveedor.
        assert.notEqual(s.almacen.db.prepare("SELECT responder_a FROM mensajes WHERE id = ?").get(fila.id).responder_a, null);
    } finally {
        await s.cerrar();
    }
});

test("enviar, responder y reenviar aceptan cadenas y { name, address }, mezcladas, y llegan a todos con la misma forma", { timeout: 60_000 }, async () => {
    const s = await montarConProveedor([fuenteDe({ id: "f-1", asunto: "Para formas" })]);
    try {
        const r = await s.motor.llamar("enviar", {
            para: ["luis@ejemplo.com", { name: "Marta Gómez", address: "marta@ejemplo.com" }, "Pepe <pepe@ejemplo.com>"],
            cc: [{ nombre: "Julia", correo: "julia@ejemplo.com" }, "otra@ejemplo.com, ultima@ejemplo.com"],
            cco: { name: "", address: "oculto@ejemplo.com" },
            asunto: "Formas", texto: "Cuerpo."
        });
        assert.ok(r.estado === "enviado" || r.estado === "en_espera", JSON.stringify(r));
        const enviado = s.ultimo();
        assert.deepEqual(enviado.para.map(x => x.toLowerCase()).sort(), [
            "julia@ejemplo.com", "luis@ejemplo.com", "marta@ejemplo.com", "oculto@ejemplo.com", "otra@ejemplo.com", "pepe@ejemplo.com", "ultima@ejemplo.com"
        ]);
        assert.deepEqual(direccionesDe(enviado.analizado.para), ["luis@ejemplo.com", "marta@ejemplo.com", "pepe@ejemplo.com"]);
        assert.equal(enviado.analizado.para.find(x => x.correo === "marta@ejemplo.com").nombre, "Marta Gómez");
        assert.deepEqual(direccionesDe(enviado.analizado.cc), ["julia@ejemplo.com", "otra@ejemplo.com", "ultima@ejemplo.com"]);
        assert.equal(enviado.analizado.cco.length, 0, "el Cco no puede ir en las cabeceras");
        assert.ok(!/oculto@/.test(enviado.fuente.toString("latin1").split("\r\n\r\n")[0]), "el Cco aparece en las cabeceras");

        // Lo que sale de `preparar` se puede devolver tal cual a `responder`.
        const p = await s.motor.llamar("preparar", { id: s.idDe("Para formas"), modo: "responder", a_todos: true });
        const antes = s.smtp.recibidos.length;
        await s.motor.llamar("responder", { id: s.idDe("Para formas"), ...p, texto: "Voy." });
        assert.equal(s.smtp.recibidos.length, antes + 1);
        assert.deepEqual(s.ultimo().para, ["luis@ejemplo.com"]);
    } finally {
        await s.cerrar();
    }
});

test("responder con solo el id y el texto se arma solo: a quien toca, RE:, In-Reply-To y References; a todos con `a_todos`", { timeout: 60_000 }, async () => {
    const s = await montarConProveedor([fuenteDe({ id: "r-1", asunto: "Hola equipo", para: "grupo@ejemplo.com, Ana <ana@ejemplo.com>", cc: "pepe@ejemplo.com" })]);
    try {
        const id = s.idDe("Hola equipo");
        await s.motor.llamar("responder", { id, texto: "Voy." });
        const uno = s.ultimo();
        assert.deepEqual(uno.para, ["luis@ejemplo.com"], "responder solo a quien lo escribió");
        assert.equal(uno.analizado.asunto, "RE: Hola equipo");
        assert.match(uno.analizado.enRespuestaA, /r-1@ejemplo\.com/);
        assert.ok(uno.analizado.referencias.some(x => /r-1@ejemplo\.com/.test(x)), "falta la referencia al original");

        await s.motor.llamar("responder", { id, texto: "Voy, y os aviso a todos.", a_todos: true });
        const todos = s.ultimo();
        assert.deepEqual(todos.para.sort(), ["grupo@ejemplo.com", "luis@ejemplo.com", "pepe@ejemplo.com"]);
        assert.deepEqual(direccionesDe(todos.analizado.cc), ["pepe@ejemplo.com"]);

        // Lo que se dice de más se respeta: un `para` explícito manda sobre el calculado.
        await s.motor.llamar("responder", { id, texto: "Solo a Marta.", para: ["marta@ejemplo.com"] });
        assert.deepEqual(s.ultimo().para, ["marta@ejemplo.com"]);
    } finally {
        await s.cerrar();
    }
});

test("reenviar con el id lleva el correo original dentro, con sus adjuntos; no se cita dos veces ni se arrastra lo que no se pide", { timeout: 60_000 }, async () => {
    const adjunto = { nombre: "informe.pdf", tipo: "application/pdf", contenido: PDF_EJEMPLO };
    const s = await montarConProveedor([fuenteDe({ id: "v-1", asunto: "Lo de Luis", texto: "Esto es lo que dijo Luis.", adjunto })]);
    try {
        const id = s.idDe("Lo de Luis");
        await s.motor.llamar("reenviar", { id, para: ["marta@ejemplo.com"], texto: "Mira lo de Luis." });
        const rv = s.ultimo();
        assert.deepEqual(rv.para, ["marta@ejemplo.com"]);
        assert.equal(rv.analizado.asunto, "RV: Lo de Luis");
        assert.match(rv.analizado.texto, /Mira lo de Luis\./);
        assert.match(rv.analizado.texto, /Esto es lo que dijo Luis\./, "el correo reenviado no va dentro");
        assert.match(rv.analizado.texto, /luis@ejemplo\.com/, "el original no dice de quién es");
        assert.equal(rv.analizado.adjuntos.filter(x => !x.incrustado).length, 1, "el adjunto original no viaja");
        const salido = rv.analizado.adjuntos.find(x => !x.incrustado);
        assert.equal(salido.nombre, "informe.pdf");
        assert.deepEqual(salido.contenido, PDF_EJEMPLO, "los bytes del adjunto no son los originales");

        // Con el original ya citado por quien llama (la web lo compone en su ventana): no se vuelve a meter.
        const p = await s.motor.llamar("preparar", { id, modo: "reenviar" });
        await s.motor.llamar("reenviar", { id, para: ["marta@ejemplo.com"], texto: `Mira.\n\n${p.citado}` });
        const ya = s.ultimo().analizado.texto;
        assert.equal(ya.split("Esto es lo que dijo Luis.").length - 1, 1, `el original va dos veces:\n${ya}`);
        assert.equal(s.ultimo().analizado.adjuntos.filter(x => !x.incrustado).length, 1);

        // Sin adjuntos si se pide, y con la lista que diga quien llama si la trae (aunque sea vacía).
        await s.motor.llamar("reenviar", { id, para: "marta@ejemplo.com", texto: "Sin el PDF.", sin_adjuntos: true });
        assert.equal(s.ultimo().analizado.adjuntos.length, 0);
        await s.motor.llamar("reenviar", { id, para: "marta@ejemplo.com", texto: "Con la lista vacía.", adjuntos: [] });
        assert.equal(s.ultimo().analizado.adjuntos.length, 0);
    } finally {
        await s.cerrar();
    }
});

test("un adjunto por referencia ({ de, indice }) se resuelve en el servidor, en enviar y en un borrador; una referencia mala es un 4xx claro", { timeout: 60_000 }, async () => {
    const adjunto = { nombre: "informe.pdf", tipo: "application/pdf", contenido: PDF_EJEMPLO };
    const s = await montarConProveedor([fuenteDe({ id: "ref-1", asunto: "Con adjunto", adjunto })]);
    try {
        const id = s.idDe("Con adjunto");
        const propio = { nombre: "nota.txt", tipo: "text/plain", base64: Buffer.from("una nota").toString("base64") };
        await s.motor.llamar("enviar", { para: "marta@ejemplo.com", asunto: "RV: Con adjunto", texto: "Va.", adjuntos: [{ de: id, indice: 0 }, propio] });
        const mandado = s.ultimo().analizado.adjuntos.filter(x => !x.incrustado);
        assert.deepEqual(mandado.map(x => x.nombre), ["informe.pdf", "nota.txt"]);
        assert.deepEqual(mandado[0].contenido, PDF_EJEMPLO);

        // El nombre y el tipo de la referencia se pueden cambiar; los bytes no vienen de quien llama.
        await s.motor.llamar("enviar", { para: "marta@ejemplo.com", asunto: "Otro nombre", texto: "Va.", adjuntos: [{ de: id, indice: 0, nombre: "otro.pdf" }] });
        assert.equal(s.ultimo().analizado.adjuntos.find(x => !x.incrustado).nombre, "otro.pdf");

        // Un borrador con la referencia guarda el adjunto de verdad (los bytes), y se lee con él.
        const b = await s.motor.llamar("guardar_borrador", { para: "marta@ejemplo.com", asunto: "Borrador", texto: "Aún no.", adjuntos: [{ de: id, indice: 0 }] });
        const leido = await s.motor.llamar("leer_borrador", { id: b.id });
        assert.equal(leido.adjuntos?.length ?? 0, 1, JSON.stringify(leido).slice(0, 400));

        for (const mala of [{ de: id, indice: 7 }, { de: "c_inexistente0", indice: 0 }, { de: id }]) {
            await assert.rejects(
                () => s.motor.llamar("enviar", { para: "marta@ejemplo.com", asunto: "Mal", adjuntos: [mala] }),
                e => e?.codigo !== undefined || /adjunto|existe|esta|falta/i.test(String(e?.message)),
                `una referencia mala (${JSON.stringify(mala)}) no puede salir como si nada`
            );
        }
        assert.equal(s.smtp.recibidos.length, 2, "una referencia mala mandó el correo");
    } finally {
        await s.cerrar();
    }
});

test("preparar: `deSugerido` es **tu** dirección para contestar (la que recibió el correo o desde la que lo mandaste), no la del remitente", { timeout: 30_000 }, async () => {
    const s = montarCopia();
    try {
        const a = s.sembrar({ de: "Luis <luis@ejemplo.com>", para: ["Ana <ana.alias@ejemplo.com>"] });
        const b = s.sembrar({ de: "Luis <luis@ejemplo.com>", para: ["grupo@ejemplo.com"], cc: ["ana@ejemplo.com"] });
        const c = s.sembrar({ de: "Luis <luis@ejemplo.com>", para: ["grupo@ejemplo.com"] }); // por copia oculta o por una lista
        const d = s.sembrar({ de: "Ana <ana.alias@ejemplo.com>", para: ["luis@ejemplo.com"] });
        const pedir = async id => s.motor.llamar("preparar", { id, modo: "responder" });
        assert.equal((await pedir(a)).deSugerido, "ana.alias@ejemplo.com");
        assert.equal((await pedir(b)).deSugerido, "ana@ejemplo.com");
        assert.equal((await pedir(c)).deSugerido, "ana@ejemplo.com", "sin dirección propia a la vista: la de la cuenta");
        assert.equal((await pedir(d)).deSugerido, "ana.alias@ejemplo.com", "si lo mandé yo, desde la misma dirección");
        assert.equal((await pedir(a)).cuenta, "ana@ejemplo.com");
    } finally {
        s.cerrar();
    }
});

test("enviar: una dirección que no lo es es un error claro (400) y no sale el correo sin esa persona; sin nadie, «falta a quién»", { timeout: 60_000 }, async () => {
    const s = await montarConProveedor([fuenteDe({ id: "mala-1", asunto: "Para direcciones malas" })]);
    try {
        for (const para of ["marta@ejemplo.com, pepe", ["marta@ejemplo.com", "no es nada"], [{ name: "Pepe" }], "pepe"]) {
            await assert.rejects(() => s.motor.llamar("enviar", { para, asunto: "Mal", texto: "x" }), e => e?.codigo === 2 || e?.codigo === "peticion_mal" || /direcci/i.test(String(e?.message)), JSON.stringify(para));
        }
        await assert.rejects(() => s.motor.llamar("enviar", { para: [], asunto: "Nadie", texto: "x" }), /falta a quién/);
        assert.equal(s.smtp.recibidos.length, 0, "salió un correo a medias");
    } finally {
        await s.cerrar();
    }
});

test("por la API: una dirección mala es 400 `peticion_mal`, una referencia a un correo que no hay es un 4xx claro, y `preparar` contesta las listas con su forma", { timeout: 60_000 }, async () => {
    const s = await montarConProveedor([fuenteDe({ id: "http-1", asunto: "Por HTTP", responderA: "Soporte <soporte@ejemplo.com>" })]);
    const api = await levantarApiDeJuguete({ llamar: (accion, argumentos, contexto) => s.motor.llamar(accion, argumentos, contexto) });
    try {
        const pedir = (ruta, cuerpo) => api.pedir("POST", `/api/v1/correo/acciones/${ruta}`, { permisos: ["gestionar"], cuerpo });
        const mala = await pedir("enviar", { para: "marta@ejemplo.com, pepe", asunto: "Mal", texto: "x" });
        assert.equal(mala.estado, 400, mala.texto);
        assert.equal(mala.json?.error?.codigo, "peticion_mal", mala.texto);
        assert.match(mala.json.error.mensaje, /pepe/);
        const sinReferencia = await pedir("enviar", { para: "marta@ejemplo.com", asunto: "Ref", adjuntos: [{ de: "c_inexistente0", indice: 0 }] });
        assert.ok(sinReferencia.estado >= 400 && sinReferencia.estado < 500, sinReferencia.texto);
        assert.match(sinReferencia.json.error.mensaje, /c_inexistente0/);
        assert.equal(s.smtp.recibidos.length, 0);

        const p = await pedir("preparar", { id: s.idDe("Por HTTP"), modo: "responder", a_todos: true });
        assert.equal(p.estado, 200, p.texto);
        assert.deepEqual(p.json.para, [{ name: "Soporte", address: "soporte@ejemplo.com" }]);
        assert.deepEqual([p.json.cc, p.json.cco], [[], []]);
        const respuesta = await pedir("responder", { id: s.idDe("Por HTTP"), texto: "Voy." });
        assert.equal(respuesta.estado, 200, respuesta.texto);
        assert.deepEqual(s.ultimo().para, ["soporte@ejemplo.com"]);
    } finally {
        api.cerrar();
        await s.cerrar();
    }
});
