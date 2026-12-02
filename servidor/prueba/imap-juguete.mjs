/**
 * Servidor IMAP de juguete, en memoria y sin TLS, para las pruebas del cliente de `imap.mjs`.
 *
 * Habla el protocolo de verdad (una prueba con el cliente real es la que vale): literales con `{n}` y `+`,
 * `CAPABILITY`, `LOGIN`, `AUTHENTICATE XOAUTH2`, `LIST`, `SELECT`/`EXAMINE` con `UIDVALIDITY`/`UIDNEXT` y
 * `HIGHESTMODSEQ`/`QRESYNC`, `SEARCH` (`ALL`, `SINCE`, `BEFORE`, `ON`, `UID`, `SEEN`/`UNSEEN`, `DELETED`, `FLAGGED`,
 * `SUBJECT`, `HEADER`), `FETCH` (`UID`, `FLAGS`, `RFC822.SIZE`, `INTERNALDATE`, `MODSEQ`, `ENVELOPE`, `BODY[…]`, `BODY.PEEK[…]`,
 * `RFC822*`), `UID STORE`, `UID COPY`, `UID MOVE`, `APPEND`, `EXPUNGE`/`UID EXPUNGE`, `IDLE`/`DONE` y `LOGOUT`. Nada
 * sale de `127.0.0.1` y el puerto lo da el sistema (`puerto: 0`).
 *
 * Para que el cliente pueda ejercitar los repliegues, `capacidades` permite quitarle cosas: sin `MOVE` el cliente
 * tiene que copiar y expurgar, y sin `CONDSTORE`/`QRESYNC` no hay `MODSEQ` ni `VANISHED`. Cuando el buzón se abre con
 * CONDSTORE, el juguete apunta los UID expurgados con su `modseq` y los devuelve en `* VANISHED (EARLIER)` al
 * reabrir con QRESYNC.
 */
import { createServer } from "node:net";

const CRLF = "\r\n";
/** Lo que anuncia el juguete si no se le dice otra cosa. */
const CAPACIDADES_POR_DEFECTO = ["IMAP4rev1", "IDLE", "UIDPLUS", "MOVE", "CONDSTORE", "QRESYNC", "AUTH=XOAUTH2"];
const MESES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/* ---------------------------------------------------------------------------------------------------------------- */
/* Utilidades de cadenas y fechas                                                                                    */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Una cadena para el protocolo: entre comillas, con `"` y `\` escapados. */
function cita(valor) {
    return `"${String(valor ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Quita las comillas de una cadena IMAP; si no está entrecomillada, la deja igual. */
function descomillar(valor) {
    const texto = String(valor ?? "").trim();
    if (!texto.startsWith('"')) return texto;
    let salida = "";
    for (let i = 1; i < texto.length; i++) {
        if (texto[i] === "\\" && i + 1 < texto.length) {
            salida += texto[i + 1];
            i++;
            continue;
        }
        if (texto[i] === '"') break;
        salida += texto[i];
    }
    return salida;
}

/** Trocea los argumentos de un comando respetando las cadenas entre comillas y los grupos entre paréntesis. */
function partirArgumentos(texto) {
    const tokens = [];
    const limpio = String(texto ?? "");
    let actual = "";
    let i = 0;
    while (i < limpio.length) {
        const caracter = limpio[i];
        if (caracter === " ") {
            if (actual) {
                tokens.push(actual);
                actual = "";
            }
            i++;
            continue;
        }
        if (caracter === '"') {
            let cadena = "";
            i++;
            while (i < limpio.length) {
                if (limpio[i] === "\\" && i + 1 < limpio.length) {
                    cadena += limpio[i + 1];
                    i += 2;
                    continue;
                }
                if (limpio[i] === '"') {
                    i++;
                    break;
                }
                cadena += limpio[i];
                i++;
            }
            tokens.push(cadena);
            actual = "";
            continue;
        }
        if (caracter === "(") {
            let grupo = "";
            let profundidad = 0;
            while (i < limpio.length) {
                const dentro = limpio[i];
                grupo += dentro;
                if (dentro === "(") profundidad++;
                else if (dentro === ")") {
                    profundidad--;
                    if (profundidad === 0) {
                        i++;
                        break;
                    }
                }
                i++;
            }
            tokens.push(grupo);
            actual = "";
            continue;
        }
        actual += caracter;
        i++;
    }
    if (actual) tokens.push(actual);
    return tokens;
}

/**
 * Expande un conjunto IMAP con `*`: vale el número más alto en uso, que en un `UID SEARCH` es el UID y en un conjunto
 * de secuencias la última posición. `1:*`, `*` y `*:3` se entienden igual que en un servidor de verdad.
 */
function conjuntoDe(texto, maximo) {
    const numeros = new Set();
    const valor = parte => (parte === "*" ? maximo : Number(parte));
    for (const trozo of String(texto ?? "").split(",")) {
        const limpio = trozo.trim();
        if (!limpio) continue;
        const rango = /^(\d+|\*):(\d+|\*)$/.exec(limpio);
        if (rango) {
            let desde = valor(rango[1]);
            let hasta = valor(rango[2]);
            if (!Number.isFinite(desde) || !Number.isFinite(hasta)) continue;
            if (desde > hasta) [desde, hasta] = [hasta, desde];
            for (let n = desde; n <= hasta && n - desde <= 100_000; n++) numeros.add(n);
            continue;
        }
        if (/^\d+$/.test(limpio)) numeros.add(Number(limpio));
        else if (limpio === "*" && Number(maximo) > 0) numeros.add(Number(maximo));
    }
    return numeros;
}

/** `1-Jan-2024` → `Date` en UTC (a medianoche), o `null`. */
function fechaDeTexto(texto) {
    const encontrado = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(texto ?? "").trim());
    if (!encontrado) return null;
    const mes = MESES.indexOf(encontrado[2].toLowerCase());
    if (mes < 0) return null;
    const fecha = new Date(Date.UTC(Number(encontrado[3]), mes, Number(encontrado[1])));
    return Number.isNaN(fecha.getTime()) ? null : fecha;
}

/** Cabeceras de un mensaje: objeto en minúsculas, plegadas desplegadas; la primera que aparece manda. */
function cabecerasDeFuente(fuente) {
    const texto = Buffer.isBuffer(fuente) ? fuente.toString("utf8") : String(fuente ?? "");
    const cabeceras = {};
    let nombre = null;
    let valor = "";
    const guardar = () => {
        if (nombre === null) return;
        if (!(nombre in cabeceras)) cabeceras[nombre] = valor.replace(/\s+/g, " ").trim();
        nombre = null;
        valor = "";
    };
    for (const linea of texto.split(/\r?\n/)) {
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

/** Fecha interna del mensaje: la de su `Date:`, o la de llegada si no hay o no vale. */
function fechaInterna(fuente) {
    const fecha = new Date(cabecerasDeFuente(fuente).date ?? "");
    return Number.isNaN(fecha.getTime()) ? new Date() : fecha;
}

/** `12-Mar-2024 10:00:00 +0000`, como lo pide INTERNALDATE. */
function fechaImapCompleta(fecha) {
    const dos = numero => String(numero).padStart(2, "0");
    const dia = String(fecha.getUTCDate()).padStart(2, " ");
    return `${dia}-${MESES[fecha.getUTCMonth()].replace(/^./, letra => letra.toUpperCase())}-${fecha.getUTCFullYear()} ${dos(fecha.getUTCHours())}:${dos(fecha.getUTCMinutes())}:${dos(fecha.getUTCSeconds())} +0000`;
}

/**
 * Nombre de buzón → UTF-7 modificado, como va por el cable. Se implementa aquí aparte (y no se importa del cliente)
 * para que las pruebas comprueben la codificación contra otra implementación, no contra sí misma.
 */
function aUtf7(nombre) {
    let salida = "";
    let pendiente = "";
    const cerrar = () => {
        if (!pendiente) return;
        const bytes = Buffer.from(pendiente, "utf16le");
        bytes.swap16();
        salida += `&${bytes.toString("base64").replace(/=+$/, "").replace(/\//g, ",")}-`;
        pendiente = "";
    };
    for (const caracter of String(nombre ?? "")) {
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
function deUtf7(nombre) {
    return String(nombre ?? "").replace(/&([^-]*)-/g, (todo, datos) => {
        if (!datos) return "&";
        const base64 = datos.replace(/,/g, "/");
        const bytes = Buffer.from(base64 + "=".repeat((4 - (base64.length % 4)) % 4), "base64");
        if (bytes.length % 2 !== 0) return todo;
        bytes.swap16();
        return bytes.toString("utf16le");
    });
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Estado en memoria                                                                                                 */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Añade un mensaje a una carpeta y devuelve su UID. */
function anadirMensaje(carpeta, fuente, flags = []) {
    const datos = Buffer.isBuffer(fuente) ? Buffer.from(fuente) : Buffer.from(String(fuente ?? ""), "utf8");
    const mensaje = {
        uid: carpeta.uidNext,
        fuente: datos,
        flags: [...(flags ?? [])],
        interno: fechaInterna(datos),
        modseq: (carpeta.modseq += 1)
    };
    carpeta.uidNext += 1;
    carpeta.mensajes.push(mensaje);
    return mensaje.uid;
}

function crearCarpeta(ruta, definicion = {}) {
    const carpeta = {
        ruta,
        uidValidez: Number(definicion.uidValidez ?? 1),
        uidNext: 1,
        modseq: 1,
        mensajes: [],
        expurgados: []
    };
    for (const mensaje of definicion.mensajes ?? []) anadirMensaje(carpeta, mensaje.fuente, mensaje.flags);
    return carpeta;
}

function crearCuenta({ usuario, contrasena = "", xoauth2 = null, carpetas = {} }) {
    const cuenta = { usuario: String(usuario ?? ""), contrasena: String(contrasena ?? ""), xoauth2, carpetas: new Map() };
    for (const [ruta, definicion] of Object.entries(carpetas ?? {})) cuenta.carpetas.set(ruta, crearCarpeta(ruta, definicion));
    if (!cuenta.carpetas.has("INBOX")) cuenta.carpetas.set("INBOX", crearCarpeta("INBOX", {}));
    return cuenta;
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Lector de la entrada                                                                                              */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Corta lo que llega en líneas, pero guarda los literales (`{n}`) como bytes, que es lo que manda la APPEND. */
class LectorEntrada {
    constructor(socket, { alLinea, alLiteral }) {
        this.buffer = Buffer.alloc(0);
        this.falta = 0;
        this.pendiente = null;
        this.alLinea = alLinea;
        this.alLiteral = alLiteral;
        socket.on("data", trozo => this.empujar(trozo));
    }

    empujar(trozo) {
        this.buffer = this.buffer.length ? Buffer.concat([this.buffer, trozo]) : trozo;
        for (;;) {
            if (this.falta > 0) {
                if (this.buffer.length < this.falta) return;
                const datos = Buffer.from(this.buffer.subarray(0, this.falta));
                this.buffer = this.buffer.subarray(this.falta);
                this.falta = 0;
                const linea = this.pendiente;
                this.pendiente = null;
                this.alLiteral(datos, linea);
                continue;
            }
            const fin = this.buffer.indexOf(0x0a);
            if (fin < 0) return;
            let trozoLinea = this.buffer.subarray(0, fin);
            this.buffer = this.buffer.subarray(fin + 1);
            if (trozoLinea.length && trozoLinea[trozoLinea.length - 1] === 0x0d) {
                trozoLinea = trozoLinea.subarray(0, trozoLinea.length - 1);
            }
            const texto = trozoLinea.toString("utf8");
            const marca = /\{(\d+)\+?\}$/.exec(texto);
            if (marca) {
                this.falta = Number(marca[1]);
                this.pendiente = texto;
            }
            this.alLinea(texto);
            // Con cero bytes no hay nada que esperar: el literal vacío se entrega ya, con el comando ya procesado.
            if (marca && this.falta === 0) {
                this.pendiente = null;
                this.alLiteral(Buffer.alloc(0), texto);
            }
        }
    }
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* El servidor                                                                                                       */
/* ---------------------------------------------------------------------------------------------------------------- */

/**
 * Levanta el juguete y devuelve `{ puerto, estado, nuevo, ponerFlags, borrar, soltarSesiones, silenciar, cerrar }`.
 *
 * - `cuentas`: `[{ usuario, contrasena, xoauth2?, carpetas: { INBOX: { uidValidez, mensajes: [{ fuente, flags }] } } }]`.
 *   Si falta INBOX se crea vacío. `fuente` es Buffer o cadena.
 * - `capacidades`: las que anuncia, por si la prueba quiere quitarle `MOVE`, `CONDSTORE`, `QRESYNC` o `IDLE`.
 * - `estado`: `{ cuentas, sesiones, comandos }`, en vivo. `comandos` es lo que ha llegado, para contar los FETCH.
 * - `nuevo({ cuenta, carpeta, fuente, flags })` añade un mensaje (crea la carpeta si no está) y avisa a los que
 *   están en IDLE con `* n EXISTS`; devuelve el UID.
 * - `ponerFlags({ cuenta, carpeta, uid, flags })` cambia los flags de un mensaje; `false` si no está.
 * - `borrar({ cuenta, carpeta, uid })` lo quita como otro cliente (`* n EXPUNGE`/`VANISHED` a los que están en IDLE).
 * - `soltarSesiones()` corta todas las conexiones (la red se cae); `silenciar(true)` deja de contestar sin cerrar (la red muda).
 * - `estado.conexiones` cuenta las conexiones aceptadas.
 */
export async function levantarImapJuguete({ puerto = 0, cuentas = [], capacidades = null, log = () => { } } = {}) {
    const anunciadas = Array.isArray(capacidades) ? capacidades.map(c => String(c).toUpperCase()) : [...CAPACIDADES_POR_DEFECTO];
    const estado = {
        cuentas: [],
        sesiones: new Set(),
        comandos: [],
        /** Cuántas conexiones ha aceptado desde que se levantó (para ver si alguien reconecta a martillazos). */
        conexiones: 0,
        /** Si es `true`, el juguete no contesta nada: una red que se ha quedado muda sin cerrar la conexión. */
        mudo: false
    };
    for (const definicion of cuentas) estado.cuentas.push(crearCuenta(definicion));

    /** Escribe una respuesta (sin CRLF, que lo pone aquí). */
    const responder = (sesion, texto) => {
        if (sesion.cerrada || estado.mudo) return;
        try {
            sesion.socket.write(`${texto}${CRLF}`);
        } catch {
            // el cliente se ha ido
        }
    };
    const ok = (sesion, etiqueta, texto) => responder(sesion, `${etiqueta} OK ${texto}`);
    const mal = (sesion, etiqueta, texto, codigo = "BAD") => responder(sesion, `${etiqueta} ${codigo} ${texto}`);
    /** Escribe trozos mezclando texto y bytes: un literal no puede pasar por `toString`. */
    const escribirTrozos = (sesion, trozos) => {
        if (sesion.cerrada || estado.mudo) return;
        const partes = trozos.map(trozo => (Buffer.isBuffer(trozo) ? trozo : Buffer.from(trozo, "utf8")));
        try {
            sesion.socket.write(Buffer.concat(partes));
        } catch {
            // el cliente se ha ido
        }
    };

    const cuentaDe = sesion => estado.cuentas.find(cuenta => cuenta.usuario === sesion.usuario) ?? null;
    /** Los nombres de buzón llegan en UTF-7 modificado: dentro del juguete se usan en UTF-8. */
    const carpetaDe = (cuenta, ruta) => {
        if (!cuenta) return null;
        const buscada = deUtf7(String(ruta ?? ""));
        if (cuenta.carpetas.has(buscada)) return cuenta.carpetas.get(buscada);
        return [...cuenta.carpetas.values()].find(carpeta => carpeta.ruta.toLowerCase() === buscada.toLowerCase()) ?? null;
    };
    const localizar = (usuario, ruta) => {
        const cuenta = estado.cuentas.find(c => c.usuario.toLowerCase() === String(usuario ?? "").toLowerCase());
        if (!cuenta) throw new Error(`El juguete no tiene la cuenta «${String(usuario)}»`);
        let carpeta = carpetaDe(cuenta, ruta);
        if (!carpeta) {
            const nombre = deUtf7(String(ruta));
            carpeta = crearCarpeta(nombre);
            cuenta.carpetas.set(nombre, carpeta);
        }
        return carpeta;
    };

    /** `* n EXISTS` a todos los que estén en IDLE mirando esa carpeta. */
    const avisarExiste = carpeta => {
        for (const sesion of estado.sesiones) {
            if (!sesion.autenticado || sesion.idle !== true) continue;
            if (sesion.carpeta !== carpeta) continue;
            responder(sesion, `* ${carpeta.mensajes.length} EXISTS`);
        }
    };

    /**
     * `* VANISHED` o `* n EXPUNGE` a las demás sesiones en IDLE que miran la misma carpeta. El juguete da por hecho
     * que todas ven el mismo buzón (no hay renumeraciones raras), que para unas pruebas basta.
     */
    const avisarExpunge = (carpeta, uid, secuencia) => {
        for (const sesion of estado.sesiones) {
            if (!sesion.autenticado || sesion.idle !== true || sesion.carpeta !== carpeta) continue;
            responder(sesion, sesion.qresync ? `* VANISHED ${uid}` : `* ${secuencia} EXPUNGE`);
        }
    };

    /* ---------------------------------------------- comandos ---------------------------------------------- */

    const analizarComando = linea => {
        const cabecera = /^(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(linea.trim());
        if (!cabecera) return null;
        const etiqueta = cabecera[1];
        let nombre = cabecera[2].toUpperCase();
        let argumentos = (cabecera[3] ?? "").trim();
        let uid = false;
        if (nombre === "UID") {
            const siguiente = /^(\S+)(?:\s+(.*))?$/.exec(argumentos);
            if (!siguiente) return null;
            nombre = siguiente[1].toUpperCase();
            argumentos = (siguiente[2] ?? "").trim();
            uid = true;
        }
        return { etiqueta, nombre, argumentos, uid };
    };

    const indicesDe = (carpeta, conjunto, porUid) => {
        const total = carpeta.mensajes.length;
        const maximo = porUid ? carpeta.uidNext - 1 : total;
        const valor = trozo => (trozo === "*" ? maximo : Number(trozo));
        const indiceDe = numero => (porUid
            ? carpeta.mensajes.findIndex(mensaje => mensaje.uid === numero)
            : (numero >= 1 && numero <= total ? numero - 1 : -1));
        const indices = new Set();
        for (const trozo of String(conjunto ?? "").split(",")) {
            const limpio = trozo.trim();
            if (!limpio) continue;
            const rango = /^(\d+|\*):(\d+|\*)$/.exec(limpio);
            if (rango) {
                const desde = valor(rango[1]);
                const hasta = valor(rango[2]);
                if (!Number.isFinite(desde) || !Number.isFinite(hasta)) continue;
                const [menor, mayor] = desde <= hasta ? [desde, hasta] : [hasta, desde];
                for (let numero = menor; numero <= mayor && mayor - menor <= 100_000; numero++) {
                    const indice = indiceDe(numero);
                    if (indice >= 0) indices.add(indice);
                }
                continue;
            }
            if (!/^\d+$/.test(limpio)) continue;
            const indice = indiceDe(Number(limpio));
            if (indice >= 0) indices.add(indice);
        }
        return [...indices].sort((a, b) => a - b);
    };

    /** Contenido de una sección `BODY[…]` de un mensaje. */
    const contenidoDeSeccion = (fuente, seccion) => {
        const corte = fuente.indexOf("\r\n\r\n");
        const cabeceras = corte >= 0 ? fuente.subarray(0, corte + 4) : fuente;
        const cuerpo = corte >= 0 ? fuente.subarray(corte + 4) : Buffer.alloc(0);
        const limpia = String(seccion ?? "").trim().toUpperCase().replace(/\s+/g, " ");
        if (!limpia) return fuente;
        if (limpia === "HEADER") return cabeceras;
        if (limpia === "TEXT") return cuerpo;
        if (limpia.startsWith("HEADER.FIELDS")) {
            const campos = (/\(([^)]*)\)/.exec(limpia)?.[1] ?? "").split(/\s+/).filter(Boolean);
            const excluir = limpia.startsWith("HEADER.FIELDS.NOT");
            const salida = [];
            let incluir = false;
            // En latin1 (un byte, un carácter) para devolver los bytes de 8 bits de una cabecera tal cual, sean UTF-8 o no.
            for (const linea of cabeceras.toString("latin1").split(CRLF)) {
                if (!linea) continue;
                if (/^[ \t]/.test(linea)) {
                    if (incluir) salida.push(linea);
                    continue;
                }
                const dosPuntos = linea.indexOf(":");
                const nombre = dosPuntos > 0 ? linea.slice(0, dosPuntos).trim().toUpperCase() : "";
                incluir = campos.includes(nombre) !== excluir;
                if (incluir) salida.push(linea);
            }
            return Buffer.from(salida.length ? `${salida.join(CRLF)}${CRLF}${CRLF}` : CRLF, "latin1");
        }
        return fuente;
    };

    /** `ENVELOPE` a partir de las cabeceras, con direcciones `("nombre" NIL "buzón" "host")`. */
    const sobreDe = fuente => {
        const cabeceras = cabecerasDeFuente(fuente);
        const direcciones = valor => {
            if (!valor) return "NIL";
            const lista = String(valor).split(",").map(trozo => trozo.trim()).filter(Boolean).map(trozo => {
                const encontrado = /^(.*?)\s*<([^<>]*)>\s*$/.exec(trozo);
                const nombre = encontrado ? descomillar(encontrado[1]) : "";
                const correo = encontrado ? encontrado[2] : descomillar(trozo);
                const arroba = correo.lastIndexOf("@");
                const buzon = arroba > 0 ? correo.slice(0, arroba) : correo;
                const host = arroba > 0 ? correo.slice(arroba + 1) : "";
                return `(${nombre ? cita(nombre) : "NIL"} NIL ${buzon ? cita(buzon) : "NIL"} ${host ? cita(host) : "NIL"})`;
            });
            return lista.length ? `(${lista.join(" ")})` : "NIL";
        };
        const campos = [
            cita(cabeceras.date ?? ""),
            cita(cabeceras.subject ?? ""),
            direcciones(cabeceras.from),
            direcciones(cabeceras.sender ?? cabeceras.from),
            direcciones(cabeceras["reply-to"] ?? cabeceras.from),
            direcciones(cabeceras.to),
            direcciones(cabeceras.cc),
            direcciones(cabeceras.bcc),
            cita(cabeceras["in-reply-to"] ?? ""),
            cita(cabeceras["message-id"] ?? "")
        ];
        return `(${campos.join(" ")})`;
    };

    /** Una respuesta `* n FETCH (...)` con lo que se haya pedido, en el orden de siempre. */
    const escribirFetch = (sesion, carpeta, indice, pedido, porUid) => {
        const mensaje = carpeta.mensajes[indice];
        if (!mensaje) return;
        const pide = nombre => new RegExp(`(^|[\\s(])${nombre}(?=[\\s)])`, "i").test(pedido);
        const trozos = [];
        let primero = true;
        const campo = contenido => {
            trozos.push(primero ? contenido : ` ${contenido}`);
            primero = false;
        };
        const literal = (nombre, datos) => {
            trozos.push(`${primero ? "" : " "}${nombre} {${datos.length}}${CRLF}`);
            trozos.push(datos);
            primero = false;
        };
        if (porUid || pide("UID")) campo(`UID ${mensaje.uid}`);
        if (pide("FLAGS")) campo(`FLAGS (${mensaje.flags.join(" ")})`);
        if (pide("RFC822.SIZE")) campo(`RFC822.SIZE ${mensaje.fuente.length}`);
        if (pide("INTERNALDATE")) campo(`INTERNALDATE "${fechaImapCompleta(mensaje.interno)}"`);
        if (pide("MODSEQ")) campo(`MODSEQ (${mensaje.modseq})`);
        for (const seccion of pedido.matchAll(/BODY(?:\.PEEK)?\[([^\]]*)\]/gi)) {
            const limpia = String(seccion[1] ?? "").trim().toUpperCase().replace(/\s+/g, " ");
            literal(`BODY[${limpia}]`, contenidoDeSeccion(mensaje.fuente, seccion[1]));
        }
        if (/(^|[\s(])RFC822\.HEADER(?=[\s)])/i.test(pedido)) literal("RFC822.HEADER", contenidoDeSeccion(mensaje.fuente, "HEADER"));
        if (/(^|[\s(])RFC822\.TEXT(?=[\s)])/i.test(pedido)) literal("RFC822.TEXT", contenidoDeSeccion(mensaje.fuente, "TEXT"));
        if (/(^|[\s(])RFC822(?=[\s)])/i.test(pedido)) literal("RFC822", mensaje.fuente);
        if (pide("ENVELOPE")) campo(sobreDe(mensaje.fuente));
        escribirTrozos(sesion, [`* ${indice + 1} FETCH (`, ...trozos, `)${CRLF}`]);
    };

    const interpretarCriterios = (tokens, maximos) => {
        const pruebas = [];
        let desconocido = null;
        for (let i = 0; i < tokens.length; i++) {
            const token = String(tokens[i]).toUpperCase();
            if (token === "ALL") continue;
            if (token === "SEEN") {
                pruebas.push(mensaje => mensaje.flags.includes("\\Seen"));
                continue;
            }
            if (token === "UNSEEN") {
                pruebas.push(mensaje => !mensaje.flags.includes("\\Seen"));
                continue;
            }
            if (token === "DELETED") {
                pruebas.push(mensaje => mensaje.flags.includes("\\Deleted"));
                continue;
            }
            if (token === "UNDELETED") {
                pruebas.push(mensaje => !mensaje.flags.includes("\\Deleted"));
                continue;
            }
            if (token === "FLAGGED") {
                pruebas.push(mensaje => mensaje.flags.includes("\\Flagged"));
                continue;
            }
            if (token === "UNFLAGGED") {
                pruebas.push(mensaje => !mensaje.flags.includes("\\Flagged"));
                continue;
            }
            if (token === "SINCE" || token === "BEFORE" || token === "ON") {
                const fecha = fechaDeTexto(tokens[i + 1]);
                i += 1;
                if (!fecha) {
                    desconocido = `fecha ${String(tokens[i])}`;
                    continue;
                }
                pruebas.push(mensaje => {
                    const dia = Date.UTC(mensaje.interno.getUTCFullYear(), mensaje.interno.getUTCMonth(), mensaje.interno.getUTCDate());
                    if (token === "SINCE") return dia >= fecha.getTime();
                    if (token === "BEFORE") return dia < fecha.getTime();
                    return dia === fecha.getTime();
                });
                continue;
            }
            if (token === "UID") {
                const conjunto = conjuntoDe(tokens[i + 1], maximos.uid);
                i += 1;
                pruebas.push(mensaje => conjunto.has(mensaje.uid));
                continue;
            }
            if (token === "SUBJECT") {
                const buscado = String(tokens[i + 1] ?? "").toLowerCase();
                i += 1;
                pruebas.push(mensaje => (cabecerasDeFuente(mensaje.fuente).subject ?? "").toLowerCase().includes(buscado));
                continue;
            }
            // `HEADER <campo> <texto>`: es lo que usa el servidor para saber si un envío dudoso está en Enviados, buscándolo por su
            // `Message-ID`. El juguete no lo sabía y la prueba de la comprobación tenía que falsear el conector (comprobación del
            // PR #2, 2.1).
            if (token === "HEADER") {
                const campo = String(tokens[i + 1] ?? "").toLowerCase();
                const buscado = String(tokens[i + 2] ?? "").replace(/^"|"$/g, "").toLowerCase();
                i += 2;
                pruebas.push(mensaje => String(cabecerasDeFuente(mensaje.fuente)[campo] ?? "").toLowerCase().includes(buscado));
                continue;
            }
            if (/^[\d,:*]+$/.test(token)) {
                const conjunto = conjuntoDe(token, maximos.secuencia);
                pruebas.push((mensaje, secuencia) => conjunto.has(secuencia));
                continue;
            }
            desconocido = token;
        }
        return { pruebas, desconocido };
    };

    /* ---------------------------------------------- cada comando ---------------------------------------------- */

    const comandos = {
        CAPABILITY(sesion, { etiqueta }) {
            responder(sesion, `* CAPABILITY ${anunciadas.join(" ")}`);
            ok(sesion, etiqueta, "CAPABILITY completado");
        },

        NOOP(sesion, { etiqueta }) {
            ok(sesion, etiqueta, "NOOP completado");
        },

        LOGOUT(sesion, { etiqueta }) {
            responder(sesion, "* BYE Cerrando la sesión");
            ok(sesion, etiqueta, "LOGOUT completado");
            sesion.socket.end();
        },

        LOGIN(sesion, { etiqueta, argumentos }) {
            const [usuario, contrasena = ""] = partirArgumentos(argumentos);
            const cuenta = estado.cuentas.find(c => c.usuario.toLowerCase() === String(usuario ?? "").toLowerCase());
            if (!cuenta || cuenta.contrasena !== contrasena) {
                responder(sesion, `${etiqueta} NO [AUTHENTICATIONFAILED] Usuario o contraseña incorrectos`);
                return;
            }
            sesion.usuario = cuenta.usuario;
            sesion.autenticado = true;
            ok(sesion, etiqueta, "LOGIN completado");
        },

        AUTHENTICATE(sesion, { etiqueta, argumentos }) {
            const mecanismo = String(argumentos ?? "").trim().toUpperCase();
            if (mecanismo !== "XOAUTH2") {
                responder(sesion, `${etiqueta} NO [CANNOT] Mecanismo no soportado: ${mecanismo}`);
                return;
            }
            sesion.esperando = { tipo: "xoauth2", fase: "token", etiqueta };
            responder(sesion, "+ ");
        },

        LIST(sesion, { etiqueta, argumentos }) {
            const cuenta = cuentaDe(sesion);
            const [, patron = "*"] = partirArgumentos(argumentos);
            const expresion = new RegExp(`^${String(patron || "*").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/%/g, "[^/]*")}$`, "i");
            for (const carpeta of cuenta.carpetas.values()) {
                if (!expresion.test(carpeta.ruta)) continue;
                const atributos = carpeta.ruta === "INBOX" ? "" : "\\HasNoChildren";
                responder(sesion, `* LIST (${atributos}) "/" ${cita(aUtf7(carpeta.ruta))}`);
            }
            ok(sesion, etiqueta, "LIST completado");
        },

        SELECT(sesion, { etiqueta, argumentos, nombre }) {
            const [ruta] = partirArgumentos(argumentos);
            const cuenta = cuentaDe(sesion);
            const carpeta = carpetaDe(cuenta, ruta);
            if (!carpeta) {
                responder(sesion, `${etiqueta} NO [NONEXISTENT] No existe la carpeta ${ruta}`);
                return;
            }
            const parametros = /\((?:[^()]|\([^)]*\))*\)\s*$/.exec(argumentos)?.[0] ?? "";
            const condstore = anunciadas.includes("CONDSTORE") && /CONDSTORE|QRESYNC/i.test(parametros);
            const qresync = anunciadas.includes("QRESYNC") && /QRESYNC\s*\(\s*(\d+)\s+(\d+)/i.exec(parametros);

            sesion.carpeta = carpeta;
            sesion.soloLectura = nombre === "EXAMINE";
            sesion.qresync = Boolean(qresync && condstore);
            sesion.idle = false;

            responder(sesion, "* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)");
            // Con QRESYNC, los que ya no están van como VANISHED (EARLIER); si no, no van.
            if (qresync) {
                const uidValidez = Number(qresync[1]);
                const modseq = Number(qresync[2]);
                if (uidValidez === carpeta.uidValidez) {
                    const desaparecidos = carpeta.expurgados.filter(expurgado => expurgado.modseq > modseq).map(expurgado => expurgado.uid);
                    if (desaparecidos.length) responder(sesion, `* VANISHED (EARLIER) ${desaparecidos.join(",")}`);
                }
            }
            responder(sesion, `* ${carpeta.mensajes.length} EXISTS`);
            responder(sesion, "* 0 RECENT");
            responder(sesion, `* OK [UIDVALIDITY ${carpeta.uidValidez}] UIDVALIDITY`);
            responder(sesion, `* OK [UIDNEXT ${carpeta.uidNext}] UIDNEXT`);
            responder(sesion, "* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft \\*)] PERMANENTFLAGS");
            if (condstore) responder(sesion, `* OK [HIGHESTMODSEQ ${carpeta.modseq}] HIGHESTMODSEQ`);
            if (qresync && condstore && Number(qresync[1]) === carpeta.uidValidez) {
                const modseq = Number(qresync[2]);
                carpeta.mensajes.forEach((mensaje, indice) => {
                    if (mensaje.modseq <= modseq) return;
                    responder(sesion, `* ${indice + 1} FETCH (UID ${mensaje.uid} FLAGS (${mensaje.flags.join(" ")}) MODSEQ (${mensaje.modseq}))`);
                });
            }
            responder(sesion, `${etiqueta} OK [${sesion.soloLectura ? "READ-ONLY" : "READ-WRITE"}] ${nombre} completado`);
        },

        EXAMINE(sesion, comando) {
            comandos.SELECT(sesion, comando);
        },

        SEARCH(sesion, { etiqueta, argumentos, uid }) {
            const carpeta = sesion.carpeta;
            if (!carpeta) {
                responder(sesion, `${etiqueta} NO [BADSTATE] No hay carpeta seleccionada`);
                return;
            }
            const maximos = { uid: carpeta.uidNext - 1, secuencia: carpeta.mensajes.length };
            const { pruebas, desconocido } = interpretarCriterios(partirArgumentos(argumentos), maximos);
            if (desconocido) {
                mal(sesion, etiqueta, `Criterio no soportado: ${desconocido}`);
                return;
            }
            const salida = [];
            carpeta.mensajes.forEach((mensaje, indice) => {
                const secuencia = indice + 1;
                if (pruebas.every(prueba => prueba(mensaje, secuencia))) salida.push(uid ? mensaje.uid : secuencia);
            });
            responder(sesion, salida.length ? `* SEARCH ${salida.join(" ")}` : "* SEARCH");
            ok(sesion, etiqueta, `${uid ? "UID " : ""}SEARCH completado`);
        },

        FETCH(sesion, { etiqueta, argumentos, uid }) {
            const carpeta = sesion.carpeta;
            const troceado = /^(\S+)\s+(.+)$/.exec(argumentos);
            if (!carpeta) {
                responder(sesion, `${etiqueta} NO [BADSTATE] No hay carpeta seleccionada`);
                return;
            }
            if (!troceado) {
                mal(sesion, etiqueta, "Falta el conjunto o los datos de FETCH");
                return;
            }
            for (const indice of indicesDe(carpeta, troceado[1], uid)) escribirFetch(sesion, carpeta, indice, troceado[2], uid);
            ok(sesion, etiqueta, `${uid ? "UID " : ""}FETCH completado`);
        },

        STORE(sesion, { etiqueta, argumentos, uid }) {
            const carpeta = sesion.carpeta;
            const troceado = /^(\S+)\s+([+-]?)(FLAGS(?:\.SILENT)?)\s*\(([^)]*)\)\s*$/i.exec(argumentos);
            if (!carpeta) {
                responder(sesion, `${etiqueta} NO [BADSTATE] No hay carpeta seleccionada`);
                return;
            }
            if (!troceado) {
                mal(sesion, etiqueta, "STORE mal escrito");
                return;
            }
            if (sesion.soloLectura) {
                responder(sesion, `${etiqueta} NO [READ-ONLY] La carpeta está abierta de solo lectura`);
                return;
            }
            const [, conjunto, signo, modo, lista] = troceado;
            const flags = lista.trim() ? lista.trim().split(/\s+/) : [];
            const silencioso = /\.SILENT$/i.test(modo);
            for (const indice of indicesDe(carpeta, conjunto, uid)) {
                const mensaje = carpeta.mensajes[indice];
                if (!mensaje) continue;
                if (signo === "+") {
                    for (const flag of flags) if (!mensaje.flags.includes(flag)) mensaje.flags.push(flag);
                } else if (signo === "-") {
                    mensaje.flags = mensaje.flags.filter(flag => !flags.includes(flag));
                } else {
                    mensaje.flags = [...flags];
                }
                mensaje.modseq = (carpeta.modseq += 1);
                if (!silencioso) responder(sesion, `* ${indice + 1} FETCH (UID ${mensaje.uid} FLAGS (${mensaje.flags.join(" ")}))`);
            }
            ok(sesion, etiqueta, `${uid ? "UID " : ""}STORE completado`);
        },

        COPY(sesion, { etiqueta, argumentos, uid }) {
            copiar(sesion, { etiqueta, argumentos, uid }, false);
        },

        MOVE(sesion, { etiqueta, argumentos, uid }) {
            if (!anunciadas.includes("MOVE")) {
                mal(sesion, etiqueta, "MOVE no está anunciado");
                return;
            }
            copiar(sesion, { etiqueta, argumentos, uid }, true);
        },

        EXPUNGE(sesion, { etiqueta, argumentos, uid }) {
            const carpeta = sesion.carpeta;
            if (!carpeta) {
                responder(sesion, `${etiqueta} NO [BADSTATE] No hay carpeta seleccionada`);
                return;
            }
            if (uid && !anunciadas.includes("UIDPLUS")) {
                mal(sesion, etiqueta, "UID EXPUNGE necesita UIDPLUS");
                return;
            }
            const candidatos = uid && argumentos.trim()
                ? indicesDe(carpeta, argumentos.trim(), true)
                : carpeta.mensajes.map((mensaje, indice) => indice);
            const aBorrar = candidatos.filter(indice => carpeta.mensajes[indice]?.flags.includes("\\Deleted"));
            for (const indice of aBorrar.sort((a, b) => b - a)) {
                const mensaje = carpeta.mensajes[indice];
                carpeta.expurgados.push({ uid: mensaje.uid, modseq: (carpeta.modseq += 1) });
                carpeta.mensajes.splice(indice, 1);
                responder(sesion, `* ${indice + 1} EXPUNGE`);
                avisarExpunge(carpeta, mensaje.uid, indice + 1);
            }
            ok(sesion, etiqueta, `${uid ? "UID " : ""}EXPUNGE completado`);
        },

        APPEND(sesion, { etiqueta, argumentos }) {
            const troceado = /^(.*)\{(\d+)\+?\}\s*$/.exec(argumentos);
            if (!troceado) {
                mal(sesion, etiqueta, "APPEND sin literal");
                return;
            }
            const [ruta] = partirArgumentos(troceado[1].trim());
            const grupoFlags = /\(([^)]*)\)/.exec(troceado[1].trim());
            const flags = grupoFlags ? grupoFlags[1].trim().split(/\s+/).filter(Boolean) : [];
            const carpeta = carpetaDe(cuentaDe(sesion), ruta);
            if (!carpeta) {
                responder(sesion, `${etiqueta} NO [TRYCREATE] No existe la carpeta ${ruta}`);
                return;
            }
            sesion.esperando = { tipo: "append", etiqueta, carpeta, flags };
            responder(sesion, "+ Preparado para el mensaje");
        },

        IDLE(sesion, { etiqueta }) {
            sesion.idle = true;
            sesion.idleEtiqueta = etiqueta;
            responder(sesion, "+ idling");
        },

        CLOSE(sesion, { etiqueta }) {
            const carpeta = sesion.carpeta;
            if (carpeta) {
                const aBorrar = carpeta.mensajes.map((mensaje, indice) => indice).filter(indice => carpeta.mensajes[indice].flags.includes("\\Deleted"));
                for (const indice of aBorrar.sort((a, b) => b - a)) {
                    const mensaje = carpeta.mensajes[indice];
                    carpeta.expurgados.push({ uid: mensaje.uid, modseq: (carpeta.modseq += 1) });
                    carpeta.mensajes.splice(indice, 1);
                }
            }
            sesion.carpeta = null;
            ok(sesion, etiqueta, "CLOSE completado");
        }
    };

    const copiar = (sesion, { etiqueta, argumentos, uid }, mover) => {
        const carpeta = sesion.carpeta;
        const troceado = /^(\S+)\s+(.+)$/.exec(argumentos);
        if (!carpeta || !troceado) {
            mal(sesion, etiqueta, `${mover ? "MOVE" : "COPY"} mal escrito`);
            return;
        }
        const destino = carpetaDe(cuentaDe(sesion), descomillar(troceado[2].trim()));
        if (!destino) {
            responder(sesion, `${etiqueta} NO [TRYCREATE] No existe la carpeta de destino`);
            return;
        }
        const indices = indicesDe(carpeta, troceado[1], uid);
        const origen = [];
        const copiados = [];
        for (const indice of indices) {
            const mensaje = carpeta.mensajes[indice];
            if (!mensaje) continue;
            origen.push(mensaje.uid);
            copiados.push(anadirMensaje(destino, mensaje.fuente, mensaje.flags.filter(flag => flag !== "\\Recent")));
        }
        if (copiados.length) avisarExiste(destino);
        if (mover) {
            // Se quitan de mayor a menor secuencia para que los números de los EXPUNGE no se muevan.
            for (const indice of [...indices].sort((a, b) => b - a)) {
                const mensaje = carpeta.mensajes[indice];
                if (!mensaje) continue;
                carpeta.expurgados.push({ uid: mensaje.uid, modseq: (carpeta.modseq += 1) });
                carpeta.mensajes.splice(indice, 1);
                responder(sesion, `* ${indice + 1} EXPUNGE`);
                avisarExpunge(carpeta, mensaje.uid, indice + 1);
            }
        }
        // El COPYUID lleva el UIDVALIDITY del destino, que es donde viven los UID nuevos (RFC 4315).
        const copiadoUid = origen.length && anunciadas.includes("UIDPLUS")
            ? `[COPYUID ${destino.uidValidez} ${origen.join(",")} ${copiados.join(",")}] `
            : "";
        ok(sesion, etiqueta, `${copiadoUid}${mover ? "UID MOVE" : "UID COPY"} completado`);
    };

    /** El token base64 de XOAUTH2 (y el vacío que se manda para cerrar un fallo). */
    const continuarXoauth2 = (sesion, texto) => {
        const espera = sesion.esperando;
        sesion.esperando = null;
        if (!espera) return;
        if (espera.fase === "cancelar") {
            responder(sesion, `${espera.etiqueta} NO [AUTHENTICATIONFAILED] Credenciales XOAUTH2 incorrectas`);
            return;
        }
        let token = "";
        try {
            token = Buffer.from(String(texto ?? "").trim(), "base64").toString("utf8");
        } catch {
            token = "";
        }
        const usuario = /user=([^\x01]*)/i.exec(token)?.[1]?.trim() ?? "";
        const portador = /auth=Bearer\s+([^\x01]*)/i.exec(token)?.[1]?.trim() ?? "";
        const cuenta = estado.cuentas.find(c => c.usuario.toLowerCase() === usuario.toLowerCase());
        if (cuenta && cuenta.xoauth2 && portador === cuenta.xoauth2) {
            sesion.usuario = cuenta.usuario;
            sesion.autenticado = true;
            ok(sesion, espera.etiqueta, "AUTHENTICATE completado");
            return;
        }
        // Como Gmail: se explica el fallo en una continuación y el cliente contesta vacío.
        const error = Buffer.from(JSON.stringify({ status: "401", schemes: "bearer" }), "utf8").toString("base64");
        sesion.esperando = { tipo: "xoauth2", fase: "cancelar", etiqueta: espera.etiqueta };
        responder(sesion, `+ ${error}`);
    };

    const procesarLiteral = (sesion, datos, linea) => {
        const espera = sesion.esperando;
        sesion.esperando = null;
        if (!espera || espera.tipo !== "append") {
            mal(sesion, "A0", `Literal inesperado (${datos.length} bytes de ${String(linea).slice(0, 40)})`);
            return;
        }
        const uid = anadirMensaje(espera.carpeta, datos, espera.flags);
        const codigo = anunciadas.includes("UIDPLUS") ? `[APPENDUID ${espera.carpeta.uidValidez} ${uid}] ` : "";
        responder(sesion, `${espera.etiqueta} OK ${codigo}APPEND completado`);
        avisarExiste(espera.carpeta);
    };

    const terminarIdle = sesion => {
        if (!sesion.idle) {
            mal(sesion, "A0", "DONE sin IDLE");
            return;
        }
        const etiqueta = sesion.idleEtiqueta;
        sesion.idle = false;
        sesion.idleEtiqueta = null;
        ok(sesion, etiqueta, "IDLE terminado");
    };

    const procesarLinea = (sesion, texto) => {
        if (sesion.cerrada) return;
        // La línea vacía del XOAUTH2 también cuenta: es la que cierra un fallo tras la continuación con la explicación.
        if (sesion.esperando && sesion.esperando.tipo === "xoauth2") {
            log("← (token XOAUTH2)");
            continuarXoauth2(sesion, texto);
            return;
        }
        if (!texto.trim()) return;
        if (/^DONE$/i.test(texto.trim())) {
            log("← DONE");
            terminarIdle(sesion);
            return;
        }
        const comando = analizarComando(texto);
        if (!comando) {
            responder(sesion, "* BAD No se entiende el comando");
            return;
        }
        log(`← ${texto}`);
        estado.comandos.push({ usuario: sesion.usuario, texto, nombre: comando.nombre, uid: comando.uid });
        if (!sesion.autenticado && !["CAPABILITY", "NOOP", "LOGIN", "AUTHENTICATE", "LOGOUT"].includes(comando.nombre)) {
            responder(sesion, `${comando.etiqueta} NO [AUTHORIZATIONFAILED] Sesión no autenticada`);
            return;
        }
        const manejador = comandos[comando.nombre];
        if (!manejador) {
            mal(sesion, comando.etiqueta, `Comando no soportado: ${comando.nombre}`);
            return;
        }
        manejador(sesion, comando);
    };

    const atender = socket => {
        const sesion = {
            socket,
            usuario: null,
            autenticado: false,
            carpeta: null,
            soloLectura: false,
            qresync: false,
            idle: false,
            idleEtiqueta: null,
            esperando: null,
            cerrada: false
        };
        estado.sesiones.add(sesion);
        estado.conexiones += 1;
        new LectorEntrada(socket, {
            alLinea: texto => procesarLinea(sesion, texto),
            alLiteral: (datos, linea) => procesarLiteral(sesion, datos, linea)
        });
        socket.on("error", () => {
            sesion.cerrada = true;
            estado.sesiones.delete(sesion);
        });
        socket.on("close", () => {
            sesion.cerrada = true;
            sesion.idle = false;
            estado.sesiones.delete(sesion);
        });
        responder(sesion, `* OK [CAPABILITY ${anunciadas.join(" ")}] IMAP de juguete listo`);
    };

    const servidor = createServer(atender);
    await new Promise((resolver, rechazar) => {
        servidor.once("error", rechazar);
        servidor.listen(puerto, "127.0.0.1", () => {
            servidor.removeListener("error", rechazar);
            resolver();
        });
    });
    const puertoReal = servidor.address().port;

    let cerrado = false;
    return {
        puerto: puertoReal,
        estado,
        /** Añade un mensaje a la carpeta de una cuenta y avisa a los que están en IDLE. Devuelve el UID. */
        nuevo({ cuenta, carpeta, fuente, flags = [] }) {
            const destino = localizar(cuenta, carpeta);
            const uid = anadirMensaje(destino, fuente, flags);
            avisarExiste(destino);
            return uid;
        },
        /** Cambia los flags de un mensaje ya metido. `false` si no existe. */
        ponerFlags({ cuenta, carpeta, uid, flags = [] }) {
            const destino = carpetaDe(estado.cuentas.find(c => c.usuario.toLowerCase() === String(cuenta ?? "").toLowerCase()), carpeta);
            if (!destino) return false;
            const indice = destino.mensajes.findIndex(mensaje => mensaje.uid === Number(uid));
            if (indice < 0) return false;
            const mensaje = destino.mensajes[indice];
            mensaje.flags = [...flags];
            mensaje.modseq = (destino.modseq += 1);
            for (const sesion of estado.sesiones) {
                if (sesion.idle !== true || sesion.carpeta !== destino) continue;
                responder(sesion, `* ${indice + 1} FETCH (UID ${mensaje.uid} FLAGS (${mensaje.flags.join(" ")}))`);
            }
            return true;
        },
        /** Quita un mensaje como lo haría otro cliente (`EXPUNGE`): avisa a los que están en IDLE. `false` si no está. */
        borrar({ cuenta, carpeta, uid }) {
            const destino = carpetaDe(estado.cuentas.find(c => c.usuario.toLowerCase() === String(cuenta ?? "").toLowerCase()), carpeta);
            if (!destino) return false;
            const indice = destino.mensajes.findIndex(mensaje => mensaje.uid === Number(uid));
            if (indice < 0) return false;
            destino.expurgados.push({ uid: destino.mensajes[indice].uid, modseq: (destino.modseq += 1) });
            destino.mensajes.splice(indice, 1);
            avisarExpunge(destino, Number(uid), indice + 1);
            return true;
        },
        /** Corta de golpe todas las conexiones abiertas (el servidor sigue ahí): lo que hace una red que se cae. Devuelve cuántas. */
        soltarSesiones() {
            let cuantas = 0;
            for (const sesion of [...estado.sesiones]) {
                sesion.cerrada = true;
                sesion.idle = false;
                try {
                    sesion.socket.destroy();
                } catch {
                    // ya estaba
                }
                estado.sesiones.delete(sesion);
                cuantas += 1;
            }
            return cuantas;
        },
        /** Que el juguete deje de contestar (o vuelva a hacerlo) sin cerrar nada. */
        silenciar(mudo = true) {
            estado.mudo = Boolean(mudo);
        },
        async cerrar() {
            if (cerrado) return;
            cerrado = true;
            for (const sesion of estado.sesiones) {
                sesion.cerrada = true;
                try {
                    sesion.socket.destroy();
                } catch {
                    // ya estaba
                }
            }
            estado.sesiones.clear();
            await new Promise(resolver => servidor.close(() => resolver()));
        }
    };
}

export default levantarImapJuguete;
