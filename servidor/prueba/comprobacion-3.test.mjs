// Las pruebas de lo que encontró la comprobación 3 del PR #2 (informe `comprobacion-3-correo.md`): una por hallazgo, escritas
// **antes** del arreglo (así que fallaban sin él y pasan con él).
//
//   3.1  la misma `Idempotency-Key` por las dos formas de la ruta de la misma acción (`/enviar` y `/acciones/enviar`) mandaba el
//        correo dos veces: la clave lleva la **acción**, no la ruta con la que se pide;
//   3.2  una caída entre `guardarEnvio` y el atado de la clave dejaba la reserva sin `envio` y el reintento creaba otro correo: la
//        clave y su envío se escriben en la **misma transacción**, y un envío ya hecho se reconoce por su clave aunque la reserva
//        se quedara a medias;
//   3.3  una pasada que estaba mirando un dudoso escribía con la copia que traía y dejaba «dudoso» un correo que el dueño ya había
//        reenviado y entregado: ahora solo se escribe si la fila sigue siendo la que se leyó;
//   3.4  `preparar` devolvía `[null]` en «Para» cuando el correo no tenía remitente;
//   3.5  los menores: dos procesos sobre la misma base se estorban (`BEGIN IMMEDIATE` y `503 ocupada` en vez de `400 error`), un
//        proceso que abre la base mientras otro escribe se caía, y el rescate de «enviando» escribía con la copia leída.
//
// Nada real: juguetes en 127.0.0.1 y carpetas temporales.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { abrirAlmacen, VERSION_ESQUEMA } from "../almacen.mjs";
import { crearConectores } from "../conectores.mjs";
import { crearMotor } from "../motor.mjs";
import { levantarApiDeJuguete } from "./api-juguete.mjs";
import { levantarImapJuguete } from "./imap-juguete.mjs";
import { levantarSmtpJuguete } from "./smtp-juguete.mjs";

const aqui = dirname(fileURLToPath(import.meta.url));
const esperar = ms => new Promise(r => setTimeout(r, ms));

const CUENTA = {
    id: "aaaa111122", correo: "ana@ejemplo.com", tipo: "imap", nombre: "Juguete",
    remitentes: [{ name: "", address: "ana@ejemplo.com" }],
    config: { copia: true, smtp: { exigirTls: false } }
};

const CUERPO = { cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Con la misma clave", texto: "Una sola vez." };

/**
 * Un almacén con su cuenta, sus carpetas y un juguete de IMAP y otro de SMTP. `retencionMs` es la retención de los envíos del
 * motor de por defecto; `motorCon` da otro motor (otra retención, otros conectores) sobre **el mismo** almacén.
 */
async function montar({ retencionMs = 0 } = {}) {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-comp3-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    const imap = await levantarImapJuguete({
        cuentas: [{
            usuario: "ana@ejemplo.com", contrasena: "clave-de-juguete",
            carpetas: { INBOX: { mensajes: [] }, Enviados: { mensajes: [] }, Borradores: { mensajes: [] }, Papelera: { mensajes: [] } }
        }]
    });
    const smtp = await levantarSmtpJuguete({ usuarios: { "ana@ejemplo.com:clave-de-juguete": true } });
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
    const motor = crearMotor({ almacen, conectores, log: () => {}, retencionMs });
    return {
        carpeta, almacen, motor, conectores, imap, smtp,
        motorCon: (otros = {}, opciones = {}) => crearMotor({ almacen, conectores: { ...conectores, ...otros }, log: () => {}, retencionMs: 0, ...opciones }),
        /** La API de este proceso, con la idempotencia del almacén y el motor que se le diga. */
        apiDe: (elMotor, { reservarIdempotencia = null } = {}) => levantarApiDeJuguete({
            llamar: (accion, argumentos, contexto) => elMotor.llamar(accion, argumentos, contexto),
            respuestaDeEnvio: elMotor.respuestaDeEnvio,
            idempotencia: almacen.idempotencia,
            guardarIdempotencia: almacen.guardarIdempotencia,
            reservarIdempotencia: reservarIdempotencia ?? almacen.reservarIdempotencia,
            liberarIdempotencia: almacen.liberarIdempotencia
        }),
        cerrar: async () => {
            almacen.cerrar();
            await imap.cerrar();
            await smtp.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

test("3.1: la misma Idempotency-Key por las dos formas de la ruta que documenta la API: un envío y una entrega", { timeout: 60_000 }, async () => {
    // `docs/API.md` dice que una acción se llama igual por `POST /<accion>` y por `POST /acciones/<accion>`. Si la clave lleva la
    // ruta tal cual, las dos formas son dos claves distintas y el mismo correo sale dos veces con la misma `Idempotency-Key`.
    const s = await montar();
    const api = await s.apiDe(s.motor);
    try {
        const una = await api.pedir("POST", "/api/v1/correo/enviar", { cuerpo: CUERPO, permisos: ["enviar"], idempotencia: "misma-clave-dos-formas" });
        assert.equal(una.estado, 200, una.texto);
        const otra = await api.pedir("POST", "/api/v1/correo/acciones/enviar", { cuerpo: CUERPO, permisos: ["enviar"], idempotencia: "misma-clave-dos-formas" });
        assert.equal(otra.estado, 200, otra.texto);
        assert.equal(
            s.smtp.recibidos.length, 1,
            `con la misma clave salió ${s.smtp.recibidos.length} veces (${una.texto} / ${otra.texto})`
        );
        assert.equal(una.json.envio, otra.json.envio, `dos envíos con la misma clave: ${una.texto} / ${otra.texto}`);
        assert.equal(otra.json.idempotente, true, `la segunda forma no se contestó como repetida: ${otra.texto}`);
        assert.equal(s.almacen.enviosDe({}).length, 1, "quedaron dos envíos con la misma clave");
    } finally {
        await api.cerrar();
        await s.cerrar();
    }
});

test("3.1: la misma clave por las dos formas de `deshacer_envio`: se deshace una vez y las dos contestan lo mismo", { timeout: 60_000 }, async () => {
    // La otra acción con dos formas de la ruta (`POST /acciones/deshacer_envio` con el id en el cuerpo y `POST /envios/<id>/deshacer`):
    // la clave lleva la acción **y su objeto**, así que las dos son la misma clave. Si fueran dos, la segunda contestaría
    // `409 no_se_puede_deshacer` (el primer deshacer ya lo hizo) en vez de la misma respuesta.
    const s = await montar();
    const api = await s.apiDe(s.motor);
    try {
        const r = await s.motorCon({}, { retencionMs: 60_000 }).llamar("enviar", { ...CUERPO, retener_segundos: 60 });
        assert.equal(r.estado, "retenido", JSON.stringify(r));
        const una = await api.pedir("POST", "/api/v1/correo/acciones/deshacer_envio", {
            cuerpo: { id: r.envio }, permisos: ["gestionar"], idempotencia: "la-misma-del-deshacer"
        });
        assert.equal(una.estado, 200, una.texto);
        assert.equal(una.json.estado, "deshecho", una.texto);
        const otra = await api.pedir("POST", `/api/v1/correo/envios/${r.envio}/deshacer`, {
            cuerpo: null, permisos: ["gestionar"], idempotencia: "la-misma-del-deshacer"
        });
        assert.equal(otra.estado, 200, `la segunda forma contestó ${otra.estado}: ${otra.texto}`);
        assert.deepEqual(otra.json, una.json, "las dos formas tienen que contestar lo mismo");
        assert.equal(s.almacen.envio(r.envio).estado, "deshecho");
        assert.equal(s.smtp.recibidos.length, 0);
    } finally {
        await api.cerrar();
        await s.cerrar();
    }
});

test("3.2: la reserva de la clave que se quedó sin atar a su envío: el reintento no crea otro correo", { timeout: 60_000 }, async () => {
    // El estado que dejaba una caída (o un `SQLITE_BUSY` que se tragaba el `catch`) entre `guardarEnvio` y el atado de la clave: la
    // reserva `en_curso` **sin `envio`** y el envío ya en la cola. El reintento pasados los cinco minutos creaba otro correo.
    const s = await montar();
    const clave = { clave: "clave-sin-atar-1", sujeto: "agente:pruebas", ruta: "enviar" };
    const retenido = s.motorCon({}, { retencionMs: 60_000 });
    try {
        assert.equal(s.almacen.reservarIdempotencia({ ...clave }).estado, "nueva");
        const r = await retenido.llamar("enviar", { ...CUERPO, retener_segundos: 60 }, { claveIdem: clave });
        assert.equal(r.estado, "retenido", JSON.stringify(r));
        // La caída justo antes de atar la clave: se desata a mano (es el estado que dejaba, no un cambio de código) y la reserva es
        // vieja, así que está abandonada. El envío se queda listo para que lo mande el reloj.
        s.almacen.db.prepare("UPDATE idempotencia SET envio = NULL, creada = ? WHERE clave = ?")
            .run(Date.now() - 6 * 60_000, clave.clave);
        s.almacen.db.prepare("UPDATE envios SET retiene_hasta = 0 WHERE id = ?").run(r.envio);

        const api = await s.apiDe(s.motor);
        try {
            const reintento = await api.pedir("POST", "/api/v1/correo/enviar", { cuerpo: CUERPO, permisos: ["enviar"], idempotencia: clave.clave });
            assert.equal(reintento.estado, 200, `el reintento contestó ${reintento.estado}: ${reintento.texto}`);
            assert.equal(reintento.json.envio, r.envio, `el reintento devolvió otro envío: ${reintento.texto}`);
        } finally {
            await api.cerrar();
        }
        await s.motor.procesarEnvios({ limite: 20 });
        await retenido.procesarEnvios({ limite: 20 });
        const envios = s.almacen.enviosDe({});
        assert.equal(envios.length, 1, `el reintento creó ${envios.length} envíos (${JSON.stringify(envios.map(e => ({ id: e.id, estado: e.estado })))})`);
        assert.equal(s.smtp.recibidos.length, 1, `el mismo correo salió ${s.smtp.recibidos.length} veces`);
    } finally {
        await s.cerrar();
    }
});

test("3.2: sin su reserva no se crea el envío: la clave y el envío se escriben en la misma transacción", { timeout: 60_000 }, async () => {
    // La rendija no se puede cazar con un `kill -9` (dos escrituras seguidas), pero sí se puede quitar: si el atado falla, el envío
    // no se crea y el correo no sale. Antes, el `catch` se tragaba el fallo y el envío quedaba ahí, sin clave.
    const s = await montar();
    // Una reserva que dice «nueva» y no apunta nada (lo que deja una escritura que no llegó).
    const api = await s.apiDe(s.motor, { reservarIdempotencia: () => ({ estado: "nueva", desde: Date.now() }) });
    try {
        const r = await api.pedir("POST", "/api/v1/correo/enviar", { cuerpo: CUERPO, permisos: ["enviar"], idempotencia: "clave-sin-reserva-1" });
        assert.notEqual(r.estado, 200, `se contestó ${r.estado} sin reserva de la clave: ${r.texto}`);
        assert.equal(r.json?.error?.codigo, "sin_reserva", r.texto);
        assert.equal(s.almacen.enviosDe({}).length, 0, `quedó un envío sin su Idempotency-Key: ${r.texto}`);
        assert.equal(s.smtp.recibidos.length, 0, `salió un correo que no tenía clave atada: ${r.texto}`);
    } finally {
        await api.cerrar();
        await s.cerrar();
    }
});

test("3.3: el dueño reenvía mientras una pasada está mirando el dudoso: la fila no vuelve a «dudoso»", { timeout: 60_000 }, async () => {
    // La pasada se queda dentro de `mirarDudoso` (el IMAP de juguete tarda en buscar); mientras, el dueño reenvía y el correo sale.
    // Al volver, la pasada escribía el estado que traía al empezar: dejaba «dudoso» un correo entregado y la app ofrecía un botón
    // que contestaba `sin_mensaje`.
    const s = await montar();
    try {
        const r = await s.motorCon({}, { retencionMs: 60_000 }).llamar("enviar", {
            cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Carrera con la pasada", texto: "Una vez.", retener_segundos: 60
        });
        assert.equal(r.estado, "retenido", JSON.stringify(r));
        s.almacen.guardarEnvio({ ...s.almacen.envio(r.envio), estado: "dudoso", retiene_hasta: 0, aceptado: false, miradas: 0 });

        let dentro = null;
        const promesaDentro = new Promise(poner => { dentro = poner; });
        const conectoresLentos = {
            ...s.conectores,
            imap: async cuenta => {
                // El cliente se toca en su sitio: es nuevo en cada llamada y sus métodos no son enumerables.
                const cliente = await s.conectores.imap(cuenta);
                cliente.buscar = async () => {
                    dentro();
                    await esperar(400);
                    // El índice de Enviados va por detrás: cuando la pasada mira, el correo que acaba de salir todavía no está.
                    return [];
                };
                return cliente;
            }
        };
        const lento = s.motorCon(conectoresLentos, { miradas: 2, esperaMiradasMs: 0 });
        const pasada = lento.procesarEnvios({ limite: 20 });
        await promesaDentro;
        // El dueño decide: se reenvía y sale.
        const decision = await lento.llamar("reenviar_envio", { id: r.envio });
        assert.equal(decision.estado, "enviado", JSON.stringify(decision));
        await pasada;
        const f = s.almacen.envio(r.envio);
        const otra = await lento.llamar("reenviar_envio", { id: r.envio }).then(x => x.estado, e => e.codigoTexto);
        assert.equal(
            f.estado, "enviado",
            `la pasada dejó la fila en «${f.estado}» después de que el correo saliera; el reenvío del dueño contestó «${otra}» y las entregas son ${s.smtp.recibidos.length} (${JSON.stringify(f.error)})`
        );
        assert.equal(otra, "no_esta_dudoso", `con la fila en «${f.estado}» el dueño pudo reenviar: ${otra}`);
        assert.equal(s.smtp.recibidos.length, 1, `el correo salió ${s.smtp.recibidos.length} veces`);
    } finally {
        await s.cerrar();
    }
});

test("3.4: responder a un correo sin remitente: «Para» va vacío, no un null dentro", { timeout: 60_000 }, async () => {
    // Un correo sin `From` (o con un `From` que no se pudo leer) deja `de_correo` a null: lo que hay que devolver es una lista vacía
    // para que el dueño ponga a quién, no `[null]` (que en `enviar` acaba en «falta a quién enviarlo» y en la web, en «null»).
    const s = await montar();
    try {
        s.almacen.guardarMensaje({
            id: `${CUENTA.id}.INBOX.1`, cuenta: CUENTA.id, message_id: "<sin-de@ejemplo.com>", asunto: "Sin remitente",
            de_correo: null, de_nombre: null, para: [], cc: [], fecha: Date.now(), cuerpo_texto: "Hola.", cuerpo_ok: 1,
            ruta: "INBOX", uid: 1, id_c: "c_zzzzzzzzzzzz", carpetas: ["INBOX"], usos: ["entrada"], leido: false
        });
        const r = await s.motor.llamar("preparar", { id: "c_zzzzzzzzzzzz" });
        assert.deepEqual(r.para, [], `responder devolvió ${JSON.stringify(r.para)} en «Para»`);
    } finally {
        await s.cerrar();
    }
});

test("3.2: una base de la versión 8 se abre y se le añade la clave del envío (columna e índice)", { timeout: 30_000 }, () => {
    // La migración 9 es la que trae «idem»; el esquema va **antes** de migrar, así que el índice no puede estar ahí (una base de
    // antes no tiene la columna y el esquema se caía con «no such column: idem»).
    const carpeta = mkdtempSync(join(tmpdir(), "correo-comp3-migra-"));
    const ruta = join(carpeta, "correo.db");
    let almacen = null;
    try {
        const db = new DatabaseSync(ruta);
        db.exec(`CREATE TABLE envios (
            id TEXT PRIMARY KEY, cuenta TEXT NOT NULL, id_c TEXT, version INTEGER, message_id TEXT, estado TEXT NOT NULL,
            retiene_hasta INTEGER NOT NULL DEFAULT 0, creado INTEGER NOT NULL, actualizado INTEGER NOT NULL,
            intentos INTEGER NOT NULL DEFAULT 0, error TEXT, comprobado INTEGER NOT NULL DEFAULT 0,
            aceptado INTEGER NOT NULL DEFAULT 0, miradas INTEGER NOT NULL DEFAULT 0, datos TEXT NOT NULL DEFAULT '{}'
        )`);
        db.exec("PRAGMA user_version = 8");
        db.close();
        almacen = abrirAlmacen({ ruta, log: () => {} });
        assert.equal(almacen.db.prepare("PRAGMA user_version").get().user_version, VERSION_ESQUEMA, "la base no se migró");
        const columnas = almacen.db.prepare("PRAGMA table_info(envios)").all().map(c => c.name);
        assert.ok(columnas.includes("idem"), `la migración no añadió «idem»: ${columnas.join(",")}`);
        assert.ok(
            almacen.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'envios_idem'").get(),
            "falta el índice de «idem» (es lo que busca el reintento de una clave)"
        );
    } finally {
        almacen?.cerrar();
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("3.5: un fallo de la base ocupada contesta 503 «ocupada» y no un 400 «error»", { timeout: 30_000 }, async () => {
    // `SQLITE_BUSY` no es culpa de quien llama: el estado 400 decía que sí, y el código `error` no es del contrato. Ahora es un 503
    // con un código corto que dice lo que pasa (y que se puede reintentar con la misma clave).
    const ocupada = Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5, errstr: "database is locked" });
    const api = await levantarApiDeJuguete({ llamar: async () => { throw ocupada; } });
    try {
        const r = await api.pedir("POST", "/api/v1/correo/marcar", { cuerpo: { ids: ["c_aaaaaaaaaaaa"], leido: true }, permisos: ["gestionar"] });
        assert.equal(r.estado, 503, `la base ocupada contestó ${r.estado}: ${r.texto}`);
        assert.equal(r.json?.error?.codigo, "ocupada", r.texto);
    } finally {
        await api.cerrar();
    }
});

test("3.5: abrir la base mientras otro proceso escribe no se cae con «database is locked»", { timeout: 60_000 }, async () => {
    // `busy_timeout` se ponía **después** del `PRAGMA auto_vacuum`, que escribe: dos servicios que arrancan a la vez sobre la misma
    // base (un reinicio del sistema, un despliegue) se caían al abrir, sin esperar a que el otro soltara.
    const s = await montar();
    const hijo = spawn(process.execPath, [join(aqui, "hijos", "base-ocupada.mjs"), s.carpeta], { stdio: ["ignore", "pipe", "pipe"] });
    let salida = "";
    let errores = "";
    hijo.stdout.on("data", d => { salida += d; });
    hijo.stderr.on("data", d => { errores += d; });
    try {
        for (let i = 0; i < 300 && !salida.includes("ocupada"); i += 1) await esperar(10);
        assert.match(salida, /ocupada/, `el hijo no llegó a tener la base ocupada: ${errores}`);
        let otro = null;
        try {
            otro = abrirAlmacen({ ruta: join(s.carpeta, "correo.db"), log: () => {} });
        } catch (e) {
            assert.fail(`abrir la base mientras otro proceso escribía falló: ${e.message}`);
        } finally {
            otro?.cerrar();
        }
    } finally {
        hijo.kill("SIGKILL");
        await new Promise(r => hijo.once("exit", r));
        await s.cerrar();
    }
});

test("3.5: el rescate de «enviando» no escribe encima de lo que cambió mientras tanto", { timeout: 30_000 }, async () => {
    // La misma costumbre que el 3.3, en `rescatarEnviosSinLatido`: escribía con la copia que había leído. Aquí no mandaba nada de
    // más, pero una fila que ya no es la que se leyó no se toca.
    const s = await montar();
    try {
        const r = await s.motorCon({}, { retencionMs: 60_000 }).llamar("enviar", {
            cuenta: CUENTA.id, para: ["luis@ejemplo.com"], asunto: "Rescate con copia", texto: "Una vez.", retener_segundos: 60
        });
        s.almacen.guardarEnvio({ ...s.almacen.envio(r.envio), estado: "enviando", actualizado: Date.now() - 10 * 60_000 });
        const leido = s.almacen.envio(r.envio);
        // Mientras el rescate decidía, el dueño lo descartó (o salió): la fila ya no es la que se leyó.
        s.almacen.guardarEnvio({ ...leido, estado: "descartado", error: null });
        assert.equal(
            s.almacen.guardarEnvioSi(leido, { estado: "dudoso", error: "se quedó en «enviando»" }), false,
            "el rescate escribió encima de una fila que ya había cambiado"
        );
        assert.equal(s.almacen.envio(r.envio).estado, "descartado", "el rescate pisó lo que había decidido el dueño");
    } finally {
        await s.cerrar();
    }
});
