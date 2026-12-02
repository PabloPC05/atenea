// El servidor de la app para las pruebas de punta a punta: **el de verdad** (su API, sus permisos, su idempotencia, sus carpetas,
// sus borradores y su web), con la copia local en SQLite y unos proveedores de juguete en memoria (IMAP y SMTP: nada sale de
// 127.0.0.1, contrato §11).
//
// Se siembra a mano lo que hace falta para las pantallas: dos cuentas, sus carpetas y etiquetas, y unos cuantos correos (con
// adjuntos, sin leer, destacados, una conversación de dos mensajes y uno con texto «peligroso», que no puede ejecutar nada).

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { abrirAlmacen } from "../../../../servidor/almacen.mjs";
import { crearApi } from "../../../../servidor/api.mjs";
import { crearCuentasApi } from "../../../../servidor/cuentas-api.mjs";
import { crearMotor } from "../../../../servidor/motor.mjs";
import { crearWeb } from "../../../../servidor/web.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
/** La clave compartida con la puerta de juguete (32 caracteres o más, como la de verdad). */
export const CLAVE_PUERTA = "clave-de-juguete-para-las-pruebas-0123456789abcdef";

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));
const silencio = () => {};

/** Un IMAP de juguete: apunta lo que le piden y no habla con nadie. */
function imapDeJuguete() {
    const hecho = { movidos: [], marcados: [], anadidos: 0, copiados: [] };
    let uid = 900;
    return {
        hecho,
        usuario: "ana",
        carpetas: async () => [{ ruta: "INBOX", nombre: "Recibidos" }, { ruta: "Enviados" }],
        abrir: async () => {},
        cerrar: async () => {},
        mover: async (uids, ruta) => {
            hecho.movidos.push({ uids, ruta });
            uid += uids.length;
            return { origen: uids, destino: uids.map((_, i) => uid + i) };
        },
        copiar: async (uids, ruta) => {
            hecho.copiados.push({ uids, ruta });
            return { origen: uids, destino: uids.map((_, i) => uid + i) };
        },
        marcar: async (uids, banderas, { poner } = {}) => {
            hecho.marcados.push({ uids, banderas, poner });
        },
        anadir: async () => {
            hecho.anadidos += 1;
            uid += 1;
            return uid;
        },
        borrar: async () => {},
        fuente: async () => Buffer.alloc(0)
    };
}

/** El SMTP de juguete: dice que sí a todo y apunta el envío. */
function smtpDeJuguete() {
    const envios = [];
    return {
        envios,
        host: "127.0.0.1",
        enviar: async ({ de, para, fuente }) => {
            envios.push({ de, para, tamano: fuente?.length ?? 0 });
            return { ok: true, rechazados: [] };
        },
        cerrar: async () => {}
    };
}

/** El correo que se siembra: con su id del contrato (`c_…`, §6) y todo lo que mira la lista. */
function correo({
    id,
    cuenta,
    asunto,
    de,
    leido = true,
    destacado = false,
    fecha,
    texto = "",
    html = null,
    extracto,
    adjuntos = [],
    carpetas = ["INBOX"],
    usos = ["entrada"],
    hilo,
    messageId
}) {
    return {
        id,
        cuenta,
        id_c: id,
        hilo: hilo ?? messageId ?? id,
        message_id: messageId ?? `<${id}@ejemplo.com>`,
        asunto,
        de_nombre: de?.nombre ?? null,
        de_correo: de?.correo ?? null,
        para: [{ name: "", address: "ana@ejemplo.com" }],
        fecha,
        extracto: extracto ?? texto.replace(/\s+/g, " ").trim().slice(0, 120),
        cuerpo_texto: texto,
        // El cuerpo en HTML, como lo guarda el servidor de verdad cuando el correo lo trae (`leer` lo devuelve tal cual).
        cuerpo_html: html,
        cuerpo_ok: 1,
        leido: leido === true,
        destacado: destacado === true,
        con_adjuntos: adjuntos.length > 0 ? 1 : 0,
        adjuntos,
        carpetas: JSON.stringify(carpetas),
        usos
    };
}

const DIA = 86_400_000;
const AHORA = Date.parse("2026-11-26T09:15:00.000Z");

/**
 * Levanta el servidor de la app con sus datos de juguete. Devuelve `{ puerto, cerrar, almacen }`.
 */
export async function levantarAplicacion({ carpeta = null, clave = CLAVE_PUERTA, clientes = {}, publica = "http://127.0.0.1:8799", urls = {} } = {}) {
    const datos = carpeta ?? mkdtempSync(join(tmpdir(), "atenea-web-e2e-"));
    mkdirSync(datos, { recursive: true, mode: 0o700 });
    const almacen = abrirAlmacen({ ruta: join(datos, "correo.db"), log: silencio });

    const imap = () => {
        const uno = imapDeJuguete();
        return uno;
    };
    const smtp = smtpDeJuguete();
    const conectores = {
        imap: async () => imap(),
        gmail: () => {
            throw new Error("en esta prueba no hay Gmail");
        },
        smtp: async () => smtp
    };

    // Las cuentas y sus carpetas: dos cuentas (una con etiqueta) para ver los colores.
    // Los ids de cuenta son hexadecimales (`^[0-9a-f]{4,16}$`, los del almacén); el correo va aparte.
    const ANA = "aaaa11112222";
    const BEA = "bbbb22223333";
    almacen.guardarCuenta({
        id: ANA,
        correo: "ana@ejemplo.com",
        tipo: "imap",
        nombre: "Ana",
        remitentes: [{ name: "", address: "ana@ejemplo.com" }],
        config: { imap: { host: "127.0.0.1", puerto: 14143 }, smtp: { host: "127.0.0.1", puerto: 14625 } }
    });
    almacen.guardarCuenta({
        id: BEA,
        correo: "bea@ejemplo.com",
        tipo: "imap",
        nombre: "Bea",
        remitentes: [{ name: "", address: "bea@ejemplo.com" }],
        config: { imap: { host: "127.0.0.1", puerto: 14143 }, smtp: { host: "127.0.0.1", puerto: 14625 } }
    });
    for (const [cuenta, carpeta_, uso] of [
        [ANA, "INBOX", "entrada"],
        [ANA, "Enviados", "enviados"],
        [ANA, "Borradores", "borradores"],
        [ANA, "Papelera", "papelera"],
        [ANA, "Archivo", "archivo"],
        [ANA, "Spam", "spam"],
        [ANA, "Notas", null],
        [BEA, "INBOX", "entrada"],
        [BEA, "Enviados", "enviados"],
        [BEA, "Borradores", "borradores"],
        [BEA, "Papelera", "papelera"],
        [BEA, "Archivo", "archivo"],
        [BEA, "Spam", "spam"]
    ]) {
        // Los no leídos de la carpeta de entrada, para que el lateral tenga qué contar (los pone la sincronización de verdad).
        const noLeidos = uso === "entrada" ? (cuenta === ANA ? 3 : 1) : undefined;
        almacen.guardarCarpeta(cuenta, { ruta: carpeta_, nombre: carpeta_, uso, separador: "/", ...(noLeidos ? { no_leidos: noLeidos } : {}) });
    }

    const de = (nombre, correo_) => ({ nombre, correo: correo_ });
    // Unos cuantos correos en Recibidos: el primero sin leer y con adjunto, otro con una etiqueta, y una conversación de dos.
    almacen.guardarMensaje(correo({
        id: "c_presupuesto",
        cuenta: ANA,
        asunto: "Presupuesto del trimestre",
        de: de("Bea Ejemplo", "bea@ejemplo.com"),
        leido: false,
        fecha: AHORA,
        texto: "Hola Ana:\n\nTe paso el presupuesto del trimestre, con el informe adjunto.\n\n¿Te cuadra?",
        // Este va en HTML, como el «El presupuesto del trimestre…» de la prueba de integración: el servidor manda su `html` y la
        // web pinta ese, no el texto (lo comprueba `lectura.e2e.ts`).
        html: "<p>Hola Ana:</p><p>Te paso el presupuesto del trimestre, con el informe adjunto.</p>" +
            "<p>Lo que va en <b>negrita</b> solo está en el HTML.</p><p>¿Te cuadra?</p>",
        adjuntos: [{ indice: 0, nombre: "informe.txt", tipo: "text/plain", tamano: 12 }]
    }));
    almacen.guardarMensaje(correo({
        id: "c_conversacion_1",
        cuenta: ANA,
        asunto: "Comida del viernes",
        de: de("Ana Ejemplo", "ana@ejemplo.com"),
        fecha: AHORA - DIA,
        texto: "¿Comemos el viernes?",
        hilo: "hilo-comida",
        messageId: "<comida-1@ejemplo.com>"
    }));
    almacen.guardarMensaje(correo({
        id: "c_conversacion_2",
        cuenta: ANA,
        asunto: "RE: Comida del viernes",
        de: de("Bea Ejemplo", "bea@ejemplo.com"),
        leido: false,
        fecha: AHORA - DIA + 3600_000,
        texto: "Vale.\n\nEl jueves, 26 de noviembre de 2026, Ana Ejemplo escribió:\n> ¿Comemos el viernes?",
        hilo: "hilo-comida",
        messageId: "<comida-2@ejemplo.com>"
    }));
    almacen.guardarMensaje(correo({
        id: "c_con_etiqueta",
        cuenta: ANA,
        asunto: "Recibo del gimnasio",
        de: de("Gimnasio Ejemplo", "avisos@ejemplo.com"),
        destacado: true,
        fecha: AHORA - 2 * DIA,
        texto: "Tu recibo de noviembre.",
        carpetas: ["INBOX", "Notas"]
    }));
    almacen.guardarMensaje(correo({
        id: "c_peligroso",
        cuenta: ANA,
        asunto: "Un correo que quiere ejecutar cosas",
        de: de("Alguien", "alguien@ejemplo.com"),
        leido: false,
        fecha: AHORA - 3 * DIA,
        texto: 'Mira esto: <script>window.__ataca = true</script> <img src="http://127.0.0.1:8799/rastreador.gif">'
    }));
    almacen.guardarMensaje(correo({
        id: "c_de_bea",
        cuenta: BEA,
        asunto: "Notas de la reunión",
        de: de("Bea Ejemplo", "bea@ejemplo.com"),
        fecha: AHORA - 4 * DIA,
        texto: "Lo que hablamos, en cuatro líneas."
    }));
    // Y unos cuantos más, para que haya una segunda página (la primera son 50).
    for (let i = 0; i < 60; i += 1) {
        almacen.guardarMensaje(correo({
            id: `c_relleno_${String(i).padStart(2, "0")}`,
            cuenta: ANA,
            asunto: `Correo de relleno ${i + 1}`,
            de: de("Boletín Ejemplo", "boletin@ejemplo.com"),
            leido: true,
            fecha: AHORA - (5 + i) * DIA,
            texto: `Este es el correo número ${i + 1} del boletín.`
        }));
    }

    // El motor, con una retención corta: da para ver la cuenta atrás y el «deshacer» sin que la prueba se eternice.
    const motor = crearMotor({ almacen, conectores, retencionMs: 6_000, log: silencio });
    const cuentas = crearCuentasApi({
        almacen,
        conectores,
        secretos: join(datos, "secretos"),
        clientes,
        publica,
        urls,
        log: silencio
    });

    // El flujo de eventos, como lo monta el servicio de verdad.
    const eventos = {
        suscribir: (fn, { desde = 0 } = {}) => {
            for (const e of almacen.eventos({ desde, limite: 100 })) fn(e);
            return almacen.escuchar(fn);
        },
        pasados: ({ desde = 0 } = {}) => almacen.eventos({ desde, limite: 100 })
    };

    // La web construida: `npm run build` tiene que haber pasado antes (lo hace el guion de las pruebas).
    const dist = join(AQUI, "..", "..", "..", "dist");
    try {
        readFileSync(join(dist, "index.html"), "utf8");
    } catch {
        throw new Error(`no hay web construida en ${dist}: ejecuta «npm run build» antes de las pruebas de punta a punta`);
    }

    const api = crearApi({
        host: "127.0.0.1",
        puerto: 0,
        llamar: (accion, argumentos, contexto) => motor.llamar(accion, argumentos, contexto),
        cuentas,
        eventos,
        clave: () => clave,
        web: crearWeb({ carpeta: dist, log: silencio }),
        idempotencia: almacen.idempotencia,
        guardarIdempotencia: almacen.guardarIdempotencia,
        reservarIdempotencia: almacen.reservarIdempotencia,
        liberarIdempotencia: almacen.liberarIdempotencia,
        latidoMs: 5000,
        log: silencio
    });
    api.arrancar();
    for (let i = 0; i < 200 && !api.direccion(); i += 1) await esperar(10);
    const { port } = api.direccion();

    // Los relojes del servicio de verdad (`servidor.mjs`): el de la cola de escrituras (sin él, un borrador «borrado» se queda en
    // la copia y la prueba siguiente se encuentra con él) y el de los envíos (sin él, un envío retenido no sale nunca).
    const relojCola = setInterval(() => {
        motor.procesarCola().catch(() => {});
    }, 500);
    const relojEnvios = setInterval(() => {
        motor.procesarEnvios().catch(() => {});
    }, 500);
    relojCola.unref?.();
    relojEnvios.unref?.();

    // Un secreto de juguete, para que la prueba del alta de una cuenta con contraseña tenga dónde dejarlo.
    writeFileSync(join(datos, "marca"), "pruebas de la web\n");

    return {
        datos,
        almacen,
        motor,
        cuentas,
        puerto: port,
        smtp,
        cerrar() {
            clearInterval(relojCola);
            clearInterval(relojEnvios);
            try {
                api.cerrar();
            } catch {
                /* ya estaba */
            }
            almacen.cerrar();
            if (!carpeta) rmSync(datos, { recursive: true, force: true });
        }
    };
}
