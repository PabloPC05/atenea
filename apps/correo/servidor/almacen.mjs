// El almacén del correo: una base SQLite con la copia local y sincronizada de todas las cuentas de la instalación.
//
//   proveedores ──(sincronizador.mjs)──► almacén ──(api.mjs)──► la puerta, las apps y los agentes
//
// - Una sola tabla de mensajes (`mensajes`) con lo que hace falta para buscar, leer y ordenar sin volver a la red: cabeceras,
//   el cuerpo de texto y el html, los adjuntos (su ficha; los bytes se bajan al pedirlos y se guardan en copia), las carpetas o
//   etiquetas en las que está, y las banderas que se filtran siempre (`en_bandeja`, `en_papelera`…) ya calculadas al escribir,
//   para que filtrar «Recibidos» sea un índice y no un LIKE sobre JSON.
// - `mensajes_fts` es FTS5 con `trigram`: busca subcadenas como el LIKE de antes («café» encuentra «cafetería» y «desayuno con
//   café»), insensible a mayúsculas y a acentos porque las dos partes van normalizadas. Si SQLite viniera sin FTS5 (no es el caso
//   de Node), la búsqueda cae a LIKE: el resultado es el mismo, más lenta.
// - **Los ids de cara al público son los del contrato (§6)**: `c_` + 12 base32 en minúscula, derivados del `Message-ID` y fijos
//   aunque el correo se mueva (columna `id_c`, con índice único). Dentro se sigue usando el id de siempre, que es el que sabe
//   volver al proveedor: `<cuenta>.g.<id de Gmail>` y `<cuenta>.<sha1 de la carpeta, 10><.uid>`. Así lo que ya estaba escrito
//   contra el prototipo sigue funcionando y lo nuevo habla en `c_`.
// - `cola` es la lista de escrituras pendientes (leído, archivar, enviar…) cuando el proveedor no responde: se reintentan con
//   espera creciente y no se pierden si el servicio se cae. `eventos` es el flujo de correo nuevo que leerán las ventanas (y, más
//   adelante, el avisador, los webhooks y el análisis con la memoria).
//
// Sin dependencias.

import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { esIdCorreo, idDeCorreo, normalizarMessageId } from "./ids.mjs";
import { direccionLimpia, limpiarCabecera, nombreDeCabecera, protegerPalabras, textoDeCabecera } from "./mime.mjs";

/** Los usos de carpeta que entiende la API (los mismos nombres que hoy en la CLI). */
export const USOS = {
    entrada: "Recibidos",
    destacados: "Destacados",
    enviados: "Enviados",
    borradores: "Borradores",
    archivo: "Archivo",
    spam: "Spam",
    papelera: "Papelera"
};
/** Los usos que se pueden pedir como destino en `mover`. */
export const USOS_MOVER = {
    archivo: "archivar", archive: "archivar", papelera: "papelera", trash: "papelera",
    spam: "spam", entrada: "entrada", inbox: "entrada"
};
/** La carpeta de cada uso en la copia local, para los proveedores que no las nombran igual (Gmail usa etiquetas). */
const IN_GMAIL = {
    inbox: "entrada", entrada: "entrada", recibidos: "entrada", sent: "enviados", enviados: "enviados",
    drafts: "borradores", draft: "borradores", borradores: "borradores", trash: "papelera", bin: "papelera",
    papelera: "papelera", spam: "spam", starred: "destacados", destacados: "destacados", archive: "archivo",
    archivo: "archivo", anywhere: "todos", all: "todos", todos: "todos"
};

const DIA_MS = 86_400_000;

/** Sin acentos y en minúsculas: lo mismo para lo que se guarda en el índice y para lo que se busca. */
export const normalizar = texto =>
    String(texto ?? "")
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        // Los caracteres de control (un `\u0000` que llegue por la consulta, un tabulador de un pegado) rompen FTS5 y no
        // significan nada en una búsqueda: se quedan en un espacio (auditoría del 2026-11-30, menores).
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .toLowerCase();

/** El patrón de un `LIKE` con lo que el usuario escribió: `%` y `_` literales, no comodines (y `ESCAPE '\\'`). */
const patronLike = texto => `%${String(texto ?? "").replace(/\\/g, "\\\\").replace(/[%_]/g, m => `\\${m}`)}%`;

/**
 * Comprime un texto a un `BLOB` (gzip, de `node:zlib`: cero dependencias externas y 100 % sin red) para guardarlo en
 * `mensajes_cuerpo`. `null`/`undefined` se guardan como `NULL` (no hay cuerpo).
 */
const comprimirCuerpo = texto => (texto == null ? null : gzipSync(Buffer.from(String(texto), "utf8")));

/** Descomprime un `BLOB` de `mensajes_cuerpo`; `NULL` o un `BLOB` ilegible vuelven `null` (como si no hubiera cuerpo). */
const descomprimirCuerpo = blob => {
    if (blob == null) return null;
    try {
        return gunzipSync(blob).toString("utf8");
    } catch {
        return null;
    }
};

/**
 * El texto que se indexa de un mensaje: las cabeceras y el extracto, y el cuerpo de texto, normalizados (sin acentos y en
 * minúsculas). Es el asiento de `mensajes_fts` y lo que la búsqueda de palabras consulta.
 */
const textoDeIndice = (asunto, de_nombre, de_correo, para, cc, extracto, cuerpo) =>
    normalizar([asunto, de_nombre, de_correo, para, cc, extracto, cuerpo].filter(Boolean).join("\n"));

/** Palabras que FTS5 trata como operadores (en mayúsculas): se entrecomillan si llegan como texto. */
const PALABRAS_FTS = new Set(["AND", "OR", "NOT", "NEAR"]);

/**
 * De un texto ya normalizado a una consulta de FTS5 de **palabras**: las frases entre comillas se respetan, `palabra*` es un
 * prefijo y el resto van sueltas (FTS5 las une con AND, en cualquier orden). Los caracteres que FTS5 entiende como operadores se
 * quitan, para que un texto de fuera no rompa la consulta ni cambie lo que se busca.
 */
const consultaFts = texto => {
    const trozos = [];
    for (const m of String(texto ?? "").matchAll(/"([^"]*)"|(\S+)/g)) {
        if (m[1] !== undefined) {
            trozos.push(`"${m[1].replace(/"/g, '""')}"`);
        } else if (m[2] !== undefined) {
            // `^` (operador de columna) y los signos de sintaxis no son texto: se quitan. El `*` solo es válido al final
            // de una palabra (`factur*`): uno suelto (`*`), al principio (`*factura`) o en medio (`foo*bar`) se descarta,
            // y los operadores en mayúsculas (`AND`, `OR`, `NOT`, `NEAR`) van entrecomillados para que no rompan la consulta.
            let crudo = m[2].replace(/["'()+:\-^{}[\]]/g, " ");
            const prefijo = crudo.endsWith("*");
            crudo = crudo.replace(/\*/g, " ");
            const palabras = crudo.split(/\s+/).filter(Boolean);
            palabras.forEach((palabra, i) => {
                const segura = PALABRAS_FTS.has(palabra) ? `"${palabra}"` : palabra;
                trozos.push(prefijo && i === palabras.length - 1 ? `${segura}*` : segura);
            });
        }
    }
    return trozos.join(" ");
};

/** El id de una carpeta en el id de un mensaje: los 10 primeros del sha1 (el id interno que no sale de la API). */
export const corto = ruta => createHash("sha1").update(String(ruta)).digest("hex").slice(0, 10);
/** El id de un mensaje de IMAP: `<cuenta>.<corto de la carpeta>.<uid>`. */
export const idImap = (cuenta, ruta, uid) => `${cuenta}.${corto(ruta)}.${uid}`;
/** El id de un mensaje de Gmail: `<cuenta>.g.<id de Gmail>`. */
export const idGmail = (cuenta, gid) => `${cuenta}.g.${gid}`;
/**
 * Una cabecera de direcciones («Ana <ana@x>, Luis <luis@y>») como lista de `{ name, address }`. Aguanta nombres con comillas y con
 * coma (`"Pérez, Luis" <luis@x>`), direcciones sueltas, comentarios (`luis@x (Luis)`) y grupos (`Amigos: a@x, b@y;`): del grupo
 * quedan sus direcciones, sin la etiqueta, y uno vacío (`undisclosed-recipients:;`) no es nadie. Lo que no tiene `@` no es una
 * dirección y se descarta: antes salía como una «dirección» y acababa en la lista a la que se contesta.
 *
 * Con `invalidos` (una lista), lo que no era una dirección se apunta ahí en vez de perderse sin más: quien manda un correo quiere
 * saber que «pepe» no era una dirección, no que salió sin él.
 */
export function direccionesDeTexto(texto, invalidos = null) {
    // Las palabras codificadas (`=?UTF-8?B?…?=`) se esconden antes de partir (una coma o un ángulo dentro no cortan nada) y los
    // nombres salen decodificados y limpios: sin saltos de línea, sin controles y sin `<` ni `>` (un nombre no puede parecer una
    // dirección: la dirección va siempre aparte).
    const { texto: entrada, restaurar } = protegerPalabras(texto);
    const trozos = [];
    let actual = "";
    let comillas = false;
    let angulos = false;
    for (let i = 0; i < entrada.length; i += 1) {
        const c = entrada[i];
        if (c === "\\" && comillas && i + 1 < entrada.length) {
            actual += c + entrada[i + 1];
            i += 1;
            continue;
        }
        if (c === "\"") comillas = !comillas;
        else if (!comillas && c === "<") angulos = true;
        else if (!comillas && c === ">") angulos = false;
        if (!comillas && !angulos) {
            if (c === "," || c === ";") {
                trozos.push(actual);
                actual = "";
                continue;
            }
            // `Etiqueta:` (sin arroba antes): el principio de un grupo; la etiqueta no es una dirección ni un nombre.
            if (c === ":" && !actual.includes("@") && !actual.includes("<")) {
                actual = "";
                continue;
            }
        }
        actual += c;
    }
    trozos.push(actual);
    const sinComillas = nombre => nombreDeCabecera(restaurar(nombre.trim().replace(/^"(.*)"$/s, "$1").replace(/\\(.)/g, "$1")));
    return trozos
        .map(trozo => {
            const v = trozo.trim();
            if (!v) return null;
            const conAngulos = /^(.*?)<([^<>]*)>\s*$/s.exec(v);
            let resultado = null;
            if (conAngulos) {
                const address = direccionLimpia(conAngulos[2]);
                resultado = address.includes("@") ? { name: sinComillas(conAngulos[1]), address } : null;
            } else {
                const conComentario = /^(\S+@\S+?)\s*\((.*)\)$/s.exec(v);
                const address = (conComentario ? conComentario[1] : v).trim();
                resultado = address.includes("@") && !/\s/.test(address)
                    ? { name: conComentario ? nombreDeCabecera(restaurar(conComentario[2])) : "", address: direccionLimpia(address) }
                    : null;
            }
            if (!resultado) invalidos?.push(restaurar(v));
            return resultado;
        })
        .filter(Boolean);
}

/**
 * Una lista de direcciones que ya es una lista (de `{ name, address }` o de `{ nombre, correo }`) con los nombres decodificados y
 * limpios y las direcciones sin controles. Una entrada que es un texto («Ana <ana@x>») se parte con `direccionesDeTexto`.
 */
function limpiarListaDeDirecciones(lista) {
    const salida = [];
    for (const v of lista) {
        if (typeof v === "string") {
            salida.push(...direccionesDeTexto(v));
        } else if (v && typeof v === "object") {
            const copia = { ...v };
            for (const c of ["name", "nombre"]) if (typeof copia[c] === "string") copia[c] = nombreDeCabecera(copia[c]);
            for (const c of ["address", "correo"]) if (typeof copia[c] === "string") copia[c] = direccionLimpia(copia[c]);
            salida.push(copia);
        }
    }
    return salida;
}

/**
 * Lo que llega del proveedor en las cabeceras, **en claro y limpio** antes de guardarlo (RFC 2047): el asunto, el nombre y la
 * dirección del remitente, los nombres de `para`, `cc`, `cco` y `responder_a` y los nombres de los adjuntos. Se aplica a lo que
 * viene en la ficha (guardar o cambiar campos sueltos) y no toca lo que no viene. Idempotente salvo en el caso absurdo de un texto
 * ya decodificado que vuelve a parecer una palabra codificada.
 *
 * Un valor que no se entiende se deja como está: una cabecera mal formada **nunca** rompe la sincronización.
 */
export function normalizarCabeceras(m) {
    const o = { ...m };
    try {
        if (typeof o.asunto === "string") o.asunto = textoDeCabecera(o.asunto);
        if (typeof o.de_nombre === "string") o.de_nombre = nombreDeCabecera(o.de_nombre) || null;
        // La dirección del remitente solo pierde controles e invisibles: una copia antigua puede guardar aquí «Ana <ana@x>» entero
        // (el motor lo sabe leer) y quitarle los ángulos o los espacios la estropearía.
        if (typeof o.de_correo === "string") o.de_correo = limpiarCabecera(o.de_correo) || null;
        for (const campo of ["para", "cc", "cco", "responder_a"]) {
            const valor = o[campo];
            if (Array.isArray(valor)) o[campo] = limpiarListaDeDirecciones(valor);
            else if (typeof valor === "string" && valor.trim().startsWith("[")) {
                const lista = leerJson(valor, undefined);
                // Un JSON de lista, el de la propia copia: se limpia por dentro. Si no era JSON, es una cabecera cruda y la parte
                // `valoresDe` con `direccionesDeTexto`, que decodifica.
                if (Array.isArray(lista)) o[campo] = JSON.stringify(limpiarListaDeDirecciones(lista));
            }
        }
        if (o.adjuntos !== undefined && o.adjuntos !== null) {
            const lista = Array.isArray(o.adjuntos) ? o.adjuntos : typeof o.adjuntos === "string" ? leerJson(o.adjuntos, null) : null;
            if (Array.isArray(lista)) {
                const limpia = lista.map(a => (a && typeof a.nombre === "string" ? { ...a, nombre: textoDeCabecera(a.nombre) } : a));
                o.adjuntos = typeof o.adjuntos === "string" ? JSON.stringify(limpia) : limpia;
            }
        }
    } catch {
        return { ...m };
    }
    return o;
}

/** De qué cuenta es un id (o `null` si no tiene la forma de un id nuestro). */
export const cuentaDeId = id => {
    const m = /^([0-9a-f]{4,16})\.[^.\s]+(?:\.\d+)?$/.exec(String(id ?? ""));
    return m ? m[1] : null;
};

/**
 * Una búsqueda con la sintaxis de Gmail además del texto: `from:` `to:` `subject:` `has:attachment` `is:unread|read|starred`
 * `before:`/`after:` (AAAA-MM-DD o AAAA/MM/DD) `older_than:`/`newer_than:` (7d, 2m, 1y) `in:`/`label:` (una carpeta); también
 * `de:` `para:` `asunto:`. Lo que no es un operador conocido se busca como texto. Igual para todas las cuentas.
 */
export function interpretarConsulta(q, ahora = Date.now()) {
    const o = { texto: [], de: [], para: [], asunto: [] };
    const fecha = v => {
        const t = Date.parse(String(v).replace(/\//g, "-"));
        return Number.isFinite(t) ? t : undefined;
    };
    const relativo = v => {
        const m = String(v).match(/^(\d+)([dmy])$/i);
        return m ? ahora - Number(m[1]) * { d: DIA_MS, m: 30 * DIA_MS, y: 365 * DIA_MS }[m[2].toLowerCase()] : undefined;
    };
    for (const [, clave, valor, comillas, suelto] of String(q || "").matchAll(/(\w+):("[^"]*"|\S+)|"([^"]*)"|(\S+)/g)) {
        const v = valor?.replace(/^"|"$/g, "") ?? "";
        const k = clave?.toLowerCase();
        if (k === "from" || k === "de") o.de.push(v);
        else if (k === "to" || k === "para" || k === "cc") o.para.push(v);
        else if (k === "subject" || k === "asunto") o.asunto.push(v);
        else if (k === "has" && /^(attachment|adjuntos?)$/i.test(v)) o.adjuntos = true;
        else if (k === "is" && /^(unread|noleido|no-leido)$/i.test(v)) o.leido = false;
        else if (k === "is" && /^(read|leido)$/i.test(v)) o.leido = true;
        else if (k === "is" && /^(starred|destacado)$/i.test(v)) o.destacado = true;
        else if (k === "before" || k === "antes") o.hasta = fecha(v);
        else if (k === "after" || k === "despues") o.desde = fecha(v);
        else if (k === "older_than") o.hasta = relativo(v);
        else if (k === "newer_than") o.desde = relativo(v);
        else if (k === "in" || k === "label" || k === "en") o.carpeta = IN_GMAIL[v.toLowerCase()] || v;
        else o.texto.push(clave ? `${clave}:${v}` : (comillas ?? suelto));
    }
    return { ...o, texto: o.texto.filter(Boolean).join(" ") };
}

/** Un id de cuenta que se puede escribir en el catálogo y en un nombre de socket. */
const CUENTA_VALIDA = /^[0-9a-f]{4,16}$/;

/** Los campos de un mensaje, en el orden en que los escriben las sentencias de abajo. */
const CAMPOS = [
    "id", "cuenta", "hilo", "message_id", "referencias", "en_respuesta", "asunto", "de_nombre", "de_correo", "para", "cc", "cco",
    "fecha", "extracto", "leido", "destacado", "con_adjuntos", "tamano", "adjuntos", "carpetas",
    "ruta", "uid", "gid", "en_bandeja", "en_enviados", "en_borradores", "en_papelera", "en_spam", "cuerpo_ok", "actualizado",
    "id_c", "version", "responder_a"
];

/** Los de la lista y la ficha corta (lo que se enseña en una búsqueda): nada de cuerpos. */
const CAMPOS_LISTA = [
    "id", "id_c", "cuenta", "hilo", "asunto", "de_nombre", "de_correo", "para", "fecha", "extracto", "leido", "destacado",
    "con_adjuntos", "adjuntos", "carpetas", "en_bandeja", "en_enviados", "en_borradores", "en_papelera", "en_spam", "version"
];
/** Los mismos, más `cc`, para el barrido de subcadenas (mira las cabeceras con destinatarios y el cuerpo descomprimido). */
const CAMPOS_BARRIDO = [...CAMPOS_LISTA, "cc"];

const ESQUEMA = `
    CREATE TABLE IF NOT EXISTS cuentas (
        id TEXT PRIMARY KEY, correo TEXT NOT NULL, tipo TEXT NOT NULL, nombre TEXT, remitentes TEXT NOT NULL DEFAULT '[]',
        config TEXT NOT NULL DEFAULT '{}', orden INTEGER NOT NULL DEFAULT 0, creada INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS carpetas (
        cuenta TEXT NOT NULL, ruta TEXT NOT NULL, nombre TEXT NOT NULL, uso TEXT, separador TEXT,
        uid_validez INTEGER, uid_next INTEGER, mod_seq INTEGER, no_leidos INTEGER,
        PRIMARY KEY (cuenta, ruta)
    );
    CREATE TABLE IF NOT EXISTS mensajes (
        id TEXT PRIMARY KEY, cuenta TEXT NOT NULL, hilo TEXT NOT NULL, message_id TEXT, referencias TEXT, en_respuesta TEXT,
        asunto TEXT NOT NULL DEFAULT '', de_nombre TEXT, de_correo TEXT, para TEXT, cc TEXT, cco TEXT, fecha INTEGER NOT NULL,
        extracto TEXT NOT NULL DEFAULT '', leido INTEGER NOT NULL DEFAULT 1, destacado INTEGER NOT NULL DEFAULT 0,
        con_adjuntos INTEGER NOT NULL DEFAULT 0, tamano INTEGER,
        adjuntos TEXT NOT NULL DEFAULT '[]', carpetas TEXT NOT NULL DEFAULT '[]', ruta TEXT, uid INTEGER, gid TEXT,
        en_bandeja INTEGER NOT NULL DEFAULT 0, en_enviados INTEGER NOT NULL DEFAULT 0, en_borradores INTEGER NOT NULL DEFAULT 0,
        en_papelera INTEGER NOT NULL DEFAULT 0, en_spam INTEGER NOT NULL DEFAULT 0,
        cuerpo_ok INTEGER NOT NULL DEFAULT 0, actualizado INTEGER NOT NULL,
        id_c TEXT, version INTEGER NOT NULL DEFAULT 0, responder_a TEXT
    );
    CREATE INDEX IF NOT EXISTS mensajes_fecha ON mensajes(cuenta, fecha DESC);
    -- El cuerpo de los mensajes, aparte (partición vertical): la tabla de mensajes se queda con lo que se lista y se filtra,
    -- y el cuerpo de texto y el html viven aquí, comprimidos con gzip (BLOB). Una lista no lee esta tabla: solo lo hace
    -- leer y el hilo (y la búsqueda por subcadena). Es la misma base, sin trigramas en disco.
    CREATE TABLE IF NOT EXISTS mensajes_cuerpo (
        id TEXT PRIMARY KEY, texto BLOB, html BLOB
    );
    CREATE INDEX IF NOT EXISTS mensajes_hilo ON mensajes(hilo, fecha);
    CREATE INDEX IF NOT EXISTS mensajes_ruta ON mensajes(cuenta, ruta, uid);
    CREATE INDEX IF NOT EXISTS mensajes_gid ON mensajes(cuenta, gid);
    CREATE INDEX IF NOT EXISTS mensajes_bandeja ON mensajes(en_bandeja, fecha DESC);
    CREATE TABLE IF NOT EXISTS reglas (
        id TEXT PRIMARY KEY, nombre TEXT NOT NULL, activa INTEGER NOT NULL DEFAULT 1, cuenta TEXT,
        si TEXT NOT NULL DEFAULT '{}', hacer TEXT NOT NULL DEFAULT '{}', orden INTEGER NOT NULL DEFAULT 0, creada INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cola (
        id INTEGER PRIMARY KEY AUTOINCREMENT, cuenta TEXT NOT NULL, accion TEXT NOT NULL, argumentos TEXT NOT NULL DEFAULT '{}',
        creada INTEGER NOT NULL, intentos INTEGER NOT NULL DEFAULT 0, cuando INTEGER NOT NULL, ultimo_error TEXT, hecha INTEGER,
        tomada INTEGER, sin_confirmar INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS cola_pendiente ON cola(hecha, cuando);
    CREATE TABLE IF NOT EXISTS eventos (
        id INTEGER PRIMARY KEY AUTOINCREMENT, hora INTEGER NOT NULL, tipo TEXT NOT NULL, cuenta TEXT, datos TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS estado (clave TEXT PRIMARY KEY, valor TEXT);
    -- La idempotencia del contrato (§5): repetir la misma clave en 24 h devuelve la misma respuesta sin repetir el efecto.
    -- La clave es (clave, sujeto, **acción**): la misma clave en dos acciones distintas no devuelve la respuesta de la otra
    -- (auditoría del PR #2, punto 3.2). La columna se llama "ruta" desde la primera versión del esquema, pero lo que guarda es la
    -- acción, no la ruta con la que se pidió: POST /enviar y POST /acciones/enviar son la misma acción y comparten clave
    -- (comprobación del PR #2, 3.1). Y el estado deja reservar la clave antes de tocar el motor ("en_curso"), que es lo que
    -- impide que dos peticiones a la vez hagan el efecto dos veces (punto 1.1a).
    -- La columna "envio" ata la reserva al envío que creó: si el proceso se muere después de crear el envío, repetir la misma
    -- clave devuelve **aquel** envío en vez de crear otro (comprobación del PR #2, 3.4). La clave y su envío se escriben en la
    -- misma transacción (guardarEnvioConClave), así que entre las dos no hay ninguna ventana (3.2).
    CREATE TABLE IF NOT EXISTS idempotencia (
        clave TEXT NOT NULL, sujeto TEXT NOT NULL, ruta TEXT NOT NULL DEFAULT '', creada INTEGER NOT NULL,
        estado TEXT NOT NULL DEFAULT 'hecha', respuesta TEXT, codigo INTEGER NOT NULL DEFAULT 200, envio TEXT,
        PRIMARY KEY (clave, sujeto, ruta)
    );
    CREATE INDEX IF NOT EXISTS idempotencia_creada ON idempotencia(creada);
    -- Los envíos con su retención (para poder deshacerlos) y su comprobación con el proveedor cuando el resultado es dudoso.
    -- «aceptado» es el proveedor diciendo que sí (el 250 del SMTP, el 200 de la API de Gmail): en cuanto vale 1, ese envío
    -- **salió** y no se vuelve a mandar nunca, pase lo que pase con la copia en Enviados (comprobación del PR #2, 2.1).
    -- «miradas» cuenta las veces que se ha buscado en Enviados un envío dudoso: son las que deciden si ya se puede dar por
    -- «no está» y dejarlo para que su dueño decida, o si el proveedor no deja comprobarlo y hay que dejar de insistir (2.5).
    -- «idem» es la Idempotency-Key que creó el envío (sujeto y clave, en JSON): con ella se reconoce el envío de una clave aunque
    -- su reserva se quedara sin atar, y el reintento devuelve **aquel** en vez de mandar otro correo (comprobación del PR #2, 3.2).
    CREATE TABLE IF NOT EXISTS envios (
        id TEXT PRIMARY KEY, cuenta TEXT NOT NULL, id_c TEXT, version INTEGER, message_id TEXT, estado TEXT NOT NULL,
        retiene_hasta INTEGER NOT NULL DEFAULT 0, creado INTEGER NOT NULL, actualizado INTEGER NOT NULL,
        intentos INTEGER NOT NULL DEFAULT 0, error TEXT, comprobado INTEGER NOT NULL DEFAULT 0,
        aceptado INTEGER NOT NULL DEFAULT 0, miradas INTEGER NOT NULL DEFAULT 0, datos TEXT NOT NULL DEFAULT '{}', idem TEXT
    );
    CREATE INDEX IF NOT EXISTS envios_estado ON envios(estado, retiene_hasta);
    -- El índice de «idem» lo crea la migración 9, no esto: una base de antes de esa versión no tiene la columna todavía, y el
    -- esquema se ejecuta antes de migrar.
    -- Las versiones de un borrador: una edición vieja no pisa una nueva, y se sabe qué pasó con las demás.
    CREATE TABLE IF NOT EXISTS borradores (
        id_c TEXT PRIMARY KEY, cuenta TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, estado TEXT NOT NULL DEFAULT 'borrador',
        id TEXT, actualizado INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS borradores_versiones (
        id_c TEXT NOT NULL, version INTEGER NOT NULL, creada INTEGER NOT NULL, asunto TEXT, dato TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (id_c, version)
    );
    -- Los testigos (state) del consentimiento OAuth: de un solo uso, de vida corta y atados a la cuenta que empezó la
    -- autorización. La vuelta del consentimiento es una ruta pública (contrato §3) y llega del navegador sin sesión: esto es lo que
    -- impide que sirva un enlace de otra instalación, uno repetido o uno viejo.
    CREATE TABLE IF NOT EXISTS oauth_estados (
        estado TEXT PRIMARY KEY, cuenta TEXT NOT NULL, proveedor TEXT, verificador TEXT, creado INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS oauth_estados_creado ON oauth_estados(creado);`;

/**
 * Las migraciones del esquema, una por versión: la que está en el índice n pasa la base de la versión n a la n + 1, y cada una
 * se ejecuta en su transacción (con `PRAGMA user_version` apuntando ya la nueva al acabar). Antes no había ninguna: el esquema se
 * creaba con `CREATE TABLE IF NOT EXISTS` y una base vieja no se enteraba de una columna nueva, así que los datos reales se
 * habrían acumulado sin manera de cambiarlos (auditoría del 2026-11-30).
 *
 * Una base nueva nace en la última versión (`ESQUEMA` ya trae todo lo de la 1); una que ya existe va pasando por los pasos que
 * le faltan, una sola vez.
 */
const MIGRACIONES = [
    // 0 → 1: el esquema de la primera prueba, tal cual (lo crea `ESQUEMA`). Solo pone la versión, para que la siguiente sepa de
    // dónde parte.
    () => { },
    // 1 → 2: los ids del contrato (§6) y las versiones de los borradores. Una base del prototipo ya tenía `user_version` 1, así que
    // esta es la que le pone `id_c` y lo rellena; una base nueva nace con las columnas y no tiene filas que rellenar.
    db => {
        const columnas = new Set(db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
        if (!columnas.has("id_c")) db.exec("ALTER TABLE mensajes ADD COLUMN id_c TEXT");
        if (!columnas.has("version")) db.exec("ALTER TABLE mensajes ADD COLUMN version INTEGER NOT NULL DEFAULT 0");
        db.exec("CREATE UNIQUE INDEX IF NOT EXISTS mensajes_id_c ON mensajes(id_c)");
        // Relleno: los mensajes que ya estaban se quedan con el id que les toca por su `Message-ID` (o por el sustituto del
        // contrato), y no cambia nunca más. Una base vieja que no tenga ya estas columnas no tiene filas que rellenar.
        const conId = new Set(db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
        if (!["id", "cuenta", "message_id", "fecha", "de_correo", "asunto"].every(c => conId.has(c))) return;
        const filas = db.prepare("SELECT id, cuenta, message_id, fecha, de_correo, asunto FROM mensajes WHERE id_c IS NULL").all();
        const poner = db.prepare("UPDATE mensajes SET id_c = ? WHERE id = ?");
        for (const f of filas) {
            poner.run(
                idDeCorreo({ messageId: f.message_id, cuenta: f.cuenta, fecha: f.fecha, de: f.de_correo, asunto: f.asunto }),
                f.id
            );
        }
    },
    // 2 → 3: la idempotencia lleva la **ruta** en la clave y un estado que deja reservarla antes de hacer el efecto (auditoría del
    // PR #2, puntos 1.1a y 3.2). Lo que había guardado se conserva, con la ruta vacía: una respuesta vieja sigue valiendo para su
    // clave y su sujeto, que es todo lo que se sabía de ella.
    db => {
        db.exec(`CREATE TABLE idempotencia_nueva (
            clave TEXT NOT NULL, sujeto TEXT NOT NULL, ruta TEXT NOT NULL DEFAULT '', creada INTEGER NOT NULL,
            estado TEXT NOT NULL DEFAULT 'hecha', respuesta TEXT, codigo INTEGER NOT NULL DEFAULT 200,
            PRIMARY KEY (clave, sujeto, ruta)
        )`);
        db.exec(`INSERT INTO idempotencia_nueva (clave, sujeto, ruta, creada, estado, respuesta, codigo)
                 SELECT clave, sujeto, '', creada, 'hecha', respuesta, codigo FROM idempotencia`);
        db.exec("DROP TABLE idempotencia");
        db.exec("ALTER TABLE idempotencia_nueva RENAME TO idempotencia");
        db.exec("CREATE INDEX IF NOT EXISTS idempotencia_creada ON idempotencia(creada)");
    },
    // 3 → 4: los testigos del consentimiento OAuth en su tabla, de un solo uso y con su `verificador` de PKCE. Antes iban en
    // `estado` como `oauth:estado:<state>` y no se podaban nunca (auditoría del PR #2, puntos 1.3 y 3.8), así que se tiran: un
    // consentimiento a medias se empieza otra vez.
    db => {
        db.exec(`CREATE TABLE IF NOT EXISTS oauth_estados (
            estado TEXT PRIMARY KEY, cuenta TEXT NOT NULL, proveedor TEXT, verificador TEXT, creado INTEGER NOT NULL
        )`);
        db.exec("CREATE INDEX IF NOT EXISTS oauth_estados_creado ON oauth_estados(creado)");
        db.exec("DELETE FROM estado WHERE clave LIKE 'oauth:estado:%'");
    },
    // 4 → 5: el `c_` es único **por cuenta**, no en toda la copia (auditoría del PR #2, punto 2.1). El mismo `Message-ID` puede
    // estar en dos buzones (un Cco, una lista), y con el índice único de antes la segunda pasada borraba la fila de la primera.
    db => {
        db.exec("DROP INDEX IF EXISTS mensajes_id_c");
        // Una base muy vieja (la del prototipo) no tiene todavía la columna: la puso la migración 1 → 2, que va antes que esta; si
        // por lo que sea no está, no hay nada que limpiar.
        const columnas = new Set(db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
        if (columnas.has("id_c")) {
            // Si una base vieja tuviera dos filas iguales dentro de la misma cuenta, se queda la última (no había forma de que
            // pasara, pero crear el índice con una base así fallaría y la base no abriría).
            db.exec(`DELETE FROM mensajes WHERE id_c IS NOT NULL AND rowid NOT IN (
                SELECT MAX(rowid) FROM mensajes WHERE id_c IS NOT NULL GROUP BY cuenta, id_c
            )`);
        }
        db.exec("CREATE UNIQUE INDEX IF NOT EXISTS mensajes_cuenta_id_c ON mensajes(cuenta, id_c)");
    },
    // 5 → 6: el envío apunta que el proveedor **ya lo aceptó** (el `250`) y cuántas veces se ha mirado en Enviados. Sin eso, un
    // proceso que se muere entre el `250` y la copia en Enviados dejaba un envío que se creía «dudoso» y se volvía a mandar
    // (comprobación del PR #2, 2.1 y 2.2). Los envíos que ya estaban se quedan en `aceptado = 0`: no se puede saber.
    db => {
        const columnas = new Set(db.prepare("PRAGMA table_info(envios)").all().map(c => c.name));
        if (!columnas.has("aceptado")) db.exec("ALTER TABLE envios ADD COLUMN aceptado INTEGER NOT NULL DEFAULT 0");
        if (!columnas.has("miradas")) db.exec("ALTER TABLE envios ADD COLUMN miradas INTEGER NOT NULL DEFAULT 0");
    },
    // 6 → 7: los dos rincones del `c_` que la comprobación del PR #2 dejó a la vista (2.4 y 2.8).
    //
    // - **El alfabeto**: una base creada por una compilación de antes de pasar al base32 de Crockford tiene `c_` con letras que
    //   el contrato no admite (`i`, `l`, `o`, `u`). Se recalculan con la derivación del §6 (por su `Message-ID`, o por el
    //   sustituto si no lo tiene), que es la misma que les habría tocado naciendo hoy. Si dos filas de la misma cuenta acaban
    //   con el mismo `c_`, **se quedan las dos**: desde esta versión el índice no es único y son dos correos que el §6 llama
    //   igual (comprobación del PR #2, 3.5: este comentario describía el borrado que ya no hace).
    // - **Un `c_` puede repetirse dentro de una cuenta**: el sustituto del §6 (cuenta + fecha + remitente + asunto) hace que dos
    //   correos distintos caídos en el mismo segundo sean «el mismo id». Antes el índice único obligaba a borrar uno de los dos
    //   —se perdía un correo—; ahora se quedan los dos, con el `c_` que les da el contrato, y la API dice cuál es cuál por su
    //   copia. El índice pasa a no ser único, que es lo que hacía de verdugo.
    db => {
        db.exec("DROP INDEX IF EXISTS mensajes_id_c");
        db.exec("DROP INDEX IF EXISTS mensajes_cuenta_id_c");
        const columnas = new Set(db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
        // Una base muy vieja (la del prototipo) no tiene columnas ni `c_`: no hay nada que recalcular.
        const paraRecalcular = ["id", "cuenta", "id_c", "message_id", "fecha", "de_correo", "asunto"];
        if (paraRecalcular.every(c => columnas.has(c))) {
            const filas = db.prepare("SELECT rowid AS fila, id, cuenta, id_c, message_id, fecha, de_correo, asunto FROM mensajes").all();
            const poner = db.prepare("UPDATE mensajes SET id_c = ? WHERE rowid = ?");
            for (const f of filas) {
                if (esIdCorreo(f.id_c)) continue;
                poner.run(
                    idDeCorreo({ messageId: f.message_id, cuenta: f.cuenta, fecha: f.fecha, de: f.de_correo, asunto: f.asunto }),
                    f.fila
                );
            }
            // Si al recalcular dos filas de la misma cuenta acaban con el mismo `c_`, se quedan **las dos**: son dos correos que el
            // §6 llama igual, y desde esta versión el índice no es único. Antes se borraba la primera y se perdía un correo en
            // silencio (comprobación del PR #2, 3.6).
        }
        db.exec("CREATE INDEX IF NOT EXISTS mensajes_cuenta_id_c ON mensajes(cuenta, id_c)");
    },
    // 7 → 8: la `Idempotency-Key` se ata al envío que creó. Sin eso, una petición que reservó la clave y se murió después de
    // mandar (dejando la reserva abandonada a los cinco minutos) dejaba que el reintento del cliente creara **otro** envío con
    // otro `Message-ID`, y el correo salía dos veces (comprobación del PR #2, 3.4). Lo que estaba apuntado se queda sin envío:
    // de las claves viejas no se sabe a qué envío correspondían.
    db => {
        const columnas = new Set(db.prepare("PRAGMA table_info(idempotencia)").all().map(c => c.name));
        if (!columnas.has("envio")) db.exec("ALTER TABLE idempotencia ADD COLUMN envio TEXT");
    },
    // 8 → 9: el envío se queda con la Idempotency-Key que lo creó (`idem`), y la clave se ata a él en la misma transacción
    // (comprobación del PR #2, 3.1 y 3.2). Con la clave en la fila, el reintento reconoce el envío que ya hizo aunque la reserva
    // se quedara sin apuntarlo: lo que dejaban una caída entre las dos escrituras de la versión de antes o una base migrada. Los
    // envíos que ya estaban se quedan sin `idem`: de las claves viejas no se sabe a qué envío correspondían.
    db => {
        const columnas = new Set(db.prepare("PRAGMA table_info(envios)").all().map(c => c.name));
        if (!columnas.has("idem")) db.exec("ALTER TABLE envios ADD COLUMN idem TEXT");
        db.exec("CREATE INDEX IF NOT EXISTS envios_idem ON envios(idem)");
    },
    // 9 → 10: el `Reply-To` de cada correo (`responder_a`, una lista de direcciones en JSON), que hasta ahora no se guardaba y sin el
    // cual «responder» no sabe a quién va. `NULL` es «no se sabe» (las copias de antes: `preparar` lo pregunta al proveedor la
    // primera vez y lo deja apuntado) y `[]`, «el correo no lo trae».
    db => {
        const columnas = new Set(db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
        if (!columnas.has("responder_a")) db.exec("ALTER TABLE mensajes ADD COLUMN responder_a TEXT");
    },
    // 10 → 11: las cabeceras de lo ya guardado, en claro (RFC 2047). Hasta ahora la copia guardaba `de`, `para`, `cc` y `responder_a`
    // **sin decodificar** (`=?UTF-8?B?TWFtw6E=?=`) y el asunto solo se arreglaba al bajar el cuerpo. Se corrigen aquí, **sin volver a
    // bajar el correo**: el asunto, el nombre del remitente, los nombres de las listas de direcciones y los de los adjuntos. Los
    // `c_` no se tocan (ni `id_c` ni `message_id`: el contrato los fija al entrar).
    //
    // El índice de búsqueda no se toca aquí: la migración siguiente (11 → 12) lo rehace entero con el tokenizer de palabras, así
    // que no hace falta reescribirlo dos veces.
    //
    // Una fila que no se entiende se deja como está, y una cabecera mal formada no tira la migración.
    db => {
        const columnas = new Set(db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
        const necesarias = ["asunto", "de_nombre", "de_correo", "para", "cc", "cco", "responder_a", "adjuntos"];
        if (!necesarias.every(c => columnas.has(c))) return;
        const leer = db.prepare(`SELECT rowid AS fila, ${necesarias.join(", ")} FROM mensajes WHERE rowid > ? ORDER BY rowid LIMIT 500`);
        const poner = db.prepare(`UPDATE mensajes SET ${necesarias.map(c => `${c} = ?`).join(", ")} WHERE rowid = ?`);
        /** Una lista de direcciones guardada: JSON de lista → limpia; cabecera cruda → se parte; `""`/`NULL` → como estaba. */
        const direcciones = valor => {
            if (typeof valor !== "string" || !valor.trim()) return valor;
            const lista = leerJson(valor, undefined);
            return JSON.stringify(Array.isArray(lista) ? limpiarListaDeDirecciones(lista) : direccionesDeTexto(valor));
        };
        let desde = 0;
        for (;;) {
            const filas = leer.all(desde);
            if (!filas.length) break;
            for (const f of filas) {
                desde = f.fila;
                let nueva;
                try {
                    nueva = {
                        asunto: typeof f.asunto === "string" ? textoDeCabecera(f.asunto) : f.asunto,
                        de_nombre: typeof f.de_nombre === "string" ? (nombreDeCabecera(f.de_nombre) || null) : f.de_nombre,
                        de_correo: typeof f.de_correo === "string" ? (limpiarCabecera(f.de_correo) || null) : f.de_correo,
                        para: direcciones(f.para), cc: direcciones(f.cc), cco: direcciones(f.cco), responder_a: direcciones(f.responder_a),
                        adjuntos: normalizarCabeceras({ adjuntos: f.adjuntos }).adjuntos
                    };
                } catch {
                    nueva = null;
                }
                if (nueva) {
                    const cambia = Object.keys(nueva).some(c => nueva[c] !== f[c]);
                    if (cambia) poner.run(nueva.asunto, nueva.de_nombre, nueva.de_correo, nueva.para, nueva.cc, nueva.cco, nueva.responder_a, nueva.adjuntos, f.fila);
                }
            }
        }
    },
    // 11 → 12: el cuerpo sale de `mensajes` a `mensajes_cuerpo` (comprimido con gzip) y el índice pasa de trigram a un FTS5 de
    // palabras (`unicode61 remove_diacritics 2`, contentless). Así la tabla que se lista y se filtra se queda sin los cuerpos (que
    // no se leen al listar) y la búsqueda de palabras encuentra «IA», «CV» o «PR» —de una a dos letras—, varias palabras en
    // cualquier orden, frases entre comillas y prefijos (`factur*`).
    //
    // - Una base nueva nace ya sin las columnas de cuerpo (`ESQUEMA`) y con su `mensajes_cuerpo` vacío: este paso no tiene nada que
    //   mover, y su índice FTS5 se crea después, en `abrirAlmacen`, ya con el tokenizer nuevo.
    // - Una base vieja tiene `cuerpo_texto`/`cuerpo_html` en `mensajes` y un FTS5 de trigram: se copian los cuerpos (comprimiéndolos),
    //   se quitan las columnas y se rehace el índice de palabras, con el cuerpo ya leído de `mensajes_cuerpo`.
    db => {
        db.exec(`CREATE TABLE IF NOT EXISTS mensajes_cuerpo (
            id TEXT PRIMARY KEY, texto BLOB, html BLOB
        )`);
        const columnas = new Set(db.prepare("PRAGMA table_info(mensajes)").all().map(c => c.name));
        const tieneCuerpo = columnas.has("cuerpo_texto") || columnas.has("cuerpo_html");
        if (tieneCuerpo) {
            const leer = db.prepare("SELECT rowid AS fila, id, cuerpo_texto, cuerpo_html FROM mensajes WHERE rowid > ? ORDER BY rowid LIMIT 500");
            const poner = db.prepare("INSERT OR IGNORE INTO mensajes_cuerpo (id, texto, html) VALUES (?, ?, ?)");
            let desde = 0;
            for (;;) {
                const filas = leer.all(desde);
                if (!filas.length) break;
                for (const f of filas) {
                    desde = f.fila;
                    if (f.cuerpo_texto == null && f.cuerpo_html == null) continue;
                    poner.run(f.id, comprimirCuerpo(f.cuerpo_texto), comprimirCuerpo(f.cuerpo_html));
                }
            }
            // Sin los cuerpos, la tabla solo guarda lo que se lista y se filtra. (SQLite 3.35+, la que trae Node 22.5+.)
            if (columnas.has("cuerpo_texto")) db.exec("ALTER TABLE mensajes DROP COLUMN cuerpo_texto");
            if (columnas.has("cuerpo_html")) db.exec("ALTER TABLE mensajes DROP COLUMN cuerpo_html");
        }
        // El índice FTS5: si la base vieja traía el de trigram, se tira y se rehace con el tokenizer de palabras. Si no lo traía
        // (base nueva), no hay nada que rehacer: lo crea `abrirAlmacen`.
        const hayFts = db.prepare("SELECT 1 AS hay FROM sqlite_master WHERE name = 'mensajes_fts'").get() !== undefined;
        if (hayFts) {
            db.exec("DROP TABLE mensajes_fts");
            db.exec(`CREATE VIRTUAL TABLE mensajes_fts USING fts5(texto, tokenize="unicode61 remove_diacritics 2", content="", contentless_delete=1)`);
            const leer = db.prepare("SELECT rowid AS fila, id, asunto, de_nombre, de_correo, para, cc, extracto FROM mensajes WHERE rowid > ? ORDER BY rowid LIMIT 500");
            const cuerpoDe = db.prepare("SELECT texto FROM mensajes_cuerpo WHERE id = ?");
            const ponerAsiento = db.prepare("INSERT INTO mensajes_fts (rowid, texto) VALUES (?, ?)");
            let desde = 0;
            for (;;) {
                const filas = leer.all(desde);
                if (!filas.length) break;
                for (const f of filas) {
                    desde = f.fila;
                    const cuerpo = descomprimirCuerpo(cuerpoDe.get(f.id)?.texto);
                    ponerAsiento.run(f.fila, textoDeIndice(f.asunto, f.de_nombre, f.de_correo, f.para, f.cc, f.extracto, cuerpo));
                }
            }
        }
    }
];
/** La versión del esquema que escribe esta compilación. */
export const VERSION_ESQUEMA = MIGRACIONES.length;

/**
 * Abre (y crea si hace falta) el almacén. `ruta` es el fichero `.db`; los adjuntos se guardan al lado, en `adjuntos/`.
 *
 * Todo lo que escribe lo hace en una transacción; `DatabaseSync` es síncrono, así que no hay dos escrituras a la vez dentro del
 * proceso y el fichero no se queda a medias.
 */
export function abrirAlmacen({ ruta, log = () => {} }) {
    if (typeof ruta !== "string" || !ruta) throw new Error("abrirAlmacen: falta la ruta de la base");
    mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(ruta);
    // Lo primero de todo, el `busy_timeout`: todo lo que sigue **escribe** en la cabecera de la base (los `PRAGMA`), y sin esto dos
    // servicios que arrancan a la vez sobre la misma base (un reinicio del sistema, un despliegue) se caían al abrir con
    // «database is locked», sin esperar a que el otro soltara (comprobación del PR #2, 3.5).
    db.exec("PRAGMA busy_timeout = 5000");
    // `auto_vacuum = INCREMENTAL` se pide ANTES de crear ninguna tabla: en una base nueva queda escrito en su cabecera desde el
    // primer arranque, así que el fichero devuelve el sitio de lo borrado (la poda de eventos y de correo viejo) sin crecer para
    // siempre. En una que ya existe y nació con `auto_vacuum = NONE` el `PRAGMA` solo vale después de un `VACUUM`, así que se
    // avisa: con datos reales dentro, lo limpio es estrenar base (el documento del prototipo dice cómo).
    const vacia = Number(db.prepare("SELECT count(*) AS n FROM sqlite_master").get()?.n ?? 0) === 0;
    db.exec("PRAGMA auto_vacuum = INCREMENTAL");
    if (!vacia && Number(db.prepare("PRAGMA auto_vacuum").get()?.auto_vacuum ?? 0) !== 2) {
        log("la base ya existía sin auto_vacuum: se aplicará tras un VACUUM (o se borra y se vuelve a sincronizar)", { ruta });
    }
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON");
    // Mantener el fichero a raya (más allá del `auto_vacuum`): el WAL no crece sin límite y la caché de páginas no se come toda la
    // memoria del servicio.
    db.exec("PRAGMA journal_size_limit = 33554432; PRAGMA cache_size = -16000");
    // La base y sus ficheros del WAL, del usuario del servicio y de nadie más (0600): ahí va la copia de todo el correo. En NixOS lo
    // tapa `UMask`, pero en Docker y a mano nacía 0644 (auditoría del PR #2, punto 3.5).
    soloElDueno(ruta);
    db.exec(ESQUEMA);
    migrar();

    let fts = true;
    try {
        // Índice de **palabras** (no trigram): `unicode61` con `remove_diacritics 2` (acentos fuera) y contentless, para no
        // guardar el texto dos veces. La búsqueda estricta usa esto; la de subcadena, no (lee los cuerpos al vuelo).
        db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS mensajes_fts USING fts5(texto, tokenize="unicode61 remove_diacritics 2", content="", contentless_delete=1)`);
    } catch (e) {
        fts = false;
        log("SQLite sin FTS5: la búsqueda va por LIKE", { error: e.message });
    }

    const preparado = new Map();
    /** Una sentencia preparada (se guardan: el sincronizador repite mucho). */
    const sql = consulta => {
        let s = preparado.get(consulta);
        if (!s) {
            s = db.prepare(consulta);
            preparado.set(consulta, s);
        }
        return s;
    };
    /**
     * Pone el esquema al día con `PRAGMA user_version`: una base nueva (versión 0 y `ESQUEMA` recién creado) nace en la última,
     * y una que ya existe pasa por las migraciones que le faltan, una transacción por paso. Si la versión es más nueva que esta
     * compilación (se volvió a una versión anterior del servicio), no se toca nada: se avisa, porque bajar el esquema solo se
     * hace a mano y con copia.
     */
    function migrar() {
        const actual = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
        if (actual > VERSION_ESQUEMA) {
            log("la base es de un esquema más nuevo que este código: no se migra (¿volviste a una versión anterior?)", {
                version: actual, esperada: VERSION_ESQUEMA
            });
            return;
        }
        for (let version = actual; version < VERSION_ESQUEMA; version++) {
            db.exec("BEGIN");
            try {
                MIGRACIONES[version](db);
                db.exec(`PRAGMA user_version = ${version + 1}`);
                db.exec("COMMIT");
            } catch (e) {
                try {
                    db.exec("ROLLBACK");
                } catch {
                    /* ya estaba deshecha */
                }
                log("no pude migrar el esquema de la base", { de: version, a: version + 1, error: e.message });
                throw e;
            }
            log("esquema de la base migrado", { de: version, a: version + 1 });
        }
    }

    /**
     * Una escritura en su transacción; si algo falla, no queda nada a medias. Empieza con **`BEGIN IMMEDIATE`** y no con el
     * `BEGIN` diferido: estas transacciones leen y después escriben, y en SQLite subir el cerrojo a mitad devuelve `SQLITE_BUSY`
     * **sin esperar** al `busy_timeout`, así que dos procesos sobre la misma base se estorbaban (`400 database is locked`, 3 de 60
     * escrituras —comprobación del PR #2, 3.5—). Con `IMMEDIATE` el cerrojo se toma al empezar y, si lo tiene otro, se espera.
     */
    const enTransaccion = fn => {
        db.exec("BEGIN IMMEDIATE");
        try {
            const r = fn();
            db.exec("COMMIT");
            return r;
        } catch (e) {
            try {
                db.exec("ROLLBACK");
            } catch {
                /* ya estaba deshecha */
            }
            throw e;
        }
    };

    // --- cuentas -----------------------------------------------------------------------------------------------------

    /** Las cuentas, en el orden en que se añadieron. `config` y `remitentes` vuelven ya como objetos. */
    const cuentas = () =>
        sql("SELECT * FROM cuentas ORDER BY orden, creada").all().map(fila => ({
            ...fila,
            remitentes: leerJson(fila.remitentes, []),
            config: leerJson(fila.config, {})
        }));

    /** Crea o actualiza una cuenta (el id manda). Devuelve la cuenta guardada. */
    const guardarCuenta = cuenta => {
        if (!CUENTA_VALIDA.test(cuenta?.id ?? "")) throw new Error(`cuenta sin id válido: ${JSON.stringify(cuenta?.id)}`);
        const ahora = Date.now();
        const previa = sql("SELECT orden, creada FROM cuentas WHERE id = ?").get(cuenta.id);
        sql(
            `INSERT INTO cuentas (id, correo, tipo, nombre, remitentes, config, orden, creada) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET correo = excluded.correo, tipo = excluded.tipo, nombre = excluded.nombre,
                 remitentes = excluded.remitentes, config = excluded.config, orden = excluded.orden`
        ).run(
            cuenta.id, String(cuenta.correo ?? ""), String(cuenta.tipo ?? ""), cuenta.nombre ?? null,
            JSON.stringify(cuenta.remitentes ?? []), JSON.stringify(cuenta.config ?? {}),
            Number.isFinite(cuenta.orden) ? cuenta.orden : (previa?.orden ?? 0), previa?.creada ?? ahora
        );
        return cuentas().find(c => c.id === cuenta.id);
    };

    /** Quita una cuenta y todo lo suyo (mensajes, carpetas, eventos). No toca el correo del proveedor. */
    const borrarCuenta = id =>
        enTransaccion(() => {
            for (const m of sql("SELECT rowid AS fila FROM mensajes WHERE cuenta = ?").all(id)) borrarIndice(m.fila);
            sql("DELETE FROM mensajes_cuerpo WHERE id IN (SELECT id FROM mensajes WHERE cuenta = ?)").run(id);
            sql("DELETE FROM mensajes WHERE cuenta = ?").run(id);
            sql("DELETE FROM carpetas WHERE cuenta = ?").run(id);
            sql("DELETE FROM cuentas WHERE id = ?").run(id);
        });

    // --- carpetas ----------------------------------------------------------------------------------------------------

    /** Las carpetas de una cuenta (o de todas), con su uso y sus contadores del proveedor. */
    const carpetas = cuenta =>
        (cuenta
            ? sql("SELECT * FROM carpetas WHERE cuenta = ? ORDER BY ruta").all(cuenta)
            : sql("SELECT * FROM carpetas ORDER BY cuenta, ruta").all()
        ).map(f => ({ ...f, uso: f.uso ?? null }));

    /** Guarda la ficha de una carpeta sin pisar lo que no se le da (uidValidez, uidNext, modSeq, noLeidos). */
    const guardarCarpeta = (cuenta, ficha) => {
        const previa = sql("SELECT * FROM carpetas WHERE cuenta = ? AND ruta = ?").get(cuenta, ficha.ruta) ?? {};
        const valor = (clave, porDefecto = null) => {
            const v = clave in ficha ? ficha[clave] : (previa[clave] ?? porDefecto);
            return v === undefined ? null : v;
        };
        sql(
            `INSERT INTO carpetas (cuenta, ruta, nombre, uso, separador, uid_validez, uid_next, mod_seq, no_leidos)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(cuenta, ruta) DO UPDATE SET nombre = excluded.nombre, uso = excluded.uso, separador = excluded.separador,
                 uid_validez = excluded.uid_validez, uid_next = excluded.uid_next, mod_seq = excluded.mod_seq, no_leidos = excluded.no_leidos`
        ).run(
            cuenta, ficha.ruta, ficha.nombre ?? ficha.ruta, valor("uso"), valor("separador"), valor("uid_validez"),
            valor("uid_next"), valor("mod_seq"), valor("no_leidos")
        );
    };

    const borrarCarpeta = (cuenta, ruta) => sql("DELETE FROM carpetas WHERE cuenta = ? AND ruta = ?").run(cuenta, ruta);

    /** La ruta de la carpeta que hace de `uso` en una cuenta (Recibidos, Enviados…), o `null`. */
    const rutaDeUso = (cuenta, uso) => sql("SELECT ruta FROM carpetas WHERE cuenta = ? AND uso = ? ORDER BY ruta LIMIT 1").get(cuenta, uso)?.ruta ?? null;

    // --- mensajes ----------------------------------------------------------------------------------------------------

    /** Del mensaje a la fila de SQLite: los booleanos se calculan aquí y los adjuntos y las carpetas van en JSON. */
    function valoresDe(m) {
        // `carpetas`, `adjuntos`, `para`… pueden venir como lista (lo normal) o ya en JSON (al cambiar un campo suelto).
        const listaDe = v => (Array.isArray(v) ? v : typeof v === "string" ? leerJson(v, []) : null);
        const carpetas = listaDe(m.carpetas)?.filter(Boolean) ?? null;
        const adjuntos = listaDe(m.adjuntos);
        const usos = new Set(m.usos ?? []);
        const enBandeja = usos.has("entrada") || (carpetas ?? []).includes("INBOX");
        const json = (valor, porDefecto) => (valor === undefined ? porDefecto : (typeof valor === "string" ? valor : JSON.stringify(valor)));
        // Una cabecera cruda («Ana <ana@x>, Luis <luis@y>») no es JSON: si llega como texto, se parte aquí.
        const jsonDeLista = (valor, convertir) => {
            if (valor === undefined || valor === null) return null;
            if (Array.isArray(valor)) return JSON.stringify(valor);
            const texto = String(valor);
            return Array.isArray(leerJson(texto, undefined)) ? texto : JSON.stringify(convertir(texto));
        };
        return {
            ...m,
            referencias: jsonDeLista(m.referencias, texto => String(texto).split(/\s+/).filter(Boolean)),
            para: jsonDeLista(m.para, direccionesDeTexto),
            cc: jsonDeLista(m.cc, direccionesDeTexto),
            cco: jsonDeLista(m.cco, direccionesDeTexto),
            responder_a: jsonDeLista(m.responder_a, direccionesDeTexto),
            adjuntos: json(adjuntos, "[]"),
            carpetas: json(carpetas, "[]"),
            en_bandeja: enBandeja ? 1 : 0,
            en_enviados: usos.has("enviados") ? 1 : 0,
            en_borradores: usos.has("borradores") ? 1 : 0,
            en_papelera: usos.has("papelera") ? 1 : 0,
            en_spam: usos.has("spam") ? 1 : 0,
            destacado: m.destacado ? 1 : 0,
            leido: m.leido === false ? 0 : 1,
            con_adjuntos: adjuntos ? (adjuntos.some(a => !a.incrustado) ? 1 : 0) : (m.con_adjuntos ?? 0),
            actualizado: m.actualizado ?? Date.now()
        };
    }

    /** Borra el asiento del índice de un mensaje (por `rowid`). */
    function borrarIndice(rowid) {
        if (!fts || rowid === undefined) return;
        sql("DELETE FROM mensajes_fts WHERE rowid = ?").run(rowid);
    }

    /** Escribe el asiento del índice con todo lo que se busca de un mensaje, normalizado (el cuerpo se lee de `mensajes_cuerpo`). */
    function indexar(rowid, m) {
        if (!fts || rowid === undefined || rowid === null) return;
        // El asiento es uno por mensaje: al actualizar hay que quitar el de antes (SQLite no reemplaza en FTS5).
        sql("DELETE FROM mensajes_fts WHERE rowid = ?").run(rowid);
        const cuerpo = descomprimirCuerpo(sql("SELECT texto FROM mensajes_cuerpo WHERE id = ?").get(m.id)?.texto);
        sql("INSERT INTO mensajes_fts (rowid, texto) VALUES (?, ?)").run(
            rowid,
            textoDeIndice(m.asunto, m.de_nombre, m.de_correo, m.para, m.cc, m.extracto, cuerpo)
        );
    }

    /**
     * El `c_` de un mensaje: del `Message-ID` si lo tiene, y si no del sustituto del contrato. Se calcula **una vez**, al entrar
     * en la copia, y no se vuelve a tocar (si el `Message-ID` aparece después, el id sigue siendo el primero: fijo, como manda el
     * contrato §6).
     */
    const idCDe = m => m.id_c || idDeCorreo({
        messageId: m.message_id, cuenta: m.cuenta, fecha: Number(m.fecha ?? 0), de: m.de_correo, asunto: m.asunto
    });

    /**
     * ¿Son la misma copia del mismo correo? Solo se puede afirmar por su `Message-ID` (o, en Gmail, por su id de dentro): un
     * `c_` igual no basta, porque el sustituto del §6 se lo pone igual a dos correos distintos del mismo segundo (comprobación
     * del PR #2, 2.8). Con eso, mover de carpeta o volver a bajar un correo sigue dejando una sola fila, y dos correos distintos
     * que caigan en el mismo `c_` no se borran el uno al otro.
     */
    function mismoCorreo(a, b) {
        const idA = normalizarMessageId(a?.message_id);
        const idB = normalizarMessageId(b?.message_id);
        if (idA && idB) return idA === idB;
        if (a?.gid && b?.gid) return String(a.gid) === String(b.gid);
        return false;
    }

    /**
     * Guarda (o actualiza) el cuerpo comprimido de un mensaje en `mensajes_cuerpo`. `texto`/`html` `undefined` conservan lo que
     * ya había (un cambio de metadatos no borra el cuerpo bajado); un valor `null` lo quita.
     */
    const guardarCuerpo = (id, { texto = undefined, html = undefined } = {}) => {
        const previo = sql("SELECT texto, html FROM mensajes_cuerpo WHERE id = ?").get(id);
        const textoFinal = texto === undefined ? (previo?.texto ?? null) : comprimirCuerpo(texto);
        const htmlFinal = html === undefined ? (previo?.html ?? null) : comprimirCuerpo(html);
        sql(
            "INSERT INTO mensajes_cuerpo (id, texto, html) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET texto = excluded.texto, html = excluded.html"
        ).run(id, textoFinal, htmlFinal);
    };

    /**
     * Guarda un mensaje (nuevo o actualizado: el id manda). Devuelve `{ nuevo, cambiado }` para que el sincronizador sepa si hay
     * que avisar de correo nuevo y el motor si tiene que escribir en el proveedor.
     */
    const guardarMensaje = bruto => {
        if (!bruto?.id || !bruto.cuenta) throw new Error("guardarMensaje: falta id o cuenta");
        // El `c_` de sustitución (un correo sin `Message-ID`) se saca de lo que dio el proveedor, **tal cual vino**, y no de lo que
        // se guarda ya decodificado: así el mismo correo vuelve a dar el mismo `c_` que le dio una copia guardada antes de decodificar
        // (los `c_` no cambian: contrato §6).
        const idSustituto = bruto.id_c || idCDe(bruto);
        const m = { ...normalizarCabeceras(bruto), id_c: idSustituto };
        const fila = DB_VALORES(valoresDe(m));
        // El cuerpo se guarda aparte (partición vertical): solo si viene en esta escritura, para no pisar el ya bajado con `null`.
        const cuerpo = {};
        if ("cuerpo_texto" in m) cuerpo.texto = m.cuerpo_texto;
        if ("cuerpo_html" in m) cuerpo.html = m.cuerpo_html;
        return enTransaccion(() => {
            const previa = sql("SELECT rowid AS fila, * FROM mensajes WHERE id = ?").get(m.id);
            if (previa) {
                // Lo que no viene se queda como estaba, también lo que se calcula (banderas, adjuntos): el sincronizador manda
                // solo lo que cambia y no tiene por qué repetir la ficha entera.
                for (const c of CAMPOS) if (!(c in m)) fila[c] = previa[c] ?? null;
                if (!("usos" in m) && !("carpetas" in m)) for (const c of ["en_bandeja", "en_enviados", "en_borradores", "en_papelera", "en_spam"]) fila[c] = previa[c];
                if (!("adjuntos" in m)) fila.con_adjuntos = previa.con_adjuntos;
                if (!("leido" in m)) fila.leido = previa.leido;
                if (!("destacado" in m)) fila.destacado = previa.destacado;
                fila.hilo = previa.hilo;
                // El `c_` de un mensaje que ya estaba no cambia nunca (si nació sin `Message-ID`, se queda con el sustituto).
                fila.id_c = previa.id_c ?? fila.id_c;
                fila.actualizado = Date.now();
                sql(
                    `UPDATE mensajes SET ${CAMPOS.filter(c => c !== "id").map(c => `${c} = ?`).join(", ")} WHERE id = ?`
                ).run(...CAMPOS.filter(c => c !== "id").map(c => fila[c]), m.id);
                if (Object.keys(cuerpo).length) guardarCuerpo(m.id, cuerpo);
                indexar(previa.fila, fila);
                return { nuevo: false, cambiado: true, rowid: previa.fila };
            }
            const faltan = CAMPOS.filter(c => !(c in fila));
            for (const c of faltan) fila[c] = DEFAULTS[c] ?? null;
            if (!fila.id_c) fila.id_c = idCDe(m);
            // El mismo correo es **una sola fila dentro de su cuenta**, aunque lo haya escrito el motor (un enviado, un borrador) y
            // vuelva luego desde el proveedor con otro id de dentro: se adopta el asiento nuevo y se va el viejo, con el `c_`
            // intacto. Entre cuentas **no** se adopta: el mismo `Message-ID` en dos buzones son dos copias, y una no puede borrar a
            // la otra (auditoría del PR #2, punto 2.1).
            //
            // Dentro de una cuenta solo se adopta **cuando es el mismo correo**: mismo `Message-ID` (o el mismo id de Gmail), que es
            // lo que pasa al mover de carpeta o al volver a bajarlo. Antes se adoptaba por el `c_` a secas, y como el sustituto del
            // §6 (cuenta + fecha + remitente + asunto) da el mismo id a dos correos distintos del mismo segundo, el segundo **borraba**
            // el primero (comprobación del PR #2, 2.8). Ahora se quedan los dos: el `c_` no cambia —lo fija el contrato— y cada copia
            // se distingue por su `id` de dentro.
            for (const igual of sql("SELECT id, rowid AS fila, message_id, gid, id_c FROM mensajes WHERE id_c = ? AND cuenta = ? AND id <> ?")
                .all(fila.id_c, fila.cuenta, m.id)) {
                if (!mismoCorreo(igual, { ...fila, id: m.id })) continue;
                borrarIndice(igual.fila);
                sql("DELETE FROM mensajes_cuerpo WHERE id = ?").run(igual.id);
                sql("DELETE FROM mensajes WHERE id = ?").run(igual.id);
            }
            const r = sql(`INSERT INTO mensajes (${CAMPOS.join(", ")}) VALUES (${CAMPOS.map(() => "?").join(", ")})`).run(...CAMPOS.map(c => fila[c]));
            if (Object.keys(cuerpo).length) guardarCuerpo(m.id, cuerpo);
            indexar(r.lastInsertRowid, fila);
            return { nuevo: true, cambiado: true, rowid: r.lastInsertRowid };
        });
    };

    /**
     * El id de dentro (`<cuenta>.g.<gid>` o `<cuenta>.<corto>.<uid>`) a partir de cualquiera de los dos: el de siempre o el `c_`
     * del contrato. Así la API y las acciones del prototipo aceptan los dos sin duplicar código.
     *
     * `{ copia }` elige entre varias copias del mismo `c_` dentro de la misma cuenta (dos correos distintos que el sustituto del
     * §6 hace «el mismo»): es el id de dentro que da la lista. Con `{ cuenta }` se queda la de esa cuenta, que es lo que hace
     * falta cuando el mismo correo está en dos buzones.
     */
    const internoDe = (id, { cuenta = null, copia = null } = {}) => {
        const texto = String(id ?? "");
        const suCopia = String(copia ?? "").trim();
        if (suCopia) {
            const f = sql("SELECT id, id_c FROM mensajes WHERE id = ?").get(suCopia);
            if (!f) return null;
            if (cuenta && !sql("SELECT 1 AS hay FROM mensajes WHERE id = ? AND cuenta = ?").get(suCopia, cuenta)) return null;
            if (texto && f.id_c && f.id_c !== texto) return null;
            return f.id;
        }
        if (!texto) return null;
        const interno = sql("SELECT 1 AS hay FROM mensajes WHERE id = ?").get(texto);
        if (interno && !cuenta) return texto;
        if (interno && cuenta) return sql("SELECT id FROM mensajes WHERE id = ? AND cuenta = ?").get(texto, cuenta) ? texto : null;
        // Un `c_` puede estar en dos cuentas (el mismo correo en dos buzones): con cuenta, la suya; sin ella, la primera en el
        // tiempo (el orden es fijo, así que dos llamadas seguidas dan la misma).
        const filas = cuenta
            ? sql("SELECT id FROM mensajes WHERE id_c = ? AND cuenta = ? ORDER BY fecha, id LIMIT 1").all(texto, cuenta)
            : sql("SELECT id FROM mensajes WHERE id_c = ? ORDER BY fecha, id LIMIT 1").all(texto);
        return filas[0]?.id ?? null;
    };

    /** Los `c_` que están repetidos dentro de una cuenta (dos correos distintos que el contrato llama igual, o dos buzones). La
     * lista los marca para que cada copia se pueda pedir por su `id` de dentro y no se elija una en silencio. */
    const idCsRepetidos = (cuenta = null) =>
        new Set((cuenta
            ? sql("SELECT id_c FROM mensajes WHERE id_c IS NOT NULL AND cuenta = ? GROUP BY id_c HAVING count(*) > 1").all(String(cuenta))
            : sql("SELECT id_c FROM mensajes WHERE id_c IS NOT NULL GROUP BY cuenta, id_c HAVING count(*) > 1").all())
            .map(f => f.id_c));

    /** Todas las copias de un `c_` (con `{ cuenta }`, las de su cuenta): dos correos distintos pueden compartir id (§6), y dos
     * buzones también. La API lo usa para decir cuál es cuál en vez de elegir una y callarse la otra. */
    const copiasDe = (idC, { cuenta = null } = {}) =>
        (cuenta
            ? sql("SELECT id, cuenta, id_c, fecha, asunto FROM mensajes WHERE id_c = ? AND cuenta = ? ORDER BY fecha, id").all(String(idC ?? ""), cuenta)
            : sql("SELECT id, cuenta, id_c, fecha, asunto FROM mensajes WHERE id_c = ? ORDER BY fecha, id").all(String(idC ?? "")))

    /**
     * Carga el cuerpo de un mensaje ya leído (de `mensajes_cuerpo`, descomprimido) y lo deja en `cuerpo_texto`/`cuerpo_html`. Solo
     * lo usan las rutas que devuelven un mensaje entero (`leer`, `hilo`): las listas no leen esta tabla.
     */
    const conCuerpo = m => {
        const cuerpo = sql("SELECT texto, html FROM mensajes_cuerpo WHERE id = ?").get(m.id);
        return { ...m, cuerpo_texto: descomprimirCuerpo(cuerpo?.texto), cuerpo_html: descomprimirCuerpo(cuerpo?.html) };
    };

    /**
     * La fila entera de un mensaje, con lo que va en JSON ya leído y su cuerpo. `null` si no está. Acepta el id de siempre o el `c_`;
     * con `{ cuenta }`, el de esa cuenta (el mismo `Message-ID` puede estar en dos).
     */
    const mensaje = (id, opciones = {}) => {
        const interno = internoDe(id, opciones);
        if (!interno) return null;
        const f = sql("SELECT * FROM mensajes WHERE id = ?").get(interno);
        return f ? conCuerpo(leerMensaje(f)) : null;
    };

    /** La fila por su `c_` (el id del contrato), con su cuerpo; con `{ cuenta }`, la de esa cuenta. */
    const mensajePorC = (idC, { cuenta = null } = {}) => {
        const f = cuenta
            ? sql("SELECT * FROM mensajes WHERE id_c = ? AND cuenta = ? ORDER BY fecha, id LIMIT 1").get(String(idC ?? ""), cuenta)
            : sql("SELECT * FROM mensajes WHERE id_c = ? ORDER BY fecha, id LIMIT 1").get(String(idC ?? ""));
        return f ? conCuerpo(leerMensaje(f)) : null;
    };

    /** Cambia campos sueltos de un mensaje (leído, destacado, carpetas, adjuntos, cuerpo…). Acepta el id de siempre o el `c_`. */
    const actualizarMensaje = (idPedido, cambiosBrutos) => {
        const cambios = normalizarCabeceras(cambiosBrutos);
        const id = internoDe(idPedido);
        if (!id) return;
        // El cuerpo va a `mensajes_cuerpo`, no a la tabla: se saca de los cambios antes de filtrar por CAMPOS.
        const cuerpo = {};
        if ("cuerpo_texto" in cambios) cuerpo.texto = cambios.cuerpo_texto;
        if ("cuerpo_html" in cambios) cuerpo.html = cambios.cuerpo_html;
        const claves = Object.keys(cambios).filter(k => CAMPOS.includes(k) && k !== "id" && k !== "id_c");
        // Si cambian las carpetas, cambian las banderas que se sacan de ellas (Recibidos, papelera…).
        if (cambios.carpetas !== undefined) {
            for (const d of ["en_bandeja", "en_enviados", "en_borradores", "en_papelera", "en_spam"]) if (!claves.includes(d)) claves.push(d);
        }
        if (!claves.length && !Object.keys(cuerpo).length) return;
        enTransaccion(() => {
            const previa = sql("SELECT rowid AS fila, * FROM mensajes WHERE id = ?").get(id);
            if (!previa) return;
            const fila = { ...previa, ...valoresDe({ ...leerMensaje(previa), ...cambios }), actualizado: Date.now() };
            if (claves.length) {
                sql(`UPDATE mensajes SET ${claves.map(c => `${c} = ?`).join(", ")}, actualizado = ? WHERE id = ?`).run(
                    ...claves.map(c => fila[c]), fila.actualizado, id
                );
            }
            if (Object.keys(cuerpo).length) guardarCuerpo(id, cuerpo);
            // El índice lleva la fila **como se guarda** (los destinatarios en su JSON), no la leída (listas de objetos, que no se
            // pueden pasar a texto: el índice se quedaba sin ellos al bajar el cuerpo y «Mamá» en un `Para` no se encontraba).
            indexar(previa.fila, fila);
        });
    };

    /** Quita un mensaje de la copia local (y de su índice y su cuerpo). Acepta el id de siempre o el `c_`. */
    const borrarMensaje = idPedido =>
        enTransaccion(() => {
            const id = internoDe(idPedido);
            if (!id) return false;
            const f = sql("SELECT rowid AS fila FROM mensajes WHERE id = ?").get(id);
            if (!f) return false;
            borrarIndice(f.fila);
            sql("DELETE FROM mensajes_cuerpo WHERE id = ?").run(id);
            sql("DELETE FROM mensajes WHERE id = ?").run(id);
            return true;
        });

    /**
     * Los mensajes de una conversación (`hilo`), del más viejo al más nuevo. Van las filas **enteras**: para bajar el cuerpo de un
     * mensaje hacen falta `gid` (Gmail), `ruta` y `uid` (IMAP) y `cuerpo_ok`, que no están en las de lista; con las de lista, un
     * hilo de Gmail pedía `/messages/undefined` y uno de IMAP volvía a abrir el buzón para nada (revisión del PR #82, punto 4).
     */
    const hilo = hilo =>
        sql("SELECT * FROM mensajes WHERE hilo = ? ORDER BY fecha").all(hilo).map(f => conCuerpo(leerMensaje(f)));

    /** Cuántos mensajes hay en una conversación. */
    const enHilo = hilo => sql("SELECT COUNT(*) AS n FROM mensajes WHERE hilo = ?").get(hilo).n;

    /**
     * Cuántos mensajes tiene la conversación de una cuenta y cuántos están sin leer: lo que necesita una lista para enseñar una sola
     * fila por conversación con su contador. Va por cuenta: dos buzones que reciben el mismo correo comparten `hilo` y no son la
     * misma conversación.
     */
    const resumenDeHilo = (cuenta, hilo) => {
        const r = sql("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN leido = 0 THEN 1 ELSE 0 END), 0) AS sin_leer FROM mensajes WHERE cuenta = ? AND hilo = ?").get(cuenta, hilo);
        return { mensajes: r.n, sin_leer: r.sin_leer };
    };

    /** WHERE y parámetros de una lista. */
    function condicion({ cuenta, carpeta = "", q, noLeidos, subcadena = false, extra = {} }) {
        if (typeof carpeta === "string" && carpeta.startsWith("r:")) carpeta = carpeta.slice(2);
        const p = interpretarConsulta(q);
        if (p.carpeta) carpeta = p.carpeta;
        const conds = [];
        const params = [];
        if (cuenta) {
            conds.push("cuenta = ?");
            params.push(cuenta);
        }
        // La carpeta, por uso (los índices de en_bandeja…) o por su ruta o etiqueta.
        if (carpeta && carpeta !== "todos") {
            if (carpeta === "entrada") conds.push("en_bandeja = 1 AND en_papelera = 0 AND en_spam = 0");
            else if (carpeta === "enviados") conds.push("en_enviados = 1 AND en_papelera = 0");
            else if (carpeta === "borradores") conds.push("en_borradores = 1");
            else if (carpeta === "papelera") conds.push("en_papelera = 1");
            else if (carpeta === "spam") conds.push("en_spam = 1");
            else if (carpeta === "destacados") conds.push("destacado = 1 AND en_papelera = 0");
            else if (carpeta === "archivo") conds.push("en_bandeja = 0 AND en_papelera = 0 AND en_spam = 0 AND en_enviados = 0 AND en_borradores = 0");
            else {
                conds.push("carpetas LIKE ? ESCAPE '\\'");
                params.push(patronLike(JSON.stringify(String(carpeta)).slice(1, -1)));
            }
        } else if (carpeta === "") {
            // Sin carpeta: todo menos la papelera y el spam, como la búsqueda de siempre (los borradores y lo enviado sí salen).
            conds.push("en_papelera = 0 AND en_spam = 0");
        }
        // El texto libre, en dos modos:
        //   - **estricta de palabras** (por defecto): FTS5 `unicode61` —palabras de 1–2 letras (IA, CV, PR), varias en cualquier
        //     orden, frases entre comillas y prefijos (`factur*`)—;
        //   - **general / subcadena**: se filtra aquí por metadatos (cuenta, carpeta, fechas, remitente…) y el texto se busca al
        //     vuelo, en JS, sobre las cabeceras y el cuerpo descomprimido de `mensajes_cuerpo` (`textoAScanear` lo apunta).
        const termino = normalizar(p.texto);
        let textoAScanear = null;
        if (termino) {
            if (!subcadena && fts) {
                const consulta = consultaFts(termino);
                if (consulta) {
                    conds.push("rowid IN (SELECT rowid FROM mensajes_fts WHERE mensajes_fts MATCH ?)");
                    params.push(consulta);
                }
            } else {
                textoAScanear = termino;
            }
        }
        const y = (consulta, ...valores) => {
            conds.push(consulta);
            params.push(...valores);
        };
        for (const d of [...p.de, ...lista(extra.de)]) y("(de_nombre LIKE ? ESCAPE '\\' OR de_correo LIKE ? ESCAPE '\\')", patronLike(d), patronLike(d));
        for (const d of [...p.para, ...lista(extra.para)]) y("(para LIKE ? ESCAPE '\\' OR cc LIKE ? ESCAPE '\\')", patronLike(d), patronLike(d));
        for (const a of [...p.asunto, ...lista(extra.asunto)]) y("asunto LIKE ? ESCAPE '\\'", patronLike(a));
        if (p.adjuntos || extra.adjuntos) y("con_adjuntos = 1");
        const leido = extra.leido ?? p.leido;
        if (noLeidos || leido === false) y("leido = 0");
        else if (leido === true) y("leido = 1");
        if (p.destacado || extra.destacado) y("destacado = 1");
        const desde = extra.desde ?? p.desde;
        const hasta = extra.hasta ?? p.hasta;
        if (Number.isFinite(desde)) y("fecha >= ?", desde);
        if (Number.isFinite(hasta)) y("fecha < ?", hasta);
        return { where: conds.length ? conds.join(" AND ") : "1", params, textoAScanear };
    }

    /** ¿El cuerpo (texto o html, descomprimidos) de un mensaje contiene la subcadena (ya normalizada)? */
    function cuerpoContiene(id, subcadena) {
        const c = sql("SELECT texto, html FROM mensajes_cuerpo WHERE id = ?").get(id);
        const texto = descomprimirCuerpo(c?.texto);
        if (texto && normalizar(texto).includes(subcadena)) return true;
        const html = descomprimirCuerpo(c?.html);
        return !!(html && normalizar(html).includes(subcadena));
    }

    /** ¿La fila (en crudo) cumple la subcadena? Mira las cabeceras y el extracto, y si no, el cuerpo descomprimido. */
    function cumpleSubcadena(f, subcadena) {
        const cabeceras = normalizar([f.asunto, f.de_nombre, f.de_correo, f.para, f.cc, f.extracto].filter(Boolean).join("\n"));
        return cabeceras.includes(subcadena) || cuerpoContiene(f.id, subcadena);
    }

    /** Los mensajes de una lista (sin cuerpos), de lo más nuevo a lo más viejo. */
    const listar = ({ n = 20, desde = 0, ...o } = {}) => {
        const { where, params, textoAScanear } = condicion(o);
        const limite = Math.min(Number(n) || 20, 500);
        const salto = Math.max(0, Number(desde) || 0);
        if (!textoAScanear) {
            return sql(`SELECT ${CAMPOS_LISTA.join(", ")} FROM mensajes WHERE ${where} ORDER BY fecha DESC, id DESC LIMIT ? OFFSET ?`)
                .all(...params, limite, salto).map(leerMensaje);
        }
        // Subcadena: no hay índice que la resuelva, así que el corte y el salto van después de barrer cabeceras + cuerpos.
        const filas = sql(`SELECT ${CAMPOS_BARRIDO.join(", ")} FROM mensajes WHERE ${where} ORDER BY fecha DESC, id DESC`).all(...params);
        return filas.filter(f => cumpleSubcadena(f, textoAScanear)).slice(salto, salto + limite).map(leerMensaje);
    };

    /** Cuántos mensajes cumplen una lista (no cuántos se enseñan). */
    const contar = o => {
        const { where, params, textoAScanear } = condicion(o);
        if (!textoAScanear) return sql(`SELECT COUNT(*) AS n FROM mensajes WHERE ${where}`).get(...params).n;
        const filas = sql(`SELECT ${CAMPOS_BARRIDO.join(", ")} FROM mensajes WHERE ${where}`).all(...params);
        return filas.filter(f => cumpleSubcadena(f, textoAScanear)).length;
    };

    /**
     * La fila más reciente entre unos `c_` (los del aviso de correo nuevo). Va por trozos porque el sincronizador puede traer
     * miles de una vez (la primera pasada de una cuenta) y una sola sentencia con miles de parámetros no es cosa. Devuelve `null`
     * si no hay ninguna.
     */
    const masRecienteDe = (ids = []) => {
        let mejor = null;
        const lista = [...new Set((ids ?? []).map(String).filter(Boolean))];
        for (let i = 0; i < lista.length; i += 400) {
            const trozo = lista.slice(i, i + 400);
            const f = sql(
                `SELECT ${CAMPOS_LISTA.join(", ")} FROM mensajes WHERE id_c IN (${trozo.map(() => "?").join(", ")})
                 ORDER BY fecha DESC, id DESC LIMIT 1`
            ).get(...trozo);
            if (!f) continue;
            if (!mejor || f.fecha > mejor.fecha || (f.fecha === mejor.fecha && String(f.id) > String(mejor.id))) mejor = f;
        }
        return mejor ? leerMensaje(mejor) : null;
    };

    /**
     * Los mensajes con el cuerpo bajado pendiente (los del sincronizador), los más nuevos primero. `tope` en bytes: se saltan los
     * que ocupan más (esos se bajan al abrirlos).
     */
    const sinCuerpo = ({ cuenta, limite = 40, tope = 1024 * 1024 } = {}) =>
        sql(
            `SELECT id, cuenta, ruta, uid, gid, tamano FROM mensajes
             WHERE cuerpo_ok = 0 AND en_papelera = 0 AND (tamano IS NULL OR tamano <= ?) ${cuenta ? "AND cuenta = ?" : ""}
             ORDER BY fecha DESC LIMIT ?`
        ).all(tope, ...(cuenta ? [cuenta] : []), limite);

    /**
     * La fila de un mensaje por su sitio en el servidor, aunque su `id` venga de otra carpeta: un `mover` deja la fila ya
     * apuntando al destino, y la pasada siguiente tiene que adoptarla en vez de insertar otra.
     */
    const porRutaUid = (cuenta, ruta, uid) => {
        const f = sql("SELECT * FROM mensajes WHERE cuenta = ? AND ruta = ? AND uid = ? LIMIT 1").get(cuenta, ruta, uid);
        return f ? leerMensaje(f) : null;
    };

    /** Los ids de una carpeta (para saber qué se borró en el proveedor sin traer nada más). */
    const idsDeCarpeta = (cuenta, ruta) =>
        sql("SELECT id, uid FROM mensajes WHERE cuenta = ? AND ruta = ?").all(cuenta, ruta);

    // --- adjuntos (su copia en disco) --------------------------------------------------------------------------------

    /** La carpeta de los adjuntos: al lado de la base. */
    const dirAdjuntos = () => ruta.replace(/\.db$/, "") + "-adjuntos";

    /** Dónde se guarda el contenido de un adjunto (por el sha1 de su contenido, así dos iguales ocupan una). */
    const rutaAdjunto = contenido => `${dirAdjuntos()}/${createHash("sha1").update(contenido).digest("hex")}`;

    /** Guarda el contenido de un adjunto y devuelve su ruta. */
    const guardarContenido = contenido => {
        mkdirSync(dirAdjuntos(), { recursive: true });
        const destino = rutaAdjunto(contenido);
        if (!existsSync(destino)) writeFileSync(destino, contenido, { mode: 0o600 });
        return destino;
    };

    /** Lee el contenido de un adjunto ya guardado por su nombre (el de `guardarContenido`), o `null`. */
    const leerContenido = nombre => {
        if (!/^[0-9a-f]{40}$/.test(String(nombre ?? ""))) return null;
        try {
            return readFileSync(`${dirAdjuntos()}/${nombre}`);
        } catch {
            return null;
        }
    };

    // --- reglas ------------------------------------------------------------------------------------------------------

    const reglas = () =>
        sql("SELECT * FROM reglas ORDER BY orden, creada").all().map(f => ({
            ...f,
            activa: !!f.activa,
            si: leerJson(f.si, {}),
            hacer: leerJson(f.hacer, {})
        }));

    const guardarRegla = r => {
        const id = r.id || randomHex(6);
        const previa = sql("SELECT orden, creada FROM reglas WHERE id = ?").get(id);
        const orden = previa?.orden ?? (sql("SELECT MAX(orden) AS m FROM reglas").get().m ?? 0) + 1;
        sql(
            `INSERT INTO reglas (id, nombre, activa, cuenta, si, hacer, orden, creada) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET nombre = excluded.nombre, activa = excluded.activa, cuenta = excluded.cuenta,
                 si = excluded.si, hacer = excluded.hacer`
        ).run(
            id, String(r.nombre ?? ""), r.activa === false ? 0 : 1, r.cuenta ?? null,
            JSON.stringify(r.si ?? {}), JSON.stringify(r.hacer ?? {}), orden, previa?.creada ?? Date.now()
        );
        return reglas().find(x => x.id === id);
    };

    const borrarRegla = id => sql("DELETE FROM reglas WHERE id = ?").run(id).changes > 0;

    // --- cola de escrituras ------------------------------------------------------------------------------------------

    /** Apunta una escritura que hay que reintentar. `accion` es la del motor (`marcar`, `mover`, `enviar`…) y `cuando`, cuándo. */
    const encolar = ({ cuenta, accion, argumentos = {}, cuando = Date.now(), error = null, sinConfirmar = false }) =>
        sql("INSERT INTO cola (cuenta, accion, argumentos, creada, cuando, ultimo_error, sin_confirmar) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
            cuenta, accion, JSON.stringify(argumentos), Date.now(), cuando, error, sinConfirmar ? 1 : 0
        ).lastInsertRowid;

    /**
     * Las escrituras que ya tocan, reclamadas para quien las va a hacer: dos pasadas a la vez no pueden coger la misma.
     * Una reclamación vieja (el proceso se murió) se vuelve a dar tras `CADUCA_TOMA`.
     */
    const CADUCA_TOMA = 5 * 60_000;
    const pendientes = (ahora = Date.now(), limite = 20) => {
        const filas = enTransaccion(() => {
            const libres = sql(
                "SELECT id FROM cola WHERE hecha IS NULL AND sin_confirmar = 0 AND cuando <= ? AND (tomada IS NULL OR tomada < ?) ORDER BY cuando, id LIMIT ?"
            ).all(ahora, ahora - CADUCA_TOMA, limite);
            for (const f of libres) sql("UPDATE cola SET tomada = ? WHERE id = ?").run(ahora, f.id);
            return libres;
        });
        return filas.map(f => {
            const fila = sql("SELECT * FROM cola WHERE id = ?").get(f.id);
            return { ...fila, argumentos: leerJson(fila.argumentos, {}) };
        });
    };

    /** Una escritura hecha: se borra (no se guardan las cerradas) o se quita si se rindió. `hecha: false` la descarta. */
    const cerrarCola = id => sql("DELETE FROM cola WHERE id = ?").run(id);

    /** Reintento fallido: cuenta uno más en la misma fila y la deja para más tarde (o la deja sin confirmar, si pudo salir). */
    const reintentarCola = (id, { error, cuando = Date.now(), sinConfirmar = false }) =>
        sql("UPDATE cola SET intentos = intentos + 1, ultimo_error = ?, cuando = ?, tomada = NULL, sin_confirmar = ? WHERE id = ?")
            .run(error, cuando, sinConfirmar ? 1 : 0, id);

    /** Cuántas hay pendientes (para `/salud`). */
    const colaPendiente = () => sql("SELECT COUNT(*) AS n FROM cola WHERE hecha IS NULL").get().n;

    /** Los envíos que pudieron salir y no se van a reintentar solos: los mira una persona (para `/salud`). */
    const colaSinConfirmar = () => sql("SELECT COUNT(*) AS n FROM cola WHERE sin_confirmar = 1").get().n;

    /** Esos mismos envíos, con lo que hace falta para decidir (a quién iba, con qué asunto y qué falló). */
    const colaSinConfirmarFilas = () =>
        sql("SELECT * FROM cola WHERE sin_confirmar = 1 ORDER BY creada").all().map(f => {
            const argumentos = leerJson(f.argumentos, {});
            const para = [].concat(argumentos.para ?? []).map(x => (typeof x === "string" ? x : (x?.address ?? x?.correo ?? ""))).filter(Boolean);
            return {
                id: f.id, cuenta: f.cuenta, accion: f.accion, cuando: f.cuando, creada: f.creada,
                para: para.join(", "), asunto: argumentos.asunto ?? null, error: f.ultimo_error ?? null
            };
        });

    /** Quita de la cola un envío sin confirmar que ya se ha mirado (o todos: `todas`). Devuelve cuántos. */
    const descartarSinConfirmar = ({ id = null, todas = false } = {}) => {
        if (todas) return sql("DELETE FROM cola WHERE sin_confirmar = 1").run().changes;
        if (id === null || id === undefined) return 0;
        return sql("DELETE FROM cola WHERE id = ? AND sin_confirmar = 1").run(id).changes;
    };

    // --- eventos -----------------------------------------------------------------------------------------------------

    /** Anota un evento del flujo (correo nuevo, cambios…) y despierta a las ventanas que estén escuchando. */
    const anotarEvento = ({ tipo, cuenta = null, datos = {} }) => {
        const r = sql("INSERT INTO eventos (hora, tipo, cuenta, datos) VALUES (?, ?, ?, ?)").run(Date.now(), tipo, cuenta, JSON.stringify(datos));
        const evento = { id: Number(r.lastInsertRowid), hora: Date.now(), tipo, cuenta, datos };
        for (const oyente of oyentes) {
            try {
                oyente(evento);
            } catch (e) {
                log("una ventana de eventos falló", { error: e.message });
            }
        }
        return evento;
    };

    const oyentes = new Set();
    /** Una función que recibe cada evento nuevo; devuelve cómo dejar de escuchar. */
    const escuchar = fn => {
        oyentes.add(fn);
        return () => oyentes.delete(fn);
    };

    /** Los eventos posteriores a `desde` (para una ventana que vuelve o que pregunta), del más viejo al más nuevo. */
    const eventos = ({ desde = 0, limite = 200, tipo } = {}) =>
        sql(`SELECT * FROM eventos WHERE id > ? ${tipo ? "AND tipo = ?" : ""} ORDER BY id LIMIT ?`)
            .all(Math.max(0, Math.trunc(Number(desde)) || 0), ...(tipo ? [String(tipo)] : []), Math.min(Math.max(Number(limite) || 200, 1), 1000))
            .map(f => ({ ...f, datos: leerJson(f.datos, {}) }));

    /** Borra los eventos viejos (el flujo es para lo que está pasando, no para el historial). */
    const limpiarEventos = (antes = Date.now() - 7 * DIA_MS) => sql("DELETE FROM eventos WHERE hora < ?").run(antes).changes;

    /**
     * Una página de una lista, con el cursor del contrato (§5): `?despues=<cursor>` y `siguiente` en la respuesta. El cursor es
     * `{ fecha, id }` y la consulta va por `fecha DESC, id DESC`, así que una página nunca repite ni se salta filas aunque entren
     * correos nuevos mientras tanto (un OFFSET sí).
     */
    const listarPagina = ({ n = 50, despues = null, ...o } = {}) => {
        const { where, params, textoAScanear } = condicion(o);
        const limite = Math.min(Math.max(Number(n) || 50, 1), 200);
        const condiciones = [where];
        const valores = [...params];
        if (despues && Number.isFinite(Number(despues.fecha)) && despues.id) {
            condiciones.push("(fecha < ? OR (fecha = ? AND id < ?))");
            valores.push(Number(despues.fecha), Number(despues.fecha), String(despues.id));
        }
        const orden = "ORDER BY fecha DESC, id DESC";
        let filas;
        if (!textoAScanear) {
            filas = sql(
                `SELECT ${CAMPOS_LISTA.join(", ")} FROM mensajes WHERE ${condiciones.join(" AND ")} ${orden} LIMIT ?`
            ).all(...valores, limite + 1);
        } else {
            // Subcadena: se barre todo lo que cumple los metadatos y se corta aquí (el cursor sigue valiendo: el orden no cambia).
            filas = sql(`SELECT ${CAMPOS_BARRIDO.join(", ")} FROM mensajes WHERE ${condiciones.join(" AND ")} ${orden}`).all(...valores);
            filas = filas.filter(f => cumpleSubcadena(f, textoAScanear)).slice(0, limite + 1);
        }
        const correos = filas.slice(0, limite).map(leerMensaje);
        const hayMas = filas.length > limite;
        const ultimo = correos.at(-1);
        return { correos, siguiente: hayMas && ultimo ? { fecha: ultimo.fecha, id: ultimo.id } : null };
    };

    // --- idempotencia (contrato, §5) ----------------------------------------------------------------------------------

    /**
     * La respuesta que ya se dio para una `Idempotency-Key` de este sujeto **y esta acción**, o `null`. Se guarda el cuerpo y el
     * código HTTP: repetir la clave devuelve exactamente lo mismo y no repite el efecto. Una clave que se quedó `en_curso` (la
     * petición que la reservó se murió) no es una respuesta: no cuenta.
     */
    const idempotencia = ({ clave, sujeto, ruta = "", ahora = Date.now(), vigenciaMs = 24 * 60 * 60_000 }) => {
        const f = sql("SELECT * FROM idempotencia WHERE clave = ? AND sujeto = ? AND ruta = ?").get(String(clave), String(sujeto), String(ruta));
        if (!f) return null;
        if (ahora - f.creada > vigenciaMs) {
            sql("DELETE FROM idempotencia WHERE clave = ? AND sujeto = ? AND ruta = ?").run(String(clave), String(sujeto), String(ruta));
            return null;
        }
        if (f.estado !== "hecha") return null;
        return { codigo: f.codigo, respuesta: leerJson(f.respuesta, null), creada: f.creada, envio: f.envio ?? null };
    };

    /** La identidad de una clave en la fila de su envío: el sujeto y la clave (la acción no, que un envío solo lo crea `enviar`). */
    const identidadDeLaClave = ({ clave, sujeto }) => JSON.stringify([String(sujeto ?? ""), String(clave ?? "")]);

    /**
     * El envío que creó esa clave, si lo hay y sigue dentro de la ventana del §5. La fila del envío lleva su clave (`idem`) desde
     * la migración 9: así se reconoce aunque la reserva no llegara a apuntarlo —la dejó a medias una caída entre las dos escrituras
     * de la versión de antes, o un `SQLITE_BUSY`, o una base migrada— y el reintento devuelve **aquel** envío en vez de mandar otro
     * correo (comprobación del PR #2, 3.2).
     */
    const envioDeLaClave = ({ clave, sujeto, ahora = Date.now(), vigenciaMs = 24 * 60 * 60_000 }) =>
        sql("SELECT id FROM envios WHERE idem = ? AND creado > ? ORDER BY creado LIMIT 1")
            .get(identidadDeLaClave({ clave, sujeto }), ahora - vigenciaMs)?.id ?? null;

    /**
     * La clave, **reservada antes de hacer nada**: en una sola transacción se mira y, si no estaba, se apunta `en_curso`. Devuelve
     * `{ estado: "nueva" }` a quien se la queda, `{ estado: "hecha", codigo, respuesta }` si ya hay respuesta, y
     * `{ estado: "en_curso", desde }` a quien llega mientras la otra petición trabaja (ese espera y vuelve a mirar). Es lo que
     * hace que dos peticiones a la vez no hagan el efecto dos veces (auditoría del PR #2, punto 1.1a).
     *
     * Una reserva abandonada (el proceso se murió) caduca a los `abandonadaMs` y la siguiente petición se la queda. Pero si esa
     * reserva —o el envío que creó, aunque no la apuntara— ya tiene un **envío**, no se tira: se contesta
     * `{ estado: "atada", envio }` y quien llama devuelve aquel envío en vez de crear otro. Es lo que impide que un reintento con la
     * misma clave pasados los cinco minutos mande el correo otra vez (comprobación del PR #2, 3.4 y 3.2).
     */
    const reservarIdempotencia = ({
        clave, sujeto, ruta = "", ahora = Date.now(), vigenciaMs = 24 * 60 * 60_000, abandonadaMs = 5 * 60_000,
        // Solo `enviar` crea envíos: para las demás acciones no hay nada que buscar (y una clave reutilizada en otra acción no
        // recibe la respuesta de un envío).
        conEnvio = false
    }) =>
        enTransaccion(() => {
            const suEnvio = () => (conEnvio ? envioDeLaClave({ clave, sujeto, ahora, vigenciaMs }) : null);
            const f = sql("SELECT * FROM idempotencia WHERE clave = ? AND sujeto = ? AND ruta = ?")
                .get(String(clave), String(sujeto), String(ruta));
            if (f) {
                const vieja = ahora - f.creada > vigenciaMs;
                const abandonada = f.estado !== "hecha" && ahora - f.creada > abandonadaMs;
                if (!vieja && !abandonada) {
                    if (f.estado === "hecha") return { estado: "hecha", codigo: f.codigo, respuesta: leerJson(f.respuesta, null), desde: f.creada, envio: f.envio ?? null };
                    return { estado: "en_curso", desde: f.creada };
                }
                // Se murió después de crear su envío: se devuelve aquel, y no se hace el efecto otra vez. Si la reserva no llegó a
                // apuntarlo, se busca por la clave en la fila del envío y se apunta (es la ventana que dejaba el correo dos veces).
                if (abandonada && !vieja) {
                    const envio = f.envio ?? suEnvio();
                    if (envio) {
                        if (!f.envio) {
                            sql("UPDATE idempotencia SET envio = ? WHERE clave = ? AND sujeto = ? AND ruta = ?")
                                .run(String(envio), String(clave), String(sujeto), String(ruta));
                        }
                        return { estado: "atada", envio, desde: f.creada };
                    }
                }
                sql("DELETE FROM idempotencia WHERE clave = ? AND sujeto = ? AND ruta = ?").run(String(clave), String(sujeto), String(ruta));
            }
            // Sin fila no se da la clave por nueva a ciegas: el envío puede estar ahí (una base migrada, o la versión de antes, que
            // ataba la clave en una escritura aparte). Si está, esta clave ya hizo su efecto y se contesta aquel envío.
            const yaHecho = suEnvio();
            if (yaHecho) {
                sql(
                    `INSERT INTO idempotencia (clave, sujeto, ruta, creada, estado, respuesta, codigo, envio)
                     VALUES (?, ?, ?, ?, 'en_curso', NULL, 200, ?)
                     ON CONFLICT(clave, sujeto, ruta) DO UPDATE SET envio = excluded.envio`
                ).run(String(clave), String(sujeto), String(ruta), ahora, String(yaHecho));
                return { estado: "atada", envio: yaHecho, desde: ahora };
            }
            sql(
                "INSERT INTO idempotencia (clave, sujeto, ruta, creada, estado, respuesta, codigo) VALUES (?, ?, ?, ?, 'en_curso', NULL, 200)"
            ).run(String(clave), String(sujeto), String(ruta), ahora);
            return { estado: "nueva", desde: ahora };
        });

    /**
     * Ata la clave a su envío: en cuanto existe el envío, un reintento con la misma clave (aunque la reserva se dé por abandonada)
     * devuelve **ese** envío y no crea otro (comprobación del PR #2, 3.4). Lo normal es que lo haga `guardarEnvioConClave`, dentro
     * de la misma transacción que crea el envío; esto queda para atar una reserva a un envío que ya existía.
     */
    const atarIdempotencia = ({ clave, sujeto, ruta = "", envio }) =>
        sql("UPDATE idempotencia SET envio = ? WHERE clave = ? AND sujeto = ? AND ruta = ? AND estado = 'en_curso'")
            .run(String(envio), String(clave), String(sujeto), String(ruta)).changes > 0;

    /** Suelta una reserva que no llegó a respuesta (el efecto falló): así el reintento del cliente puede volver a intentarlo. */
    const liberarIdempotencia = ({ clave, sujeto, ruta = "" }) =>
        sql("DELETE FROM idempotencia WHERE clave = ? AND sujeto = ? AND ruta = ? AND estado = 'en_curso'")
            .run(String(clave), String(sujeto), String(ruta)).changes > 0;

    /** Apunta la respuesta de una clave (y de paso la da por hecha) para que repetirla no repita el efecto. Limpia lo caducado. */
    const guardarIdempotencia = ({ clave, sujeto, ruta = "", codigo = 200, respuesta = null, creada = Date.now() }) => {
        sql("DELETE FROM idempotencia WHERE creada < ?").run(creada - 24 * 60 * 60_000);
        sql(
            `INSERT INTO idempotencia (clave, sujeto, ruta, creada, estado, respuesta, codigo) VALUES (?, ?, ?, ?, 'hecha', ?, ?)
             ON CONFLICT(clave, sujeto, ruta) DO UPDATE SET estado = 'hecha', respuesta = excluded.respuesta, codigo = excluded.codigo,
                 creada = excluded.creada`
        ).run(String(clave), String(sujeto), String(ruta), creada, JSON.stringify(respuesta ?? null), Number(codigo) || 200);
        return true;
    };

    // --- envíos con retención y comprobación --------------------------------------------------------------------------

    const guardarEnvio = e => {
        const ahora = Date.now();
        sql(
            `INSERT INTO envios (id, cuenta, id_c, version, message_id, estado, retiene_hasta, creado, actualizado, intentos, error, comprobado, aceptado, miradas, datos, idem)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET estado = excluded.estado, retiene_hasta = excluded.retiene_hasta, id_c = excluded.id_c,
                 actualizado = excluded.actualizado, intentos = excluded.intentos, error = excluded.error,
                 comprobado = excluded.comprobado, aceptado = excluded.aceptado, miradas = excluded.miradas, datos = excluded.datos`
        ).run(
            String(e.id), String(e.cuenta), e.id_c ?? null, e.version ?? null, e.message_id ?? null, String(e.estado ?? "retenido"),
            Number(e.retiene_hasta ?? 0), e.creado ?? ahora, ahora, Number(e.intentos ?? 0), e.error ?? null,
            e.comprobado ? 1 : 0, e.aceptado ? 1 : 0, Number(e.miradas ?? 0), JSON.stringify(e.datos ?? {}), e.idem ?? null
        );
        return envio(e.id);
    };

    /**
     * Un envío nuevo y, en la **misma transacción**, la `Idempotency-Key` que lo creó: o quedan las dos cosas o ninguna. Antes se
     * escribían por separado y el fallo del atado se tragaba, así que una caída (o un `SQLITE_BUSY`) entre las dos dejaba la
     * reserva `en_curso` **sin `envio`** y el reintento pasados los cinco minutos mandaba el correo otra vez (comprobación del PR
     * #2, 3.2). La fila del envío se queda además con su clave (`idem`), que es lo que permite reconocerlo si la reserva faltaba.
     */
    const guardarEnvioConClave = ({ envio: fila, clave = null }) => enTransaccion(() => {
        const guardado = guardarEnvio(clave ? { ...fila, idem: identidadDeLaClave(clave) } : fila);
        if (!clave) return guardado;
        // Sin reserva a la que atar la clave no hay envío: mejor no crearlo que dejarlo sin ella.
        if (!atarIdempotencia({ ...clave, envio: fila.id })) {
            throw Object.assign(
                new Error("no está la reserva de la Idempotency-Key de este envío: no se crea sin ella"),
                { http: 409, codigoTexto: "sin_reserva" }
            );
        }
        return guardado;
    });

    const envio = id => {
        const f = sql("SELECT * FROM envios WHERE id = ?").get(String(id ?? ""));
        return f ? { ...f, comprobado: !!f.comprobado, aceptado: !!f.aceptado, datos: leerJson(f.datos, {}) } : null;
    };

    const enviosDe = ({ estado = null, cuenta = null, limite = 50 } = {}) =>
        sql(
            `SELECT * FROM envios WHERE 1 ${estado ? "AND estado = ?" : ""} ${cuenta ? "AND cuenta = ?" : ""} ORDER BY creado DESC LIMIT ?`
        ).all(...[...(estado ? [estado] : []), ...(cuenta ? [cuenta] : []), Math.min(Number(limite) || 50, 200)])
            .map(f => ({ ...f, comprobado: !!f.comprobado, aceptado: !!f.aceptado, datos: leerJson(f.datos, {}) }));

    /**
     * El latido de un envío que se está mandando: mientras el proceso vive, la fila se refresca cada pocos segundos. Así el
     * margen del rescate mide **el silencio del proceso** y no lo que tarde el proveedor: un envío lento sigue latiendo y el
     * reloj no lo da por muerto (comprobación del PR #2, 2.2). Solo toca la fila si sigue en `enviando`: si ya terminó, no
     * hay nada que mantener vivo.
     */
    const tocarEnvio = (id, { ahora = Date.now() } = {}) =>
        sql("UPDATE envios SET actualizado = ? WHERE id = ? AND estado = 'enviando'").run(ahora, String(id)).changes > 0;

    /**
     * El envío, **reservado antes de hablar con el proveedor**: una sola operación atómica que lo pasa de `retenido` a `enviando`
     * (y le quita el `aceptado` de un intento anterior). Devuelve `false` si otra pasada, otro proceso o el dueño ya lo tenían:
     * entonces este no lo manda. Es lo que hace que un correo no salga dos veces aunque el reloj arranque dos pasadas a la vez o
     * haya dos servicios sobre la misma base (comprobación del PR #2, 3.1, 3.3 y 3.6).
     */
    const reservarEnvio = (id, { ahora = Date.now() } = {}) =>
        sql("UPDATE envios SET estado = 'enviando', actualizado = ?, aceptado = 0, error = NULL WHERE id = ? AND estado = 'retenido'")
            .run(ahora, String(id)).changes > 0;

    /** `deshacer_envio`, pero solo si sigue `retenido`: una reserva en marcha no se pisa (y el correo ya no se puede parar). */
    const deshacerEnvio = (id, { ahora = Date.now() } = {}) =>
        sql("UPDATE envios SET estado = 'deshecho', retiene_hasta = 0, actualizado = ? WHERE id = ? AND estado = 'retenido'")
            .run(ahora, String(id)).changes > 0;

    /**
     * Apunta un cambio en un envío **solo si la fila sigue siendo la que se leyó** (`WHERE id = ? AND estado = ? AND actualizado = ?`).
     * Lo que se decidió mirando una copia que ya no es la de la base no se escribe: una pasada que estaba mirando un dudoso dejaba
     * «dudoso» un correo que el dueño ya había reenviado y entregado, y el rescate de «enviando» escribía con la copia que traía
     * (comprobación del PR #2, 3.3 y 3.5). Devuelve si escribió.
     */
    const guardarEnvioSi = (leido, cambios = {}) => {
        const e = { ...leido, ...cambios };
        return sql(
            `UPDATE envios SET estado = ?, retiene_hasta = ?, actualizado = ?, intentos = ?, error = ?, comprobado = ?, aceptado = ?,
                 miradas = ?, datos = ? WHERE id = ? AND estado = ? AND actualizado = ?`
        ).run(
            String(e.estado ?? "retenido"), Number(e.retiene_hasta ?? 0), Date.now(), Number(e.intentos ?? 0), e.error ?? null,
            e.comprobado ? 1 : 0, e.aceptado ? 1 : 0, Number(e.miradas ?? 0), JSON.stringify(e.datos ?? {}),
            String(leido.id), String(leido.estado), Number(leido.actualizado)
        ).changes > 0;
    };

    /**
     * Los envíos que se quedaron en `enviando` sin latido: el proceso se murió entre apuntarlo y hablar con el proveedor (un
     * reinicio, un OOM, un `kill -9`). Se devuelven para que el motor decida qué hacer con cada uno, que no es lo mismo para
     * todos: si el proveedor ya había aceptado (`aceptado`), el correo **salió** y no se vuelve a mandar; si no, es dudoso y
     * toca buscarlo en Enviados antes de nada (comprobación del PR #2, 2.1 y 2.2).
     *
     * El margen es corto a propósito: lo normal es latir cada 15 s, así que un minuto de silencio ya es un proceso muerto.
     */
    const enviosSinLatido = ({ ahora = Date.now(), margenMs = 60_000 } = {}) =>
        sql("SELECT * FROM envios WHERE estado = 'enviando' AND actualizado < ? ORDER BY creado")
            .all(ahora - margenMs).map(f => ({ ...f, aceptado: !!f.aceptado, datos: leerJson(f.datos, {}) }));

    /** Los envíos que ya toca mandar: los retenidos a los que se les acabó la espera (un dudoso no se manda nunca solo). */
    const enviosQueTocan = (ahora = Date.now(), limite = 20) =>
        sql("SELECT * FROM envios WHERE estado = 'retenido' AND retiene_hasta <= ? ORDER BY retiene_hasta LIMIT ?")
            .all(ahora, limite).map(f => ({ ...f, comprobado: !!f.comprobado, aceptado: !!f.aceptado, datos: leerJson(f.datos, {}) }));

    /** Los dudosos a los que ya toca mirar en Enviados (los que esperan a su dueño llevan `retiene_hasta` muy lejos). */
    const enviosDudososQueTocan = (ahora = Date.now(), limite = 20) =>
        sql("SELECT * FROM envios WHERE estado = 'dudoso' AND retiene_hasta <= ? ORDER BY retiene_hasta LIMIT ?")
            .all(ahora, limite).map(f => ({ ...f, comprobado: !!f.comprobado, aceptado: !!f.aceptado, datos: leerJson(f.datos, {}) }));

    /** La carpeta de los mensajes retenidos: al lado de la base, 0600. */
    const dirEnvios = () => ruta.replace(/\.db$/, "") + "-envios";

    /** Guarda el mensaje compuesto de un envío retenido (los bytes exactos, con su Cco) para mandarlo cuando toque. */
    const guardarMimeEnvio = (id, fuente) => {
        mkdirSync(dirEnvios(), { recursive: true, mode: 0o700 });
        if (!/^[0-9a-f]{4,32}$/.test(String(id))) throw new Error(`id de envío con mala forma: ${id}`);
        writeFileSync(`${dirEnvios()}/${id}.mime`, fuente, { mode: 0o600 });
        return `${dirEnvios()}/${id}.mime`;
    };

    const leerMimeEnvio = id => {
        if (!/^[0-9a-f]{4,32}$/.test(String(id))) return null;
        try {
            return readFileSync(`${dirEnvios()}/${id}.mime`);
        } catch {
            return null;
        }
    };

    const borrarMimeEnvio = id => {
        if (!/^[0-9a-f]{4,32}$/.test(String(id))) return false;
        try {
            unlinkSync(`${dirEnvios()}/${id}.mime`);
            return true;
        } catch {
            return false;
        }
    };

    // --- borradores con versiones --------------------------------------------------------------------------------------

    /** La ficha de un borrador (`{ version, estado }`), o `null` si no se ha visto nunca. */
    const borrador = idC => {
        const f = sql("SELECT * FROM borradores WHERE id_c = ?").get(String(idC ?? ""));
        return f ?? null;
    };

    /**
     * **Reserva** la versión siguiente de un borrador **antes** de hablar con el proveedor: en una sola transacción se mira la
     * versión actual, se comprueba que es la que se pide y se apunta la nueva (la ficha y su fila de versión). Dos ediciones a la vez
     * con la misma versión no pueden pasar las dos (auditoría del PR #2, punto 2.3).
     *
     * Devuelve `{ ok: true, version, anterior }` a quien se la queda, o `{ ok: false, motivo, version_actual, estado }`.
     * `soltarVersionBorrador` la devuelve si el proveedor falla después.
     */
    const reservarVersionBorrador = ({ idC, versionEsperada = null, versionInicial = 0, cuenta, id = null, asunto = "", dato = {} }) =>
        enTransaccion(() => {
            const ficha = sql("SELECT * FROM borradores WHERE id_c = ?").get(String(idC));
            const actual = ficha?.version ?? Number(versionInicial ?? 0) ?? 0;
            if (ficha?.estado === "enviado") return { ok: false, motivo: "enviado", version_actual: actual };
            if (ficha?.estado === "borrado") return { ok: false, motivo: "borrado", version_actual: actual };
            if (versionEsperada === null || versionEsperada === undefined) return { ok: false, motivo: "falta_version", version_actual: actual };
            if (Number(versionEsperada) !== Number(actual)) return { ok: false, motivo: "conflicto", version_actual: actual };
            const version = actual + 1;
            sql(
                `INSERT INTO borradores (id_c, cuenta, version, estado, id, actualizado) VALUES (?, ?, ?, 'borrador', ?, ?)
                 ON CONFLICT(id_c) DO UPDATE SET version = excluded.version, actualizado = excluded.actualizado`
            ).run(String(idC), String(cuenta), version, id, Date.now());
            sql(
                `INSERT INTO borradores_versiones (id_c, version, creada, asunto, dato) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(id_c, version) DO UPDATE SET dato = excluded.dato`
            ).run(String(idC), version, Date.now(), asunto ?? null, JSON.stringify(dato ?? {}));
            return { ok: true, version, anterior: actual };
        });

    /** Devuelve una versión reservada que no llegó a guardarse (el proveedor falló): la ficha vuelve a la de antes. */
    const soltarVersionBorrador = ({ idC, version, anterior = 0 }) =>
        enTransaccion(() => {
            sql("DELETE FROM borradores_versiones WHERE id_c = ? AND version = ?").run(String(idC), Number(version));
            sql("UPDATE borradores SET version = ?, actualizado = ? WHERE id_c = ? AND version = ?")
                .run(Number(anterior), Date.now(), String(idC), Number(version));
            return true;
        });

    /** Apunta una versión nueva de un borrador y deja las anteriores para saber qué pasó. */
    const guardarBorradorVersion = ({ idC, version, cuenta, id = null, estado = "borrador", asunto = "", dato = {} }) => {
        sql(
            `INSERT INTO borradores (id_c, cuenta, version, estado, id, actualizado) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(id_c) DO UPDATE SET version = excluded.version, estado = excluded.estado, id = excluded.id, actualizado = excluded.actualizado`
        ).run(String(idC), String(cuenta), Number(version), String(estado), id, Date.now());
        sql(
            "INSERT INTO borradores_versiones (id_c, version, creada, asunto, dato) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id_c, version) DO UPDATE SET dato = excluded.dato"
        ).run(String(idC), Number(version), Date.now(), asunto ?? null, JSON.stringify(dato ?? {}));
        return borrador(idC);
    };

    /** Marca qué pasó con un borrador (`enviado`, `borrado`): guardar después con la versión vieja avisa. */
    const marcarBorrador = (idC, estado) => {
        sql("UPDATE borradores SET estado = ?, actualizado = ? WHERE id_c = ?").run(String(estado), Date.now(), String(idC));
        return borrador(idC);
    };

    // --- estado ------------------------------------------------------------------------------------------------------

    /** Lo que el servicio apunta entre arranques (el `historyId` de Gmail, la última pasada, la ventana inicial…). */
    const estado = (clave, porDefecto = null) => {
        const f = sql("SELECT valor FROM estado WHERE clave = ?").get(clave);
        return f ? leerJson(f.valor, porDefecto) : porDefecto;
    };
    const ponerEstado = (clave, valor) => sql("INSERT INTO estado (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor").run(clave, JSON.stringify(valor ?? null));

    // --- el testigo del consentimiento OAuth ---------------------------------------------------------------------------

    /**
     * Apunta un `state` del consentimiento OAuth: la cuenta que empezó la autorización, su proveedor, el verificador de PKCE y
     * cuándo. Se borra de paso lo que ya caducó (nada de crecer sin fin).
     */
    const crearEstadoOAuth = ({ estado, cuenta, proveedor = null, verificador = null, creado = Date.now(), vidaMs = 10 * 60_000 }) => {
        sql("DELETE FROM oauth_estados WHERE creado < ?").run(creado - vidaMs);
        sql("INSERT INTO oauth_estados (estado, cuenta, proveedor, verificador, creado) VALUES (?, ?, ?, ?, ?)")
            .run(String(estado), String(cuenta), proveedor ?? null, verificador ?? null, creado);
        return { estado: String(estado), cuenta: String(cuenta), proveedor: proveedor ?? null, verificador: verificador ?? null, creado };
    };

    /**
     * Gasta un `state`: devuelve su ficha **una sola vez** (si no está, `null`; si es más vieja que `vidaMs`,
     * `{ caducado: true }`). Se borra al usarlo, pase lo que pase después: un consentimiento repetido no vale dos veces.
     */
    const usarEstadoOAuth = ({ estado, ahora = Date.now(), vidaMs = 10 * 60_000 }) =>
        enTransaccion(() => {
            const f = sql("SELECT * FROM oauth_estados WHERE estado = ?").get(String(estado ?? ""));
            if (!f) return null;
            sql("DELETE FROM oauth_estados WHERE estado = ?").run(String(estado));
            if (ahora - Number(f.creado) > vidaMs) return { caducado: true, cuenta: f.cuenta, proveedor: f.proveedor };
            return { caducado: false, cuenta: f.cuenta, proveedor: f.proveedor, verificador: f.verificador, creado: f.creado };
        });

    // --- lo de arriba, tal cual --------------------------------------------------------------------------------------

    const leerMensaje = f => ({
        ...f,
        referencias: leerJson(f.referencias, null),
        para: leerJson(f.para, null),
        cc: leerJson(f.cc, null),
        cco: leerJson(f.cco, null),
        responder_a: leerJson(f.responder_a, null),
        adjuntos: leerJson(f.adjuntos, []),
        carpetas: leerJson(f.carpetas, []),
        destacado: !!f.destacado,
        leido: !!f.leido,
        con_adjuntos: !!f.con_adjuntos,
        en_bandeja: !!f.en_bandeja,
        en_enviados: !!f.en_enviados,
        en_borradores: !!f.en_borradores,
        en_papelera: !!f.en_papelera,
        en_spam: !!f.en_spam,
        cuerpo_ok: !!f.cuerpo_ok
    });

    const cerrar = () => {
        for (const s of preparado.values()) {
            try {
                s.finalize?.();
            } catch {
                /* da igual al cerrar */
            }
        }
        preparado.clear();
        oyentes.clear();
        try {
            db.close();
        } catch {
            /* ya estaba */
        }
    };

    /** Ruega al fichero que suelte lo del WAL (para las copias de seguridad y las pruebas). */
    const compactar = () => {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        soloElDueno(ruta);
    };

    /**
     * El mantenimiento periódico del espacio: poda lo que ya no hace falta (eventos viejos, la cola completada y la idempotencia
     * caducada) y devuelve al fichero el sitio de lo borrado (`incremental_vacuum`, que es lo que pide el `auto_vacuum`). No toca
     * los mensajes ni los envíos: solo lo que caduca.
     */
    const mantenimiento = ({ antesEventos = Date.now() - 7 * DIA_MS, antesIdempotencia = Date.now() - 24 * 60 * 60_000 } = {}) => {
        const podado = enTransaccion(() => {
            const eventos = sql("DELETE FROM eventos WHERE hora < ?").run(antesEventos).changes;
            const cola = sql("DELETE FROM cola WHERE hecha IS NOT NULL").run().changes;
            const idempotencia = sql("DELETE FROM idempotencia WHERE creada < ?").run(antesIdempotencia).changes;
            return { eventos, cola, idempotencia };
        });
        db.exec("PRAGMA incremental_vacuum(500)");
        return podado;
    };

    return {
        db, ruta, hayFts: fts,
        cuentas, guardarCuenta, borrarCuenta,
        carpetas, guardarCarpeta, borrarCarpeta, rutaDeUso,
        guardarMensaje, mensaje, mensajePorC, internoDe, copiasDe, idCsRepetidos, actualizarMensaje, borrarMensaje, hilo, enHilo, resumenDeHilo, listar, listarPagina, contar, masRecienteDe,
        sinCuerpo, idsDeCarpeta, porRutaUid,
        guardarContenido, leerContenido, dirAdjuntos,
        reglas, guardarRegla, borrarRegla,
        encolar, pendientes, cerrarCola, reintentarCola, colaPendiente, colaSinConfirmar, colaSinConfirmarFilas, descartarSinConfirmar,
        idempotencia, guardarIdempotencia, reservarIdempotencia, liberarIdempotencia, atarIdempotencia,
        guardarEnvio, guardarEnvioConClave, guardarEnvioSi, envio, enviosDe, enviosQueTocan, enviosDudososQueTocan,
        enviosSinLatido, tocarEnvio, reservarEnvio, deshacerEnvio, guardarMimeEnvio, leerMimeEnvio, borrarMimeEnvio,
        borrador, guardarBorradorVersion, reservarVersionBorrador, soltarVersionBorrador, marcarBorrador,
        anotarEvento, escuchar, eventos, limpiarEventos, mantenimiento,
        estado, ponerEstado, crearEstadoOAuth, usarEstadoOAuth,
        enTransaccion, cerrar, compactar
    };
}

// --- detalles de la fila ---------------------------------------------------------------------------------------------

/** Los valores por defecto de un mensaje al insertarlo (los que no vengan). */
const DEFAULTS = {
    hilo: null, message_id: null, referencias: null, en_respuesta: null, asunto: "", de_nombre: null, de_correo: null,
    para: null, cc: null, cco: null, fecha: Date.now(), extracto: "", leido: 1, destacado: 0, con_adjuntos: 0, tamano: null,
    adjuntos: "[]", carpetas: "[]", ruta: null, uid: null, gid: null,
    en_bandeja: 0, en_enviados: 0, en_borradores: 0, en_papelera: 0, en_spam: 0, cuerpo_ok: 0, actualizado: Date.now(),
    id_c: null, version: 0, responder_a: null
};

/** El objeto de valores de un mensaje, ya ordenado por CAMPOS (lo que la sentencia de INSERT espera). */
function DB_VALORES(m) {
    const o = {};
    for (const c of CAMPOS) o[c] = c in m ? m[c] : (DEFAULTS[c] ?? null);
    if (!o.hilo) o.hilo = o.message_id ?? o.id;
    return o;
}

/**
 * Deja el fichero de la base (y los del WAL) en 0600: el correo es de quien lo tiene, no del resto de la máquina. Si algo no está o
 * el sistema no deja cambiarlo, se sigue: no es motivo para no arrancar.
 */
function soloElDueno(ruta) {
    for (const fichero of [ruta, `${ruta}-wal`, `${ruta}-shm`]) {
        try {
            chmodSync(fichero, 0o600);
        } catch {
            /* no está (todavía) o no se puede */
        }
    }
}

const leerJson = (texto, porDefecto) => {
    if (texto === null || texto === undefined) return porDefecto;
    try {
        return JSON.parse(texto);
    } catch {
        return porDefecto;
    }
};

/** Una lista de valores de un argumento de la API (acepta un valor suelto o una lista). */
export function lista(l) {
    if (Array.isArray(l)) return l.filter(x => x !== undefined && x !== null && x !== "");
    if (l === undefined || l === null || l === "") return [];
    return [l];
}

/** Un id aleatorio en hex (reglas y fichas internas). */
export function randomHex(bytes) {
    return randomBytes(bytes).toString("hex");
}
