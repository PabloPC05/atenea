// Las rutas de la carpeta raíz: limpias, relativas y sin poder salirse de ella (tampoco por un enlace simbólico).

import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Fallo, malPeticion, noEsta, sinPermiso } from "./errores.mjs";

/** Cómo se llama la carpeta de los metadatos (la papelera, las subidas a medias). Nunca forma parte de una ruta. */
export const METADATOS = ".atenea";

/**
 * Una ruta relativa a la raíz, tal como la da quien llama: sin barras de más, sin `.` ni `..` y sin la carpeta de los
 * metadatos. La raíz es la cadena vacía.
 *
 * **El Unicode no se normaliza aquí**, y es a propósito: en el disco el nombre de un archivo son sus bytes, y un nombre
 * en NFD (lo que dejan macOS, `rsync` y Syncthing) no está en su forma NFC. Normalizar aquí hacía que el nombre del
 * índice (que se guarda con los bytes del disco) no se encontrara al leerlo, descargarlo o compartirlo. Se normaliza
 * donde toca: al sanear un nombre que llega de fuera (`sanearNombre`), al comparar, y para encontrar en el disco lo
 * que se pide con la otra forma (`rutaEnDisco`).
 */
export function limpiarRuta(crudo) {
  let texto = String(crudo ?? "").trim();
  texto = texto.replace(/\\/g, "/");
  const trozos = [];
  for (const trozo of texto.split("/")) {
    if (trozo === "" || trozo === ".") continue;
    if (trozo === "..") throw malPeticion("La ruta no puede salirse de la carpeta de archivos.");
    if (trozo === METADATOS) throw malPeticion(`«${METADATOS}» es una carpeta reservada del servidor.`);
    if (trozo.includes("\0")) throw malPeticion("La ruta no puede llevar un byte nulo.");
    trozos.push(trozo);
  }
  return trozos.join("/");
}

/** La ruta absoluta en disco de una ruta relativa, comprobando que de verdad queda dentro de la raíz. */
export function absolutaDe(raiz, rel) {
  const limpia = limpiarRuta(rel);
  const absoluta = resolve(raiz, limpia);
  comprobarDentro(raiz, absoluta, limpia);
  return { absoluta, relativa: limpia };
}

/** Si `ruta` cae dentro de `base` (las dos absolutas y ya resueltas: `base` no puede ser `.`). */
function estaDentro(base, ruta) {
  const r = relative(base, ruta);
  return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r));
}

/** Que `absoluta` caiga dentro de `raiz` también después de resolver los enlaces simbólicos. */
function comprobarDentro(raiz, absoluta, rel) {
  if (!estaDentro(raiz, absoluta)) throw malPeticion("La ruta se sale de la carpeta de archivos.");
  // El último tramo tampoco puede ser un enlace simbólico: `statSync` lo seguiría y un enlace a un archivo de fuera se
  // serviría como si fuera un documento de la carpeta. Se mira con `lstatSync`, que no lo sigue. (La propia raíz sí
  // puede ser un enlace, que es como alguna gente monta sus datos.)
  let propio;
  try {
    propio = lstatSync(absoluta);
  } catch {
    return; // todavía no existe: la creará quien corresponda (una subida, una carpeta nueva)
  }
  if (rel !== "" && propio.isSymbolicLink()) {
    throw malPeticion(`«${rel}» es un enlace simbólico: no es un documento de la carpeta.`);
  }
  // Y lo que ya existe se comprueba además por su camino real: ningún tramo puede sacar de la raíz.
  let real;
  try {
    real = realpathSync(absoluta);
  } catch {
    return;
  }
  if (!estaDentro(realpathSync(raiz), real)) {
    throw malPeticion(`«${rel}» apunta fuera de la carpeta de archivos (enlace simbólico).`);
  }
}

/** `O_NOFOLLOW`: abrir el último tramo solo si no es un enlace simbólico (si lo es, `ELOOP` en vez de abrirlo). */
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;

/** De dónde se puede sacar el camino real del archivo que hay detrás de un descriptor (Linux, y `/dev/fd` en Unix). */
const CARPETAS_DE_DESCRIPTORES = ["/proc/self/fd", "/dev/fd"];

/** El camino real del archivo que tiene abierto un descriptor, o null si este sistema no lo cuenta. */
function caminoDelDescriptor(fd) {
  for (const carpeta of CARPETAS_DE_DESCRIPTORES) {
    try {
      return realpathSync(`${carpeta}/${fd}`);
    } catch {
      // No está en esta; se prueba la siguiente, y si no hay ninguna se comprueba por dev e inodo.
    }
  }
  return null;
}

/** Los fallos de abrir un documento, con el código y la frase del contrato (§5). */
function alAbrir(error, rel) {
  if (error instanceof Fallo) return error;
  if (error.code === "ELOOP") return malPeticion(`«${rel}» es un enlace simbólico: no es un documento de la carpeta.`);
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return noEsta(`No existe «${rel}».`);
  if (error.code === "EACCES" || error.code === "EPERM") return sinPermiso(`El servidor no puede leer «${rel}».`);
  return error;
}

/**
 * Abre un documento de la carpeta raíz **comprobando y abriendo en el mismo acto**: se abre con `O_NOFOLLOW` (un enlace
 * en el último tramo da `ELOOP` en vez de seguirse) y lo que se comprueba después es el **descriptor**, no la ruta: su
 * `fstat` y el camino real del archivo que tiene abierto, que tiene que caer dentro de la raíz.
 *
 * Antes se comprobaba la ruta (`lstat` y `realpath`) y se abría en otra llamada, y entre las dos cabía un enlace
 * simbólico: el `open` seguía el que hubiera puesto entonces y servía un archivo de fuera. Con el descriptor no hay
 * carrera: lo que se sirve es exactamente lo que se comprobó. La comprobación por la ruta se hace igual, antes, porque
 * es la que da el buen mensaje para un enlace o algo que se sale.
 *
 * Quien llama cierra el descriptor (`closeSync`). Devuelve `{ fd, relativa, absoluta, tamano, mtimeMs }`.
 */
export function abrirDentro(raiz, rel) {
  const limpia = limpiarRuta(rel);
  if (limpia === "") throw malPeticion("La carpeta raíz no es un documento.");
  const absoluta = resolve(raiz, limpia);
  comprobarDentro(raiz, absoluta, limpia);
  let fd = null;
  try {
    fd = openSync(absoluta, constants.O_RDONLY | O_NOFOLLOW);
    const datos = fstatSync(fd, { bigint: true });
    if (!datos.isFile()) throw noEsta(`«${limpia}» no es un archivo.`);
    comprobarDescriptor(raiz, fd, absoluta, limpia);
    return { fd, relativa: limpia, absoluta, tamano: Number(datos.size), mtimeMs: Number(datos.mtimeMs) };
  } catch (error) {
    if (fd !== null) closeSync(fd);
    throw alAbrir(error, limpia);
  }
}

/** Que el archivo del descriptor esté de verdad dentro de la raíz (y sea el que está en la ruta, si no se puede saber). */
function comprobarDescriptor(raiz, fd, absoluta, rel) {
  const realDelDescriptor = caminoDelDescriptor(fd);
  if (realDelDescriptor !== null) {
    if (!estaDentro(realpathSync(raiz), realDelDescriptor)) {
      throw malPeticion(`«${rel}» apunta fuera de la carpeta de archivos (enlace simbólico).`);
    }
    return;
  }
  // Sin una carpeta de descriptores a mano: al menos que sea el mismo archivo que hay ahora en la ruta (dev e inodo).
  let enLaRuta;
  try {
    enLaRuta = lstatSync(absoluta, { bigint: true });
  } catch {
    return; // lo han borrado después de abrirlo: lo que se sirve sigue siendo lo que se comprobó al abrirlo
  }
  const abierto = fstatSync(fd, { bigint: true });
  if (enLaRuta.dev !== abierto.dev || enLaRuta.ino !== abierto.ino) {
    throw malPeticion(`«${rel}» cambió mientras se abría: no se puede servir lo que no se ha comprobado.`);
  }
}

/**
 * La ruta tal como está en el disco. Un tramo que no está con esos bytes se busca en su carpeta por su forma
 * normalizada: lo que pide un navegador o un agente puede venir en NFC y el nombre del disco estar en NFD (macOS,
 * `rsync`, Syncthing), y son el mismo archivo. Devuelve null si algún tramo no está.
 *
 * Es para **leer** lo que ya hay, no para crear: al crear vale la ruta tal como se dijo.
 */
export function rutaEnDisco(raiz, rel) {
  const limpia = limpiarRuta(rel);
  if (limpia === "") return { relativa: "", absoluta: raiz };
  let actual = "";
  for (const tramo of limpia.split("/")) {
    const carpeta = actual ? join(raiz, actual) : raiz;
    let nombre = null;
    try {
      if (existsSync(join(carpeta, tramo))) nombre = tramo;
      else {
        const forma = tramo.normalize("NFC");
        nombre = readdirSync(carpeta).find((n) => n.normalize("NFC") === forma) ?? null;
      }
    } catch {
      return null;
    }
    if (nombre === null) return null;
    actual = actual ? `${actual}/${nombre}` : nombre;
  }
  return { relativa: actual, absoluta: join(raiz, actual) };
}

/**
 * Un nombre de archivo que llega de fuera (el navegador, un agente), a uno que se puede guardar sin sorpresas: sin
 * carpetas, sin NUL ni caracteres de control, sin los que cambian el sentido del texto (U+202E…) o no se ven, sin
 * puntos ni espacios al principio (no queda oculto) ni al final, Unicode NFC y como mucho 200 bytes (se corta el
 * principio, no la extensión). Si no queda nada, «archivo».
 */
export function sanearNombre(crudo) {
  let n = String(crudo ?? "");
  if (typeof n.toWellFormed === "function") n = n.toWellFormed();
  n = n.normalize("NFC");
  n = n.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  n = n.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb]/g, "");
  n = n.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (!n) return "archivo";
  if (Buffer.byteLength(n) > 200) {
    const punto = n.lastIndexOf(".");
    const ext = punto > 0 && Buffer.byteLength(n.slice(punto)) <= 20 ? n.slice(punto) : "";
    let base = ext ? n.slice(0, punto) : n;
    while (Buffer.byteLength(base) + Buffer.byteLength(ext) > 200) base = [...base].slice(0, -1).join("");
    n = `${base.replace(/[.\s]+$/, "") || "archivo"}${ext}`;
  }
  return n;
}

/** El nombre de una ruta (lo de detrás de la última barra). */
export const nombreDe = (rel) => rel.split("/").pop() ?? "";

/** La carpeta que contiene una ruta ("" si está en la raíz). */
export const carpetaDe = (rel) => {
  const partes = rel.split("/");
  partes.pop();
  return partes.join("/");
};

/** Une una carpeta y un nombre en una ruta relativa limpia. */
export const unirRuta = (carpeta, nombre) => (carpeta ? `${carpeta}/${nombre}` : nombre);

/** Que exista y sea carpeta; si no, 404. */
export function exigirCarpeta(absoluta, rel) {
  if (!existsSync(absoluta) || !statSync(absoluta).isDirectory()) {
    throw noEsta(rel ? `No existe la carpeta «${rel}».` : "No existe la carpeta raíz.");
  }
}

