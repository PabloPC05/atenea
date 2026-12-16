// El arnés de conformidad del servidor de correo: recorre las cláusulas del contrato común que una app puede cumplir por sí sola
// y las comprueba contra la API de verdad, en 127.0.0.1 y con una clave de juguete. No sustituye a la batería de la puerta (esa
// vive en `PabloPC05/atenea`, `paquetes/contrato/`, y aún no existe): dice, cláusula por cláusula, qué cumple esta app y qué no, y
// deja preparado el enganche para pasarla cuando esté (abajo, el último test).
//
// Cada cláusula es una fila: `§` del contrato, qué se comprueba y cómo. Si una falla, el test falla y el informe dice cuál y por qué.
// Ver docs/CONFORMIDAD.md.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { abrirAlmacen } from "../almacen.mjs";
import { crearMotor } from "../motor.mjs";
import { firmar } from "../puerta.mjs";
import { levantarApiDeJuguete, CLAVE_PUERTA } from "./api-juguete.mjs";

const esperar = ms => new Promise(r => setTimeout(r, ms));
const AQUI = dirname(fileURLToPath(import.meta.url));
/** La forma de un id del contrato (§6): `c_` y 12 caracteres base32 en minúscula. */
const ID_DE_CORREO = /^c_[0-9a-hjkmnp-tv-z]{12}$/;
/** Donde se busca la batería de la puerta: `ATENEA_REPO` o la raíz del monorepo (cuatro carpetas arriba). */
const REPO_ATENEA = process.env.ATENEA_REPO ?? resolve(AQUI, "../../../..");
const BATERIA = join(REPO_ATENEA, "paquetes", "contrato");

/**
 * Un almacén con una cuenta y dos correos, y el motor con los conectores vacíos: aquí no se habla con ningún proveedor. El IMAP es
 * un buzón de mentira que dice que sí a marcar: la idempotencia (§5) se comprueba con una escritura que **se hace**. Con un
 * proveedor que siempre falla, la escritura no hace nada y el servidor contesta un error y suelta la clave (no hay efecto que no
 * repetir), así que no se puede comprobar con ella.
 */
function montar() {
    const carpeta = mkdtempSync(join(tmpdir(), "correo-conformidad-"));
    const almacen = abrirAlmacen({ ruta: join(carpeta, "correo.db"), log: () => {} });
    almacen.guardarCuenta({ id: "dddd444455", correo: "ana@ejemplo.com", tipo: "imap" });
    almacen.guardarCarpeta("dddd444455", { ruta: "INBOX", nombre: "Recibidos", uso: "entrada" });
    for (const [n, fecha, asunto] of [
        [1, Date.parse("2026-11-26T14:05:00Z"), "Café pendiente"],
        [2, Date.parse("2026-11-26T15:10:00Z"), "Factura de la luz"]
    ]) {
        almacen.guardarMensaje({
            id: `dddd444455.aaaabbbbcc.${n}`, cuenta: "dddd444455", message_id: `<conformidad-${n}@ejemplo.com>`,
            asunto, de_correo: "luis@ejemplo.com", para: [{ name: "", address: "ana@ejemplo.com" }], fecha,
            extracto: n === 1 ? "Quedamos en la cafetería" : "La factura", ruta: "INBOX", uid: n,
            carpetas: ["INBOX"], usos: ["entrada"], leido: false
        });
    }
    almacen.anotarEvento({ tipo: "correo_nuevo", cuenta: "dddd444455", datos: { ids: [], cuantos: 0, avisar: true } });
    const conectores = {
        imap: async () => ({ abrir: async () => {}, marcar: async () => {}, cerrar: async () => {} }),
        gmail: () => { throw new Error("no hay proveedor en esta prueba"); },
        smtp: async () => { throw new Error("no hay proveedor en esta prueba"); },
        olvidar: () => {}
    };
    const motor = crearMotor({ almacen, conectores, log: () => {} });
    return {
        carpeta, almacen, motor,
        cerrar: () => {
            almacen.cerrar();
            rmSync(carpeta, { recursive: true, force: true });
        }
    };
}

/** Las cláusulas del contrato que esta app puede cumplir sola, cada una con su comprobación. */
const CLAUSULAS = [
    {
        clausula: "§4.4", que: "sin firma no se pasa", hacer: async ({ api }) => {
            const sin = await api.pedir("GET", "/api/v1/correo/correos", {
                firma: "", // firmar("") no es lo que manda la puerta: la cabecera va vacía.
            });
            assert.equal(sin.estado, 401, JSON.stringify(sin.json));
            assert.ok(sin.json?.error?.codigo, "el 401 tiene que traer su código");
        }
    },
    {
        clausula: "§4.4", que: "una firma de otra clave no se pasa", hacer: async ({ api }) => {
            const otra = await fetch(`http://127.0.0.1:${api.puerto}/api/v1/correo/correos`, {
                headers: {
                    "X-Atenea-Sujeto": "agente:pruebas", "X-Atenea-Permisos": "leer",
                    "X-Atenea-Hora": String(Date.now()), "X-Atenea-Firma": "0".repeat(64)
                }
            });
            assert.equal(otra.status, 401);
            await otra.text();
        }
    },
    {
        clausula: "§4.4", que: "más de 30 s de diferencia no se pasa", hacer: async ({ api }) => {
            const vieja = await api.pedir("GET", "/api/v1/correo/correos", { hora: Date.now() - 31_000 });
            assert.equal(vieja.estado, 401, `una firma de hace 31 s se aceptó: ${JSON.stringify(vieja.json)}`);
            // Justo dentro de la ventana, se pasa: si no, no se podría llamar.
            const fresca = await api.pedir("GET", "/api/v1/correo/correos", { hora: Date.now() - 10_000 });
            assert.equal(fresca.estado, 200, JSON.stringify(fresca.json));
        }
    },
    {
        clausula: "§4.4", que: "una firma que ya se aceptó no se pasa dos veces (v0.2)", hacer: async ({ api }) => {
            const hora = Date.now();
            const una = await api.pedir("GET", "/api/v1/correo/correos", { hora });
            assert.equal(una.estado, 200, `de control: la primera tenía que pasar: ${JSON.stringify(una.json)}`);
            // La misma petición, con la misma firma (mismo método, ruta, sujeto, permisos, hora y cuerpo).
            const otra = await api.pedir("GET", "/api/v1/correo/correos", { hora });
            assert.equal(otra.estado, 401, `la misma firma se aceptó dos veces: ${JSON.stringify(otra.json)}`);
            assert.equal(otra.json?.error?.codigo, "firma_repetida");
        }
    },
    {
        clausula: "§4.4", que: "el permiso manda: sin gestionar no se escribe", hacer: async ({ api, escrituras }) => {
            const antes = escrituras.length;
            const no = await api.pedir("POST", "/api/v1/correo/marcar", {
                cuerpo: { id: "c_aaaaaaaaaaaa", leido: true }, permisos: ["leer"]
            });
            assert.equal(no.estado, 403, JSON.stringify(no.json));
            assert.equal(no.json?.error?.codigo, "sin_permiso");
            assert.equal(escrituras.length, antes, "se escribió sin el permiso");
            // `enviar` incluye `leer` pero no `gestionar`: tampoco pasa.
            const enviar = await api.pedir("POST", "/api/v1/correo/marcar", {
                cuerpo: { id: "c_aaaaaaaaaaaa", leido: true }, permisos: ["enviar"]
            });
            assert.equal(enviar.estado, 403);
            assert.equal(escrituras.length, antes);
        }
    },
    {
        clausula: "§5", que: "los errores son { error: { codigo, mensaje } } con su estado", hacer: async ({ api }) => {
            const noEsta = await api.pedir("GET", "/api/v1/correo/correos/c_aaaaaaaaaaaa");
            assert.equal(noEsta.estado, 404, JSON.stringify(noEsta.json));
            const e = noEsta.json.error;
            assert.match(String(e.codigo), /^[a-z_]+$/, `el código no es un texto corto en minúsculas: ${e.codigo}`);
            assert.ok(String(e.mensaje).length > 3, "el mensaje tiene que ser una frase");
            const ruta = await api.pedir("GET", "/api/v1/correo/inventada");
            assert.equal(ruta.estado, 404);
            assert.equal(ruta.json.error.codigo, "ruta_desconocida");
        }
    },
    {
        clausula: "§5", que: "paginación con limite y despues, y el cursor es opaco", hacer: async ({ api }) => {
            const primera = await api.pedir("GET", "/api/v1/correo/correos?limite=1");
            assert.equal(primera.estado, 200, JSON.stringify(primera.json));
            assert.equal(primera.json.correos.length, 1);
            assert.ok(primera.json.siguiente, `no llevaba «siguiente»: ${JSON.stringify(primera.json)}`);
            // Un cursor opaco: no es un índice ni un id legible (base64url de lo que sea).
            assert.match(String(primera.json.siguiente), /^[A-Za-z0-9_-]+$/);
            const segunda = await api.pedir("GET", `/api/v1/correo/correos?limite=1&despues=${encodeURIComponent(primera.json.siguiente)}`);
            assert.equal(segunda.estado, 200, JSON.stringify(segunda.json));
            assert.equal(segunda.json.correos.length, 1);
            assert.notEqual(segunda.json.correos[0].id, primera.json.correos[0].id, "el cursor devolvió el mismo correo");
            assert.ok(segunda.json.siguiente == null, `con dos correos y limite=2 no hay siguiente: ${JSON.stringify(segunda.json)}`);
            // El máximo por página es 200: pedir más no rompe, se recorta.
            const muchos = await api.pedir("GET", "/api/v1/correo/correos?limite=1000");
            assert.equal(muchos.estado, 200);
            assert.ok(muchos.json.correos.length <= 200);
        }
    },
    {
        clausula: "§5", que: "Idempotency-Key: la misma clave no repite el efecto", hacer: async ({ api, escrituras }) => {
            const clave = "conformidad-idem-1";
            const lista = await api.pedir("GET", "/api/v1/correo/correos?limite=1");
            const id = lista.json.correos[0].id;
            const antes = escrituras.length;
            const uno = await api.pedir("POST", "/api/v1/correo/marcar", {
                cuerpo: { ids: [id], leido: true }, permisos: ["gestionar"], idempotencia: clave
            });
            const dos = await api.pedir("POST", "/api/v1/correo/marcar", {
                cuerpo: { ids: [id], leido: true }, permisos: ["gestionar"], idempotencia: clave
            });
            // El efecto, una vez (no dos): la primera petición sí se hizo y la segunda viene de la clave.
            assert.equal(escrituras.length, antes + 1, `se repitió el efecto con la misma Idempotency-Key: ${escrituras.length - antes}`);
            assert.equal(dos.estado, uno.estado, "la respuesta repetida no tiene el mismo estado");
            assert.deepEqual(dos.json, { ...uno.json, idempotente: true }, "la respuesta repetida no es la misma");
        }
    },
    {
        clausula: "§6", que: "los ids son c_ + 12 base32 y no cambian al releer", hacer: async ({ api }) => {
            const lista = await api.pedir("GET", "/api/v1/correo/correos");
            for (const c of lista.json.correos) assert.match(c.id, ID_DE_CORREO, `id fuera de forma: ${c.id}`);
            const uno = lista.json.correos[0];
            assert.equal(uno.id_c, uno.id, "id e id_c tienen que ser el mismo");
            const otraVez = await api.pedir("GET", `/api/v1/correo/correos/${uno.id}`);
            assert.equal(otraVez.json.id, uno.id, "el id cambió entre dos lecturas");
            // `resolver` contesta por el mismo id.
            const resuelto = await api.pedir("GET", `/api/v1/correo/resolver/${uno.id}`);
            assert.equal(resuelto.estado, 200, JSON.stringify(resuelto.json));
            assert.equal(resuelto.json.id, uno.id);
        }
    },
    {
        clausula: "§6", que: "usos: qué notas citan un correo", hacer: async ({ api }) => {
            const lista = await api.pedir("GET", "/api/v1/correo/correos");
            const usos = await api.pedir("GET", `/api/v1/correo/usos/${lista.json.correos[0].id}`);
            // Sin memoria configurada, una lista vacía: lo que no puede es no contestar.
            assert.equal(usos.estado, 200, JSON.stringify(usos.json));
            assert.ok(Array.isArray(usos.json.usos), JSON.stringify(usos.json));
        }
    },
    {
        clausula: "§7", que: "buscar devuelve total y resultados con la forma del contrato", hacer: async ({ api }) => {
            const r = await api.pedir("GET", "/api/v1/correo/buscar?q=caf%C3%A9&limite=5");
            assert.equal(r.estado, 200, JSON.stringify(r.json));
            assert.equal(typeof r.json.total, "number");
            assert.ok(Array.isArray(r.json.resultados));
            assert.ok(r.json.total >= 1, `no encontró «café»: ${JSON.stringify(r.json)}`);
            const uno = r.json.resultados[0];
            for (const campo of ["id", "tipo", "titulo", "resumen", "fecha", "ruta_web"]) {
                assert.ok(campo in uno, `al resultado le falta «${campo}»: ${JSON.stringify(uno)}`);
            }
            assert.match(uno.id, ID_DE_CORREO);
            assert.match(String(uno.titulo), /café/i, "la búsqueda con tilde no encontró el asunto con tilde");
            assert.match(String(uno.fecha), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, `la fecha no es ISO 8601 con zona: ${uno.fecha}`);
        }
    },
    {
        clausula: "§8", que: "eventos: SSE con { tipo, id, fecha, datos } y Last-Event-ID", hacer: async ({ api }) => {
            // El flujo no se cierra: se corta en cuanto llega el primer evento (`Last-Event-ID: 0` pide los de antes).
            const hora = String(Date.now());
            const control = new AbortController();
            const r = await fetch(`http://127.0.0.1:${api.puerto}/api/v1/correo/eventos`, {
                headers: {
                    "X-Atenea-Sujeto": "dispositivo:movil", "X-Atenea-Permisos": "leer", "X-Atenea-Hora": hora,
                    "X-Atenea-Firma": firmar(CLAVE_PUERTA, {
                        metodo: "GET", ruta: "/api/v1/correo/eventos", sujeto: "dispositivo:movil", permisos: "leer", hora,
                        cuerpo: Buffer.alloc(0)
                    }),
                    "Last-Event-ID": "0"
                },
                signal: control.signal
            });
            assert.equal(r.status, 200);
            assert.match(String(r.headers.get("content-type")), /^text\/event-stream/);
            let texto = "";
            try {
                const lector = r.body.getReader();
                for (let i = 0; i < 40 && !/\ndata: /.test(texto); i += 1) {
                    const { value, done } = await lector.read();
                    if (done) break;
                    texto += Buffer.from(value).toString("utf8");
                }
                control.abort();
            } finally {
                control.abort();
            }
            const datos = texto.split("\n").find(l => l.startsWith("data: "));
            assert.ok(datos, `en el flujo no llegó ningún evento: ${JSON.stringify(texto.slice(0, 200))}`);
            const evento = JSON.parse(datos.slice(6));
            for (const campo of ["tipo", "id", "fecha", "datos"]) assert.ok(campo in evento, `al evento le falta «${campo}»`);
            assert.equal(typeof evento.id, "number");
            assert.match(String(evento.fecha), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, `la fecha del evento no es ISO: ${evento.fecha}`);
        }
    },
    {
        clausula: "§9", que: "nada de secretos en las respuestas", hacer: async ({ api }) => {
            const r = await api.pedir("GET", "/api/v1/correo/salud", { permisos: ["gestionar"] });
            assert.equal(r.estado, 200, JSON.stringify(r.json));
            assert.ok(!r.texto.includes(CLAVE_PUERTA), "la clave de la puerta salió en una respuesta");
            assert.ok(!/Bearer\s+[A-Za-z0-9._-]{20,}/.test(r.texto), "salió un token en una respuesta");
        }
    }
];

/** El informe, en texto: una fila por cláusula, con lo que pasa y lo que no. */
function informe(filas) {
    if (!filas.length) return "  (sin filas)";
    const ancho = Math.max(13, ...filas.map(f => f.que.length));
    return ["", "  cláusula  comprobación" + " ".repeat(ancho - 13) + "  resultado", "  " + "-".repeat(ancho + 26),
        ...filas.map(f => `  ${f.clausula.padEnd(8)}  ${f.que.padEnd(ancho)}  ${f.resultado}${f.detalle ? ` (${f.detalle})` : ""}`)
    ].join("\n");
}

test("las cláusulas del contrato que esta app puede cumplir sola", async t => {
    const s = montar();
    /** Las escrituras que de verdad llegan al motor: lo que se mira para la idempotencia y los permisos. */
    const escrituras = [];
    const api = await levantarApiDeJuguete({
        llamar: (accion, argumentos, contexto) => {
            if (accion === "marcar") escrituras.push({ accion, argumentos });
            return s.motor.llamar(accion, argumentos, contexto);
        },
        idempotencia: s.almacen.idempotencia, guardarIdempotencia: s.almacen.guardarIdempotencia,
        // Los eventos, en la forma del contrato (§8): `fecha` ISO y no el `hora` de dentro. `suscribir` hace el replay con su
        // `desde`, como el servicio de verdad: un juguete que no lo hace no prueba el `Last-Event-ID` (era el pero de la auditoría).
        eventos: {
            pasados: ({ desde = 0 } = {}) => s.almacen.eventos({ desde, limite: 100 })
                .map(e => ({ tipo: e.tipo, id: e.id, fecha: new Date(e.hora).toISOString(), datos: e.datos })),
            suscribir: (fn, { desde = 0 } = {}) => {
                for (const e of s.almacen.eventos({ desde, limite: 100 })) {
                    fn({ tipo: e.tipo, id: e.id, fecha: new Date(e.hora).toISOString(), datos: e.datos });
                }
                return () => {};
            }
        },
        salud: () => ({ sincronizacion: {} })
    });
    try {
        const filas = [];
        for (const c of CLAUSULAS) {
            try {
                await c.hacer({ api, almacen: s.almacen, escrituras });
                filas.push({ clausula: c.clausula, que: c.que, resultado: "pasa" });
            } catch (e) {
                filas.push({ clausula: c.clausula, que: c.que, resultado: "FALLA", detalle: e.message });
            }
        }
        t.diagnostic(informe(filas));
        const fallos = filas.filter(f => f.resultado !== "pasa");
        assert.deepEqual(fallos, [], `cláusulas sin cumplir:\n${informe(fallos)}`);
    } finally {
        api.cerrar();
        await esperar(10);
        s.cerrar();
    }
});

test("la batería de conformidad de la puerta (paquetes/contrato de atenea)", {
    skip: (() => {
        if (!existsSync(join(BATERIA, "package.json"))) return `no está ${BATERIA}: la batería de la puerta no está en el checkout de atenea`;
        if (!existsSync(join(BATERIA, "dist", "conformidad-cli.js"))) return `la batería está sin compilar (${join(BATERIA, "dist")}): \`npm run build -w paquetes/contrato\``;
        return false;
    })()
}, async () => {
    // La batería de la puerta se lanza contra la API de verdad: se levanta una con su juguete, se le pasa la clave por un fichero (como
    // en una instalación) y se ejecuta `atenea-conformidad`. Lo que diga de este servidor es lo que cuenta.
    const s = montar();
    const carpetaClave = mkdtempSync(join(tmpdir(), "correo-conformidad-clave-"));
    const rutaClave = join(carpetaClave, "clave");
    writeFileSync(rutaClave, `${CLAVE_PUERTA}\n`, { mode: 0o600 });
    const api = await levantarApiDeJuguete({
        llamar: (accion, argumentos, contexto) => s.motor.llamar(accion, argumentos, contexto),
        idempotencia: s.almacen.idempotencia, guardarIdempotencia: s.almacen.guardarIdempotencia,
        reservarIdempotencia: s.almacen.reservarIdempotencia, liberarIdempotencia: s.almacen.liberarIdempotencia,
        // Los eventos, como los monta el servicio (con el replay dentro de `suscribir`).
        eventos: {
            suscribir: (fn, { desde = 0 } = {}) => {
                for (const e of s.almacen.eventos({ desde, limite: 100 })) {
                    fn({ tipo: e.tipo, id: e.id, fecha: new Date(e.hora).toISOString(), datos: e.datos });
                }
                return s.almacen.escuchar(e => fn({ tipo: e.tipo, id: e.id, fecha: new Date(e.hora).toISOString(), datos: e.datos }));
            }
        }
    });
    try {
        // Con `spawn` y no `spawnSync`: la API que se está comprobando vive en **este** proceso, y una llamada síncrona le deja el bucle
        // de eventos parado, así que la batería se moriría esperando a un servidor que no puede contestar.
        const { spawn } = await import("node:child_process");
        const r = await new Promise((resolver, rechazar) => {
            const hijo = spawn(process.execPath, [
                join(BATERIA, "dist", "conformidad-cli.js"),
                "--url", `http://127.0.0.1:${api.puerto}`, "--clave", rutaClave, "--app", "correo"
            ], { stdio: ["ignore", "pipe", "pipe"] });
            let salida = "";
            let errores = "";
            hijo.stdout.on("data", d => { salida += d; });
            hijo.stderr.on("data", d => { errores += d; });
            const plazo = setTimeout(() => {
                hijo.kill("SIGKILL");
                rechazar(new Error("la batería de la puerta no acabó en dos minutos"));
            }, 120_000);
            hijo.on("error", e => { clearTimeout(plazo); rechazar(e); });
            hijo.on("close", codigo => { clearTimeout(plazo); resolver({ codigo, salida, errores }); });
        });
        assert.equal(r.codigo, 0, `la batería de la puerta no pasó:\n${r.salida}\n${r.errores}`);
        assert.match(r.salida, /0 mal/, `la batería dijo algo que no es «0 mal»:\n${r.salida}`);
    } finally {
        api.cerrar();
        await esperar(10);
        s.cerrar();
        rmSync(carpetaClave, { recursive: true, force: true });
    }
});
