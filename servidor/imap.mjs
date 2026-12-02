/**
 * Cliente IMAP4rev1 (RFC 3501) mínimo y sin dependencias, para el servidor de correo de Atenea: lo justo para mantener una
 * copia local sincronizada de un buzón.
 *
 * Decisiones que importan:
 *
 * - Una sola conexión y un comando a la vez. No hay pipelining: cada comando lleva su etiqueta correlativa (`A1`,
 *   `A2`…) y espera su `OK`/`NO`/`BAD` antes de mandar el siguiente. Con eso el orden de las respuestas no se puede
 *   liar y el código cabe en la cabeza; para sincronizar un buzón no hace falta más.
 * - Las respuestas se leen por líneas, pero los literales (`{123}`) se leen por bytes: un mensaje puede traer CRLF
 *   dentro y no se puede trocear por líneas sin romperlo.
 * - Todo lo que baja el cuerpo de un mensaje va con `BODY.PEEK`: sincronizar no puede marcar nada como leído.
 * - CONDSTORE y QRESYNC solo si el servidor los anuncia. Con CONDSTORE se pide `HIGHESTMODSEQ` en el `SELECT` (y se
 *   devuelve en `abrir`), y con QRESYNC se reabre el buzón con `(QRESYNC (uidvalidez modseq))`, que además de los
 *   cambios trae `VANISHED` con los UID que ya no están. Lo aprendido se guarda por carpeta en `this.estados` para la
 *   siguiente apertura.
 * - Sin QRESYNC, un `* n EXPUNGE` durante `IDLE` viene con número de secuencia, no con UID. Para poder devolver UIDs,
 *   `vigilar` levanta antes un mapa secuencia→UID con `FETCH 1:* (UID)` (por trozos de 500). Si el buzón pasa de
 *   `MAX_MAPA` mensajes no se levanta y esos `EXPUNGE` salen con `uids: []` y `secuencias: [n]`: es preferible decirlo
 *   a inventarse un UID.
 * - Nombres de buzón en UTF-7 modificado (RFC 3501, 5.1.3) los dos sentidos: `[Gmail]/Enviados` no lleva nada raro,
 *   pero `Enviados/Enviados` con tildes sí, y un `SELECT` con UTF-8 a pelo lo rechazan casi todos los servidores.
 * - `MOVE` (RFC 6851) si está anunciado; si no, `UID COPY` + `\Deleted` + `EXPUNGE`.
 * - Los errores del servidor salen como `Error` con el texto entre paréntesis, y un `NO [AUTHENTICATIONFAILED]` lleva
 *   `error.autenticacion = true` para que el que llama sepa que no es un problema de red.
 *
 * Lo que NO hace: STARTTLS (o TLS implícito o nada; los servidores de verdad van por 993), comprimir
 * (`COMPRESS=DEFLATE`), ni entender `BODYSTRUCTURE` más allá de devolverlo tal cual.
 */
import { connect as conectarTcp } from "node:net";
import { connect as conectarTls } from "node:tls";

const CRLF = "\r\n";
/** UIDs por comando de FETCH: lotes de 50, que el contrato lo pide y un `1:40000` revienta el buffer. */
const LOTE_UIDS = 50;
/** Mensajes por comando al levantar el mapa secuencia→UID. */
const TROZO_MAPA = 500;
/** Por encima de esto no se levanta el mapa: sale caro y un EXPUNGE sin QRESYNC se queda sin UID. */
const MAX_MAPA = 5_000;
/** Tope al expandir un conjunto (`1:100000` en un SEARCH) para no llenar la memoria. */
const MAX_RANGO = 100_000;

const MESES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* ---------------------------------------------------------------------------------------------------------------- */
/* Cadenas, fechas y nombres de buzón                                                                                */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Una cadena para el protocolo: entre comillas, con `"` y `\` escapados. Nada de CRLF, que partiría el comando. */
function cita(valor) {
    const texto = String(valor ?? "");
    if (/[\r\n]/.test(texto)) throw new Error(`Cadena no válida para IMAP: ${JSON.stringify(texto)}`);
    return `"${texto.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Quita las comillas de una cadena IMAP y deshace sus escapes; si no está entrecomillada, la deja como está. */
function descomillar(valor) {
    const texto = String(valor ?? "").trim();
    if (!texto.startsWith('"')) return texto;
    let salida = "";
    for (let i = 1; i < texto.length; i++) {
        const caracter = texto[i];
        if (caracter === "\\" && i + 1 < texto.length) {
            salida += texto[i + 1];
            i++;
            continue;
        }
        if (caracter === '"') break;
        salida += caracter;
    }
    return salida;
}

/** `12-Mar-2024`, que es como se piden las fechas en IMAP (mes en inglés, día sin ceros). Se usa UTC. */
function fechaImap(valor) {
    const fecha = valor instanceof Date ? valor : new Date(valor);
    if (Number.isNaN(fecha.getTime())) throw new Error(`Fecha no válida para IMAP: ${String(valor)}`);
    return `${fecha.getUTCDate()}-${MESES[fecha.getUTCMonth()]}-${fecha.getUTCFullYear()}`;
}

/**
 * Nombre de buzón → UTF-7 modificado (RFC 3501, 5.1.3): el ASCII imprimible va tal cual, `&` va como `&-` y lo demás
 * se codifica en UTF-16BE en base64 con `,` en vez de `/` y sin relleno.
 */
export function aUtf7Modificado(nombre) {
    const texto = String(nombre ?? "");
    let salida = "";
    let pendiente = "";
    const cerrar = () => {
        if (!pendiente) return;
        const bytes = Buffer.from(pendiente, "utf16le");
        bytes.swap16();
        salida += `&${bytes.toString("base64").replace(/=+$/, "").replace(/\//g, ",")}-`;
        pendiente = "";
    };
    for (const caracter of texto) {
        const codigo = caracter.codePointAt(0);
        if (caracter === "&") {
            cerrar();
            salida += "&-";
        } else if (codigo >= 0x20 && codigo <= 0x7e) {
            cerrar();
            salida += caracter;
        } else {
            pendiente += caracter;
        }
    }
    cerrar();
    return salida;
}

/** UTF-7 modificado → nombre de buzón en UTF-8. */
export function deUtf7Modificado(nombre) {
    return String(nombre ?? "").replace(/&([^-]*)-/g, (todo, datos) => {
        if (!datos) return "&";
        const base64 = datos.replace(/,/g, "/");
        const relleno = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
        const bytes = Buffer.from(relleno, "base64");
        if (bytes.length % 2 !== 0) return todo;
        bytes.swap16();
        return bytes.toString("utf16le");
    });
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Analizadores de respuestas                                                                                        */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Expande un conjunto IMAP (`1:3,7`) a números. Los `*` y los rangos abiertos se ignoran. */
function expandirConjunto(texto) {
    const numeros = [];
    for (const trozo of String(texto ?? "").split(",")) {
        const limpio = trozo.trim();
        if (!limpio) continue;
        const rango = /^(\d+):(\d+)$/.exec(limpio);
        if (rango) {
            const desde = Number(rango[1]);
            const hasta = Number(rango[2]);
            if (hasta < desde) continue;
            if (hasta - desde > MAX_RANGO) continue;
            for (let n = desde; n <= hasta; n++) numeros.push(n);
            continue;
        }
        if (/^\d+$/.test(limpio)) numeros.push(Number(limpio));
    }
    return numeros;
}

/** Número o lista de números/cadenas → UIDs, expandiendo rangos numéricos y sin repetir. */
function aListaDeUids(valor) {
    const texto = Array.isArray(valor) ? valor.join(",") : String(valor ?? "");
    const uids = [];
    for (const trozo of texto.split(/[\s,]+/).filter(Boolean)) {
        const rango = /^(\d+):(\d+)$/.exec(trozo);
        if (rango) {
            const desde = Math.min(Number(rango[1]), Number(rango[2]));
            const hasta = Math.max(Number(rango[1]), Number(rango[2]));
            if (hasta - desde > MAX_RANGO) throw new Error(`Rango de UIDs demasiado grande: ${trozo}`);
            for (let uid = desde; uid <= hasta; uid++) uids.push(uid);
            continue;
        }
        const numero = Number(trozo);
        if (!Number.isInteger(numero) || numero <= 0) throw new Error(`UID no válido: ${trozo}`);
        uids.push(numero);
    }
    return [...new Set(uids)].sort((a, b) => a - b);
}

/** `\Seen`, `seen` o `\\Seen` → `\Seen`; lo que no es de sistema (`$Etiqueta`, `NoSpam`) se queda tal cual. */
function normalizarFlag(flag) {
    const texto = String(flag ?? "").trim();
    if (!texto) throw new Error("Flag vacío");
    if (texto.startsWith("\\")) return texto;
    if (texto.startsWith("$")) return texto;
    const sistema = { seen: "\\Seen", answered: "\\Answered", flagged: "\\Flagged", deleted: "\\Deleted", draft: "\\Draft", recent: "\\Recent" };
    return sistema[texto.toLowerCase()] ?? texto;
}

/** Cabeceras de un `BODY[HEADER…]` o `RFC822.HEADER`: objeto en minúsculas, plegadas desplegadas, repetidas con `, `. */
function cabecerasDe(datos) {
    const cabeceras = {};
    if (!Buffer.isBuffer(datos)) return cabeceras;
    // Las cabeceras son ASCII, pero algunos servidores y clientes meten bytes de 8 bits sin codificar: UTF-8 si lo es y, si no, latin1
    // (un byte = un carácter), que es lo que casi siempre quería decir. Decodificar a la fuerza como UTF-8 los dejaba en «�».
    let crudo;
    try {
        crudo = new TextDecoder("utf-8", { fatal: true }).decode(datos);
    } catch {
        crudo = datos.toString("latin1");
    }
    const texto = crudo.replace(/\r\n/g, "\n");
    const lineas = texto.split("\n");
    let nombre = null;
    let valor = "";
    const guardar = () => {
        if (nombre === null) return;
        const limpio = valor.replace(/\s+/g, " ").trim();
        cabeceras[nombre] = nombre in cabeceras ? `${cabeceras[nombre]}, ${limpio}` : limpio;
        nombre = null;
        valor = "";
    };
    for (const linea of lineas) {
        if (linea === "") break;
        if ((linea.startsWith(" ") || linea.startsWith("\t")) && nombre !== null) {
            valor += ` ${linea.trim()}`;
            continue;
        }
        guardar();
        const dosPuntos = linea.indexOf(":");
        if (dosPuntos <= 0) continue;
        nombre = linea.slice(0, dosPuntos).trim().toLowerCase();
        valor = linea.slice(dosPuntos + 1);
    }
    guardar();
    return cabeceras;
}

/** Nombre de atributo de FETCH, que puede llevar corchetes con espacios y paréntesis dentro. */
function leerNombreAtributo(texto, desde) {
    let i = desde;
    while (i < texto.length && texto[i] !== " " && texto[i] !== "(" && texto[i] !== ")" && texto[i] !== "[") i++;
    if (texto[i] === "[") {
        let profundidad = 0;
        while (i < texto.length) {
            const caracter = texto[i];
            if (caracter === "[") profundidad++;
            else if (caracter === "]") {
                profundidad--;
                if (profundidad === 0) {
                    i++;
                    break;
                }
            }
            i++;
        }
    }
    return { nombre: texto.slice(desde, i), fin: i };
}

/** Valor de FETCH: lista, cadena, literal, NIL o átomo. Los literales se sacan del array en orden. */
function leerValor(texto, desde, literales, cursor) {
    let i = desde;
    while (texto[i] === " ") i++;
    const inicial = texto[i];
    if (inicial === "(") {
        const lista = [];
        i++;
        while (i < texto.length) {
            while (texto[i] === " ") i++;
            if (texto[i] === ")" || i >= texto.length) {
                i++;
                break;
            }
            const { valor, fin } = leerValor(texto, i, literales, cursor);
            lista.push(valor);
            i = fin;
        }
        return { valor: lista, fin: i };
    }
    if (inicial === '"') {
        let salida = "";
        i++;
        while (i < texto.length) {
            const caracter = texto[i];
            if (caracter === "\\" && i + 1 < texto.length) {
                salida += texto[i + 1];
                i += 2;
                continue;
            }
            if (caracter === '"') {
                i++;
                break;
            }
            salida += caracter;
            i++;
        }
        return { valor: salida, fin: i };
    }
    if (inicial === "{") {
        const marca = /^\{(\d+)\+?\}/.exec(texto.slice(i));
        if (!marca) return { valor: null, fin: i };
        const literal = literales[cursor.n] ?? Buffer.alloc(0);
        cursor.n += 1;
        return { valor: literal, fin: i + marca[0].length };
    }
    let j = i;
    while (j < texto.length && texto[j] !== " " && texto[j] !== ")") j++;
    const atomo = texto.slice(i, j);
    return { valor: /^NIL$/i.test(atomo) ? null : atomo, fin: j };
}

/** `* 12 FETCH (UID 4 FLAGS (\Seen) BODY[] {123}…)` → `{ secuencia, atributos }`. */
function analizarFetch(texto, literales = []) {
    const cabecera = /^\*\s+(\d+)\s+FETCH\s+\(/i.exec(texto);
    if (!cabecera) return null;
    let i = cabecera[0].length;
    const cursor = { n: 0 };
    const atributos = {};
    while (i < texto.length) {
        while (texto[i] === " ") i++;
        if (i >= texto.length || texto[i] === ")") break;
        const { nombre, fin } = leerNombreAtributo(texto, i);
        const { valor, fin: finValor } = leerValor(texto, fin, literales, cursor);
        i = finValor;
        if (nombre) atributos[nombre.toUpperCase()] = valor;
    }
    return { secuencia: Number(cabecera[1]), atributos };
}

/** `* LIST (\HasNoChildren) "/" "INBOX"` → la carpeta del contrato, o `null` si la línea no es un LIST. */
function analizarLista(respuesta) {
    const texto = respuesta.texto;
    const cabecera = /^\*\s+LIST\s+\(([^)]*)\)\s+(\S+|NIL)\s+(.*)$/i.exec(texto);
    if (!cabecera) return null;
    const atributos = cabecera[1].trim() ? cabecera[1].trim().split(/\s+/) : [];
    let separador = cabecera[2];
    separador = /^NIL$/i.test(separador) ? null : descomillar(separador);
    const resto = cabecera[3].trim();
    let ruta;
    if (/^\{\d+\+?\}$/.test(resto) && respuesta.literales.length) ruta = respuesta.literales[0].toString("utf8");
    else if (resto.startsWith('"')) ruta = descomillar(resto);
    else ruta = resto;
    ruta = deUtf7Modificado(ruta);
    const nombre = separador ? (ruta.split(separador).pop() ?? ruta) : ruta;
    return { ruta, nombre, separador, atributos };
}

/** `[COPYUID 1 1,2 10,11]` o `[APPENDUID 1 12]` de una respuesta `OK`. */
function analizarCopyUid(texto) {
    const copia = /\[COPYUID\s+(\d+)\s+([\d,:]+)\s+([\d,:]+)\]/i.exec(String(texto ?? ""));
    if (copia) {
        return { uidValidez: Number(copia[1]), origen: expandirConjunto(copia[2]), destino: expandirConjunto(copia[3]) };
    }
    return null;
}

/** Error con el texto del servidor entre paréntesis y `autenticacion` cuando el `NO` es de credenciales. */
function errorDeEstado(comando, estado, texto) {
    const limpio = String(texto ?? "").replace(/\s+/g, " ").trim();
    const error = new Error(`El servidor rechazó «${comando}»: ${estado}${limpio ? ` (${limpio})` : ""}`);
    error.estado = estado;
    error.respuesta = limpio;
    error.codigo = /^\[([A-Z0-9-]+)/i.exec(limpio)?.[1]?.toUpperCase() ?? null;
    if (["AUTHENTICATIONFAILED", "AUTHORIZATIONFAILED", "EXPIRED", "PRIVACYREQUIRED"].includes(error.codigo)) {
        error.autenticacion = true;
    }
    return error;
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Lector de respuestas                                                                                              */
/* ---------------------------------------------------------------------------------------------------------------- */

/**
 * Corta el flujo del socket en respuestas: una línea, o varias troceadas por literales `{n}` (el literal se lee como
 * bytes y se guarda aparte, en orden, mientras el texto conserva la marca `{n}` para poder recorrerlo).
 */
export class LectorRespuestas {
    constructor(flujo, { alRespuesta, alCerrar, alError }) {
        // Los trozos que llegan, sin copiar, y los bytes que hay en ellos. Se consume por delante y solo se copia lo que se saca
        // (una línea o un literal). Antes se hacía `Buffer.concat` en cada `data`: un mensaje grande —un adjunto de 10 MB en
        // trozos de 64 KB— copiaba el buffer entero 160 veces, O(n²), y el proceso entero esperando (auditoría del 2026-11-30).
        this.trozos = [];
        this.total = 0;
        /** Bytes que se sabe que no tienen un `\n` (para no volver a buscarlo en cada trozo que llega). */
        this.escaneado = 0;
        this.partes = [];
        this.literales = [];
        this.falta = 0;
        this.cerrado = false;
        this.alRespuesta = alRespuesta;
        this.alCerrar = alCerrar;
        this.alError = alError;
        flujo.on("data", trozo => this.empujar(trozo));
        flujo.on("error", error => {
            if (this.cerrado) return;
            this.cerrado = true;
            this.alError(error);
        });
        flujo.on("close", () => {
            if (this.cerrado) return;
            this.cerrado = true;
            this.alCerrar();
        });
    }

    /** Los `n` bytes del principio, copiados una sola vez a un buffer nuevo. */
    tomar(n) {
        const salida = Buffer.allocUnsafe(n);
        let hecho = 0;
        while (hecho < n && this.trozos.length) {
            const trozo = this.trozos[0];
            if (!trozo.length) {
                this.trozos.shift();
                continue;
            }
            const coge = Math.min(trozo.length, n - hecho);
            trozo.copy(salida, hecho, 0, coge);
            hecho += coge;
            if (coge === trozo.length) this.trozos.shift();
            else this.trozos[0] = trozo.subarray(coge);
        }
        this.total -= hecho;
        this.escaneado = Math.max(0, this.escaneado - hecho);
        return hecho === n ? salida : salida.subarray(0, hecho);
    }

    /** La posición del primer `\n` de lo que hay, o -1. Solo mira lo que no se ha mirado ya. */
    finDeLinea() {
        let base = 0;
        for (const trozo of this.trozos) {
            const desde = Math.max(0, this.escaneado - base);
            if (desde < trozo.length) {
                const i = trozo.indexOf(0x0a, desde);
                if (i !== -1) return base + i;
            }
            base += trozo.length;
        }
        this.escaneado = this.total;
        return -1;
    }

    empujar(trozo) {
        if (!trozo?.length) return;
        this.trozos.push(trozo);
        this.total += trozo.length;
        for (;;) {
            if (this.falta > 0) {
                if (this.total < this.falta) return;
                this.literales.push(this.tomar(this.falta));
                this.falta = 0;
                continue;
            }
            const fin = this.finDeLinea();
            if (fin < 0) return;
            let trozoLinea = this.tomar(fin + 1).subarray(0, fin);
            if (trozoLinea.length && trozoLinea[trozoLinea.length - 1] === 0x0d) {
                trozoLinea = trozoLinea.subarray(0, trozoLinea.length - 1);
            }
            const linea = trozoLinea.toString("utf8");
            this.partes.push(linea);
            const marca = /\{(\d+)\+?\}$/.exec(linea);
            if (marca) {
                const tamano = Number(marca[1]);
                // Un literal de cero bytes no trae nada detrás: se apunta vacío y se sigue con la línea.
                if (tamano === 0) this.literales.push(Buffer.alloc(0));
                else this.falta = tamano;
                continue;
            }
            const respuesta = { texto: this.partes.join(""), literales: this.literales };
            this.partes = [];
            this.literales = [];
            if (respuesta.texto) this.alRespuesta(respuesta);
        }
    }
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* El cliente                                                                                                        */
/* ---------------------------------------------------------------------------------------------------------------- */

export class ClienteImap {
    /**
     * @param {object} opciones
     * @param {string} opciones.host           servidor (nombre o IP)
     * @param {number} [opciones.port]         puerto (993 por defecto, que es el de TLS implícito)
     * @param {boolean} [opciones.tls]         TLS implícito; en las pruebas va en `false`
     * @param {string} [opciones.servername]   SNI del certificado (por defecto, `host`)
     * @param {string} [opciones.usuario]
     * @param {string} [opciones.contrasena]   para `LOGIN`
     * @param {string} [opciones.xoauth2]      token OAuth2; si viene, se usa `AUTHENTICATE XOAUTH2` con `usuario`
     * @param {number} [opciones.tiempoMs]     silencio máximo por comando
     * @param {(mensaje: string) => void} [opciones.log]
     */
    constructor({ host, port = 993, tls = true, servername, usuario, contrasena, xoauth2, tiempoMs = 60_000, log = () => { } } = {}) {
        if (!host) throw new Error("Falta el servidor IMAP (host)");
        this.host = host;
        this.port = port;
        this.tls = tls !== false;
        this.servername = servername ?? host;
        this.usuario = usuario;
        this.contrasena = contrasena;
        this.xoauth2 = xoauth2;
        this.tiempoMs = tiempoMs;
        this.log = typeof log === "function" ? log : () => { };

        this.socket = null;
        this.lector = null;
        this.conectado = false;
        this.autenticado = false;
        this.preauth = false;
        this.capacidades = new Set();
        this.nEtiqueta = 0;
        this.envio = null;
        this.saludo = null;
        this.idle = null;
        this.sueltas = [];
        this.estados = new Map();
        this.listaCarpetas = [];

        this.carpeta = null;
        this.existencia = 0;
        this.uidValidez = null;
        this.uidNext = null;
        this.modseq = null;
        this.condstore = false;
        this.qresync = false;
        this.escritura = true;
        this.uidsSecuencia = null;
    }

    /* ---------------------------------------------- conexión y sesión -------------------------------------------- */

    /** Abre el socket y espera el saludo (`* OK` o `* PREAUTH`). */
    async conectarSocket() {
        const socket = this.tls
            ? conectarTls({ host: this.host, port: this.port, servername: this.servername })
            : conectarTcp({ host: this.host, port: this.port });
        this.socket = socket;
        socket.setNoDelay(true);
        // Una conexión que se muere sin avisar (el router, un NAT que olvida la sesión) no tiene por qué cerrarse nunca: el
        // sistema la sondea y, si nadie contesta, la cierra, y la vigilancia (IDLE) se entera.
        socket.setKeepAlive(true, 30_000);
        const saludo = new Promise((resolver, rechazar) => {
            this.saludo = { resolver, rechazar };
        });
        // Si el servidor cierra antes de saludar, el rechazo se atiende más abajo; sin esto Node avisaría de que nadie
        // lo mira durante el `await` de la conexión.
        saludo.catch(() => { });
        this.lector = new LectorRespuestas(socket, {
            alRespuesta: respuesta => this.recibir(respuesta),
            alCerrar: () => this.alCerrar(),
            alError: error => this.alError(error)
        });
        try {
            // El connect (y el saludo TLS) con el mismo plazo que un comando: un servidor que no contesta —o una red que se come
            // los paquetes— no puede dejar la sincronización colgada para siempre (auditoría del 2026-11-30: no había timeout).
            await this.conTiempo(
                new Promise((resolver, rechazar) => {
                    socket.once(this.tls ? "secureConnect" : "connect", resolver);
                    socket.once("error", rechazar);
                }),
                `El servidor IMAP (${this.host}:${this.port}) no aceptó la conexión`
            );
        } catch (error) {
            this.romper();
            const fallo = new Error(`No se pudo conectar con el servidor IMAP (${this.host}:${this.port}): ${error.message}`);
            fallo.temporal = true;
            fallo.causa = error;
            throw fallo;
        }
        this.conectado = true;
        const respuesta = await this.conTiempo(saludo, `El servidor IMAP (${this.host}:${this.port}) no saludó`);
        const texto = respuesta.texto;
        if (/^\*\s+PREAUTH\b/i.test(texto)) this.preauth = true;
        else if (!/^\*\s+OK\b/i.test(texto)) {
            this.romper();
            throw new Error(`El servidor IMAP no saludó como es debido (${texto})`);
        }
    }

    /** Saluda, pregunta capacidades, autentica y trae la lista de carpetas. */
    async conectar() {
        if (this.conectado) throw new Error("El cliente IMAP ya está conectado");
        await this.conectarSocket();
        this.capacidades = await this.capacidad();
        if (this.preauth) this.autenticado = true;
        else await this.autenticar();
        const carpetas = await this.carpetas();
        return { capacidades: new Set(this.capacidades), carpetas };
    }

    /** `CAPABILITY` → `Set` en mayúsculas. */
    async capacidad() {
        const { lineas } = await this.pedir("CAPABILITY");
        const capacidades = new Set();
        for (const linea of lineas) {
            const encontrado = /^\*\s+CAPABILITY\s+(.*)$/i.exec(linea.texto);
            if (!encontrado) continue;
            for (const capacidad of encontrado[1].trim().split(/\s+/)) capacidades.add(capacidad.toUpperCase());
        }
        this.capacidades = capacidades;
        return capacidades;
    }

    /** LOGIN con usuario y contraseña, o AUTHENTICATE XOAUTH2 si hay token. */
    async autenticar() {
        if (!this.usuario) throw new Error("Faltan las credenciales del IMAP (usuario)");
        if (this.xoauth2) {
            const datos = Buffer.from(`user=${this.usuario}\x01auth=Bearer ${this.xoauth2}\x01\x01`, "utf8").toString("base64");
            let continuaciones = 0;
            try {
                await this.pedir("AUTHENTICATE XOAUTH2", {
                    alContinuar: () => {
                        continuaciones += 1;
                        // El servidor puede pedir más datos para explicar el fallo: se le contesta vacío y él cierra.
                        this.escribir(continuaciones === 1 ? `${datos}${CRLF}` : CRLF);
                    }
                });
            } catch (error) {
                error.autenticacion = true;
                throw error;
            }
        } else {
            try {
                await this.pedir(`LOGIN ${cita(this.usuario)} ${cita(this.contrasena ?? "")}`, {
                    registro: `LOGIN ${cita(this.usuario)} "***"`
                });
            } catch (error) {
                error.autenticacion = true;
                throw error;
            }
        }
        this.autenticado = true;
    }

    /** `LIST "" "*"` → `[{ ruta, nombre, separador, atributos }]`, con los nombres ya en UTF-8. */
    async carpetas() {
        const { lineas } = await this.pedir('LIST "" "*"');
        const carpetas = [];
        for (const linea of lineas) {
            const carpeta = analizarLista(linea);
            if (carpeta) carpetas.push(carpeta);
        }
        this.listaCarpetas = carpetas;
        return carpetas;
    }

    /** Manda un comando y espera su etiqueta. Devuelve `{ estado, texto, lineas }` con las respuestas sueltas. */
    pedir(comando, { alContinuar = null, tiempo = this.tiempoMs, registro = null } = {}) {
        if (!this.socket || !this.conectado) return Promise.reject(new Error("El cliente IMAP no está conectado"));
        if (this.envio) return Promise.reject(new Error(`Ya hay un comando IMAP en marcha («${this.envio.registro ?? this.envio.comando}»)`));
        this.nEtiqueta += 1;
        const etiqueta = `A${this.nEtiqueta}`;
        // `registro` es el comando con los secretos tapados: es lo que se apunta y lo que va en los errores. El comando
        // crudo (`LOGIN … "contraseña"`) no sale de aquí: ni al journal ni a la respuesta.
        const tapado = registro ?? comando;
        this.log(`→ ${etiqueta} ${tapado}`);
        return new Promise((resolver, rechazar) => {
            const envio = { etiqueta, comando, registro: tapado, lineas: [], alContinuar, resolver, rechazar, temporizador: null };
            if (tiempo > 0) {
                envio.temporizador = setTimeout(() => {
                    if (this.envio !== envio) return;
                    this.envio = null;
                    const error = new Error(`El servidor IMAP no contestó a «${tapado}» en ${tiempo} ms`);
                    error.temporal = true;
                    this.romper();
                    rechazar(error);
                }, tiempo);
                if (typeof envio.temporizador.unref === "function") envio.temporizador.unref();
            }
            this.envio = envio;
            try {
                this.escribir(`${etiqueta} ${comando}${CRLF}`);
            } catch (error) {
                this.envio = null;
                if (envio.temporizador) clearTimeout(envio.temporizador);
                rechazar(error);
            }
        });
    }

    escribir(datos) {
        if (!this.socket || !this.conectado) throw new Error("El cliente IMAP no está conectado");
        this.socket.write(datos);
    }

    /** Una respuesta del servidor: continuación (`+`), suelta (`*`) o la etiqueta del comando en curso. */
    recibir(respuesta) {
        const texto = respuesta.texto;
        this.log(`← ${texto.length > 400 ? `${texto.slice(0, 400)}…` : texto}`);
        if (texto.startsWith("+")) {
            this.recibirContinuacion(respuesta);
            return;
        }
        if (texto.startsWith("* ")) {
            if (this.saludo) {
                const saludo = this.saludo;
                this.saludo = null;
                saludo.resolver(respuesta);
                return;
            }
            if (/^\*\s+BYE\b/i.test(texto)) this.log("(el servidor se despide)");
            if (this.idle && this.idle.activo) {
                this.eventoIdle(respuesta);
                return;
            }
            if (this.envio) {
                this.envio.lineas.push(respuesta);
                return;
            }
            this.sueltas.push(respuesta);
            return;
        }
        if (this.envio && texto.startsWith(`${this.envio.etiqueta} `)) {
            this.finDeEnvio(respuesta);
            return;
        }
        this.sueltas.push(respuesta);
    }

    recibirContinuacion(respuesta) {
        if (this.envio && typeof this.envio.alContinuar === "function") {
            try {
                this.envio.alContinuar(respuesta);
            } catch (error) {
                const envio = this.envio;
                this.envio = null;
                if (envio.temporizador) clearTimeout(envio.temporizador);
                envio.rechazar(error);
            }
            return;
        }
        this.sueltas.push(respuesta);
    }

    finDeEnvio(respuesta) {
        const envio = this.envio;
        this.envio = null;
        if (envio.temporizador) clearTimeout(envio.temporizador);
        const resto = respuesta.texto.slice(envio.etiqueta.length + 1);
        const [estadoCrudo, ...demas] = resto.split(" ");
        const estado = (estadoCrudo ?? "").toUpperCase();
        const texto = demas.join(" ").trim();
        if (estado === "OK") {
            envio.resolver({ estado, texto, lineas: envio.lineas });
            return;
        }
        envio.rechazar(errorDeEstado(envio.registro ?? envio.comando, estado, texto));
    }

    /** La conexión se ha ido: se rechaza lo que hubiera pendiente y el cliente queda inservible hasta otro conectar. */
    alCerrar() {
        const envio = this.envio;
        this.envio = null;
        if (envio) {
            if (envio.temporizador) clearTimeout(envio.temporizador);
            const error = new Error(`Se cerró la conexión con el servidor IMAP (${this.host}:${this.port})`);
            error.temporal = true;
            envio.rechazar(error);
        }
        if (this.saludo) {
            const saludo = this.saludo;
            this.saludo = null;
            saludo.rechazar(new Error(`El servidor IMAP (${this.host}:${this.port}) cerró la conexión antes de saludar`));
        }
        if (!this.conectado) return;
        this.conectado = false;
        this.autenticado = false;
    }

    alError(error) {
        this.log(`(error de socket: ${error.message})`);
        this.alCerrar();
    }

    romper() {
        this.conectado = false;
        this.autenticado = false;
        try {
            this.socket?.destroy();
        } catch {
            // ya estaba roto
        }
    }

    /** Corre la promesa con un reloj encima, para el saludo (los comandos llevan el suyo). */
    conTiempo(promesa, mensaje) {
        if (!(this.tiempoMs > 0)) return promesa;
        let temporizador = null;
        const reloj = new Promise((resolver, rechazar) => {
            temporizador = setTimeout(() => {
                const error = new Error(`${mensaje} en ${this.tiempoMs} ms`);
                error.temporal = true;
                rechazar(error);
            }, this.tiempoMs);
            if (typeof temporizador.unref === "function") temporizador.unref();
        });
        return Promise.race([promesa, reloj]).finally(() => {
            if (temporizador) clearTimeout(temporizador);
        });
    }

    /* -------------------------------------------------- buzones -------------------------------------------------- */

    /**
     * SELECT (o EXAMINE) con CONDSTORE, y con QRESYNC si ya se conoce el buzón de una apertura anterior.
     *
     * `condstore` es verdadero solo si el servidor lo anuncia y el buzón trae `HIGHESTMODSEQ`; ese número es el que hay
     * que guardar para pedir QRESYNC la próxima vez. Con QRESYNC, de propina, vienen `desaparecidos` (los UID que ya no
     * están, de `* VANISHED (EARLIER)`) y `cambios` (los mensajes con flags nuevos desde la última vez).
     *
     * @returns {Promise<{existencia:number, uidNext:number|null, uidValidez:number|null, modseq:number|null,
     *   condstore:boolean, qresync:boolean, flags:string[], cambios:object[], desaparecidos:number[]}>}
     */
    async abrir(ruta, { escritura = true } = {}) {
        const previo = this.estados.get(ruta);
        const puedeCondstore = this.capacidades.has("CONDSTORE") || this.capacidades.has("QRESYNC");
        const usarQresync = this.capacidades.has("QRESYNC") && previo && previo.modseq !== null && previo.modseq !== undefined;
        let parametros = "";
        if (usarQresync) parametros = ` (QRESYNC (${previo.uidValidez ?? 1} ${previo.modseq}))`;
        else if (puedeCondstore) parametros = " (CONDSTORE)";
        const comando = `${escritura ? "SELECT" : "EXAMINE"} ${cita(aUtf7Modificado(ruta))}${parametros}`;
        const { lineas } = await this.pedir(comando);

        const resultado = { existencia: 0, uidNext: null, uidValidez: null, modseq: null, flags: [], cambios: [], desaparecidos: [] };
        for (const linea of lineas) {
            const texto = linea.texto;
            let encontrado;
            if ((encontrado = /^\*\s+(\d+)\s+EXISTS\b/i.exec(texto))) resultado.existencia = Number(encontrado[1]);
            else if ((encontrado = /^\*\s+FLAGS\s+\((.*)\)\s*$/i.exec(texto))) {
                resultado.flags = encontrado[1].trim() ? encontrado[1].trim().split(/\s+/) : [];
            } else if ((encontrado = /^\*\s+OK\s+\[UIDVALIDITY\s+(\d+)\]/i.exec(texto))) resultado.uidValidez = Number(encontrado[1]);
            else if ((encontrado = /^\*\s+OK\s+\[UIDNEXT\s+(\d+)\]/i.exec(texto))) resultado.uidNext = Number(encontrado[1]);
            else if ((encontrado = /^\*\s+OK\s+\[HIGHESTMODSEQ\s+(\d+)\]/i.exec(texto))) resultado.modseq = Number(encontrado[1]);
            else if ((encontrado = /^\*\s+VANISHED(?:\s+\(EARLIER\))?\s+([\d,:]+)\s*$/i.exec(texto))) {
                resultado.desaparecidos.push(...expandirConjunto(encontrado[1]));
            } else if (/^\*\s+\d+\s+FETCH\b/i.test(texto)) {
                const fetch = analizarFetch(texto, linea.literales);
                if (fetch) {
                    const cambio = { secuencia: fetch.secuencia, uid: null, flags: null, modseq: null };
                    for (const [nombre, valor] of Object.entries(fetch.atributos)) {
                        if (nombre === "UID") cambio.uid = Number(valor);
                        else if (nombre === "FLAGS") cambio.flags = Array.isArray(valor) ? valor.filter(v => v !== null) : [];
                        else if (nombre === "MODSEQ") cambio.modseq = Number(Array.isArray(valor) ? valor[0] : valor);
                    }
                    resultado.cambios.push(cambio);
                }
            }
        }

        this.carpeta = ruta;
        this.escritura = escritura;
        this.existencia = resultado.existencia;
        this.uidNext = resultado.uidNext;
        this.uidValidez = resultado.uidValidez;
        this.modseq = resultado.modseq;
        this.condstore = puedeCondstore && resultado.modseq !== null;
        this.qresync = Boolean(usarQresync);
        this.uidsSecuencia = null;
        this.estados.set(ruta, {
            uidValidez: resultado.uidValidez,
            modseq: resultado.modseq ?? previo?.modseq ?? null
        });

        return {
            existencia: resultado.existencia,
            uidNext: resultado.uidNext,
            uidValidez: resultado.uidValidez,
            modseq: resultado.modseq,
            condstore: this.condstore,
            qresync: this.qresync,
            flags: resultado.flags,
            cambios: resultado.cambios,
            desaparecidos: resultado.desaparecidos
        };
    }

    /* -------------------------------------------------- mensajes -------------------------------------------------- */

    /**
     * `UID SEARCH`: por UIDs, por fecha (`SINCE`) o con el criterio crudo que se pase («UNSEEN», «SUBJECT "hola"»).
     * @returns {Promise<number[]>} UIDs de menor a mayor
     */
    async buscar({ uids, desde, criterio } = {}) {
        const partes = [];
        if (uids !== undefined && uids !== null && String(uids).trim() !== "") parteUid(uids, partes);
        if (desde) partes.push(`SINCE ${fechaImap(desde)}`);
        if (criterio && String(criterio).trim()) partes.push(String(criterio).trim());
        if (!partes.length) partes.push("ALL");
        const { lineas } = await this.pedir(`UID SEARCH ${partes.join(" ")}`);
        const encontrados = [];
        for (const linea of lineas) {
            const texto = linea.texto;
            const busqueda = /^\*\s+SEARCH((?:\s+[\d,*:]+)*)\s*$/i.exec(texto);
            if (busqueda) {
                encontrados.push(...expandirConjunto(busqueda[1].trim().replace(/\s+/g, ",")));
                continue;
            }
            const esearch = /^\*\s+ESEARCH\b.*?\bALL\s+([\d,:]+)/i.exec(texto);
            if (esearch) encontrados.push(...expandirConjunto(esearch[1]));
        }
        return [...new Set(encontrados)].sort((a, b) => a - b);
    }

    /**
     * `UID FETCH` en lotes de 50 con `BODY.PEEK` (nunca marca leído).
     *
     * Cada mensaje trae siempre las mismas claves: `uid`, `flags` y `tamano` (o `null` si no se pidieron), `modseq`
     * (solo con CONDSTORE), `cabeceras` (objeto en minúsculas, `{}` si no se pidieron), `fuente` (`Buffer` o `null`) y
     * `estructura` (`BODYSTRUCTURE` crudo o `null`). Salen ordenados por UID.
     *
     * @returns {Promise<Array<{uid:number, flags:string[]|null, tamano:number|null, modseq:number|null,
     *   cabeceras:object, fuente:Buffer|null, estructura:any}>>}
     */
    async traer(uids, { fuente = false, cabeceras = [], estructura = false, flags = true, tamano = true } = {}) {
        // Un rango abierto (`2:*`) no se puede trocear sin saber el último UID: va tal cual en un solo FETCH.
        const abierto = typeof uids === "string" && uids.includes("*") ? uids.trim() : null;
        const lista = abierto ? [] : aListaDeUids(uids);
        if (!abierto && !lista.length) return [];
        const pedirCabeceras = Array.isArray(cabeceras) && cabeceras.length > 0;
        const atributos = ["UID"];
        if (flags) atributos.push("FLAGS");
        if (tamano) atributos.push("RFC822.SIZE");
        if (this.condstore) atributos.push("MODSEQ");
        if (estructura) atributos.push("BODYSTRUCTURE");
        if (pedirCabeceras) {
            const campos = cabeceras.map(campo => String(campo).trim().toUpperCase()).filter(Boolean);
            if (campos.length) atributos.push(`BODY.PEEK[HEADER.FIELDS (${campos.join(" ")})]`);
        }
        if (fuente) atributos.push("BODY.PEEK[]");
        const pedido = `(${atributos.join(" ")})`;

        const lotes = abierto
            ? [abierto]
            : Array.from({ length: Math.ceil(lista.length / LOTE_UIDS) }, (valor, indice) => lista.slice(indice * LOTE_UIDS, (indice + 1) * LOTE_UIDS).join(","));
        const mensajes = [];
        for (const conjunto of lotes) {
            const { lineas } = await this.pedir(`UID FETCH ${conjunto} ${pedido}`);
            for (const linea of lineas) {
                const fetch = analizarFetch(linea.texto, linea.literales);
                if (!fetch) continue;
                mensajes.push(this.aMensaje(fetch));
            }
        }
        // Los lotes pueden venir desordenados si el servidor contesta raro: se devuelven por UID, como `buscar`.
        return mensajes.sort((a, b) => (a.uid ?? 0) - (b.uid ?? 0));
    }

    /** Un FETCH ya analizado → la entrada que devuelve `traer`. */
    aMensaje(fetch) {
        const mensaje = { uid: null, flags: null, tamano: null, modseq: null, cabeceras: {}, fuente: null, estructura: null };
        for (const [nombre, valor] of Object.entries(fetch.atributos)) {
            const clave = nombre.toUpperCase();
            if (clave === "UID") mensaje.uid = Number(valor);
            else if (clave === "FLAGS") mensaje.flags = Array.isArray(valor) ? valor.filter(item => item !== null) : [];
            else if (clave === "RFC822.SIZE") mensaje.tamano = Number(valor);
            else if (clave === "MODSEQ") mensaje.modseq = Number(Array.isArray(valor) ? valor[0] : valor);
            else if (clave === "BODYSTRUCTURE") mensaje.estructura = valor;
            else if (clave === "BODY[]" || clave === "RFC822") mensaje.fuente = Buffer.isBuffer(valor) ? valor : null;
            else if (clave.startsWith("BODY[HEADER") || clave === "RFC822.HEADER") mensaje.cabeceras = cabecerasDe(valor);
            else if (clave === "INTERNALDATE") mensaje.fecha = String(valor);
        }
        // El mapa de secuencia a UID se mantiene con lo que se va viendo, para traducir los EXPUNGE de IDLE.
        if (this.uidsSecuencia && fetch.secuencia >= 1 && fetch.secuencia <= this.uidsSecuencia.length) {
            this.uidsSecuencia[fetch.secuencia - 1] = mensaje.uid;
        }
        return mensaje;
    }

    /** El mensaje entero (`BODY.PEEK[]`) como Buffer. */
    async fuente(uid) {
        const numero = aListaDeUids(uid)[0];
        if (!numero) throw new Error(`UID no válido: ${String(uid)}`);
        const { lineas } = await this.pedir(`UID FETCH ${numero} (BODY.PEEK[])`);
        for (const linea of lineas) {
            const fetch = analizarFetch(linea.texto, linea.literales);
            if (fetch && Buffer.isBuffer(fetch.atributos["BODY[]"])) return fetch.atributos["BODY[]"];
        }
        throw new Error(`No hay ningún mensaje con UID ${numero} en «${this.carpeta ?? "?"}»`);
    }

    /** `UID STORE ±FLAGS.SILENT`: pone o quita flags. */
    async marcar(uids, flags, { poner = true } = {}) {
        const lista = aListaDeUids(uids);
        if (!lista.length) return true;
        const listaFlags = (Array.isArray(flags) ? flags : [flags]).map(normalizarFlag).join(" ");
        if (!listaFlags) throw new Error("No hay flags que marcar");
        await this.pedir(`UID STORE ${lista.join(",")} ${poner ? "+" : "-"}FLAGS.SILENT (${listaFlags})`);
        return true;
    }

    /** `UID COPY`. Devuelve `{ uidValidez, origen, destino }` del `COPYUID` si el servidor lo da (UIDPLUS), o `null`. */
    async copiar(uids, destino) {
        const lista = aListaDeUids(uids);
        if (!lista.length) return null;
        const { texto } = await this.pedir(`UID COPY ${lista.join(",")} ${cita(aUtf7Modificado(destino))}`);
        return analizarCopyUid(texto);
    }

    /**
     * `UID MOVE` si el servidor lo anuncia; si no, `COPY` + `\Deleted` + `EXPUNGE`.
     * Devuelve lo mismo que `copiar` (el `COPYUID`, que dice en qué UID ha quedado cada mensaje en el destino).
     */
    async mover(uids, destino) {
        const lista = aListaDeUids(uids);
        if (!lista.length) return null;
        if (this.capacidades.has("MOVE")) {
            const { texto } = await this.pedir(`UID MOVE ${lista.join(",")} ${cita(aUtf7Modificado(destino))}`);
            return analizarCopyUid(texto);
        }
        this.log("(sin MOVE: se copia, se marca \\Deleted y se expurga)");
        const copia = await this.copiar(lista, destino);
        await this.marcar(lista, ["\\Deleted"]);
        await this.expurgar(lista);
        return copia;
    }

    /** `\Deleted` y luego `UID EXPUNGE` (o `EXPUNGE` si el servidor no tiene UIDPLUS). */
    async borrar(uids) {
        const lista = aListaDeUids(uids);
        if (!lista.length) return true;
        await this.marcar(lista, ["\\Deleted"]);
        await this.expurgar(lista);
        return true;
    }

    async expurgar(lista) {
        if (this.capacidades.has("UIDPLUS")) {
            await this.pedir(`UID EXPUNGE ${lista.join(",")}`);
            return;
        }
        this.log("(sin UIDPLUS: EXPUNGE se lleva todos los \\Deleted del buzón)");
        await this.pedir("EXPUNGE");
    }

    /** `APPEND` con literal. Devuelve el UID que da el servidor con UIDPLUS, o `null` si no lo dice. */
    async anadir(carpeta, fuente, flags = []) {
        const datos = Buffer.isBuffer(fuente) ? fuente : Buffer.from(String(fuente ?? ""), "utf8");
        const listaFlags = (flags ?? []).map(normalizarFlag).join(" ");
        const etiquetaFlags = listaFlags ? ` (${listaFlags})` : "";
        let enviado = false;
        const { texto } = await this.pedir(`APPEND ${cita(aUtf7Modificado(carpeta))}${etiquetaFlags} {${datos.length}}`, {
            alContinuar: () => {
                if (enviado) return;
                enviado = true;
                this.escribir(Buffer.concat([datos, Buffer.from(CRLF, "utf8")]));
            }
        });
        const appendUid = /\[APPENDUID\s+(\d+)\s+([\d,]+)\]/i.exec(texto);
        if (!appendUid) return null;
        return Number(appendUid[2].split(",")[0]);
    }

    /* --------------------------------------------------- IDLE ---------------------------------------------------- */

    /** Deja el mapa secuencia→UID listo para traducir los `EXPUNGE` que no traen UID (sin QRESYNC). */
    async prepararMapa() {
        this.uidsSecuencia = null;
        if (this.qresync) return;
        const total = this.existencia ?? 0;
        if (total === 0) {
            this.uidsSecuencia = [];
            return;
        }
        if (total > MAX_MAPA) {
            this.log(`(«${this.carpeta}» tiene ${total} mensajes: sin mapa de secuencias, los EXPUNGE de IDLE irán sin UID)`);
            return;
        }
        const uids = new Array(total).fill(null);
        for (let desde = 1; desde <= total; desde += TROZO_MAPA) {
            const hasta = Math.min(desde + TROZO_MAPA - 1, total);
            const { lineas } = await this.pedir(`FETCH ${desde}:${hasta} (UID)`);
            for (const linea of lineas) {
                const fetch = analizarFetch(linea.texto, linea.literales);
                if (!fetch || fetch.secuencia < desde || fetch.secuencia > hasta) continue;
                uids[fetch.secuencia - 1] = fetch.atributos.UID ? Number(fetch.atributos.UID) : null;
            }
        }
        this.uidsSecuencia = uids;
    }

    /**
     * IDLE (RFC 2177). Resuelve con lo que haya pasado hasta que el servidor corte o se acabe `duranteMs`:
     * `[{ tipo: "existe", n }, { tipo: "expunge", uids }, { tipo: "banderas", secuencia, uid }]`. `alEmpezar` se llama cuando el
     * servidor ha reconocido el IDLE, que es el momento de llamar a `pararVigilancia()` desde fuera.
     *
     * **`alEvento(evento)` se llama en cuanto llega cada cosa**, sin esperar a que acabe el IDLE: quien vigila para sincronizar no
     * puede esperar a la ventana entera (25 min) para enterarse de que ha llegado correo. El IDLE sigue en marcha.
     *
     * Los `expunge` llevan los UID cuando se saben (VANISHED con QRESYNC, o el mapa secuencia→UID que se levanta antes
     * de entrar). Si no se saben, `uids` va vacío y el número de secuencia del servidor viene en `secuencias`, que es
     * lo único que ha mandado. **`conMapa: false`** no levanta el mapa (un `FETCH 1:*` por cada entrada en IDLE, caro en un
     * buzón grande): para quien solo quiere saber *que* algo pasó, no *a cuál*.
     *
     * **`plazoDoneMs`**: tras mandar `DONE`, el servidor tiene este plazo para cerrar el IDLE. Una red que se ha quedado muda
     * sin cerrar la conexión no contesta nunca, y sin esto `vigilar` se quedaba colgado para siempre: pasado el plazo se corta
     * la conexión y se resuelve como en una caída.
     *
     * Si el servidor se despide o la conexión se cae, devuelve los eventos que tuviera (posiblemente `[]`) y deja el
     * cliente marcado como desconectado: el siguiente comando falla y el que llama sabe que toca reconectar.
     */
    async vigilar({ duranteMs = 60_000, alEmpezar, alEvento, conMapa = true, plazoDoneMs = 30_000 } = {}) {
        if (!this.autenticado) throw new Error("El cliente IMAP no ha iniciado sesión");
        if (this.idle && this.idle.activo) throw new Error("Ya hay una vigilancia en marcha");
        if (!this.carpeta) throw new Error("Hay que abrir una carpeta antes de vigilar");
        if (!this.capacidades.has("IDLE")) throw new Error("El servidor IMAP no anuncia IDLE");

        if (conMapa) await this.prepararMapa();
        else this.uidsSecuencia = null;

        const eventos = [];
        this.idle = { activo: true, reconocido: false, parando: false, eventos, alEvento, plazoDoneMs, plazo: null };
        let temporizador = null;
        try {
            await this.pedir("IDLE", {
                tiempo: 0,
                alContinuar: () => {
                    const idle = this.idle;
                    if (!idle || !idle.activo || idle.reconocido) return;
                    idle.reconocido = true;
                    if (Number.isFinite(duranteMs) && duranteMs > 0) {
                        temporizador = setTimeout(() => this.pararVigilancia(), duranteMs);
                        if (typeof temporizador.unref === "function") temporizador.unref();
                    }
                    if (typeof alEmpezar === "function") alEmpezar();
                    if (idle.parar) this.pararVigilancia();
                }
            });
            return eventos;
        } catch (error) {
            // El servidor puede cerrar el IDLE (`* BYE`) o caerse: eso no es un fallo de `vigilar`, es el final de la
            // vigilancia, y el contrato dice que se resuelve con lo que haya. Quien llama se entera de que la sesión
            // está rota en el comando siguiente, que ya falla con «no está conectado».
            if (!this.conectado) return eventos;
            throw error;
        } finally {
            if (temporizador) clearTimeout(temporizador);
            if (this.idle?.plazo) clearTimeout(this.idle.plazo);
            this.idle = null;
        }
    }

    /** Manda `DONE` al IDLE en curso (y, si el servidor no contesta en `plazoDoneMs`, corta la conexión). Sin vigilancia, no hace nada. */
    pararVigilancia() {
        const idle = this.idle;
        if (!idle || !idle.activo) return;
        idle.parar = true;
        if (!idle.reconocido || idle.parando) return;
        idle.parando = true;
        try {
            this.escribir(`DONE${CRLF}`);
            this.log("→ DONE");
        } catch {
            // la conexión ya no está: `vigilar` se entera por el cierre
        }
        if (idle.plazoDoneMs > 0) {
            idle.plazo = setTimeout(() => {
                if (this.idle !== idle) return;
                this.log(`(el servidor no cerró el IDLE en ${idle.plazoDoneMs} ms: se corta la conexión)`);
                this.romper();
            }, idle.plazoDoneMs);
            if (typeof idle.plazo.unref === "function") idle.plazo.unref();
        }
    }

    /** Una respuesta suelta mientras se está en IDLE. */
    eventoIdle(respuesta) {
        const idle = this.idle;
        if (!idle) return;
        const texto = respuesta.texto;
        const apuntar = evento => {
            idle.eventos.push(evento);
            try {
                idle.alEvento?.(evento);
            } catch (error) {
                this.log(`(el que vigila falló con un evento: ${error.message})`);
            }
        };
        let encontrado;
        if ((encontrado = /^\*\s+(\d+)\s+EXISTS\b/i.exec(texto))) {
            const n = Number(encontrado[1]);
            this.existencia = n;
            if (this.uidsSecuencia) while (this.uidsSecuencia.length < n) this.uidsSecuencia.push(null);
            apuntar({ tipo: "existe", n });
            return;
        }
        if ((encontrado = /^\*\s+(\d+)\s+EXPUNGE\b/i.exec(texto))) {
            const secuencia = Number(encontrado[1]);
            let uid = null;
            if (this.uidsSecuencia) {
                uid = this.uidsSecuencia[secuencia - 1] ?? null;
                this.uidsSecuencia.splice(secuencia - 1, 1);
            }
            if (this.existencia > 0) this.existencia -= 1;
            apuntar(uid ? { tipo: "expunge", uids: [uid] } : { tipo: "expunge", uids: [], secuencias: [secuencia] });
            return;
        }
        if ((encontrado = /^\*\s+VANISHED(?:\s+\(EARLIER\))?\s+([\d,:]+)\s*$/i.exec(texto))) {
            apuntar({ tipo: "expunge", uids: expandirConjunto(encontrado[1]) });
            return;
        }
        // Un mensaje cuyas banderas han cambiado (leído, destacado… desde otro cliente): `* n FETCH (UID u FLAGS (…))`.
        if ((encontrado = /^\*\s+(\d+)\s+FETCH\b/i.exec(texto))) {
            const uid = /\bUID\s+(\d+)/i.exec(texto)?.[1];
            apuntar({ tipo: "banderas", secuencia: Number(encontrado[1]), ...(uid ? { uid: Number(uid) } : {}) });
            return;
        }
        // RECENT y OK de aviso no son eventos de la sincronización.
    }

    /* -------------------------------------------------- cierre --------------------------------------------------- */

    /** LOGOUT y cerrar el socket. Nunca lanza: si ya estaba roto, se cierra y punto. */
    /* --------------------------------------------------- carpetas ------------------------------------------------- */

    /** Crea una carpeta (CREATE). Devuelve el nombre tal cual. */
    async crearCarpeta(ruta) {
        const nombre = String(ruta ?? "").trim();
        if (!nombre) throw new Error("crearCarpeta: falta el nombre de la carpeta");
        await this.pedir(`CREATE ${cita(aUtf7Modificado(nombre))}`);
        return nombre;
    }

    /** Renombra una carpeta (RENAME). Con un servidor que separa con `/`, el nombre nuevo es una ruta. */
    async renombrarCarpeta(ruta, nueva) {
        const desde = String(ruta ?? "").trim();
        const hasta = String(nueva ?? "").trim();
        if (!desde || !hasta) throw new Error("renombrarCarpeta: faltan la carpeta y el nombre nuevo");
        await this.pedir(`RENAME ${cita(aUtf7Modificado(desde))} ${cita(aUtf7Modificado(hasta))}`);
        return hasta;
    }

    /** Borra una carpeta (DELETE). Su correo se pierde con ella: quien la pide avisa antes. */
    async borrarCarpeta(ruta) {
        const nombre = String(ruta ?? "").trim();
        if (!nombre) throw new Error("borrarCarpeta: falta la carpeta");
        await this.pedir(`DELETE ${cita(aUtf7Modificado(nombre))}`);
        return nombre;
    }

    async cerrar() {
        try {
            this.pararVigilancia();
        } catch {
            // da igual, se está cerrando
        }
        try {
            if (this.conectado && !this.envio) await this.pedir("LOGOUT", { tiempo: 5_000 });
        } catch {
            // el servidor puede cerrar él mismo después del BYE
        }
        this.conectado = false;
        this.autenticado = false;
        this.envio = null;
        this.idle = null;
        try {
            this.socket?.end();
        } catch {
            // nada
        }
        try {
            this.socket?.destroy();
        } catch {
            // nada
        }
        this.socket = null;
        this.lector = null;
    }
}

/** Añade el criterio de UIDs a un SEARCH: `UID 1,2,3`, aceptando también rangos ya escritos (`1:5`). */
function parteUid(uids, partes) {
    if (Array.isArray(uids)) {
        partes.push(`UID ${uids.join(",")}`);
        return;
    }
    const texto = String(uids).trim();
    partes.push(/^UID\s/i.test(texto) ? texto : `UID ${texto}`);
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Direcciones                                                                                                       */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Quita los comentarios entre paréntesis de una cabecera de dirección, sin tocar lo que va entre comillas. */
function quitarComentarios(texto) {
    let salida = "";
    let profundidad = 0;
    let entreComillas = false;
    for (let i = 0; i < texto.length; i++) {
        const caracter = texto[i];
        if (entreComillas) {
            salida += caracter;
            if (caracter === "\\") {
                salida += texto[i + 1] ?? "";
                i++;
            } else if (caracter === '"') entreComillas = false;
            continue;
        }
        if (caracter === '"') {
            entreComillas = true;
            salida += caracter;
            continue;
        }
        if (caracter === "(") {
            profundidad++;
            continue;
        }
        if (caracter === ")") {
            if (profundidad > 0) profundidad--;
            continue;
        }
        if (profundidad === 0) salida += caracter;
    }
    return salida;
}

/**
 * Una dirección de cabecera → `{ nombre, correo }`. Aguanta `Ana <ana@x>`, `"Pérez, Ana" <ana@x>`, `<ana@x>`,
 * `ana@x` y los comentarios `(lo que sea)`.
 */
export function partirDireccion(valor) {
    const texto = quitarComentarios(String(valor ?? "")).trim().replace(/,\s*$/, "");
    const conAngulos = /^(.*?)\s*<([^<>]*)>\s*$/.exec(texto);
    let nombre = "";
    let correo = "";
    if (conAngulos) {
        nombre = descomillar(conAngulos[1].trim());
        correo = conAngulos[2].trim();
    } else {
        correo = descomillar(texto);
    }
    return { nombre: nombre.trim(), correo: correo.replace(/^mailto:/i, "").trim() };
}

export default ClienteImap;
