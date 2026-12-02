// Las pruebas de lo que encontró la comprobación del PR #2 (informe `comprobacion-correo.md`): una por hallazgo, escritas
// **antes** del arreglo (así que fallaban sin él y pasan con él).
//
//   2.1  una caída después del `250` del proveedor no vuelve a mandar el correo (el `aceptado` del envío);
//   2.2  un envío que tarda más que el margen del rescate sigue latiendo y no se duplica;
//   2.5  un envío dudoso que el proveedor no sabe mirar deja de insistir y espera a su dueño;
//   la decisión del dueño: `reenviar_envio` manda una vez y `descartar_envio` no manda nada;
//   2.4  una base con `c_` del alfabeto viejo los recalcula al abrirla;
//   (el 2.6 va aparte, en `salud.test.mjs`: monta el servicio entero)
//   2.7  la cuenta llega a `leer`, `marcar`, `mover` y `resolver`: el `c_` que está en dos buzones se resuelve con el suyo;
//   2.8  dos correos distintos con el mismo `c_` se quedan los dos, y el aviso lleva un `c_` (nunca un id de dentro).
//
// Nada real: juguetes en 127.0.0.1 y carpetas temporales.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abrirAlmacen } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { crearSincronizador } from "../sincronizador.mjs";
import { crearServicio, configuracion } from "../servidor.mjs";
import { firmar } from "../puerta.mjs";
import { esIdCorreo, idDeCorreo } from "../ids.mjs";
import { levantarApiDeJuguete } from "./api-juguete.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));
const temporal = prefijo => mkdtempSync(join(tmpdir(), prefijo));

const CUENTA = {
    id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: "ana@ejemplo.com" }],
    config: { copia: true, smtp: { exigirTls: false } }
};

/** Un mensaje de juguete (RFC 822) con lo que haga falta; sin `Message-ID` si no se lo dan. */
const mensaje = ({ de = "Luis <luis@ejemplo.com>", asunto = "Un correo", fecha = "Mon, 02 Nov 2026 10:00:00 +0100", id = null, texto = "Hola." } = {}) =>
    `From: ${de}\r\nTo: Ana <ana@ejemplo.com>\r\nSubject: ${asunto}\r\nDate: ${fecha}\r\n${id ? `Message-ID: ${id}\r\n` : ""}Content-Type: text/plain; charset=utf-8\r\n\r\n${texto}\r\n`;

/**
 * Un almacén con su cuenta de IMAP, un juguete de IMAP y otro de SMTP, el motor y una API de juguete. Los juguetes se pueden
 * configurar (`esperaRcptMs`, `esperaFinalMs`, mensajes en las carpetas) y el motor con sus tiempos (`latidoMs`, `margenAtascoMs`…).
 */
async function montar({ retencionMs = 0, latidoMs = 15_000, margenAtascoMs = 60_000, esperaMiradasMs = 30_000, miradas = 3, miradasSinPoder = 6, mensajes = {}, smtp: smtpOpciones = {} } = {}) {
    const carpeta = temporal("correo-comprobacion-");
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: {
                INBOX: { mensajes: (mensajes.INBOX ?? []).map(fuente => ({ fuente, flags: [] })) },
                Enviados: { mensajes: (mensajes.Enviados ?? []).map(fuente => ({ fuente, flags: [] })) },
                Borradores: { mensajes: [] }, Papelera: { mensajes: [] }
            }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true }, ...smtpOpciones });
    almacen.guardarCuenta({
        ...CUENTA,
        config: {
            ...CUENTA.config,
            imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { valor: "clave-de-juguete" } },
            smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
        }
    });
    for (const [ruta, nombre, uso] of [["INBOX", "Recibidos", "entrada"], ["Enviados", "Enviados", "enviados"], ["Borradores", "Borradores", "borradores"], ["Papelera", "Papelera", "papelera"]]) {
        almacen.guardarCarpeta(CUENTA.id, { ruta, nombre, uso });
    }
    const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
    const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs, latidoMs, margenAtascoMs, esperaMiradasMs, miradas, miradasSinPoder });
    const api = await levantarApiDeJuguete({
        llamar: (accion, argumentos, contexto) => motor.llamar(accion, argumentos, contexto),
        cuentas: null, eventos: null, salud: null,
        idempotencia: almacen.idempotencia,
        guardarIdempotencia: almacen.guardarIdempotencia,
        reservarIdempotencia: almacen.reservarIdempotencia,
        liberarIdempotencia: almacen.liberarIdempotencia
    });
    return {
        carpeta, almacen, motor, imap, smtp, api, conectores,
        cerrar: async () => {
            api.cerrar();
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/** Envejece la fila de un envío (como si el proceso se hubiera muerto hace un rato). */
const envejecer = (almacen, id, ms) =>
    almacen.db.prepare("UPDATE envios SET actualizado = ?, creado = ? WHERE id = ?").run(Date.now() - ms, Date.now() - ms, id);

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.1. Una caída después del 250                                                                                      */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.1: un envío que el proveedor ya aceptó no se vuelve a mandar, aunque la copia en Enviados falte", async () => {
    const s = await montar();
    try {
        const id = "aaaa0001";
        const messageId = "<caida@ejemplo.com>";
        s.almacen.guardarEnvio({
            id, cuenta: CUENTA.id, id_c: idDeCorreo({ messageId }), message_id: messageId, estado: "enviando",
            aceptado: true, retiene_hasta: 0, datos: { de: "ana@ejemplo.com", para: [{ correo: "luis@ejemplo.com" }], asunto: "Caída" }
        });
        s.almacen.guardarMimeEnvio(id, Buffer.from(mensaje({ id: messageId, asunto: "Caída" })));
        envejecer(s.almacen, id, 10 * 60_000);

        const r = await s.motor.procesarEnvios();
        assert.equal(s.smtp.recibidos.length, 0, `el correo salió dos veces: ${JSON.stringify(s.smtp.recibidos.map(m => m.para))}`);
        assert.equal(s.almacen.envio(id).estado, "enviado", `el envío aceptado tenía que quedar enviado (${r.rescatados} rescatados)`);
        // Y la copia que se quedó a medias se completa: estaba aceptado y no había llegado a Enviados.
        const enviados = s.imap.estado.cuentas[0].carpetas.get("Enviados")?.mensajes ?? [];
        assert.equal(enviados.length, 1, "la copia en Enviados del envío aceptado no se completó");
        assert.match(enviados[0].fuente.toString("utf8"), /caida@ejemplo\.com/);
    } finally {
        await s.cerrar();
    }
});

test("2.1: si no consta que el proveedor lo aceptara, el envío queda dudoso y no se manda solo", async () => {
    const s = await montar({ esperaMiradasMs: 0, miradas: 3 });
    try {
        const id = "aaaa0002";
        const messageId = "<noconoce@ejemplo.com>";
        s.almacen.guardarEnvio({
            id, cuenta: CUENTA.id, id_c: idDeCorreo({ messageId }), message_id: messageId, estado: "enviando",
            aceptado: false, retiene_hasta: 0, datos: { de: "ana@ejemplo.com", para: [{ correo: "luis@ejemplo.com" }], asunto: "Sin saber" }
        });
        s.almacen.guardarMimeEnvio(id, Buffer.from(mensaje({ id: messageId, asunto: "Sin saber" })));
        envejecer(s.almacen, id, 10 * 60_000);

        for (let vuelta = 0; vuelta < 6; vuelta += 1) await s.motor.procesarEnvios();
        assert.equal(s.smtp.recibidos.length, 0, "un envío dudoso se mandó solo: es el duplicado que hay que evitar");
        const envio = s.almacen.envio(id);
        assert.equal(envio.estado, "dudoso", `tenía que quedarse dudoso (está ${envio.estado})`);
        assert.equal(envio.datos?.espera_al_dueno, true, `se tenía que quedar esperando a su dueño: ${JSON.stringify(envio.datos)}`);
        // Ya no se vuelve a mirar: el reloj no lo despierta nunca más.
        const miradas = envio.miradas;
        await s.motor.procesarEnvios();
        assert.equal(s.almacen.envio(id).miradas, miradas, "sigue mirando en Enviados un envío que ya espera a su dueño");
        // Y se cuenta en `/salud` (lo que el dueño mira para saber que hay algo que decidir).
        assert.equal(s.motor.saludEnvios().dudosos, 1);
    } finally {
        await s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.2. Un envío lento no lo duplica su propio reloj                                                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.2: un envío que tarda más que el margen del rescate sigue vivo: late y sale una sola vez", async () => {
    // Un margen de risa (120 ms) y un SMTP que tarda 900 ms en decir `250`: sin el latido, el reloj lo daría por muerto a mitad.
    const s = await montar({ latidoMs: 40, margenAtascoMs: 120, smtp: { esperaFinalMs: 900 } });
    try {
        let hecho = null;
        const envio = s.motor.llamar("enviar", { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Lento", texto: "Tarda." })
            .then(r => { hecho = r; return r; });
        // El reloj de los envíos, como en el servicio, pero cada 40 ms: mientras el envío está en marcha. En cada vuelta la fila
        // tiene que seguir en «enviando»: si el reloj la pasara a dudoso estando viva, su dueño podría decidir reenviarla y sí que
        // saldría dos veces (y `/salud` diría que hay algo que decidir cuando no lo hay).
        const vistas = [];
        for (let vuelta = 0; vuelta < 16; vuelta += 1) {
            await esperar(40);
            const antes = s.almacen.enviosDe({});
            if (antes.length && antes[0].estado !== "enviado") vistas.push(antes[0].estado);
            await s.motor.procesarEnvios();
        }
        const r = await envio;
        assert.equal(s.smtp.recibidos.length, 1, `el envío lento salió ${s.smtp.recibidos.length} veces`);
        assert.deepEqual([...new Set(vistas)], ["enviando"], `el reloj dio por dudoso un envío que estaba en marcha: ${JSON.stringify(vistas)}`);
        assert.equal(r.estado, "enviado", JSON.stringify(r));
        assert.equal(s.almacen.envio(r.envio).estado, "enviado");
        assert.ok(hecho);
    } finally {
        await s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.5. Un proveedor que no sabe mirar en Enviados                                                                     */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.5: si el proveedor no deja comprobar, el envío deja de insistir y espera a su dueño", async () => {
    const s = await montar({ esperaMiradasMs: 0, miradasSinPoder: 2 });
    try {
        const id = "aaaa0005";
        const messageId = "<nocombroba@ejemplo.com>";
        s.almacen.guardarEnvio({
            id, cuenta: CUENTA.id, id_c: idDeCorreo({ messageId }), message_id: messageId, estado: "dudoso",
            retiene_hasta: 0, error: "se cortó", datos: { de: "ana@ejemplo.com", para: [{ correo: "luis@ejemplo.com" }] }
        });
        s.almacen.guardarMimeEnvio(id, Buffer.from(mensaje({ id: messageId })));
        // Un IMAP que no sabe buscar: la comprobación no se puede hacer (`null`), no es que el correo no esté.
        const imapMalo = { async abrir() {}, async buscar() { const e = new Error("SEARCH HEADER no soportado"); throw e; }, async anadir() { return 1; }, async cerrar() {} };
        const motor = crearMotor({
            almacen: s.almacen, log: () => {}, retencionMs: 0, esperaMiradasMs: 0, miradasSinPoder: 2,
            conectores: { ...s.conectores, imap: async () => imapMalo }
        });
        for (let vuelta = 0; vuelta < 5; vuelta += 1) await motor.procesarEnvios();
        const envio = s.almacen.envio(id);
        assert.equal(envio.estado, "dudoso");
        assert.equal(envio.datos?.espera_al_dueno, true, `no dejó de insistir: ${JSON.stringify({ miradas: envio.miradas })}`);
        assert.ok(envio.miradas <= 3, `miró ${envio.miradas} veces con un tope de 2`);
        assert.equal(s.smtp.recibidos.length, 0, "no se manda un dudoso porque el proveedor no sepa mirar");
    } finally {
        await s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* La decisión del dueño: reenviar o descartar                                                                         */
/* ------------------------------------------------------------------------------------------------------------------ */

test("el dueño decide sobre un envío dudoso: reenviar lo manda una vez y descartar no manda nada", async () => {
    const s = await montar();
    try {
        const conMensaje = (id, messageId) => {
            s.almacen.guardarEnvio({
                id, cuenta: CUENTA.id, id_c: idDeCorreo({ messageId }), message_id: messageId, estado: "dudoso", retiene_hasta: 0,
                error: "no se sabe", datos: { de: "ana@ejemplo.com", para: [{ correo: "luis@ejemplo.com" }], asunto: id }
            });
            s.almacen.guardarMimeEnvio(id, Buffer.from(mensaje({ id: messageId, asunto: id })));
        };
        conMensaje("aaaa0009", "<sinpermiso@ejemplo.com>");
        const sinPermiso = await s.api.pedir("POST", "/api/v1/correo/envios/aaaa0009/descartar", { permisos: ["leer"] });
        assert.equal(sinPermiso.estado, 403, `descartar con solo «leer» contestó ${sinPermiso.estado}`);

        conMensaje("aaaa0010", "<descartar@ejemplo.com>");
        const descartado = await s.api.pedir("POST", "/api/v1/correo/envios/aaaa0010/descartar", { permisos: ["enviar"] });
        assert.equal(descartado.estado, 200, JSON.stringify(descartado.json));
        assert.equal(descartado.json.estado, "descartado", JSON.stringify(descartado.json));
        assert.equal(s.smtp.recibidos.length, 0, "descartar no puede mandar nada");

        conMensaje("aaaa0011", "<reenviar@ejemplo.com>");
        const reenviado = await s.api.pedir("POST", "/api/v1/correo/envios/aaaa0011/reenviar", { permisos: ["enviar"] });
        assert.equal(reenviado.estado, 200, JSON.stringify(reenviado.json));
        assert.equal(reenviado.json.estado, "enviado", JSON.stringify(reenviado.json));
        assert.equal(s.smtp.recibidos.length, 1, "el dueño dijo reenviar y tiene que salir una vez");

        // Y solo vale sobre un dudoso: un retenido no se «descarta» por esta puerta (tiene su `deshacer_envio`).
        s.almacen.guardarEnvio({
            id: "aaaa0012", cuenta: CUENTA.id, id_c: idDeCorreo({ messageId: "<retenido@ejemplo.com>" }),
            message_id: "<retenido@ejemplo.com>", estado: "retenido", retiene_hasta: Date.now() + 60_000, datos: {}
        });
        await assert.rejects(() => s.motor.llamar("descartar_envio", { id: "aaaa0012" }), /no está dudoso/);
        await assert.rejects(() => s.motor.llamar("reenviar_envio", { id: "no-existe" }), /no hay el envío/);
    } finally {
        await s.cerrar();
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.4. El alfabeto de los `c_`                                                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.4: una base con `c_` del alfabeto viejo los recalcula al abrirla, sin dejar el mismo correo dos veces", async () => {
    const carpeta = temporal("correo-comprobacion-alfabeto-");
    const ruta = join(carpeta, "correo.db");
    const messageId = "<viejo@ejemplo.com>";
    try {
        let almacen = abrirAlmacen({ ruta, log: () => {} });
        almacen.guardarCuenta(CUENTA);
        // La fila que dejó la compilación de antes: un `c_` con `l` y `u`, que no es del alfabeto del contrato (§6).
        almacen.guardarMensaje({
            id: `${CUENTA.id}.abc123.1`, cuenta: CUENTA.id, message_id: messageId, asunto: "Viejo",
            de_correo: "luis@ejemplo.com", fecha: Date.now(), id_c: "c_ilou7k2m9xqa", carpetas: JSON.stringify(["INBOX"])
        });
        almacen.db.exec("PRAGMA user_version = 6");
        almacen.cerrar();

        almacen = abrirAlmacen({ ruta, log: () => {} });
        try {
            const filas = almacen.listar({ n: 10 });
            assert.equal(filas.length, 1, `la migración dejó ${filas.length} filas`);
            assert.equal(filas[0].id_c, idDeCorreo({ messageId }), "el `c_` no se recalculó por su Message-ID");
            assert.ok(esIdCorreo(filas[0].id_c), `el c_ sigue sin ser del contrato: ${filas[0].id_c}`);
        } finally {
            almacen.cerrar();
        }
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 3.6. La migración de los `c_` no se come una fila                                                                   */
/* ------------------------------------------------------------------------------------------------------------------ */

test("3.6: si al recalcular dos filas acaban con el mismo `c_`, se quedan las dos (no se pierde un correo en silencio)", async () => {
    const carpeta = temporal("correo-comprobacion-migracion-");
    const ruta = join(carpeta, "correo.db");
    // Dos correos distintos, sin `Message-ID`, del mismo remitente, a la misma hora y con el mismo asunto: el sustituto del §6 les da
    // el mismo `c_`. Antes la migración borraba una («son la misma copia») y se perdía un correo.
    const comun = { cuenta: CUENTA.id, asunto: "Mismo asunto", de_correo: "luis@ejemplo.com", fecha: 1_800_000_000_000, carpetas: JSON.stringify(["INBOX"]) };
    try {
        let almacen = abrirAlmacen({ ruta, log: () => {} });
        almacen.guardarCuenta(CUENTA);
        almacen.guardarMensaje({ ...comun, id: `${CUENTA.id}.abc123.1`, id_c: "c_ilou7k2m9xqa" });
        almacen.guardarMensaje({ ...comun, id: `${CUENTA.id}.abc123.2`, id_c: "c_znou7k2m9xqa" });
        almacen.db.exec("PRAGMA user_version = 6");
        almacen.cerrar();

        almacen = abrirAlmacen({ ruta, log: () => {} });
        try {
            const filas = almacen.listar({ n: 10 });
            assert.equal(filas.length, 2, `la migración dejó ${filas.length} de 2 filas`);
            assert.equal(filas[0].id_c, filas[1].id_c, "las dos tienen que acabar con el mismo `c_` (es el del §6)");
            assert.ok(esIdCorreo(filas[0].id_c), `el c_ no es del contrato: ${filas[0].id_c}`);
        } finally {
            almacen.cerrar();
        }
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.6. `/salud`                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.7. La cuenta en la API                                                                                            */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.7: el mismo `c_` en dos cuentas: la API resuelve el de su cuenta para leer, marcar, mover y resolver", async () => {
    const carpeta = temporal("correo-comprobacion-cuenta-");
    const igual = mensaje({ id: "<igual@ejemplo.com>", asunto: "Para los dos" });
    const imap = await levantarImapJuguete({
        cuentas: [
            { usuario: "ana@ejemplo.com", contrasena: "clave", carpetas: { INBOX: { mensajes: [{ fuente: igual, flags: [] }] } } },
            { usuario: "ana@ejemplo.org", contrasena: "clave", carpetas: { INBOX: { mensajes: [{ fuente: igual, flags: [] }] } } }
        ]
    });
    try {
        const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
        const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
        for (const [id, correo] of [["aaaa111122", "ana@ejemplo.com"], ["bbbb222233", "ana@ejemplo.org"]]) {
            almacen.guardarCuenta({
                id, correo, tipo: "imap", nombre: correo, remitentes: [{ name: "", address: correo }],
                config: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: correo, clave: { valor: "clave" } } }
            });
            almacen.guardarCarpeta(id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
            almacen.guardarCarpeta(id, { ruta: "Archivo", nombre: "Archivo", uso: "archivo" });
        }
        const sincro = crearSincronizador({ almacen, conectores, log: () => {}, ventanaDias: 180, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9 });
        const motor = crearMotor({ almacen, conectores, sincronizador: sincro, log: () => {}, retencionMs: 0 });
        await sincro.sincronizar("aaaa111122");
        await sincro.sincronizar("bbbb222233");
        const c = almacen.listar({ n: 10 })[0].id_c;
        const api = await levantarApiDeJuguete({
            llamar: (accion, argumentos, contexto) => motor.llamar(accion, argumentos, contexto),
            cuentas: null, eventos: null, salud: null,
            idempotencia: almacen.idempotencia, guardarIdempotencia: almacen.guardarIdempotencia,
            reservarIdempotencia: almacen.reservarIdempotencia, liberarIdempotencia: almacen.liberarIdempotencia
        });
        try {
            // Leer: la cuenta se respeta (`?cuenta=`), y cada copia dice de qué buzón es.
            const una = await api.pedir("GET", `/api/v1/correo/correos/${c}?cuenta=ana@ejemplo.org`, { permisos: ["leer"] });
            assert.equal(una.estado, 200, JSON.stringify(una.json));
            assert.equal(una.json.id, c);
            assert.equal(una.json.cuenta, "ana@ejemplo.org", `«leer» se fue a la otra cuenta: ${JSON.stringify(una.json.cuenta)}`);
            const otra = await api.pedir("GET", `/api/v1/correo/correos/${c}?cuenta=aaaa111122`, { permisos: ["leer"] });
            assert.equal(otra.estado, 200, JSON.stringify(otra.json));
            // La lista trae las dos, cada una con su cuenta, y el `c_` es el mismo.
            const lista = await api.pedir("GET", "/api/v1/correo/correos", { permisos: ["leer"] });
            assert.equal(lista.json.correos.length, 2, JSON.stringify(lista.json));
            assert.deepEqual([...new Set(lista.json.correos.map(x => x.id))], [c]);
            assert.deepEqual(lista.json.correos.map(x => x.cuenta).sort(), ["ana@ejemplo.com", "ana@ejemplo.org"]);

            // Marcar con la cuenta: se marca la copia de esa cuenta y no la otra.
            const marcado = await api.pedir("POST", "/api/v1/correo/acciones/marcar", {
                cuerpo: { ids: [c], cuenta: "bbbb222233", leido: true }, permisos: ["gestionar"]
            });
            assert.equal(marcado.estado, 200, JSON.stringify(marcado.json));
            assert.deepEqual(marcado.json.hechos, [c], `no se marcó la copia pedida: ${JSON.stringify(marcado.json)}`);
            const deAna = imap.estado.cuentas.find(x => x.usuario === "ana@ejemplo.com").carpetas.get("INBOX").mensajes[0];
            const deOrg = imap.estado.cuentas.find(x => x.usuario === "ana@ejemplo.org").carpetas.get("INBOX").mensajes[0];
            assert.ok(!deAna.flags.includes("\\Seen"), "marcó la copia de la otra cuenta");
            assert.ok(deOrg.flags.includes("\\Seen"), "no marcó la copia de la cuenta que se pidió");

            // Mover con un `c_` que no está en la cuenta: se dice, no se contesta 200 con `hechos: []`.
            const movido = await api.pedir("POST", "/api/v1/correo/acciones/mover", {
                cuerpo: { ids: [c], destino: "Archivo", cuenta: "cccc333344" }, permisos: ["gestionar"]
            });
            assert.notEqual(movido.estado, 200, `mover con una cuenta que no es contestó 200: ${JSON.stringify(movido.json)}`);
            // Y con un id que no está: no se hizo ninguno, así que es un 404 con el detalle por correo (ya no un 200 con
            // `hechos: []`, que quien no miraba `errores` daba por hecho).
            const sinEse = await api.pedir("POST", "/api/v1/correo/acciones/mover", {
                cuerpo: { ids: ["c_000000000000"], destino: "Archivo", cuenta: "aaaa111122" }, permisos: ["gestionar"]
            });
            assert.equal(sinEse.estado, 404, JSON.stringify(sinEse.json));
            assert.deepEqual(sinEse.json.error.detalle.hechos, []);
            assert.equal(sinEse.json.error.detalle.errores.length, 1, `un id que no está tiene que decirse: ${JSON.stringify(sinEse.json)}`);

            // Resolver con la cuenta.
            const resuelto = await api.pedir("GET", `/api/v1/correo/resolver/${c}?cuenta=ana@ejemplo.org`, { permisos: ["leer"] });
            assert.equal(resuelto.json.cuenta, "ana@ejemplo.org", JSON.stringify(resuelto.json));
        } finally {
            api.cerrar();
        }
        almacen.cerrar();
    } finally {
        await imap.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* 2.8. Dos correos distintos con el mismo `c_`                                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

test("2.8: dos correos distintos con el mismo `c_` se quedan los dos, y el aviso lleva un `c_`", async () => {
    const carpeta = temporal("correo-comprobacion-colision-");
    // Mismo remitente, mismo asunto y mismo segundo, y **sin** `Message-ID`: el sustituto del §6 les da el mismo `c_`.
    const dos = [mensaje({ asunto: "Igual", texto: "Primero." }), mensaje({ asunto: "Igual", texto: "Segundo." })];
    const sinId = { ...CUENTA, correo: "ana@ejemplo.com" };
    const imap = await levantarImapJuguete({
        cuentas: [{ usuario: "ana@ejemplo.com", contrasena: "clave", carpetas: { INBOX: { mensajes: dos.map(fuente => ({ fuente, flags: [] })) } } }]
    });
    try {
        const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
        almacen.guardarCuenta({ ...sinId, config: { imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { valor: "clave" } } } });
        almacen.guardarCarpeta(CUENTA.id, { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
        const conectores = crearConectores({ permisos: { tokenDe: async () => "x", olvidar: () => {} }, opciones: { base: carpeta }, log: () => {} });
        const sincro = crearSincronizador({ almacen, conectores, log: () => {}, ventanaDias: 180, maxInicial: 100, conIdle: false, cadaMs: 1e9, cadaGmailMs: 1e9 });
        const motor = crearMotor({ almacen, conectores, sincronizador: sincro, log: () => {} });
        await sincro.sincronizar(CUENTA.id);

        const filas = almacen.listar({ n: 10 });
        assert.equal(filas.length, 2, `se perdió un correo: la copia tiene ${filas.length} fila(s) ${JSON.stringify(filas.map(f => f.id))}`);
        assert.equal(filas[0].id_c, filas[1].id_c, "el sustituto del §6 les tiene que dar el mismo c_");
        assert.notEqual(filas[0].id, filas[1].id, "cada copia tiene que tener su id de dentro");

        // El aviso: un `c_` del contrato, nunca un id de dentro (y uno solo, que para el contrato es el mismo correo).
        const eventos = almacen.eventos({ limite: 20 }).filter(e => e.tipo === "correo_nuevo");
        assert.equal(eventos.length, 1, JSON.stringify(eventos.map(e => e.datos)));
        assert.deepEqual(eventos[0].datos.ids, [filas[0].id_c], `el aviso lleva ${JSON.stringify(eventos[0].datos.ids)}`);
        assert.ok(eventos[0].datos.ids.every(esIdCorreo), "el aviso lleva un id que no es del contrato");

        // Y la lista los da los dos, cada uno con su copia, para poder abrirlos por separado.
        const lista = await motor.llamar("correos", { limite: 10 });
        assert.equal(lista.correos.length, 2, JSON.stringify(lista.correos));
        assert.ok(lista.correos.every(x => x.copia), "sin `copia` no hay forma de decir cuál es cuál");
        const leidos = [];
        for (const entrada of lista.correos) leidos.push(await motor.llamar("leer", { id: entrada.id, copia: entrada.copia }));
        assert.deepEqual(leidos.map(l => l.texto.trim()).sort(), ["Primero.", "Segundo."], JSON.stringify(leidos.map(l => l.texto)));
        // Sin `copia`, el `c_` resuelve a la primera (lo de siempre) y no revienta.
        assert.ok(almacen.mensaje(filas[0].id_c));
        almacen.cerrar();
    } finally {
        await imap.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});
