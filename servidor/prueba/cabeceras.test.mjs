// Nombres y asuntos con acentos (encargo «cabeceras»). El correo real en español trae el asunto, el remitente y los nombres de los
// adjuntos en palabras codificadas (RFC 2047: `=?UTF-8?B?TWFtw6E=?=`) o en parámetros extendidos (RFC 2231), y la copia los
// guardaba **sin decodificar**: `buscar`, `correos` y `leer` devolvían `de` y `para` en crudo y el asunto solo se arreglaba al
// bajar el cuerpo. Aquí se pide:
//
//   1. El decodificador aguanta lo que se ve en la calle: B y Q, varios juegos de caracteres, palabras partidas (también en mitad
//      de un carácter), mezcladas con texto, mal formadas y UTF-8 sin codificar; y **nunca lanza**.
//   2. Lo decodificado no puede traer saltos de línea ni controles (ni los trucos de la escritura bidireccional) ni dejar que un
//      nombre se haga pasar por la dirección: la dirección va siempre aparte.
//   3. Se decodifica **al guardar la ficha**, por todos los caminos (IMAP —también el de Microsoft, que es IMAP con XOAUTH2— y
//      Gmail): antes de bajar el cuerpo, en la búsqueda («Mamá» se encuentra, también escribiendo «mama»), en `leer`, `hilo`,
//      `preparar`, las reglas, los eventos y los avisos. Una cabecera mal formada no rompe la sincronización.
//   4. Lo ya guardado se corrige con una migración, sin volver a bajar el correo, y los `c_` no cambian.
//   5. Los nombres de adjuntos con RFC 2231 (continuaciones, juego de caracteres, mezcla con palabras codificadas) salen bien.
//
// Todo contra los juguetes de IMAP y de Gmail, en 127.0.0.1: nada real.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen, VERSION_ESQUEMA, direccionesDeTexto } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { analizar, decodificar, partirDirecciones } from "../mime.mjs";
import { crearSincronizador, partirDe } from "../sincronizador.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarGmailJuguete } from "./gmail-juguete.mjs";

const CRLF = "\r\n";
const b64 = (texto, codificacion = "utf8") => Buffer.from(texto, codificacion).toString("base64");
const palabra = (juego, modo, datos) => `=?${juego}?${modo}?${datos}?=`;
/** Un texto en una palabra codificada UTF-8 en base64. */
const enB = texto => palabra("UTF-8", "B", b64(texto));

/* ------------------------------------------------------------------------------------------------------------------ */
/* 1. El decodificador                                                                                                  */
/* ------------------------------------------------------------------------------------------------------------------ */

const DECODIFICAR = [
    ["B en UTF-8", "=?UTF-8?B?TWFtw6E=?=", "Mamá"],
    ["Q en UTF-8", "=?UTF-8?Q?Mam=C3=A1?=", "Mamá"],
    ["Q en latin1, con el guion bajo de espacio", "=?ISO-8859-1?Q?Reuni=F3n_de_hoy?=", "Reunión de hoy"],
    ["B en latin1", `=?iso-8859-1?B?${b64("Niño", "latin1")}?=`, "Niño"],
    ["windows-1252 con el euro", "=?windows-1252?Q?Cuesta_10=80?=", "Cuesta 10€"],
    ["ISO-8859-15 con el euro", "=?ISO-8859-15?Q?Cuesta_10=A4?=", "Cuesta 10€"],
    ["KOI8-R", `=?KOI8-R?B?${Buffer.from([0xf0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4]).toString("base64")}?=`, "Привет"],
    ["Shift_JIS", `=?Shift_JIS?B?${Buffer.from([0x93, 0xfa, 0x96, 0x7b]).toString("base64")}?=`, "日本"],
    ["GB2312", `=?GB2312?B?${Buffer.from([0xc4, 0xe3, 0xba, 0xc3]).toString("base64")}?=`, "你好"],
    ["juego en mayúsculas, minúsculas y el modo en minúscula", "=?utf-8?q?Mam=C3=A1?=", "Mamá"],
    ["con el idioma del RFC 2231 en el juego (`utf-8*es`)", "=?UTF-8*es?Q?Mam=C3=A1?=", "Mamá"],
    ["mezclada con texto antes y después", "Re: =?UTF-8?Q?Reuni=C3=B3n?= de hoy", "Re: Reunión de hoy"],
    ["dos palabras seguidas: el espacio entre ellas no cuenta", "=?UTF-8?Q?Mam=C3=A1?= =?UTF-8?Q?_y_pap=C3=A1?=", "Mamá y papá"],
    ["dos palabras seguidas con un salto de línea plegado en medio", "=?UTF-8?Q?Mam=C3=A1?=\r\n =?UTF-8?Q?_y_pap=C3=A1?=", "Mamá y papá"],
    ["un carácter partido entre dos palabras Q", "=?UTF-8?Q?Mam=C3?= =?UTF-8?Q?=A1?=", "Mamá"],
    [
        "un carácter partido entre dos palabras B",
        `${palabra("UTF-8", "B", Buffer.from("Mamá").subarray(0, 4).toString("base64"))} ${palabra("UTF-8", "B", Buffer.from("Mamá").subarray(4).toString("base64"))}`,
        "Mamá"
    ],
    ["una B con el espacio de plegado dentro del texto codificado", "=?UTF-8?B?TWFt w6E=?=", "Mamá"],
    ["palabras de juegos distintos, una detrás de otra, cada una con el suyo", "=?ISO-8859-1?Q?Ni=F1o?= =?UTF-8?Q?_y_ni=C3=B1a?=", "Niño y niña"],
    ["texto sin codificar con acentos (UTF-8 a pelo)", "Reunión de mañana", "Reunión de mañana"],
    ["UTF-8 a pelo que llegó leído como latin1", Buffer.from("Reunión").toString("latin1"), "Reunión"],
    ["texto ASCII, tal cual", "Factura de la luz", "Factura de la luz"],
    ["vacío", "", ""],
    ["una palabra codificada a medias se deja tal cual (sin `?=`)", "=?UTF-8?B?TWFtw6E", "=?UTF-8?B?TWFtw6E"],
    ["un juego que no existe: no se pierde el texto", "=?x-inventado?Q?Hola_mundo?=", "Hola mundo"],
    ["una base64 que no lo es no rompe nada", "=?UTF-8?B?@@@@?=", ""],
    ["un modo que no es ni B ni Q se deja tal cual", "=?UTF-8?X?abc?=", "=?UTF-8?X?abc?="],
    ["una Q con un `=` suelto", "=?UTF-8?Q?100=_por_100?=", "100= por 100"],
    ["bytes que no son UTF-8 en una palabra que dice serlo: cp1252, no «�»", "=?UTF-8?Q?Reuni=F3n?=", "Reunión"],
    ["una palabra codificada vacía", "=?UTF-8?Q??=", ""],
    ["un asunto que mezcla ASCII y dos palabras", "Fwd: =?UTF-8?B?w4FuZ2Vs?= - =?UTF-8?B?SGFtYnVyZ3Vlc2E=?=", "Fwd: Ángel - Hamburguesa"]
];

for (const [nombre, entrada, esperado] of DECODIFICAR) {
    test(`decodificar: ${nombre}`, () => {
        assert.equal(decodificar(entrada), esperado);
    });
}

test("decodificar: nada de lo que se le echa lo hace lanzar", () => {
    const basura = [
        "=?", "?=", "=??=", "=?UTF-8?", "=?UTF-8?B?", "=?UTF-8?B?=", "=?UTF-8?B??=", "=?\u0000?B?AAAA?=", "=?UTF-8?Q?=?=", "=?UTF-8?Q?=Z?=",
        "=?UTF-8?B?" + "A".repeat(100_000) + "?=", "=?utf-16?B?/v8AQQ==?=", "=?utf-7?Q?+AOE-?=", "\u0000\u0001", null, undefined, 123
    ];
    for (const x of basura) assert.doesNotThrow(() => decodificar(x), `con ${String(x).slice(0, 30)}`);
    // Y no se va a la eternidad con una cadena que parece patológica.
    const t = Date.now();
    decodificar("=?UTF-8?Q?" + "=?UTF-8?Q?".repeat(20_000));
    assert.ok(Date.now() - t < 2_000, "decodificar tardó demasiado con una cabecera patológica");
});

test("las direcciones: palabras codificadas en el nombre, con comas y comillas dentro, sin partir la lista", () => {
    const lista = direccionesDeTexto(`${enB("Pérez, Mamá")} <mama@ejemplo.com>, =?UTF-8?Q?Jos=C3=A9_Mu=C3=B1oz?= <jose@ejemplo.com>, "=?UTF-8?Q?Se=C3=B1ora_X?=" <x@ejemplo.com>`);
    assert.deepEqual(lista.map(x => [x.name, x.address]), [
        ["Pérez, Mamá", "mama@ejemplo.com"], ["José Muñoz", "jose@ejemplo.com"], ["Señora X", "x@ejemplo.com"]
    ]);
    // Una coma **dentro** de una palabra codificada (los remitentes la mandan sin escapar) no separa direcciones.
    const coma = direccionesDeTexto("=?UTF-8?Q?P=C3=A9rez,_Ana?= <ana@ejemplo.com>, luis@ejemplo.com");
    assert.deepEqual(coma.map(x => x.address), ["ana@ejemplo.com", "luis@ejemplo.com"]);
    assert.equal(coma[0].name, "Pérez, Ana");
    assert.deepEqual(partirDirecciones(`${enB("Mamá")} <mama@ejemplo.com>`).map(x => [x.nombre, x.correo]), [["Mamá", "mama@ejemplo.com"]]);
});

test("partirDe: «de» con palabra codificada, con comillas con comas y con comillas escapadas", () => {
    assert.deepEqual(partirDe(`${enB("Mamá")} <mama@ejemplo.com>`), { nombre: "Mamá", correo: "mama@ejemplo.com" });
    assert.deepEqual(partirDe('"Pérez, Ana" <ana@ejemplo.com>'), { nombre: "Pérez, Ana", correo: "ana@ejemplo.com" });
    assert.deepEqual(partirDe('"Ana \\"la jefa\\" Pérez" <ana@ejemplo.com>'), { nombre: 'Ana "la jefa" Pérez', correo: "ana@ejemplo.com" });
    assert.deepEqual(partirDe("<ana@ejemplo.com>"), { nombre: null, correo: "ana@ejemplo.com" });
    assert.deepEqual(partirDe("ana@ejemplo.com"), { nombre: null, correo: "ana@ejemplo.com" });
    assert.deepEqual(partirDe(""), { nombre: null, correo: null });
    assert.deepEqual(partirDe("Sin dirección"), { nombre: "Sin dirección", correo: null });
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2. Lo decodificado no engaña ni rompe una línea                                                                      */
/* ------------------------------------------------------------------------------------------------------------------ */

test("el asunto decodificado no puede traer saltos de línea ni controles ni los trucos bidireccionales", () => {
    const fuente = [
        "From: A <a@ejemplo.com>", "To: b@ejemplo.com",
        `Subject: ${palabra("UTF-8", "Q", "Hola=0D=0ABcc:_evil@ejemplo.com=0A=00=07fin=E2=80=AEoculto=E2=80=8Bx")}`,
        "Message-ID: <c1@ejemplo.com>", "", "Cuerpo", ""
    ].join(CRLF);
    const { asunto } = analizar(Buffer.from(fuente));
    assert.doesNotMatch(asunto, /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩​‎‏﻿]/, JSON.stringify(asunto));
    assert.match(asunto, /^Hola Bcc: evil@ejemplo\.com\s*fin\s*ocultox$|^Hola/, JSON.stringify(asunto));
    assert.ok(!asunto.includes("\n") && !asunto.includes("\r"));
});

test("el nombre no puede hacerse pasar por la dirección: sin `<` ni `>` ni controles, y la dirección queda aparte", () => {
    const { de } = analizar(Buffer.from([
        `From: ${palabra("UTF-8", "Q", "Banco_<soporte@banco.example>=0A=09")} <falso@ejemplo.com>`, "To: b@ejemplo.com", "", "x", ""
    ].join(CRLF)));
    assert.equal(de.correo, "falso@ejemplo.com");
    assert.doesNotMatch(de.nombre, /[<>\r\n\t]/, JSON.stringify(de.nombre));
    const crudo = direccionesDeTexto(`${palabra("UTF-8", "Q", "Banco_<soporte@banco.example>")} <falso@ejemplo.com>`);
    assert.equal(crudo.length, 1);
    assert.equal(crudo[0].address, "falso@ejemplo.com");
    assert.doesNotMatch(crudo[0].name, /[<>]/, JSON.stringify(crudo[0].name));
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 5. Nombres de adjuntos (RFC 2231)                                                                                    */
/* ------------------------------------------------------------------------------------------------------------------ */

function conAdjunto(parametros) {
    return Buffer.from([
        "From: A <a@ejemplo.com>", "To: b@ejemplo.com", "Subject: Con adjunto", "Message-ID: <adj@ejemplo.com>", "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="lim"', "",
        "--lim", "Content-Type: text/plain; charset=utf-8", "", "Texto", "",
        "--lim", "Content-Type: application/pdf", `Content-Disposition: attachment;${CRLF} ${parametros}`, "Content-Transfer-Encoding: base64", "",
        Buffer.from("%PDF-1.4").toString("base64"), "", "--lim--", ""
    ].join(CRLF));
}

const ADJUNTOS = [
    ["RFC 2231 con juego e idioma", "filename*=UTF-8'es'Informe%20de%20mar%C3%A7o.pdf", "Informe de març.pdf"],
    ["RFC 2231 en latin1", "filename*=ISO-8859-1''Informaci%F3n.pdf", "Información.pdf"],
    ["RFC 2231 con continuaciones", 'filename*0*=UTF-8\'\'Presupuesto%20a%C3%B1o;\r\n filename*1*=%20nuevo.pdf', "Presupuesto año nuevo.pdf"],
    ["RFC 2231 con continuaciones, la primera sin codificar", 'filename*0="Plan ";\r\n filename*1*=ni%C3%B1os.pdf', "Plan niños.pdf"],
    ["filename con palabra codificada", `filename="${enB("Informe_mamá.pdf")}"`, "Informe_mamá.pdf"],
    ["filename con palabra codificada Q", 'filename="=?UTF-8?Q?Factura_=C3=A1=C3=A9=C3=AD.pdf?="', "Factura_áéí.pdf"],
    ["`filename*` gana a `filename`", "filename=\"malo.pdf\";\r\n filename*=UTF-8''bueno%C3%B1.pdf", "buenoñ.pdf"],
    ["el nombre sale en `name` del Content-Type si no hay filename", null, "Del tipo.pdf"],
    ["con saltos de línea y controles dentro, que no pasan", `filename="${palabra("UTF-8", "Q", "a=0D=0Ab=00.pdf")}"`, "a b.pdf"],
    ["UTF-8 a pelo en el filename", 'filename="Reunión.pdf"', "Reunión.pdf"]
];

for (const [nombre, parametros, esperado] of ADJUNTOS) {
    test(`nombre de adjunto: ${nombre}`, () => {
        const fuente = parametros === null
            ? Buffer.from(conAdjunto('x="y"').toString("latin1").replace("Content-Type: application/pdf", 'Content-Type: application/pdf; name="Del tipo.pdf"'), "latin1")
            : conAdjunto(parametros);
        const [a] = analizar(fuente).adjuntos;
        assert.equal(a?.nombre, esperado);
    });
}

/* ------------------------------------------------------------------------------------------------------------------ */
/* 3. Por todos los caminos: IMAP y Gmail contra los juguetes                                                           */
/* ------------------------------------------------------------------------------------------------------------------ */

const ANA = { id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Ana" };
const GMAIL = { id: "bbbb222233", correo: "ana@gmail.ejemplo.com", tipo: "gmail", nombre: "Gmail" };

/** Un correo con las cabeceras que se le den **tal cual** (cada una, una línea ya escrita). */
function correo({ id, cabeceras, texto = "Hola, Ana.", adjunto = null }) {
    const base = [
        ...cabeceras, "Date: Mon, 02 Nov 2026 10:00:00 +0100", `Message-ID: <${id}@ejemplo.com>`, "MIME-Version: 1.0"
    ];
    if (!adjunto) return Buffer.from([...base, "Content-Type: text/plain; charset=utf-8", "", texto, ""].join(CRLF), "utf8");
    return Buffer.from([
        ...base, 'Content-Type: multipart/mixed; boundary="lim"', "",
        "--lim", "Content-Type: text/plain; charset=utf-8", "", texto, "",
        "--lim", "Content-Type: application/pdf", `Content-Disposition: attachment;${CRLF} ${adjunto}`, "Content-Transfer-Encoding: base64", "",
        Buffer.from("%PDF-1.4").toString("base64"), "", "--lim--", ""
    ].join(CRLF), "utf8");
}

const MAMA = `${enB("Mamá")} <mama@ejemplo.com>`;
const A_VARIOS = `${enB("Pérez, Luis")} <luis@ejemplo.com>, =?UTF-8?Q?Jos=C3=A9_Mu=C3=B1oz?= <jose@ejemplo.com>`;

async function montarImap(mensajes, { sincro = {}, conMotor = false } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-cabeceras-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: ANA.correo, contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: mensajes.map(fuente => ({ fuente, flags: [] })) }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    almacen.guardarCuenta({
        ...ANA, remitentes: [{ name: "", address: ANA.correo }],
        config: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: ANA.correo, clave: { valor: "clave-de-juguete" } }, copia: true }
    });
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const sincronizador = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 4000, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9, ...sincro
    });
    const motor = crearMotor({ almacen, conectores, sincronizador, log: () => {}, retencionMs: 0 });
    sincronizador.ponerMotor(motor);
    return {
        almacen, motor, sincronizador, imap, carpeta,
        cerrar: async () => {
            await sincronizador.parar();
            almacen.cerrar();
            await imap.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/** Sin bajar ningún cuerpo (el tope de tamaño es 1 byte): lo que se ve aquí es solo lo de las cabeceras. */
const SIN_CUERPOS = { cuerpoTope: 1 };

test("IMAP: antes de bajar el cuerpo, la lista y la búsqueda ya traen de, para, cc y asunto decodificados", { timeout: 60_000 }, async () => {
    const s = await montarImap([
        correo({ id: "m1", cabeceras: [`From: ${MAMA}`, `To: ${A_VARIOS}`, `Cc: ${enB("Tío Ñandú")} <tio@ejemplo.com>`, `Subject: ${palabra("UTF-8", "Q", "Cumplea=C3=B1os_de_pap=C3=A1")}`] })
    ], { sincro: SIN_CUERPOS });
    try {
        await s.sincronizador.sincronizar(ANA.id);
        const fila = s.almacen.listar({ n: 10 })[0];
        assert.equal(fila.cuerpo_ok === undefined ? false : fila.cuerpo_ok, false, "la prueba necesita que el cuerpo aún no esté");
        assert.equal(fila.asunto, "Cumpleaños de papá");
        assert.equal(fila.de_nombre, "Mamá");
        assert.equal(fila.de_correo, "mama@ejemplo.com");
        assert.deepEqual(fila.para.map(x => [x.name, x.address]), [["Pérez, Luis", "luis@ejemplo.com"], ["José Muñoz", "jose@ejemplo.com"]]);

        const [r] = await s.motor.llamar("buscar", { consulta: "Mamá" });
        assert.equal(r.de, "Mamá <mama@ejemplo.com>");
        assert.equal(r.para, "Pérez, Luis <luis@ejemplo.com>, José Muñoz <jose@ejemplo.com>");
        assert.equal(r.cc, "Tío Ñandú <tio@ejemplo.com>");
        assert.equal(r.asunto, "Cumpleaños de papá");
        const [c] = await s.motor.llamar("correos", { limite: 5 });
        assert.equal(c.de, "Mamá <mama@ejemplo.com>");
        assert.equal(c.asunto, "Cumpleaños de papá");
    } finally {
        await s.cerrar();
    }
});

test("IMAP: «Mamá» se encuentra (y «mama», sin acento, y por `de:`, `para:` y `asunto:`), con y sin el cuerpo bajado", { timeout: 60_000 }, async () => {
    for (const opciones of [SIN_CUERPOS, {}]) {
        const s = await montarImap([
            correo({ id: "m1", cabeceras: [`From: ${MAMA}`, "To: Ana <ana@ejemplo.com>", `Subject: ${palabra("UTF-8", "Q", "Cumplea=C3=B1os")}`], texto: "Texto sin la palabra." }),
            correo({ id: "m2", cabeceras: ["From: Luis <luis@ejemplo.com>", `To: ${MAMA}`, "Subject: Otra cosa"], texto: "Nada." }),
            correo({ id: "m3", cabeceras: ["From: Pepe <pepe@ejemplo.com>", "To: Ana <ana@ejemplo.com>", "Subject: Ni una ni otra"], texto: "Nada." })
        ], { sincro: opciones });
        try {
            await s.sincronizador.sincronizar(ANA.id);
            const asuntos = async (a) => (await s.motor.llamar("buscar", a)).map(x => x.asunto).sort();
            assert.deepEqual(await asuntos({ consulta: "Mamá" }), ["Cumpleaños", "Otra cosa"], "buscar «Mamá»");
            assert.deepEqual(await asuntos({ consulta: "mama" }), ["Cumpleaños", "Otra cosa"], "buscar «mama»");
            assert.deepEqual(await asuntos({ consulta: "de:Mamá" }), ["Cumpleaños"], "buscar de:Mamá");
            assert.deepEqual(await asuntos({ consulta: "to:Mamá" }), ["Otra cosa"], "buscar to:Mamá");
            assert.deepEqual(await asuntos({ consulta: "subject:Cumpleaños" }), ["Cumpleaños"], "buscar subject:Cumpleaños");
            assert.deepEqual(await asuntos({ consulta: "UTF-8" }), [], "lo codificado ya no se busca como texto");
        } finally {
            await s.cerrar();
        }
    }
});

test("IMAP: leer, el hilo, preparar, las reglas, los eventos y el aviso hablan ya en claro", { timeout: 60_000 }, async () => {
    const s = await montarImap([
        correo({
            id: "m1", cabeceras: [`From: ${MAMA}`, `To: Ana <ana@ejemplo.com>, ${enB("Tío Ñandú")} <tio@ejemplo.com>`, `Reply-To: ${enB("Mamá (casa)")} <mama.casa@ejemplo.com>`, `Subject: ${enB("Cumpleaños")}`],
            adjunto: `filename*=UTF-8''Invitaci%C3%B3n%20ni%C3%B1os.pdf`
        })
    ], { sincro: SIN_CUERPOS });
    try {
        const r = await s.sincronizador.sincronizar(ANA.id);
        assert.equal(r.nuevos.length, 1);
        const [id] = r.nuevos;

        // Eventos y aviso: el titular es quien lo manda y el cuerpo, el asunto, en claro.
        const evento = s.almacen.eventos({ limite: 50 }).find(e => e.tipo === "correo_nuevo");
        assert.deepEqual(evento?.datos?.aviso, { titulo: "Mamá", cuerpo: "Cumpleaños" });

        // `preparar`: a quién va (el Reply-To, con su nombre) y con qué asunto, antes de haber leído el cuerpo.
        const p = await s.motor.llamar("preparar", { id, modo: "responder", a_todos: true });
        assert.deepEqual(p.para.map(x => [x.name, x.address]), [["Mamá (casa)", "mama.casa@ejemplo.com"]]);
        assert.deepEqual(p.cc.map(x => [x.name, x.address]), [["Tío Ñandú", "tio@ejemplo.com"]]);
        assert.equal(p.asunto, "RE: Cumpleaños");

        // `leer` y `hilo`.
        const leido = await s.motor.llamar("leer", { id });
        assert.equal(leido.de, "Mamá <mama@ejemplo.com>");
        assert.equal(leido.para, "Ana <ana@ejemplo.com>, Tío Ñandú <tio@ejemplo.com>");
        assert.equal(leido.asunto, "Cumpleaños");
        assert.equal(leido.adjuntos[0].nombre, "Invitación niños.pdf");
        const hilo = await s.motor.llamar("hilo", { id });
        assert.equal(hilo.mensajes[0].de, "Mamá <mama@ejemplo.com>");
        assert.equal(hilo.mensajes[0].asunto, "Cumpleaños");

        // Una regla por el nombre con acento casa con el correo (antes casaba con la palabra codificada).
        const regla = await s.motor.llamar("crear_regla", { de: "Mamá", destacado: true });
        const aplicada = await s.motor.llamar("aplicar_regla", { id: regla.id ?? regla.regla?.id });
        assert.equal(aplicada.aplicada_a ?? aplicada.aplicados, 1, JSON.stringify(aplicada));
        const porAsunto = await s.motor.llamar("crear_regla", { asunto: "Cumpleaños", destacado: true });
        assert.equal((await s.motor.llamar("aplicar_regla", { id: porAsunto.id ?? porAsunto.regla?.id })).aplicados, 1);
    } finally {
        await s.cerrar();
    }
});

test("IMAP: con el cuerpo bajado también (el asunto de antes de bajarlo y el de después son el mismo)", { timeout: 60_000 }, async () => {
    const s = await montarImap([
        correo({ id: "m1", cabeceras: [`From: ${MAMA}`, "To: Ana <ana@ejemplo.com>", `Subject: ${enB("Cumpleaños")}`], adjunto: `filename="${enB("Invitación.pdf")}"` })
    ]);
    try {
        await s.sincronizador.sincronizar(ANA.id);
        const f = s.almacen.listar({ n: 5 })[0];
        assert.equal(f.asunto, "Cumpleaños");
        assert.equal(f.de_nombre, "Mamá");
        assert.deepEqual(f.adjuntos.map(a => a.nombre), ["Invitación.pdf"]);
        assert.equal(s.almacen.listar({ n: 5 }).length, 1, "un solo correo, sin duplicar por haberlo decodificado");
    } finally {
        await s.cerrar();
    }
});

test("IMAP: 8 bits a pelo, UTF-8 y latin1, también llegan bien", { timeout: 60_000 }, async () => {
    const s = await montarImap([
        correo({ id: "u1", cabeceras: ["From: Mamá <mama@ejemplo.com>", "To: Ana <ana@ejemplo.com>", "Subject: Reunión de mañana"] }),
        Buffer.concat([
            Buffer.from(`From: Papá <papa@ejemplo.com>${CRLF}To: Ana <ana@ejemplo.com>${CRLF}Subject: Niños${CRLF}`  , "latin1"),
            Buffer.from(`Date: Mon, 02 Nov 2026 10:00:00 +0100${CRLF}Message-ID: <l1@ejemplo.com>${CRLF}Content-Type: text/plain; charset=iso-8859-1${CRLF}${CRLF}Hola${CRLF}`)
        ])
    ], { sincro: SIN_CUERPOS });
    try {
        await s.sincronizador.sincronizar(ANA.id);
        const filas = s.almacen.listar({ n: 5 });
        const porMensaje = Object.fromEntries(filas.map(f => [f.message_id, f]));
        assert.equal(porMensaje["<u1@ejemplo.com>"].asunto, "Reunión de mañana");
        assert.equal(porMensaje["<u1@ejemplo.com>"].de_nombre, "Mamá");
        assert.equal(porMensaje["<l1@ejemplo.com>"].asunto, "Niños");
        assert.equal(porMensaje["<l1@ejemplo.com>"].de_nombre, "Papá");
    } finally {
        await s.cerrar();
    }
});

test("IMAP: una cabecera mal formada no rompe la sincronización, y lo bueno de después llega", { timeout: 60_000 }, async () => {
    const s = await montarImap([
        correo({ id: "x1", cabeceras: ["From: =?UTF-8?B?????=<roto", "To: =?", "Subject: =?UTF-8?B?TWFtw6E"] }),
        correo({ id: "x2", cabeceras: ["From: =?x-inventado?Q?Hola?= <ok@ejemplo.com>", "To: ,,;;", "Subject: =?UTF-8?X?abc?= =?UTF-8?B?@@@?="] }),
        correo({ id: "x3", cabeceras: [`From: ${MAMA}`, "To: Ana <ana@ejemplo.com>", `Subject: ${enB("Este sí")}`] })
    ], { sincro: SIN_CUERPOS });
    try {
        const r = await s.sincronizador.sincronizar(ANA.id);
        assert.equal(r.nuevos.length, 3, "los tres llegan");
        assert.equal(s.almacen.listar({ n: 10 }).find(f => f.message_id === "<x3@ejemplo.com>").asunto, "Este sí");
        for (const f of s.almacen.listar({ n: 10 })) {
            assert.equal(typeof f.asunto, "string");
            assert.doesNotMatch(String(f.asunto) + String(f.de_nombre ?? ""), /[\u0000-\u001f]/);
        }
    } finally {
        await s.cerrar();
    }
});

test("IMAP: el nombre que se hace pasar por una dirección o trae saltos de línea llega limpio y la dirección va aparte", { timeout: 60_000 }, async () => {
    const s = await montarImap([
        correo({ id: "f1", cabeceras: [`From: ${palabra("UTF-8", "Q", "Banco_<soporte@banco.example>=0D=0ABcc:_x@ejemplo.com")} <falso@ejemplo.com>`, "To: Ana <ana@ejemplo.com>", `Subject: ${palabra("UTF-8", "Q", "Aviso=0D=0AX-Cabecera:_inyectada")}`] })
    ], { sincro: SIN_CUERPOS });
    try {
        await s.sincronizador.sincronizar(ANA.id);
        const [f] = s.almacen.listar({ n: 5 });
        assert.equal(f.de_correo, "falso@ejemplo.com");
        assert.doesNotMatch(f.de_nombre, /[<>\r\n]/, JSON.stringify(f.de_nombre));
        assert.doesNotMatch(f.asunto, /[\r\n]/, JSON.stringify(f.asunto));
        const [r] = await s.motor.llamar("buscar", { consulta: "Aviso" });
        assert.ok(r.de.endsWith("<falso@ejemplo.com>"), r.de);
        assert.equal((r.de.match(/@/g) ?? []).length >= 1, true);
        assert.doesNotMatch(r.de, /[\r\n]/);
        assert.equal(r.de.match(/<[^>]*>/g).length, 1, `una sola dirección entre ángulos: ${r.de}`);
    } finally {
        await s.cerrar();
    }
});

/** Un Gmail de juguete con un correo con cabeceras codificadas y un sincronizador contra él. */
async function montarGmail(mensajes, { sincro = {} } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-cabeceras-g-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const gmail = await levantarGmailJuguete({
        cuentas: [{
            token: "tok-1", correo: GMAIL.correo,
            mensajes: mensajes.map((fuente, i) => ({ gid: `g${i + 1}`, hilo: `h${i + 1}`, etiquetas: ["INBOX", "UNREAD"], fecha: Date.parse("2026-11-02T09:00:00Z"), fuente }))
        }]
    });
    almacen.guardarCuenta({
        ...GMAIL, remitentes: [{ name: "", address: GMAIL.correo }],
        config: { oauth: { proveedor: "google", cliente: "c", secreto: { valor: "s" }, refresco: { valor: "r" } } }
    });
    const conectores = crearConectores({
        permisos: { tokenDe: async () => "tok-1", olvidar: () => {} },
        opciones: { base: carpeta, gmailUrl: `${gmail.url}/gmail/v1/users/me` }, log: () => {}
    });
    const sincronizador = crearSincronizador({
        almacen, conectores, log: () => {}, ventanaDias: 4000, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9, ...sincro
    });
    const motor = crearMotor({ almacen, conectores, sincronizador, log: () => {}, retencionMs: 0 });
    sincronizador.ponerMotor(motor);
    return {
        almacen, motor, sincronizador, gmail,
        cerrar: async () => {
            await sincronizador.parar();
            almacen.cerrar();
            await gmail.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("Gmail: lo mismo, antes de bajar el cuerpo y buscando «Mamá»", { timeout: 60_000 }, async () => {
    const s = await montarGmail([
        correo({ id: "g1", cabeceras: [`From: ${MAMA}`, `To: ${A_VARIOS}`, `Reply-To: ${enB("Mamá (casa)")} <mama.casa@ejemplo.com>`, `Subject: ${palabra("UTF-8", "Q", "Cumplea=C3=B1os")}`] }),
        correo({ id: "g2", cabeceras: ["From: Luis <luis@ejemplo.com>", `To: ${MAMA}`, "Subject: Otra cosa"] })
    ], { sincro: SIN_CUERPOS });
    try {
        const r = await s.sincronizador.sincronizar(GMAIL.id);
        assert.equal(r.nuevos.length, 2);
        const filas = s.almacen.listar({ n: 10 });
        const uno = filas.find(f => f.asunto === "Cumpleaños");
        assert.ok(uno, JSON.stringify(filas.map(f => f.asunto)));
        assert.equal(uno.de_nombre, "Mamá");
        assert.deepEqual(uno.para.map(x => x.name), ["Pérez, Luis", "José Muñoz"]);
        const evento = s.almacen.eventos({ limite: 50 }).filter(e => e.tipo === "correo_nuevo");
        assert.ok(evento.some(e => /Mamá|Luis/.test(e.datos?.aviso?.titulo ?? "")), JSON.stringify(evento.map(e => e.datos?.aviso)));
        assert.ok(evento.every(e => !/=\?/.test(JSON.stringify(e.datos?.aviso ?? {}))), "el aviso lleva palabras codificadas");
        assert.deepEqual((await s.motor.llamar("buscar", { consulta: "Mamá" })).map(x => x.asunto).sort(), ["Cumpleaños", "Otra cosa"]);
        assert.deepEqual((await s.motor.llamar("buscar", { consulta: "mama" })).map(x => x.asunto).sort(), ["Cumpleaños", "Otra cosa"]);
        const p = await s.motor.llamar("preparar", { id: uno.id_c, modo: "responder" });
        assert.deepEqual(p.para.map(x => [x.name, x.address]), [["Mamá (casa)", "mama.casa@ejemplo.com"]]);
    } finally {
        await s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 4. Lo ya guardado se corrige con una migración                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

test("la migración corrige lo ya guardado sin volver a bajar el correo, reindexa y deja los c_ como estaban", { timeout: 60_000 }, () => {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-cabeceras-mig-"));
    const ruta = join(carpeta, "correo.db");
    let almacen = abrirAlmacen({ ruta, log: () => {} });
    try {
        assert.ok(VERSION_ESQUEMA >= 11, "hace falta una migración nueva para lo ya guardado");
        almacen.guardarCuenta({ ...ANA, remitentes: [{ name: "", address: ANA.correo }], config: { copia: true } });
        almacen.guardarCarpeta(ANA.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
        const siembra = (n, extra = {}) => almacen.guardarMensaje({
            id: `${ANA.id}.INBOX.${n}`, cuenta: ANA.id, message_id: `<mig-${n}@ejemplo.com>`, asunto: `Asunto ${n}`, de_nombre: "X", de_correo: "x@ejemplo.com",
            para: "[]", fecha: Date.now() - n * 1000, cuerpo_texto: "Texto.", cuerpo_ok: 1, carpetas: JSON.stringify(["INBOX"]), en_bandeja: 1, ...extra
        });
        siembra(1);
        siembra(2);
        siembra(3);
        // Se deja la copia **como la dejaba el código de antes**: las cabeceras crudas, tal cual vinieron del proveedor.
        const idsC = Object.fromEntries(almacen.listar({ n: 10 }).map(f => [f.id, f.id_c]));
        const crudo = (n, campos) => {
            const sets = Object.keys(campos).map(k => `${k} = ?`).join(", ");
            almacen.db.prepare(`UPDATE mensajes SET ${sets} WHERE id = ?`).run(...Object.values(campos), `${ANA.id}.INBOX.${n}`);
        };
        crudo(1, {
            asunto: "=?UTF-8?B?Q3VtcGxlYcOxb3M=?=", de_nombre: enB("Mamá"), de_correo: "mama@ejemplo.com",
            para: JSON.stringify([{ name: enB("Pérez, Luis"), address: "luis@ejemplo.com" }, { name: "", address: "x@ejemplo.com" }]),
            cc: JSON.stringify([{ name: "=?UTF-8?Q?Jos=C3=A9?=", address: "jose@ejemplo.com" }]),
            responder_a: JSON.stringify([{ name: enB("Mamá (casa)"), address: "mama.casa@ejemplo.com" }]),
            adjuntos: JSON.stringify([{ indice: 0, nombre: `=?UTF-8?Q?Invitaci=C3=B3n.pdf?=`, tipo: "application/pdf", tamano: 5 }])
        });
        crudo(2, { asunto: "=?UTF-8?B?TWFtw6E", de_nombre: "=?", para: "garbage no json" });          // mal formada
        crudo(3, { asunto: "Reunión ya correcta", de_nombre: "Ñandú" });                                       // ya estaba bien
        almacen.db.exec("DELETE FROM mensajes_fts");
        almacen.db.exec("PRAGMA user_version = 10");
        almacen.cerrar();

        almacen = abrirAlmacen({ ruta, log: () => {} });
        assert.equal(almacen.db.prepare("PRAGMA user_version").get().user_version, VERSION_ESQUEMA);
        const por = Object.fromEntries(almacen.listar({ n: 10 }).map(f => [f.id, f]));
        const uno = almacen.mensaje(`${ANA.id}.INBOX.1`);
        assert.equal(uno.asunto, "Cumpleaños");
        assert.equal(uno.de_nombre, "Mamá");
        assert.deepEqual(uno.para.map(x => x.name), ["Pérez, Luis", ""]);
        assert.deepEqual(uno.cc.map(x => x.name), ["José"]);
        assert.deepEqual(uno.responder_a.map(x => x.name), ["Mamá (casa)"]);
        assert.equal(uno.adjuntos[0].nombre, "Invitación.pdf");
        assert.equal(almacen.mensaje(`${ANA.id}.INBOX.3`).asunto, "Reunión ya correcta");
        assert.equal(almacen.mensaje(`${ANA.id}.INBOX.3`).de_nombre, "Ñandú");
        assert.equal(typeof almacen.mensaje(`${ANA.id}.INBOX.2`).asunto, "string", "lo mal formado no rompe la migración");
        // Los `c_` siguen siendo los de siempre.
        for (const f of Object.values(por)) assert.equal(f.id_c, idsC[f.id], `el c_ de ${f.id} cambió`);
        // Y se encuentra: la búsqueda ya no ve el texto codificado.
        assert.deepEqual(almacen.listar({ n: 10, q: "Mamá" }).map(f => f.id), [`${ANA.id}.INBOX.1`]);
        assert.deepEqual(almacen.listar({ n: 10, q: "mama" }).map(f => f.id), [`${ANA.id}.INBOX.1`]);
        assert.deepEqual(almacen.listar({ n: 10, q: "cumpleaños" }).map(f => f.id), [`${ANA.id}.INBOX.1`]);
        assert.deepEqual(almacen.listar({ n: 10, q: "UTF-8" }).map(f => f.id), []);
        // Se puede abrir otra vez sin más.
        almacen.cerrar();
        almacen = abrirAlmacen({ ruta, log: () => {} });
        assert.equal(almacen.mensaje(`${ANA.id}.INBOX.1`).asunto, "Cumpleaños");
    } finally {
        almacen?.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
