/**
 * MIME sin dependencias: leer un mensaje entero (lo que devuelve un `FETCH BODY[]` de IMAP) y construir uno para
 * `APPEND` o para SMTP. Es la pieza que convierte bytes en { cabeceras, asunto, de, texto, adjuntos } y al revés.
 *
 * Decisiones que conviene saber antes de usarlo:
 *
 *   - La estructura se parte sobre una cadena en latin1 (un carácter = un byte), así los binarios de un multipart no
 *     se tocan al buscar fronteras; solo se decodifica la parte hoja (base64, quoted-printable y su charset) cuando ya
 *     se sabe qué es. Nada de `Buffer` por el medio hasta el final.
 *   - `texto`, `html` y los nombres salen con saltos `\n` y sin saltos al final; `construir` acepta lo mismo y lo
 *     normaliza igual, así que `analizar(construir(x))` devuelve lo que se metió, con adjuntos y acentos incluidos.
 *   - `cabeceras` guarda los valores plegados a una línea y SIN decodificar las palabras codificadas (para eso está
 *     `decodificar`); los campos de arriba (`asunto`, `de`, `para`…) sí van ya decodificados y listos para usar.
 *   - `adjuntos[].indice` numera solo los adjuntos de verdad (0, 1, 2…). Un incrustado —una imagen o una firma con
 *     `Content-ID` que el html usa— lleva `indice: -1`, porque no cuenta, igual que en la CLI `correo`.
 *   - Un `message/rfc822` adjunto se queda como adjunto (`tipo: "message/rfc822"` con los bytes del mensaje de
 *     dentro), sin bajar a sus partes: un reenvío no se mezcla con el mensaje de fuera.
 *   - Sin cuerpo no es un error: un mensaje con solo cabeceras da `texto: ""`, `html: null` y `adjuntos: []`.
 *   - Lo único que se importa es `node:crypto`, para el `Message-ID` y las fronteras cuando no los da quien llama.
 */

import { randomBytes } from "node:crypto";

/** Las cabeceras se pliegan a 78 columnas; el cuerpo a 76 (lo que manda el RFC 2045 para quoted-printable y base64). */
const COLUMNAS_CABECERA = 78;
const COLUMNAS_CUERPO = 76;
/** Tope de anidamiento al recorrer partes: un mensaje mal formado no puede colgar el proceso. */
const MAX_PROFUNDIDAD = 24;
const SOLO_ASCII = /^[\x00-\x7f]*$/;

// --- bytes, texto y juegos de caracteres ---------------------------------------------------------------

function comoBytes(fuente) {
    if (Buffer.isBuffer(fuente)) return fuente;
    if (fuente instanceof Uint8Array) return Buffer.from(fuente.buffer, fuente.byteOffset, fuente.byteLength);
    if (fuente === null || fuente === undefined) return Buffer.alloc(0);
    // Una cadena es texto ya decodificado. Los bytes de verdad —los de IMAP— llegan como Buffer.
    return Buffer.from(String(fuente), "utf8");
}

/**
 * El hueco 0x80–0x9F de windows-1252, que es lo único en lo que se diferencia de latin1. Lo que Windows dejó sin
 * definir (0x81, 0x8D, 0x8F, 0x90, 0x9D) se queda como el carácter de control, igual que en la tabla del WHATWG.
 */
const CP1252_ALTO = [
    0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
    0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
    0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
    0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178
];

function decodificarCp1252(bytes) {
    const trozos = [];
    for (const b of bytes) {
        trozos.push(b >= 0x80 && b <= 0x9f ? String.fromCodePoint(CP1252_ALTO[b - 0x80]) : String.fromCharCode(b));
    }
    return trozos.join("");
}

const LATIN1 = /^(iso[-_]?8859[-_]?1|latin[-_]?1|latin1|cp819|l1|iso-ir-100|ansi_x3\.4-1968)$/;
const ASCII = /^(us[-_]?ascii|ascii|iso[-_]?646[a-z-]*|ansi_x3\.4-1968|iso-ir-6)$/;
const CP1252 = /^(windows[-_]?1252|cp[-_]?1252|x-cp1252|win-1252)$/;

/**
 * Bytes de un cuerpo (o de una palabra codificada) → texto, con el charset que diga la cabecera. Los tres de siempre (latin1, cp1252,
 * ASCII) van a mano; cualquier otro que conozca el sistema (ISO-8859-15, KOI8-R, Shift_JIS, GB2312, Big5, EUC-KR, UTF-16…) se
 * decodifica con `TextDecoder`. Lo que nadie conoce se intenta en UTF-8 y si no, cp1252. **Nunca lanza.**
 */
function decodificarTexto(bytes, charset) {
    // `utf-8*es` (RFC 2231: el idioma va detrás del `*`) y las comillas de algunos clientes.
    const juego = String(charset ?? "utf-8").trim().toLowerCase().replace(/^["']|["']$/g, "").replace(/\*.*$/, "") || "utf-8";
    if (LATIN1.test(juego)) return bytes.toString("latin1");
    if (CP1252.test(juego)) return decodificarCp1252(bytes);
    if (ASCII.test(juego)) return bytes.toString("latin1");
    if (!/^utf-?8$/.test(juego)) {
        try {
            return new TextDecoder(juego).decode(bytes);
        } catch {
            /* un juego que el sistema no conoce: se prueba como UTF-8 */
        }
    }
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        // Un mensaje viejo que dice UTF-8 y no lo es: cp1252 es lo que casi siempre quería decir.
        return decodificarCp1252(bytes);
    }
}

/** Saltos de línea a CRLF: es lo que pide el correo y así se puede partir por líneas sin sorpresas. */
const aCrlf = texto => texto.replace(/\r\n|\r|\n/g, "\r\n");
/** Saltos a `\n` y sin saltos al final: la forma en la que salen `texto` y `html` de `analizar`. */
const limpiarCuerpo = texto => texto.replace(/\r\n|\r/g, "\n").replace(/\n+$/, "");

// --- quoted-printable y base64 -------------------------------------------------------------------------

const hex2 = b => b.toString(16).toUpperCase().padStart(2, "0");

/**
 * quoted-printable (RFC 2045) → bytes. Se trabaja en latin1 (un carácter = un byte), así los `=XX` se juntan en su
 * byte sin pasar por UTF-8. El `=` al final de línea es un salto blando y desaparece; el espacio o el tabulador al
 * final de una línea tampoco sobrevive (lo que manda el RFC), salvo que venga escapado.
 */
function decodificarQuotedPrintable(texto) {
    const limpio = texto
        .replace(/=(?:\r\n|\r|\n)/g, "")
        .replace(/[ \t]+(?=\r\n|\r|\n|$)/g, "");
    const bytes = Buffer.alloc(limpio.length);
    let n = 0;
    for (let i = 0; i < limpio.length; i += 1) {
        const c = limpio[i];
        if (c === "=") {
            const par = limpio.slice(i + 1, i + 3);
            if (/^[0-9A-Fa-f]{2}$/.test(par)) {
                bytes[n++] = parseInt(par, 16);
                i += 2;
                continue;
            }
        }
        bytes[n++] = limpio.charCodeAt(i) & 0xff;
    }
    return bytes.subarray(0, n);
}

/** quoted-printable, con líneas de 76 columnas y saltos blandos: el `=` nunca parte un `=XX` ni un carácter UTF-8. */
function codificarQuotedPrintable(bytes) {
    const lineas = [];
    for (const linea of bytes.toString("latin1").replace(/\r\n|\r|\n/g, "\n").split("\n")) {
        const trozos = [];
        let actual = "";
        for (let i = 0; i < linea.length; i += 1) {
            const b = linea.charCodeAt(i) & 0xff;
            const final = i === linea.length - 1;
            let trozo;
            if (b === 0x20 || b === 0x09) trozo = final ? `=${hex2(b)}` : linea[i];
            else if (b >= 0x21 && b <= 0x7e && b !== 0x3d) trozo = linea[i];
            else trozo = `=${hex2(b)}`;
            // 75 deja sitio al `=` del salto blando.
            if (actual.length + trozo.length > COLUMNAS_CUERPO - 1 && actual) {
                trozos.push(`${actual}=`);
                actual = "";
            }
            actual += trozo;
        }
        lineas.push(...trozos, actual);
    }
    return lineas.join("\r\n");
}

function decodificarBase64(texto) {
    const limpio = String(texto).replace(/[^A-Za-z0-9+/=]/g, "");
    return limpio ? Buffer.from(limpio, "base64") : Buffer.alloc(0);
}

function codificarBase64(bytes) {
    if (!bytes.length) return "";
    const lineas = [];
    const todo = bytes.toString("base64");
    for (let i = 0; i < todo.length; i += COLUMNAS_CUERPO) lineas.push(todo.slice(i, i + COLUMNAS_CUERPO));
    return lineas.join("\r\n");
}

/** El `Content-Transfer-Encoding` de una parte, ya deshecho. */
function deshacerCte(bytes, cte) {
    const modo = String(cte ?? "").trim().toLowerCase();
    if (modo === "base64") return decodificarBase64(bytes.toString("latin1"));
    if (modo === "quoted-printable") return decodificarQuotedPrintable(bytes.toString("latin1"));
    // 7bit, 8bit, binary y lo que no se reconozca: los bytes tal cual.
    return bytes;
}

// --- palabras codificadas (RFC 2047) y parámetros (RFC 2231) -------------------------------------------

const PALABRA = /=\?([^?\s]+)\?([BbQq])\?([^?]*)\?=/g;
/** Una o varias palabras codificadas seguidas (separadas solo por espacio en blanco): se tratan como una sola. */
const RACHA_DE_PALABRAS = /=\?[^?\s]+\?[BbQq]\?[^?]*\?=(?:[ \t\r\n]+=\?[^?\s]+\?[BbQq]\?[^?]*\?=)*/g;

function bytesDePalabra(modo, datos) {
    return modo.toUpperCase() === "B"
        ? decodificarBase64(datos)
        : decodificarQuotedPrintable(datos.replace(/_/g, " "));
}

/**
 * Una cabecera con bytes de 8 bits a pelo (sin palabra codificada, como hacen las CLIs viejas) llega en latin1 aunque
 * sus bytes sean UTF-8. Se prueban como UTF-8 y, si no cuadran, se quedan como están: adivinar más es empeorarlo. Una
 * cadena con algún carácter por encima de 0xFF ya viene decodificada: no se toca.
 */
function arreglarOchoBits(texto) {
    if (!/[\x80-\xff]/.test(texto) || /[^\x00-\xff]/.test(texto)) return texto;
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(texto, "latin1"));
    } catch {
        return texto;
    }
}

/**
 * Quita las palabras codificadas (`=?ISO-8859-1?Q?Reuni=F3n?=`) de cualquier cabecera. Aguanta lo que se ve en el correo real:
 *
 *   - el espacio en blanco entre dos palabras codificadas seguidas no cuenta (RFC 2047), que es lo que deja `codificarAsunto` al
 *     partir un asunto largo y el plegado de una cabecera;
 *   - **un carácter partido entre dos palabras** (los bytes de la `á` repartidos en dos): las palabras seguidas con el mismo juego
 *     se juntan en bytes y se decodifican a la vez, no cada una por su lado (que daría `�`);
 *   - B y Q, cualquier juego de caracteres, `utf-8*es` (con el idioma), mezcladas con texto, y las mal formadas se quedan como
 *     estaban (una base64 que no lo es, una palabra sin cerrar, un modo que no es B ni Q);
 *   - los bytes de 8 bits sueltos se arreglan si son UTF-8.
 *
 * **Nunca lanza**: una cabecera rara no puede romper la sincronización.
 */
export function decodificar(valor) {
    if (valor === null || valor === undefined) return "";
    let texto = arreglarOchoBits(String(valor));
    if (!texto.includes("=?")) return texto;
    // `\r\n ` plegado entre dos palabras: es solo el pliegue.
    texto = texto.replace(/(\?=)[ \t\r\n]+(?==\?)/g, "$1");
    try {
        let salida = "";
        let ultimo = 0;
        let grupo = null;
        const volcar = () => {
            if (!grupo) return;
            salida += decodificarTexto(Buffer.concat(grupo.trozos), grupo.juego);
            grupo = null;
        };
        for (const m of texto.matchAll(PALABRA)) {
            const [todo, juego, modo, datos] = m;
            const bytes = bytesDePalabra(modo, datos);
            const mismoJuego = grupo && m.index === ultimo && grupo.juego === juego.toLowerCase();
            if (mismoJuego) grupo.trozos.push(bytes);
            else {
                volcar();
                salida += texto.slice(ultimo, m.index);
                grupo = { juego: juego.toLowerCase(), trozos: [bytes] };
            }
            ultimo = m.index + todo.length;
        }
        volcar();
        return salida + texto.slice(ultimo);
    } catch {
        return texto;
    }
}

/** Los controles (saltos de línea, tabuladores, NUL, C1…) y los separadores de línea y de párrafo de Unicode. */
const CONTROLES = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/**
 * Lo invisible o que cambia el sentido de la escritura: el guion blando, los espacios de ancho cero, las marcas de dirección y
 * los controles bidireccionales (`U+202E` «de derecha a izquierda» es el que da vuelta a `gpj.exe`), el joiner de palabras y los
 * selectores de aislamiento. Se quedan el ZWJ y el ZWNJ (`U+200C`/`U+200D`): sin ellos se rompen los emojis compuestos y la
 * escritura persa.
 */
const INVISIBLES = /[\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;

/**
 * Un texto de cabecera ya decodificado, **limpio**: sin saltos de línea ni controles (cada uno es un espacio), sin lo invisible o
 * bidireccional y con los espacios juntos. Lo decodificado no puede meter líneas en lo que se pinta, ni una cabecera nueva en lo
 * que se vuelve a escribir.
 */
export function limpiarCabecera(texto) {
    return String(texto ?? "").replace(CONTROLES, " ").replace(INVISIBLES, "").replace(/\s+/g, " ").trim();
}

/** Decodificada y limpia: lo que se guarda de un asunto, y lo que se enseña. */
export const textoDeCabecera = valor => limpiarCabecera(decodificar(valor));

/**
 * El nombre de una persona o de un adjunto, listo para enseñar: como `textoDeCabecera`, y sin `<` ni `>`, para que **un nombre no
 * pueda parecer una dirección** (`Banco <soporte@banco.example>` + la dirección de verdad entre ángulos son dos direcciones a
 * la vista). La dirección va siempre aparte, entre ángulos.
 */
export const nombreDeCabecera = valor => textoDeCabecera(valor).replace(/[<>]/g, "").replace(/\s+/g, " ").trim();

/** Una dirección de correo, sin controles, espacios ni ángulos (no se decodifica: no lleva palabras codificadas). */
export const direccionLimpia = valor => String(valor ?? "").replace(CONTROLES, "").replace(INVISIBLES, "").replace(/[\s<>]/g, "");

/**
 * Esconde las palabras codificadas de una cabecera de direcciones detrás de un marcador, para poder partirla por comas y
 * ángulos sin que un `,`, un `<` o unas comillas **dentro** de una palabra codificada (los remitentes las mandan sin escapar)
 * la corten por donde no toca. `restaurar(texto)` las devuelve ya decodificadas. Una racha de palabras seguidas es un solo
 * marcador.
 */
export function protegerPalabras(valor) {
    const rachas = [];
    const texto = arreglarOchoBits(String(valor ?? "")).replace(/[\ue000\ue001]/g, "").replace(RACHA_DE_PALABRAS, racha => {
        rachas.push(racha);
        return `\ue000${rachas.length - 1}\ue001`;
    });
    return { texto, restaurar: t => String(t ?? "").replace(/\ue000(\d+)\ue001/g, (todo, n) => decodificar(rachas[Number(n)] ?? "")) };
}

/**
 * Asunto listo para una cabecera: tal cual si es ASCII, y en palabras codificadas UTF-8/base64 si no. Los trozos van
 * de 42 bytes como mucho (68 columnas con el `=?UTF-8?B?`, que caben en una línea plegada de 78) y nunca parten un
 * carácter. Los trozos se unen con un espacio, que es lo que se ignora entre dos palabras codificadas seguidas.
 */
export function codificarAsunto(texto) {
    const limpio = partirLinea(texto);
    if (SOLO_ASCII.test(limpio)) return limpio;
    const trozos = [];
    let actual = "";
    for (const caracter of limpio) {
        if (actual && Buffer.byteLength(actual + caracter, "utf8") > 42) {
            trozos.push(actual);
            actual = "";
        }
        actual += caracter;
    }
    if (actual || !trozos.length) trozos.push(actual);
    return trozos.map(t => `=?UTF-8?B?${Buffer.from(t, "utf8").toString("base64")}?=`).join(" ");
}

/** Cabecera plegada → una línea: se deshace el pliegue y se juntan los espacios de más. */
export function partirLinea(valor) {
    if (valor === null || valor === undefined) return "";
    return String(valor).replace(/\s+/g, " ").trim();
}

/**
 * Un parámetro de cabecera, listo para pegar detrás del `;`. Si el valor no es ASCII imprimible se escribe también en
 * RFC 2231 (`name*=UTF-8''…`), porque `name=""` con bytes de otro juego de caracteres no hay quien lo lea.
 */
function parametro(nombre, valor) {
    const limpio = partirLinea(valor);
    if (SOLO_ASCII.test(limpio) && limpio.length <= 60) return ` ${nombre}="${limpio.replace(/(["\\])/g, "\\$1")}"`;
    if (!SOLO_ASCII.test(limpio)) {
        const ascii = limpio.replace(/[^\x20-\x7e]/g, "_").replace(/(["\\])/g, "\\$1");
        return ` ${nombre}="${ascii}";${continuaciones(nombre, limpio)}`;
    }
    // ASCII pero largo: el pliegue va por continuaciones numeradas.
    return continuaciones(nombre, limpio);
}

/**
 * Un valor en RFC 2231, con continuaciones (`name*0*=…; name*1*=…`) si no cabe en una línea. El troceo se hace por
 * unidades ya escapadas, así que un `%XX` no se parte nunca por la mitad.
 */
function continuaciones(nombre, valor) {
    const unidades = [];
    for (const caracter of valor) {
        // En RFC 2231 solo valen los `attr-char`: nada de espacios, ni de los tspecials entre comillas.
        const escapado = /^[A-Za-z0-9!#$&+.^_`|~-]$/.test(caracter)
            ? caracter
            : `%${[...Buffer.from(caracter, "utf8")].map(b => hex2(b)).join("%")}`;
        unidades.push(escapado);
    }
    const trozos = [];
    let actual = "";
    for (const unidad of unidades) {
        if (actual && actual.length + unidad.length > 48) {
            trozos.push(actual);
            actual = "";
        }
        actual += unidad;
    }
    if (actual || !trozos.length) trozos.push(actual);
    return trozos
        .map((trozo, i) => (i === 0
            ? `\r\n ${nombre}*0*=UTF-8''${trozo}`
            : `\r\n ${nombre}*${i}*=${trozo}`))
        .join(";");
}

/**
 * El valor de un parámetro tal y como lo escribió el cliente: `filename`, `filename*`, `filename*0*`, `filename*1`…
 * Gana la forma extendida (RFC 2231), y si no hay, se decodifican las palabras codificadas que algunos meten en
 * `filename=` a la brava (RFC 2047, que no toca, pero está ahí).
 */
function valorParametro(parametros, nombre) {
    const claves = [...parametros.keys()];
    const numeradas = claves
        .map(clave => ({ clave, m: new RegExp(`^${nombre}\\*(\\d+)(\\*?)$`, "i").exec(clave) }))
        .filter(x => x.m)
        .sort((a, b) => Number(a.m[1]) - Number(b.m[1]));
    if (numeradas.length) {
        const trozos = numeradas.map(({ clave, m }) => ({
            escapado: m[2] === "*",
            valor: parametros.get(clave) ?? ""
        }));
        let charset = "utf-8";
        return trozos.map(({ escapado, valor }, i) => {
            if (i === 0 && escapado) {
                const partes = /^([^']*)'[^']*'(.*)$/.exec(valor);
                if (partes) {
                    charset = partes[1] || "utf-8";
                    return desescaparRfc2231(partes[2], charset);
                }
            }
            return escapado ? desescaparRfc2231(valor, charset) : valor;
        }).join("");
    }
    const extendido = parametros.get(`${nombre}*`);
    if (extendido !== undefined) {
        const partes = /^([^']*)'[^']*'(.*)$/.exec(extendido);
        return partes ? desescaparRfc2231(partes[2], partes[1] || "utf-8") : desescaparRfc2231(extendido, "utf-8");
    }
    const simple = parametros.get(nombre);
    return simple === undefined ? "" : decodificar(simple);
}

function desescaparRfc2231(valor, charset) {
    const bytes = [];
    for (let i = 0; i < valor.length; i += 1) {
        if (valor[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(valor.slice(i + 1, i + 3))) {
            bytes.push(parseInt(valor.slice(i + 1, i + 3), 16));
            i += 2;
        } else bytes.push(valor.charCodeAt(i) & 0xff);
    }
    return decodificarTexto(Buffer.from(bytes), charset);
}

/** Un valor con parámetros (`attachment; filename="x"`) → las piezas separadas por `;`, sin partir las comillas. */
function partirPiezas(valor) {
    const piezas = [];
    let actual = "";
    let comillas = false;
    for (const c of partirLinea(valor)) {
        if (c === "\"") comillas = !comillas;
        if (c === ";" && !comillas) {
            piezas.push(actual);
            actual = "";
            continue;
        }
        actual += c;
    }
    piezas.push(actual);
    return piezas;
}

/** Las piezas de después de la primera → Map(nombre → valor sin comillas). Los nombres van en minúsculas. */
function leerParametros(piezas) {
    const parametros = new Map();
    for (const pieza of piezas) {
        const i = pieza.indexOf("=");
        if (i <= 0) continue;
        const nombre = pieza.slice(0, i).trim().toLowerCase();
        let valor = pieza.slice(i + 1).trim();
        if (valor.length >= 2 && valor.startsWith("\"") && valor.endsWith("\"")) {
            valor = valor.slice(1, -1).replace(/\\(.)/g, "$1");
        }
        if (nombre) parametros.set(nombre, valor);
    }
    return parametros;
}

/** `text/plain; charset=UTF-8` → { tipo, subtipo, parametros }. Lo que no se entiende se lee como text/plain. */
function partirTipo(valor) {
    const piezas = partirPiezas(valor);
    const [tipo = "", subtipo = ""] = piezas[0].trim().toLowerCase().split("/");
    return {
        tipo: tipo || "text",
        subtipo: subtipo || "plain",
        parametros: leerParametros(piezas.slice(1))
    };
}

/** `Content-Disposition: attachment; filename=…` → { disposicion, parametros }. */
function partirDisposicion(valor) {
    const piezas = partirPiezas(valor);
    return { disposicion: piezas[0].trim().toLowerCase(), parametros: leerParametros(piezas.slice(1)) };
}

// --- direcciones ----------------------------------------------------------------------------------------

/**
 * Una cabecera de direcciones → [{ nombre, correo }]. Aguanta comillas (`"Pérez, Ana" <ana@x>`), nombres sin
 * comillas, direcciones sueltas, palabras codificadas y grupos (`Amigos: a@x, b@y;`).
 */
export function partirDirecciones(valor) {
    // Las palabras codificadas se esconden antes de partir: una coma, un ángulo o unas comillas dentro de una no cortan nada.
    const { texto: crudo, restaurar } = protegerPalabras(valor);
    const texto = partirLinea(crudo);
    if (!texto) return [];
    const trozos = [];
    let actual = "";
    let comillas = false;
    let angulos = false;
    for (let i = 0; i < texto.length; i += 1) {
        const c = texto[i];
        if (c === "\\" && comillas && i + 1 < texto.length) {
            actual += c + texto[i + 1];
            i += 1;
            continue;
        }
        if (c === "\"") comillas = !comillas;
        if (c === "<" && !comillas) angulos = true;
        if (c === ">" && !comillas) angulos = false;
        if (!comillas && !angulos && (c === "," || c === ";")) {
            trozos.push(actual);
            actual = "";
            continue;
        }
        actual += c;
    }
    trozos.push(actual);
    return trozos.map(trozo => unaDireccion(trozo, restaurar)).filter(Boolean);
}

function unaDireccion(trozo, restaurar) {
    const texto = trozo.trim();
    if (!texto) return null;
    // El nombre sale decodificado y limpio (sin saltos, sin controles ni ángulos: no puede hacerse pasar por una dirección).
    const nombreDe = crudo => nombreDeCabecera(restaurar(crudo));
    // Grupo: `Amigos: a@x` (la etiqueta no lleva @, si no sería otra cosa).
    const grupo = /^([^@<>"]*):\s*(.+)$/.exec(texto);
    if (grupo && !grupo[1].includes("@")) return unaDireccion(grupo[2], restaurar);
    const conAngulos = /^(?:"((?:[^"\\]|\\.)*)"|([^<]*?))?\s*<([^<>]*)>\s*$/.exec(texto);
    if (conAngulos) {
        const nombre = nombreDe(String(conAngulos[1] ?? conAngulos[2] ?? "").replace(/\\(.)/g, "$1"));
        const correo = direccionLimpia(conAngulos[3].trim().replace(/^mailto:/i, ""));
        if (correo) return { nombre, correo };
        return nombre ? { nombre, correo: "" } : null;
    }
    // Sin ángulos: `a@x` o `a@x (Comentario)`.
    const conComentario = /^([^\s()]+@[^\s()]+)\s*(?:\(([^)]*)\))?$/.exec(texto);
    if (conComentario) return { nombre: nombreDe(conComentario[2] ?? ""), correo: direccionLimpia(conComentario[1]) };
    if (/^[^\s,;]+@[^\s,;]+$/.test(texto)) return { nombre: "", correo: direccionLimpia(texto) };
    // Ni idea de qué es: se queda el texto como nombre, sin inventar un correo.
    return { nombre: nombreDe(texto), correo: "" };
}

// --- html → texto ---------------------------------------------------------------------------------------

const ENTIDADES = new Map([
    ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", "\""], ["apos", "'"], ["nbsp", " "],
    ["aacute", "á"], ["eacute", "é"], ["iacute", "í"], ["oacute", "ó"], ["uacute", "ú"], ["ntilde", "ñ"],
    ["Aacute", "Á"], ["Eacute", "É"], ["Iacute", "Í"], ["Oacute", "Ó"], ["Uacute", "Ú"], ["Ntilde", "Ñ"],
    ["uuml", "ü"], ["Uuml", "Ü"], ["ccedil", "ç"], ["Ccedil", "Ç"], ["ordf", "ª"], ["ordm", "º"],
    ["iquest", "¿"], ["iexcl", "¡"], ["hellip", "…"], ["mdash", "—"], ["ndash", "–"], ["laquo", "«"],
    ["raquo", "»"], ["copy", "©"], ["reg", "®"], ["deg", "°"], ["euro", "€"], ["middot", "·"]
]);

function deshacerEntidades(texto) {
    return texto.replace(/&(#x?[0-9A-Fa-f]+|[a-zA-Z][a-zA-Z0-9]*);/g, (todo, cuerpo) => {
        if (cuerpo[0] === "#") {
            const numero = cuerpo[1] === "x" || cuerpo[1] === "X"
                ? parseInt(cuerpo.slice(2), 16)
                : parseInt(cuerpo.slice(1), 10);
            return Number.isFinite(numero) && numero > 0 ? String.fromCodePoint(numero) : todo;
        }
        return ENTIDADES.get(cuerpo) ?? todo;
    });
}

/** El tope de HTML que se convierte a texto: 4 MB, los mismos que admite la web del correo. Más que eso no se lee en una CLI. */
export const MAX_HTML = 4 * 1024 * 1024;

/** Las etiquetas cuyo contenido no es texto del mensaje: se saltan enteras, con lo que llevan dentro. */
const SIN_TEXTO = new Set(["script", "style", "head", "title", "noscript"]);

/** Las que cierran un bloque: se cambian por un salto de línea. */
const CIERRAN_BLOQUE = new Set(["p", "div", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "table", "section", "article", "header", "footer", "ul", "ol", "dl", "dd", "dt"]);

/** Quita las etiquetas de un trozo (deja su contenido) y pone `hueco` en su sitio. Barrido lineal, sin retroceso. */
function sinEtiquetas(trozo, hueco = " ") {
    let salida = "";
    let i = 0;
    for (;;) {
        const abre = trozo.indexOf("<", i);
        if (abre === -1) return salida + trozo.slice(i);
        const cierra = trozo.indexOf(">", abre + 1);
        if (cierra === -1) return salida + trozo.slice(i);
        salida += trozo.slice(i, abre) + hueco;
        i = cierra + 1;
    }
}

/**
 * html → texto legible: sin etiquetas, sin `script`/`style`/comentarios, los enlaces como `texto <url>` y las
 * entidades deshechas. Los bloques se separan con saltos y las líneas en blanco de más se juntan.
 *
 * Se recorre el HTML **una vez**, de izquierda a derecha, con `indexOf` (lineal): antes eran expresiones con
 * `[\s\S]*?` y retroceso, que con un HTML lleno de `<script>` sin cerrar se iban a O(n²) — 6,6 s con 160 KB y
 * minutos con 1 MB, con el servidor entero esperando (auditoría del 2026-11-30, punto 6). Y hay un tope de tamaño:
 * un mensaje de más de `MAX_HTML` se corta en la frontera de una etiqueta.
 */
export function aTexto(html) {
    if (html === null || html === undefined) return "";
    const completo = String(html);
    // Tope: más de 4 MB no se lee; se corta en la última etiqueta entera que quepa (o donde toque si no hay ninguna).
    let fuente = completo;
    if (fuente.length > MAX_HTML) {
        const corte = fuente.lastIndexOf("<", MAX_HTML);
        fuente = fuente.slice(0, corte > MAX_HTML * 0.9 ? corte : MAX_HTML);
    }
    // En minúsculas, una vez, para buscar los cierres (`</script`) sin repetir el `toLowerCase` de todo el texto.
    const minusculas = fuente.toLowerCase();
    // Los `<url>` que se añaden a un enlace se guardan aparte: si se dejaran puestos ahora, el paso que quita
    // etiquetas se los comería como si fueran una.
    const enlaces = [];
    // Etiquetas cuyo cierre ya se ha buscado y no estaba: no hay ninguno detrás, así que no se vuelve a buscar (si no,
    // cada `<script>` sin cerrar recorrería el resto del texto y volvería a ser O(n²)).
    const sinCierre = new Set();
    let texto = "";
    let i = 0;
    while (i < fuente.length) {
        const abre = fuente.indexOf("<", i);
        if (abre === -1) {
            texto += fuente.slice(i);
            break;
        }
        texto += fuente.slice(i, abre);
        if (minusculas.startsWith("<!--", abre)) {
            const finComentario = fuente.indexOf("-->", abre + 4);
            i = finComentario === -1 ? fuente.length : finComentario + 3;
            continue;
        }
        // `<` que no empieza una etiqueta (`a < b`, un correo suelto): se queda como está.
        if (!/[a-zA-Z/!?]/.test(fuente[abre + 1] ?? "")) {
            texto += "<";
            i = abre + 1;
            continue;
        }
        const cierra = fuente.indexOf(">", abre + 1);
        if (cierra === -1) {
            // Una etiqueta sin cerrar: se deja lo que queda tal cual (no hay nada que interpretar).
            texto += fuente.slice(abre);
            break;
        }
        const dentro = fuente.slice(abre + 1, cierra);
        const fin = cierra + 1;
        const esCierre = dentro.startsWith("/");
        const nombre = /^\/?([a-zA-Z][a-zA-Z0-9]*)/.exec(dentro)?.[1]?.toLowerCase() ?? null;
        const atributos = dentro.slice(esCierre ? 1 : 0).slice(nombre?.length ?? 0);
        i = fin;
        if (!nombre) continue;
        if (SIN_TEXTO.has(nombre) && !esCierre) {
            // El contenido no es del mensaje: se salta entero (`</script>`), o solo la etiqueta si no hay cierre.
            if (sinCierre.has(nombre)) continue;
            const cierreBloque = minusculas.indexOf(`</${nombre}`, fin);
            if (cierreBloque === -1) {
                sinCierre.add(nombre);
                continue;
            }
            const finBloque = fuente.indexOf(">", cierreBloque);
            i = finBloque === -1 ? fuente.length : finBloque + 1;
            continue;
        }
        if (nombre === "a" && !esCierre) {
            if (sinCierre.has("a")) continue;
            const cierreA = minusculas.indexOf("</a", fin);
            if (cierreA === -1) {
                sinCierre.add("a");
                continue;
            }
            const finA = fuente.indexOf(">", cierreA);
            const visible = deshacerEntidades(sinEtiquetas(fuente.slice(fin, cierreA))).replace(/\s+/g, " ").trim();
            i = finA === -1 ? fuente.length : finA + 1;
            const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(atributos);
            const enlace = (href?.[1] ?? href?.[2] ?? href?.[3] ?? "").trim();
            if (!enlace) {
                texto += visible;
                continue;
            }
            const limpio = enlace.replace(/^mailto:/i, "");
            if (!visible) {
                texto += limpio;
                continue;
            }
            if (visible === enlace || visible === limpio) {
                texto += visible;
                continue;
            }
            enlaces.push(enlace);
            texto += `${visible} \u0001${enlaces.length - 1}\u0001`;
            continue;
        }
        if (nombre === "img") {
            const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(atributos);
            texto += (alt?.[1] ?? alt?.[2] ?? alt?.[3] ?? "").trim();
            continue;
        }
        if (nombre === "br") {
            texto += "\n";
            continue;
        }
        if (nombre === "li" && !esCierre) {
            texto += "\n- ";
            continue;
        }
        if (nombre === "hr") {
            texto += "\n";
            continue;
        }
        if (esCierre && CIERRAN_BLOQUE.has(nombre)) {
            texto += "\n";
            continue;
        }
        // Cualquier otra etiqueta se queda fuera.
    }
    texto = deshacerEntidades(texto)
        .replace(/\r\n|\r/g, "\n")
        .replace(/[ \t\u00a0]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    return texto.replace(/\u0001(\d+)\u0001/g, (todo, i) => (enlaces[Number(i)] ? `<${enlaces[Number(i)]}>` : ""));
}

// --- analizar -------------------------------------------------------------------------------------------

/** Mensaje crudo (latin1) → { cabeceras: Map(nombre → [valores]), cuerpo: latin1 }. */
function leerParte(texto) {
    const corte = texto.indexOf("\r\n\r\n");
    const bloque = corte === -1 ? texto : texto.slice(0, corte);
    const cuerpo = corte === -1 ? "" : texto.slice(corte + 4);
    const cabeceras = new Map();
    for (const linea of bloque.replace(/\r\n(?=[ \t])/g, "").split("\r\n")) {
        const i = linea.indexOf(":");
        if (i <= 0) continue;
        const nombre = linea.slice(0, i).trim().toLowerCase();
        // Un nombre de cabecera es ASCII imprimible sin espacios ni dos puntos; lo demás es basura o el principio
        // del cuerpo de un mensaje sin cabeceras.
        if (!/^[\x21-\x39\x3b-\x7e]+$/.test(nombre)) continue;
        const valor = partirLinea(linea.slice(i + 1));
        if (!cabeceras.has(nombre)) cabeceras.set(nombre, []);
        cabeceras.get(nombre).push(valor);
    }
    return { cabeceras, cuerpo };
}

const primeraCabecera = (cabeceras, nombre) => cabeceras.get(nombre)?.[0] ?? "";

/** Cuerpo de un multipart, con su transporte deshecho si venía en base64 o quoted-printable (pasa, y mucho). */
function cuerpoDeLaParte(parte) {
    const cte = primeraCabecera(parte.cabeceras, "content-transfer-encoding");
    const modo = cte.trim().toLowerCase();
    if (modo !== "base64" && modo !== "quoted-printable") return parte.cuerpo;
    return deshacerCte(Buffer.from(parte.cuerpo, "latin1"), modo).toString("latin1");
}

/** Parte un cuerpo multipart por sus fronteras. Devuelve los trozos; el preámbulo y el epílogo se tiran. */
function partirMultipart(cuerpo, frontera) {
    const marca = `--${frontera}`;
    const partes = [];
    let actual = null;
    let cerrado = false;
    for (const linea of cuerpo.split("\r\n")) {
        if (!cerrado && linea.startsWith(marca)) {
            const resto = linea.slice(marca.length);
            if (/^--[ \t]*$/.test(resto)) {
                if (actual) partes.push(actual.join("\r\n"));
                actual = null;
                cerrado = true;
                continue;
            }
            if (/^[ \t]*$/.test(resto)) {
                if (actual) partes.push(actual.join("\r\n"));
                actual = [];
                continue;
            }
        }
        if (actual) actual.push(linea);
    }
    // Sin frontera de cierre: lo que haya se queda como última parte, que un mensaje roto no pierda el cuerpo.
    if (actual) partes.push(actual.join("\r\n"));
    return partes;
}

/**
 * Recorre el árbol y deja una hoja por cada parte que no sea un contenedor. Cada hoja lleva ya los bytes de verdad
 * (el transporte deshecho) y lo que hace falta para decidir si es cuerpo, adjunto o incrustado.
 */
function recorrer(parte, salida, profundidad) {
    if (profundidad > MAX_PROFUNDIDAD) return;
    const tipo = partirTipo(primeraCabecera(parte.cabeceras, "content-type"));
    const subtipo = tipo.subtipo;

    if (tipo.tipo === "multipart" && tipo.parametros.get("boundary")) {
        const trozos = partirMultipart(cuerpoDeLaParte(parte), tipo.parametros.get("boundary"));
        // Firmas: el primer trozo es lo firmado y el segundo la firma, que no es un adjunto que se pueda abrir.
        if (subtipo === "signed") {
            if (trozos.length) recorrer(leerParte(trozos[0]), salida, profundidad + 1);
            return;
        }
        for (const trozo of trozos) recorrer(leerParte(trozo), salida, profundidad + 1);
        return;
    }

    const disposicion = partirDisposicion(primeraCabecera(parte.cabeceras, "content-disposition"));
    const cte = primeraCabecera(parte.cabeceras, "content-transfer-encoding");
    salida.push({
        tipo: tipo.tipo,
        subtipo,
        parametros: tipo.parametros,
        disposicion: disposicion.disposicion,
        parametrosDisposicion: disposicion.parametros,
        // Un message/rfc822 se guarda entero, con su transporte deshecho, pero sin bajar a sus partes: un reenvío
        // no se mezcla con lo de fuera.
        bytes: deshacerCte(Buffer.from(parte.cuerpo, "latin1"), cte),
        contenidoId: primeraCabecera(parte.cabeceras, "content-id").trim().replace(/^<|>$/g, ""),
        juego: tipo.parametros.get("charset") ?? "utf-8"
    });
}

// El `filename` de `Content-Disposition` manda sobre el `name` del `Content-Type`: una hoja puede traer los dos y no decir lo mismo,
// y el que el cliente espera es el de la disposición (auditoría del 2026-11-30, §3, punto que el encargo pedía arreglar).
const nombreDeLaHoja = hoja => limpiarCabecera(
    valorParametro(hoja.parametrosDisposicion, "filename")
    || valorParametro(hoja.parametros, "name")
    || ""
);

const esTexto = hoja => hoja.tipo === "text";
/** Cuerpo = texto sin nombre de fichero y sin `Content-Disposition: attachment`; lo demás es un fichero. */
const pareceCuerpo = hoja => esTexto(hoja) && hoja.disposicion !== "attachment" && !nombreDeLaHoja(hoja);

/**
 * Un mensaje entero (Buffer, Uint8Array o texto) → { cabeceras, asunto, de, para, cc, cco, responderA, messageId,
 * referencias, enRespuestaA, fecha, texto, html, adjuntos }. `de` y `responderA` son `{ nombre, correo }` (o `null`
 * si la cabecera no está); `para`, `cc` y `cco` son listas de lo mismo. No lanza por un mensaje raro: lo que no se
 * entiende se queda sin leer.
 */
export function analizar(fuente) {
    const raiz = leerParte(aCrlf(comoBytes(fuente).toString("latin1")));
    const cabeceras = {};
    for (const [nombre, valores] of raiz.cabeceras) {
        // `Received` es el rastro de los servidores por los que pasó: no se guarda, ocupa y no se usa.
        if (nombre === "received") continue;
        // Un nombre así pisaría el prototipo del objeto; no hay cabecera de correo que legítimamente se llame así.
        if (nombre === "__proto__") continue;
        cabeceras[nombre] = valores.join(", ");
    }

    const hojas = [];
    recorrer(raiz, hojas, 0);

    const hojaTexto = hojas.find(hoja => pareceCuerpo(hoja) && hoja.subtipo === "plain");
    const hojaHtml = hojas.find(hoja => pareceCuerpo(hoja) && hoja.subtipo === "html");
    const html = hojaHtml ? limpiarCuerpo(decodificarTexto(hojaHtml.bytes, hojaHtml.juego)) : null;
    const texto = hojaTexto
        ? limpiarCuerpo(decodificarTexto(hojaTexto.bytes, hojaTexto.juego))
        : html === null ? "" : aTexto(html);

    // Qué Content-ID usa el html: eso separa una firma incrustada de un adjunto de verdad con Content-ID.
    const usados = new Set();
    const citados = html === null ? [] : html.match(/cid:[^"'\s)>]+/gi) ?? [];
    for (const trozo of citados) usados.add(trozo.slice(4));

    const adjuntos = [];
    let indice = 0;
    for (const hoja of hojas) {
        if (hoja === hojaTexto || hoja === hojaHtml) continue;
        const nombre = nombreDeLaHoja(hoja);
        const incrustado = Boolean(hoja.contenidoId)
            && hoja.disposicion !== "attachment"
            && (hoja.disposicion === "inline" || usados.has(hoja.contenidoId));
        if (incrustado) {
            adjuntos.push({
                indice: -1,
                nombre: nombre || `incrustado-${adjuntos.length + 1}`,
                tipo: `${hoja.tipo}/${hoja.subtipo}`,
                tamano: hoja.bytes.length,
                contenido: hoja.bytes,
                incrustado: true,
                contenidoId: hoja.contenidoId
            });
            continue;
        }
        // Un segundo text/plain o text/html sin nombre ni disposición no es un adjunto: es otro trozo del cuerpo,
        // y ya se ha quedado el primero.
        const esFichero = Boolean(nombre) || hoja.disposicion === "attachment" || !esTexto(hoja);
        if (!esFichero) continue;
        adjuntos.push({
            indice,
            nombre: nombre || (hoja.tipo === "message" ? "mensaje.eml" : "adjunto"),
            tipo: `${hoja.tipo}/${hoja.subtipo}`,
            tamano: hoja.bytes.length,
            contenido: hoja.bytes,
            incrustado: false,
            contenidoId: hoja.contenidoId || null
        });
        indice += 1;
    }

    const de = partirDirecciones(cabeceras.from ?? "")[0] ?? null;
    const responderA = partirDirecciones(cabeceras["reply-to"] ?? "")[0] ?? null;
    const referencias = (cabeceras.references ?? "")
        .split(/\s+/)
        .map(trozo => trozo.trim())
        .filter(trozo => trozo.startsWith("<"));

    return {
        cabeceras,
        asunto: textoDeCabecera(cabeceras.subject ?? ""),
        de,
        para: partirDirecciones(cabeceras.to ?? ""),
        cc: partirDirecciones(cabeceras.cc ?? ""),
        cco: partirDirecciones(cabeceras.bcc ?? ""),
        responderA,
        messageId: (cabeceras["message-id"] ?? "").trim() || null,
        referencias,
        enRespuestaA: (cabeceras["in-reply-to"] ?? "").trim() || null,
        fecha: fechaDe(cabeceras.date),
        texto,
        html,
        adjuntos
    };
}

/** `Date:` → Date o null. Se quitan los comentarios entre paréntesis, que `Date.parse` no traga. */
function fechaDe(valor) {
    const limpio = partirLinea(valor).replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
    if (!limpio) return null;
    const fecha = new Date(limpio);
    return Number.isNaN(fecha.getTime()) ? null : fecha;
}

// --- construir ------------------------------------------------------------------------------------------

/** Una cabecera plegada a 78 columnas, sin partir nunca un trozo (un id o una palabra codificada van enteros). */
function plegar(nombre, valor) {
    const inicial = `${nombre}: `;
    const trozos = String(valor).split(/\s+/).filter(Boolean);
    const lineas = [];
    let actual = inicial;
    for (const trozo of trozos) {
        const candidato = actual === inicial ? `${actual}${trozo}` : `${actual} ${trozo}`;
        if (candidato.length > COLUMNAS_CABECERA && actual !== inicial) {
            lineas.push(actual);
            actual = ` ${trozo}`;
        } else actual = candidato;
    }
    lineas.push(actual);
    return lineas.join("\r\n");
}

/** Un id de mensaje con sus ángulos, que es como se escribe en `Message-ID`, `In-Reply-To` y `References`. */
const conAngulos = valor => {
    const limpio = partirLinea(valor);
    if (!limpio) return "";
    return limpio.startsWith("<") && limpio.endsWith(">") ? limpio : `<${limpio.replace(/^</, "").replace(/>$/, "")}>`;
};

function direccionTexto(dir) {
    const correo = partirLinea(dir.correo);
    const nombre = partirLinea(dir.nombre);
    if (!nombre) return correo;
    if (!SOLO_ASCII.test(nombre)) return `${codificarAsunto(nombre)} <${correo}>`;
    if (/^[A-Za-z0-9 _.'-]+$/.test(nombre)) return `${nombre} <${correo}>`;
    return `"${nombre.replace(/(["\\])/g, "\\$1")}" <${correo}>`;
}

/** `Date:` en la forma del RFC 5322, en UTC (nada de zonas locales: el mensaje tiene que salir igual en todas). */
function fechaRfc(fecha) {
    const buena = fecha instanceof Date && !Number.isNaN(fecha.getTime()) ? fecha : new Date();
    return buena.toUTCString().replace(/GMT$/, "+0000");
}

function parteTexto(subtipo, valor) {
    const cuerpo = limpiarCuerpo(String(valor ?? ""));
    return [
        `Content-Type: text/${subtipo}; charset=UTF-8`,
        "Content-Transfer-Encoding: quoted-printable",
        "",
        codificarQuotedPrintable(Buffer.from(cuerpo, "utf8"))
    ].join("\r\n");
}

function parteAdjunto(adjunto) {
    const cabeceras = [`Content-Type: ${adjunto.tipo};${parametro("name", adjunto.nombre)}`];
    const disposicion = adjunto.incrustado ? "inline" : "attachment";
    cabeceras.push(`Content-Disposition: ${disposicion};${parametro("filename", adjunto.nombre)}`);
    if (adjunto.incrustado) cabeceras.push(`Content-ID: <${adjunto.contenidoId}>`);
    cabeceras.push("Content-Transfer-Encoding: base64");
    cabeceras.push("");
    cabeceras.push(codificarBase64(adjunto.contenido));
    return cabeceras.join("\r\n");
}

function envolver(subtipo, partes) {
    const frontera = `=_atenea_${randomBytes(9).toString("hex")}`;
    const cuerpo = partes.map(parte => `--${frontera}\r\n${parte}\r\n`).join("");
    return `Content-Type: multipart/${subtipo};\r\n boundary="${frontera}"\r\n\r\n${cuerpo}--${frontera}--`;
}

/** El tipo tal y como se puede escribir en una cabecera: `texto/lo-que-sea`, sin saltos ni parámetros. */
function tipoLimpio(tipo) {
    const limpio = partirLinea(tipo ?? "").split(";")[0].trim().toLowerCase();
    return /^[!-~]+\/[!-~]+$/.test(limpio) ? limpio : "application/octet-stream";
}

function normalizarAdjunto(adjunto, i) {
    if (!adjunto || typeof adjunto !== "object") {
        throw new Error(`el adjunto ${i} no es un objeto { nombre, tipo, contenido }`);
    }
    const contenido = adjunto.contenido ?? adjunto.bytes ?? adjunto.datos;
    if (contenido === undefined) {
        throw new Error(`al adjunto ${i} («${adjunto.nombre ?? "sin nombre"}») le falta el contenido`);
    }
    return {
        nombre: partirLinea(adjunto.nombre) || `adjunto-${i + 1}`,
        tipo: tipoLimpio(adjunto.tipo),
        contenido: comoBytes(contenido),
        incrustado: Boolean(adjunto.incrustado),
        contenidoId: adjunto.contenidoId
            ? partirLinea(adjunto.contenidoId).replace(/^<|>$/g, "")
            : `atenea-${randomBytes(6).toString("hex")}`
    };
}

function normalizarDireccion(valor, campo) {
    if (valor === null || valor === undefined || valor === "") {
        throw new Error(`falta la dirección de «${campo}»`);
    }
    if (typeof valor === "object") {
        const correo = partirLinea(valor.correo);
        if (!correo) throw new Error(`la dirección de «${campo}» no tiene correo`);
        return { nombre: partirLinea(valor.nombre), correo };
    }
    const [primera] = partirDirecciones(String(valor));
    if (!primera?.correo) throw new Error(`«${valor}» no es una dirección de correo (en «${campo}»)`);
    return primera;
}

function normalizarDirecciones(valor, campo) {
    if (valor === undefined || valor === null || valor === "") return [];
    const lista = Array.isArray(valor) ? valor : [valor];
    return lista.map(dir => normalizarDireccion(dir, campo));
}

/**
 * Construye un mensaje listo para `APPEND` o para SMTP: cabeceras plegadas, CRLF, cuerpo en quoted-printable y los
 * adjuntos en base64. Con html va en `multipart/alternative`; con incrustados (una firma que el html usa), en
 * `multipart/related`; con adjuntos de verdad, en `multipart/mixed` por fuera. Devuelve un Buffer en ASCII puro.
 *
 * `de` y `para`, `cc` y `cco` aceptan `{ nombre, correo }` o una cadena. Los adjuntos son
 * `{ nombre, tipo, contenido: Buffer, incrustado?, contenidoId? }`. Si no se pasa `messageId`, se inventa.
 *
 * Ojo con el `Bcc`: se escribe en el mensaje porque `APPEND` a Enviados tiene que guardarlo, así que quien lo mande
 * por SMTP (o lo que sea) tiene que quitar esa cabecera de la copia que va a los destinatarios.
 */
export function construir({
    de,
    para = [],
    cc = [],
    cco = [],
    asunto = "",
    texto = "",
    html,
    adjuntos = [],
    enRespuestaA,
    referencias = [],
    messageId,
    fecha = new Date()
} = {}) {
    const remitente = normalizarDireccion(de, "de");
    const destinatarios = normalizarDirecciones(para, "para");
    const copias = normalizarDirecciones(cc, "cc");
    const copiasOcultas = normalizarDirecciones(cco, "cco");
    const lista = (Array.isArray(adjuntos) ? adjuntos : [adjuntos]).map(normalizarAdjunto);

    const cabeceras = [plegar("From", direccionTexto(remitente))];
    if (destinatarios.length) cabeceras.push(plegar("To", destinatarios.map(direccionTexto).join(", ")));
    if (copias.length) cabeceras.push(plegar("Cc", copias.map(direccionTexto).join(", ")));
    if (copiasOcultas.length) cabeceras.push(plegar("Bcc", copiasOcultas.map(direccionTexto).join(", ")));
    cabeceras.push(plegar("Subject", codificarAsunto(asunto)));
    cabeceras.push(plegar("Date", fechaRfc(fecha)));
    const dominio = remitente.correo.split("@")[1] || "localhost";
    cabeceras.push(plegar("Message-ID", conAngulos(messageId) || `<${randomBytes(12).toString("hex")}@${dominio}>`));
    if (enRespuestaA) cabeceras.push(plegar("In-Reply-To", conAngulos(enRespuestaA)));
    const hilo = (Array.isArray(referencias) ? referencias : [referencias]).map(conAngulos).filter(Boolean);
    if (hilo.length) cabeceras.push(plegar("References", hilo.join(" ")));
    cabeceras.push("MIME-Version: 1.0");

    const hayHtml = Boolean(html);
    const textoLimpio = limpiarCuerpo(String(texto ?? ""));
    const partesTexto = [];
    if (textoLimpio || !hayHtml) partesTexto.push(parteTexto("plain", textoLimpio));
    if (hayHtml) partesTexto.push(parteTexto("html", String(html)));
    let contenido = hayHtml ? envolver("alternative", partesTexto) : partesTexto[0];

    const incrustados = lista.filter(adjunto => adjunto.incrustado);
    const reales = lista.filter(adjunto => !adjunto.incrustado);
    if (incrustados.length) {
        if (hayHtml) contenido = envolver("related", [contenido, ...incrustados.map(parteAdjunto)]);
        // Sin html no hay nada que use un `cid:`, así que salen como adjuntos normales.
        else reales.push(...incrustados.map(adjunto => ({ ...adjunto, incrustado: false })));
    }
    if (reales.length) contenido = envolver("mixed", [contenido, ...reales.map(parteAdjunto)]);

    return Buffer.from(`${cabeceras.join("\r\n")}\r\n${contenido}\r\n`, "utf8");
}
