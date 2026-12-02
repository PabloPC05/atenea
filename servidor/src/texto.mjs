// Sacar el texto de un documento, para poder buscar dentro y para `leer`.
//
// Los formatos son los que ya leía la CLI del sistema anterior: PDF (con `pdftotext`, de poppler), Word, PowerPoint,
// Excel y OpenDocument (son zip con XML dentro: se abren con `unzip` y se les quitan las marcas) y cualquier archivo de
// texto. Si falta el programa de fuera, se dice con claridad en vez de devolver nada: es lo que hay que instalar.

import { closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { caminoRealDe } from "./rutas.mjs";
import { plano } from "./tiempo.mjs";

/** Cuando un archivo no da texto: es binario, es un escaneo sin capa de texto o no hay con qué leerlo. */
export class SinTexto extends Error {
  constructor(mensaje, { falta = null } = {}) {
    super(mensaje);
    this.name = "SinTexto";
    /** Qué programa falta, si falta alguno (`pdftotext`, `unzip`). */
    this.falta = falta;
  }
}

/**
 * Lo más grande que se lee entero como texto: más allá, `head`, `tail` o `rg` lo hacen mejor. Es 8 MB y no 50 porque la
 * lectura es síncrona (`readFileSync`): con 50 MB, un `leer` de un permiso `leer` paraba el servidor entero un rato.
 */
export const MAX_TEXTO_ARCHIVO = 8 * 1024 * 1024;

const PDF = [".pdf"];
const DOCX = [".docx", ".docm", ".dotx"];
const PPTX = [".pptx", ".pptm", ".ppsx"];
const XLSX = [".xlsx", ".xlsm"];
const ABIERTOS = [".odt", ".ods", ".odp"];
const ZIP = [".zip"];

/**
 * Lo que es claramente binario y no se intenta leer: imágenes, sonido, vídeo, comprimidos, tipografías y ejecutables.
 * Todo lo demás se intenta, porque un `.txt`, un `.md` o un archivo sin extensión también son documentos, y si es
 * binario de verdad `extraerTexto` lo dirá él mismo.
 */
const BINARIOS = new Set([
  ".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".heif", ".tiff", ".tif", ".bmp", ".ico", ".psd", ".raw", ".cr2", ".nef",
  ".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac", ".wav", ".aiff", ".wma",
  ".mp4", ".m4v", ".mov", ".mkv", ".avi", ".webm", ".wmv", ".flv", ".mpg", ".mpeg", ".3gp",
  ".zip", ".gz", ".bz2", ".xz", ".7z", ".rar", ".tar", ".tgz", ".dmg", ".iso",
  ".ttf", ".otf", ".woff", ".woff2", ".eot",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".o", ".a", ".class", ".jar", ".apk",
]);

/**
 * ¿Merece la pena intentar sacar texto de este archivo? (Que se pueda, no que tenga). Los comprimidos se pueden
 * *listar* con `extraerTexto`, pero su listado no es el texto de un documento, así que no entran en la búsqueda.
 */
export function podeLeerTexto(nombre) {
  const ext = extname(nombre).toLowerCase();
  if ([...PDF, ...DOCX, ...PPTX, ...XLSX, ...ABIERTOS].includes(ext)) return true;
  return !BINARIOS.has(ext);
}

/** Ejecuta un programa y devuelve su salida; si falta el programa, `SinTexto` con su nombre. */
function correr(programa, argumentos, { entrada = undefined } = {}) {
  try {
    return execFileSync(programa, argumentos, { maxBuffer: 64 * 1024 * 1024, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], input: entrada });
  } catch (e) {
    if (e.code === "ENOENT") throw new SinTexto(`hace falta el programa «${programa}» para leer este formato`, { falta: programa });
    // El programa estaba y falló (un PDF roto, un zip que no es un zip): no hay texto, y el motivo es suyo.
    throw new SinTexto(String(e.stderr ?? e.message).trim().split("\n")[0] || `«${programa}» falló`);
  }
}

const ENTIDADES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Las entidades de XML a su carácter (`&amp;` → `&`), sin tocar las que no se conocen. */
function sinEntidades(texto) {
  return texto.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, entidad) => {
    if (entidad[0] === "#") {
      const n = entidad[1] === "x" ? parseInt(entidad.slice(2), 16) : Number(entidad.slice(1));
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTIDADES[entidad] ?? m;
  });
}

/** Un archivo dentro de un zip (docx, xlsx…), como texto; null si no está. */
function deZip(archivo, interno) {
  try {
    return correr("unzip", ["-p", archivo, interno]);
  } catch {
    return null;
  }
}

const listaZip = (archivo) => {
  try {
    return correr("unzip", ["-Z1", archivo]).split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

/** El texto de un XML de Office o OpenDocument: los cortes de párrafo pasan a saltos de línea y se quitan las marcas. */
function xmlATexto(xml, cortes) {
  return sinEntidades(xml.replace(cortes, "\n").replace(/<[^>]+>/g, ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function leerDocx(archivo) {
  const xml = deZip(archivo, "word/document.xml");
  if (xml === null) throw new SinTexto("no parece un .docx (falta word/document.xml)");
  return xmlATexto(xml.replace(/<w:tab\/>/g, "\t").replace(/<w:br\/>/g, "\n"), /<\/w:p>/g);
}

function leerPptx(archivo) {
  const diapositivas = listaZip(archivo)
    .map((n) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(n))
    .filter(Boolean)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  if (diapositivas.length === 0) throw new SinTexto("no parece un .pptx (sin diapositivas)");
  return diapositivas.map((m) => `--- Diapositiva ${m[1]} ---\n${xmlATexto(deZip(archivo, m[0]) ?? "", /<\/a:p>/g)}`).join("\n\n");
}

/** Letras de columna de Excel (A, B, … AA) a un número desde 0. */
const columna = (ref) => [...ref.replace(/\d+/g, "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function leerXlsx(archivo) {
  const compartidas = [];
  const ss = deZip(archivo, "xl/sharedStrings.xml");
  if (ss) {
    for (const si of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      compartidas.push(sinEntidades([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join("")));
    }
  }
  const libro = deZip(archivo, "xl/workbook.xml") ?? "";
  const nombres = [...libro.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => sinEntidades(m[1]));
  const hojas = listaZip(archivo)
    .map((n) => /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(n))
    .filter(Boolean)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  if (hojas.length === 0) throw new SinTexto("no parece un .xlsx (sin hojas)");
  return hojas
    .map((h, i) => {
      const xml = deZip(archivo, h[0]) ?? "";
      const filas = [];
      for (const fila of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const celdas = [];
        for (const c of fila[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const ref = /\br="([A-Z]+\d+)"/.exec(c[1])?.[1];
          const tipo = /\bt="([^"]*)"/.exec(c[1])?.[1];
          const cuerpo = c[2] ?? "";
          let valor = /<v>([\s\S]*?)<\/v>/.exec(cuerpo)?.[1] ?? "";
          if (tipo === "s") valor = compartidas[Number(valor)] ?? "";
          else if (tipo === "inlineStr") valor = sinEntidades([...cuerpo.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));
          else valor = sinEntidades(valor);
          if (ref && valor !== "") celdas[columna(ref)] = valor.replace(/[\t\n]/g, " ");
        }
        if (celdas.length > 0) filas.push(Array.from(celdas, (c) => c ?? "").join("\t"));
      }
      return `--- Hoja ${nombres[i] ?? h[1]} ---\n${filas.join("\n")}`;
    })
    .join("\n\n");
}

function leerOpenDocument(archivo) {
  const xml = deZip(archivo, "content.xml");
  if (xml === null) throw new SinTexto("no parece un documento OpenDocument (falta content.xml)");
  return xmlATexto(xml.replace(/<text:tab\/>/g, "\t").replace(/<text:line-break\/>/g, "\n").replace(/<\/table:table-cell>/g, "\t"), /<\/(?:text:p|text:h|table:table-row)>/g);
}

function leerPdf(archivo, paginas) {
  const argumentos = ["-enc", "UTF-8"];
  if (paginas) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(String(paginas));
    if (!m) throw new SinTexto("las páginas son un número o un rango, p. ej. 3 o 2-5");
    argumentos.push("-f", m[1], "-l", m[2] ?? m[1]);
  }
  let salida;
  try {
    salida = correr("pdftotext", [...argumentos, archivo, "-"]);
  } catch (e) {
    if (e.falta) throw new SinTexto("hace falta «pdftotext» (poppler) para leer PDF", { falta: "pdftotext" });
    throw new SinTexto(`pdftotext no pudo con este PDF: ${e.message}`);
  }
  if (!salida.trim()) throw new SinTexto("el PDF no tiene texto (¿es un escaneo?)");
  return salida;
}

/** ¿Es un archivo de texto? Mira solo el principio: un byte nulo lo delata como binario. */
function esTexto(fuente) {
  const propio = typeof fuente !== "number";
  const fd = propio ? openSync(fuente, "r") : fuente;
  try {
    const trozo = Buffer.alloc(8000);
    // La posición se dice siempre: así no se mueve la del descriptor, que quien llama puede seguir usando.
    const leidos = readSync(fd, trozo, 0, trozo.length, 0);
    return !trozo.subarray(0, leidos).includes(0);
  } finally {
    if (propio) closeSync(fd);
  }
}

/** El tamaño de lo que se va a leer, por su descriptor o por su ruta. */
const tamanoDe = (fuente) => (typeof fuente === "number" ? Number(fstatSync(fuente).size) : statSync(fuente).size);

/**
 * Una copia del archivo que hay detrás de un descriptor, para los programas de fuera (`pdftotext`, `unzip`), que piden
 * una ruta. La copia se hace leyendo el descriptor ya abierto y comprobado, así que no puede acabar con el contenido de
 * otro archivo: es lo que cierra la carrera de comprobar la ruta y abrirla después. Se borra al terminar.
 *
 * `carpetaBase` es dónde se hace (la de los metadatos del servidor, para no llenar un `/tmp` que puede ser memoria —
 * el módulo de NixOS monta uno privado—); si no se dice, la del sistema.
 */
function copiaDelDescriptor(fd, extension, carpetaBase = null) {
  if (carpetaBase !== null) mkdirSync(carpetaBase, { recursive: true });
  const carpeta = carpetaBase === null ? mkdtempSync(join(tmpdir(), "atenea-lectura-")) : mkdtempSync(join(carpetaBase, "lectura-"));
  // La carpeta se ha creado por donde se dijo (que puede ser el descriptor de la de los metadatos); los programas de
  // fuera no ven nuestros descriptores, así que a ellos se les da el camino real de lo que se acaba de crear.
  const ruta = join(caminoRealDe(carpeta), `documento${extension}`);
  try {
    const salida = openSync(ruta, "wx");
    try {
      const trozo = Buffer.alloc(1024 * 1024);
      for (;;) {
        const leidos = readSync(fd, trozo, 0, trozo.length, null);
        if (leidos === 0) break;
        writeSync(salida, trozo, 0, leidos, null);
      }
    } finally {
      closeSync(salida);
    }
    return { ruta, carpeta };
  } catch (error) {
    rmSync(carpeta, { recursive: true, force: true });
    throw error;
  }
}

/**
 * El texto de un archivo. Lanza `SinTexto` si no se puede (binario, escaneo, formato desconocido o falta el programa).
 *
 * `paginas` solo vale para PDF (`3` o `2-5`). Con `fd` se lee **por ese descriptor** (ya abierto y comprobado, ver
 * `abrirDentro`): el texto se saca de él tal cual, y los formatos que necesitan un programa de fuera se leen de una
 * copia suya (`carpetaCopias`), para no volver a resolver la ruta.
 *
 * `relativa` es la ruta del documento dentro de la carpeta (lo que un cliente puede usar). Es la que sale en el listado
 * de un zip, en vez de la del archivo del servidor: `absoluta` es un camino de la instalación y no se enseña.
 */
export function extraerTexto(absoluta, { paginas = null, fd = null, carpetaCopias = null, relativa = absoluta } = {}) {
  const ext = extname(absoluta).toLowerCase();
  const dePrograma = PDF.includes(ext) || DOCX.includes(ext) || PPTX.includes(ext) || XLSX.includes(ext) || ABIERTOS.includes(ext) || ZIP.includes(ext);
  if (fd !== null && dePrograma) {
    const copia = copiaDelDescriptor(fd, ext, carpetaCopias);
    try {
      const texto = extraerTexto(copia.ruta, { paginas });
      // El listado de un zip (`unzip -l`) lleva la ruta del archivo que se le da, que aquí es la de la copia temporal:
      // se cambia por la del documento, que es lo que quien llama quiere enseñar. Se pasó por `absoluta` una vez y eso
      // enseñaba el camino de la instalación (`Archive: /var/lib/atenea-archivos/archivos/paquete.zip`).
      return ZIP.includes(ext) ? texto.split(copia.ruta).join(relativa) : texto;
    } finally {
      rmSync(copia.carpeta, { recursive: true, force: true });
    }
  }
  if (PDF.includes(ext)) return leerPdf(absoluta, paginas);
  if (paginas) throw new SinTexto("las páginas solo valen para PDF");
  if (DOCX.includes(ext)) return leerDocx(absoluta);
  if (PPTX.includes(ext)) return leerPptx(absoluta);
  if (XLSX.includes(ext)) return leerXlsx(absoluta);
  if (ABIERTOS.includes(ext)) return leerOpenDocument(absoluta);
  if (ZIP.includes(ext)) {
    try {
      return correr("unzip", ["-l", absoluta]);
    } catch (e) {
      throw new SinTexto(e.falta ? "hace falta «unzip» para leer el contenido de un zip" : `no se pudo abrir el zip: ${e.message}`, { falta: e.falta });
    }
  }
  const fuente = fd ?? absoluta;
  if (esTexto(fuente)) {
    if (tamanoDe(fuente) > MAX_TEXTO_ARCHIVO) {
      throw new SinTexto(`${basename(absoluta)} es un texto de más de ${MAX_TEXTO_ARCHIVO / 1024 / 1024} MB: no se lee entero`);
    }
    return readFileSync(fuente, "utf8");
  }
  throw new SinTexto(`no se puede sacar texto de ${basename(absoluta)} (es binario)`);
}

/**
 * Un trozo del texto alrededor de la primera aparición de lo que se busca, para el `resumen` de los resultados (§7).
 * Si no aparece, las primeras palabras del documento.
 */
export function trozoAlrededor(texto, terminos, { largo = 200 } = {}) {
  const limpio = String(texto ?? "").replace(/\s+/g, " ").trim();
  if (limpio === "") return "";
  const planoTexto = plano(limpio);
  let donde = -1;
  for (const termino of terminos) {
    const i = planoTexto.indexOf(plano(termino));
    if (i >= 0 && (donde < 0 || i < donde)) donde = i;
  }
  if (donde < 0) return limpio.slice(0, largo) + (limpio.length > largo ? "…" : "");
  const desde = Math.max(0, donde - Math.floor(largo / 3));
  const trozo = limpio.slice(desde, desde + largo);
  return `${desde > 0 ? "…" : ""}${trozo}${desde + largo < limpio.length ? "…" : ""}`;
}
