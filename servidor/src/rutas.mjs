// Las rutas de la carpeta raíz: limpias, relativas y sin poder salirse de ella (tampoco por un enlace simbólico).

import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { malPeticion, noEsta } from "./errores.mjs";

/** Cómo se llama la carpeta de los metadatos (la papelera, las subidas a medias). Nunca forma parte de una ruta. */
export const METADATOS = ".atenea";

/**
 * Una ruta relativa a la raíz, tal como la da quien llama: sin barras de más, sin `.` ni `..` y sin la carpeta de los
 * metadatos. La raíz es la cadena vacía.
 */
export function limpiarRuta(crudo) {
  let texto = String(crudo ?? "").normalize("NFC").trim();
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

/** Que `absoluta` caiga dentro de `raiz` también después de resolver los enlaces simbólicos. */
function comprobarDentro(raiz, absoluta, rel) {
  const dentro = (base, ruta) => {
    const r = relative(base, ruta);
    return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r));
  };
  if (!dentro(raiz, absoluta)) throw malPeticion("La ruta se sale de la carpeta de archivos.");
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
  if (!dentro(realpathSync(raiz), real)) {
    throw malPeticion(`«${rel}» apunta fuera de la carpeta de archivos (enlace simbólico).`);
  }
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

