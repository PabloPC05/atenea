// Las rutas de la carpeta raíz: limpias, relativas y sin poder salirse de ella — ni por un enlace simbólico ni con una
// carrera entre comprobar y usar.
//
// **Lo que se comprueba es el descriptor, no la ruta.** Comprobar una ruta (`lstat`, `realpath`) y usarla después en otra
// llamada deja una ventana: entre las dos, alguien cambia ese nombre por un enlace simbólico y la segunda llamada sigue
// el enlace. Así se servía (y se copiaba, y se movía, y se tiraba a la papelera) un archivo de fuera de la raíz.
//
// Aquí se abre con `O_NOFOLLOW` —un enlace en el último tramo no se sigue: falla— y lo que se comprueba es lo abierto:
// su `fstat` y el camino real del archivo del descriptor (`/proc/self/fd`). Una carpeta se abre **tramo a tramo**, cada
// uno desde el descriptor del anterior, y devuelve una carpeta abierta por la que se nombra todo lo que se hace dentro
// (`en(nombre)`, que va por el descriptor): aunque la carpeta se mueva o su ruta pase a ser un enlace, se sigue operando
// sobre la que se comprobó. Todo lo que toca el disco en esta pieza pasa por `abrirDentro`, `abrirCarpetaDentro` o
// `lstatDentro`.
//
// En un sistema sin una carpeta de descriptores (`/proc/self/fd`, `/dev/fd`) se opera por la ruta comprobada, como se
// hacía antes de esto: ahí no se puede nombrar lo que hay dentro de un descriptor. Se prueba al empezar, y la prueba lo
// sabe.

import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Fallo, conflicto, malPeticion, noEsta, sinPermiso } from "./errores.mjs";

/** Cómo se llama la carpeta de los metadatos (la papelera, las subidas a medias). Nunca forma parte de una ruta. */
export const METADATOS = ".atenea";

/**
 * Los permisos de la carpeta de los metadatos y de las suyas (papelera, subidas, lecturas): **0700**, del servicio y
 * de nadie más. Se creaban con el modo por defecto (0777 menos el `umask`: 0755, o 0770 con el `UMask=0007` del módulo),
 * o sea que un miembro del grupo compartido podía escribir en `.atenea/subidas` y plantar ahí un enlace para que el
 * servidor escribiera por él con su propia identidad.
 */
export const MODO_METADATOS = 0o700;

/** `O_NOFOLLOW`: abrir el último tramo solo si no es un enlace simbólico. `O_DIRECTORY`: solo una carpeta. */
export const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = constants.O_DIRECTORY ?? 0;

/**
 * Una ruta relativa a la raíz, tal como la da quien llama: sin barras de más, sin `.` ni `..` y sin la carpeta de los
 * metadatos. La raíz es la cadena vacía. `interno` deja pasar la carpeta de los metadatos: es para el servidor (su
 * papelera, sus subidas a medias), no para una petición.
 *
 * **El Unicode no se normaliza aquí**, y es a propósito: en el disco el nombre de un archivo son sus bytes, y un nombre
 * en NFD (lo que dejan macOS, `rsync` y Syncthing) no está en su forma NFC. Normalizar aquí hacía que el nombre del
 * índice (que se guarda con los bytes del disco) no se encontrara al leerlo, descargarlo o compartirlo. Se normaliza
 * donde toca: al sanear un nombre que llega de fuera (`sanearNombre`), al comparar, y para encontrar en el disco lo
 * que se pide con la otra forma (`rutaEnDisco`).
 */
export function limpiarRuta(crudo, { interno = false } = {}) {
  let texto = String(crudo ?? "").trim();
  texto = texto.replace(/\\/g, "/");
  const trozos = [];
  for (const trozo of texto.split("/")) {
    if (trozo === "" || trozo === ".") continue;
    if (trozo === "..") throw malPeticion("La ruta no puede salirse de la carpeta de archivos.");
    if (!interno && trozo === METADATOS) throw malPeticion(`«${METADATOS}» es una carpeta reservada del servidor.`);
    if (trozo.includes("\0")) throw malPeticion("La ruta no puede llevar un byte nulo.");
    trozos.push(trozo);
  }
  return trozos.join("/");
}

/** Si `ruta` cae dentro de `base` (las dos absolutas y ya resueltas: `base` no puede ser `.`). */
function estaDentro(base, ruta) {
  const r = relative(base, ruta);
  return r === "" || (!r.startsWith(`..${sep}`) && r !== ".." && !isAbsolute(r));
}

/** Que `absoluta` caiga dentro de `raiz` también después de resolver los enlaces simbólicos (el mensaje, antes de abrir). */
function comprobarDentro(raiz, absoluta, rel) {
  if (!estaDentro(raiz, absoluta)) throw malPeticion("La ruta se sale de la carpeta de archivos.");
  // El último tramo tampoco puede ser un enlace simbólico: `statSync` lo seguiría y un enlace a un archivo de fuera se
  // serviría como si fuera un documento de la carpeta. Se mira con `lstatSync`, que no lo sigue. (La propia raíz sí
  // puede ser un enlace, que es como alguna gente monta sus datos.)
  let propio;
  try {
    propio = lstatSync(absoluta);
  } catch {
    return; // todavía no existe: lo creará quien corresponda (una subida, una carpeta nueva)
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

/** De dónde se puede nombrar lo que hay detrás de un descriptor (Linux, y `/dev/fd` en Unix). */
const CARPETAS_DE_DESCRIPTORES = ["/proc/self/fd", "/dev/fd"];

let carpetaDeFds = null;
let probado = false;

/**
 * La carpeta de descriptores de este sistema, probada de verdad (no vale con que exista: en alguno está y no deja
 * nombrar lo que hay dentro). Null si no hay ninguna: entonces se opera por la ruta comprobada, como antes.
 */
function carpetaDeDescriptor() {
  if (probado) return carpetaDeFds;
  probado = true;
  for (const carpeta of CARPETAS_DE_DESCRIPTORES) {
    let fd = null;
    try {
      fd = openSync(tmpdir(), constants.O_RDONLY | O_DIRECTORY);
      readdirSync(`${carpeta}/${fd}`);
      carpetaDeFds = carpeta;
      return carpetaDeFds;
    } catch {
      // No sirve en esta; se prueba la siguiente.
    } finally {
      if (fd !== null) closeSync(fd);
    }
  }
  return null;
}

/** El camino real del archivo que tiene abierto un descriptor, o null si este sistema no lo cuenta. */
function caminoDelDescriptor(fd) {
  const carpeta = carpetaDeDescriptor();
  if (carpeta === null) return null;
  try {
    return realpathSync(`${carpeta}/${fd}`);
  } catch {
    return null;
  }
}

/**
 * Cómo se nombra `nombre` dentro de una carpeta abierta: **por el descriptor**, que es lo que hace que se opere sobre la
 * carpeta que se comprobó y no sobre lo que haya ahora en su ruta. Sin carpeta de descriptores, por su ruta.
 */
function caminoDe(fd, absoluta, nombre = "") {
  const carpeta = carpetaDeDescriptor();
  if (carpeta === null) return nombre ? join(absoluta, nombre) : absoluta;
  return nombre ? `${carpeta}/${fd}/${nombre}` : `${carpeta}/${fd}`;
}

/** Lo que interesa de un `lstat`/`fstat`, sin seguir nada: tipo, inodo, tamaño y fecha con sus nanosegundos. */
function datosDe(propio) {
  return {
    inodo: String(propio.ino),
    tamano: Number(propio.size),
    mtimeNs: String(propio.mtimeNs),
    modo: Number(propio.mode) & 0o7777,
    esArchivo: propio.isFile(),
    esCarpeta: propio.isDirectory(),
    esEnlace: propio.isSymbolicLink(),
  };
}

/** Los fallos de abrir un documento, con el código y la frase del contrato (§5). */
function alAbrir(error, rel) {
  if (error instanceof Fallo) return error;
  if (error.code === "ELOOP") return malPeticion(`«${rel}» es un enlace simbólico: no es un documento de la carpeta.`);
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return noEsta(`No existe «${rel}».`);
  if (error.code === "EACCES" || error.code === "EPERM") return sinPermiso(`El servidor no puede leer «${rel}».`);
  return error;
}

/** Los fallos de abrir una carpeta. */
function alAbrirCarpeta(error, rel) {
  if (error instanceof Fallo) return error;
  const cual = rel ? `la carpeta «${rel}»` : "la carpeta raíz";
  if (error.code === "ELOOP") return malPeticion(`«${rel}» es un enlace simbólico: no es una carpeta de la carpeta de archivos.`);
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return noEsta(`No existe ${cual}.`);
  if (error.code === "EACCES" || error.code === "EPERM") return sinPermiso(`El servidor no puede entrar en ${cual}.`);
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
 * Quien llama cierra el descriptor (`closeSync`). Devuelve `{ fd, relativa, absoluta, tamano, mtimeMs, datos }`.
 */
export function abrirDentro(raiz, rel) {
  const limpia = limpiarRuta(rel);
  if (limpia === "") throw malPeticion("La carpeta raíz no es un documento.");
  const absoluta = resolve(raiz, limpia);
  comprobarDentro(raiz, absoluta, limpia);
  let fd = null;
  try {
    fd = openSync(absoluta, constants.O_RDONLY | O_NOFOLLOW);
    const propio = fstatSync(fd, { bigint: true });
    if (!propio.isFile()) throw noEsta(`«${limpia}» no es un archivo.`);
    comprobarDescriptor(raiz, fd, limpia);
    const datos = datosDe(propio);
    return { fd, relativa: limpia, absoluta, tamano: datos.tamano, mtimeMs: Number(propio.mtimeNs) / 1_000_000, datos };
  } catch (error) {
    if (fd !== null) closeSync(fd);
    throw alAbrir(error, limpia);
  }
}

/** Que el archivo del descriptor esté de verdad dentro de la raíz (y sea el que está en la ruta, si no se puede saber). */
function comprobarDescriptor(raiz, fd, rel) {
  const real = caminoDelDescriptor(fd);
  if (real !== null) {
    if (!estaDentro(realpathSync(raiz), real)) {
      throw malPeticion(`«${rel}» apunta fuera de la carpeta de archivos (enlace simbólico).`);
    }
    return;
  }
  // Sin una carpeta de descriptores a mano: al menos que sea el mismo archivo que hay ahora en la ruta (dev e inodo).
  let enLaRuta;
  try {
    enLaRuta = lstatSync(join(raiz, rel), { bigint: true });
  } catch {
    return; // lo han borrado después de abrirlo: lo que se sirve sigue siendo lo que se comprobó al abrirlo
  }
  const abierto = fstatSync(fd, { bigint: true });
  if (enLaRuta.dev !== abierto.dev || enLaRuta.ino !== abierto.ino) {
    throw malPeticion(`«${rel}» cambió mientras se abría: no se puede servir lo que no se ha comprobado.`);
  }
}

/** El camino real de una ruta existente, o la ruta tal cual si ya no está (para poder comparar sin romper). */
function caminoRealEsta(ruta) {
  try {
    return realpathSync(ruta);
  } catch {
    return ruta;
  }
}

/**
 * Que la carpeta del descriptor esté dentro de la raíz: se le pregunta al descriptor, que es lo que se abrió. Sin
 * carpeta de descriptores se comprueba por el camino real de la ruta, que es lo que hacía `comprobarDentro` antes de esto
 * (con su misma ventana, que en esos sistemas no se puede cerrar: la gracia de nombrar por el descriptor es lo que falta).
 */
function comprobarCarpetaDentro(raizReal, fd, rel, absoluta) {
  const real = caminoDelDescriptor(fd);
  if (real !== null) {
    if (!estaDentro(raizReal, real)) {
      throw malPeticion(`«${rel}» apunta fuera de la carpeta de archivos (enlace simbólico).`);
    }
    return;
  }
  if (!estaDentro(raizReal, caminoRealEsta(absoluta))) {
    throw malPeticion(`«${rel}» apunta fuera de la carpeta de archivos (enlace simbólico).`);
  }
}

/**
 * Una carpeta de la raíz, abierta y comprobada. Lo que se hace dentro se nombra con `en()`, que va por el descriptor:
 * así se opera sobre la carpeta que se comprobó, aunque su ruta cambie (o la cambien) después.
 *
 * Quien la recibe cierra `fd`.
 */
function carpetaAbierta({ fd, relativa, absoluta, raizReal }) {
  const abierta = {
    fd,
    relativa,
    absoluta,
    raizReal,
    /** Cómo se nombra algo de dentro (con `""`, la carpeta). */
    en: (nombre = "") => caminoDe(fd, absoluta, nombre),
    /** Las entradas de la carpeta (sin seguir ningún enlace). */
    entradas: () => readdirSync(abierta.en(), { withFileTypes: true }),
    /** Lo que hay en un nombre de la carpeta, **sin seguir el último tramo**; null si no está. */
    info(nombre) {
      try {
        return datosDe(lstatSync(abierta.en(nombre), { bigint: true }));
      } catch {
        return null;
      }
    },
    /** Una carpeta de dentro, abierta por el descriptor de esta (404 si no está, 400 si es un enlace). */
    subcarpeta: (nombre) => abrirDesde(abierta, nombre),
    /**
     * Una carpeta nueva dentro de esta: `mkdir` y abrirla (409 si ya hay algo con ese nombre). `modo` es para las de
     * los metadatos, que son 0700 (`MODO_METADATOS`); una carpeta de la raíz se queda con el del `mkdir` y luego se le
     * pone el del servicio (`MODO_CARPETA`).
     */
    crearSubcarpeta(nombre, { modo = null } = {}) {
      const fallo = conflicto(`Ya hay algo que se llama «${nombre}» en esa carpeta.`);
      fallo.code = "EEXIST"; // así quien elige un nombre libre sabe que puede probar el siguiente
      try {
        if (modo === null) mkdirSync(abierta.en(nombre));
        else mkdirSync(abierta.en(nombre), modo);
      } catch (error) {
        if (error.code === "EEXIST") throw fallo;
        throw error;
      }
      return abrirDesde(abierta, nombre);
    },
    /** Un archivo nuevo en la carpeta: sin pisar (`O_EXCL`) y sin seguir un enlace (`O_NOFOLLOW`). */
    crearArchivo: (nombre, modo = 0o660) =>
      openSync(abierta.en(nombre), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | O_NOFOLLOW, modo),
    /** Un archivo de la carpeta, abierto sin seguir un enlace en el nombre. */
    abrirArchivo(nombre) {
      let propio = null;
      try {
        propio = openSync(abierta.en(nombre), constants.O_RDONLY | O_NOFOLLOW);
        const datos = datosDe(fstatSync(propio, { bigint: true }));
        if (!datos.esArchivo) throw noEsta(`«${nombre}» no es un archivo.`);
        return { fd: propio, datos };
      } catch (error) {
        if (propio !== null) closeSync(propio);
        throw alAbrir(error, unirRuta(abierta.relativa, nombre));
      }
    },
  };
  return abierta;
}

/** Abre una carpeta de dentro de otra ya abierta, por el descriptor de la de fuera. */
function abrirDesde(padre, nombre) {
  const relativa = unirRuta(padre.relativa, nombre);
  // El mensaje, antes: lo que hay con ese nombre (sin seguirlo). Lo que de verdad protege es la apertura y el descriptor.
  const info = padre.info(nombre);
  if (info === null) throw noEsta(`No existe la carpeta «${relativa}».`);
  if (info.esEnlace) throw malPeticion(`«${relativa}» es un enlace simbólico: no es una carpeta de la carpeta de archivos.`);
  if (!info.esCarpeta) throw noEsta(`No existe la carpeta «${relativa}».`);
  let fd;
  try {
    fd = openSync(padre.en(nombre), constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  } catch (error) {
    throw alAbrirCarpeta(error, relativa);
  }
  try {
    comprobarCarpetaDentro(padre.raizReal, fd, relativa, join(padre.absoluta, nombre));
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return carpetaAbierta({ fd, relativa, absoluta: join(padre.absoluta, nombre), raizReal: padre.raizReal });
}

/**
 * Una carpeta de la raíz, **abierta tramo a tramo** y comprobada por su descriptor. Es la forma de trabajar dentro de la
 * raíz sin que una carrera de enlaces pueda sacar de ella: de cada tramo se abre lo que hay en ese momento y lo que se
 * comprueba es lo abierto.
 *
 * `interno` deja pasar la carpeta de los metadatos (`.atenea`): es para el servidor, no para una petición.
 *
 * Quien la recibe cierra `fd`.
 */
export function abrirCarpetaDentro(raiz, rel, { interno = false } = {}) {
  const limpia = limpiarRuta(rel, { interno });
  // La raíz sí se abre siguiéndola si es un enlace (montar los datos así es legítimo): lo que se comprueba es lo que se
  // abre, y su camino real es la base de todo lo que va dentro.
  let fd;
  try {
    fd = openSync(raiz, constants.O_RDONLY | O_DIRECTORY);
  } catch (error) {
    throw alAbrirCarpeta(error, "");
  }
  const raizReal = caminoDelDescriptor(fd) ?? caminoRealEsta(raiz);
  let abierta = carpetaAbierta({ fd, relativa: "", absoluta: raiz, raizReal });
  try {
    for (const tramo of limpia.split("/").filter(Boolean)) {
      const siguiente = abrirDesde(abierta, tramo);
      closeSync(abierta.fd);
      abierta = siguiente;
    }
    return abierta;
  } catch (error) {
    closeSync(abierta.fd);
    throw error;
  }
}

/**
 * La misma carpeta, dicha por su ruta absoluta: para las carpetas de los metadatos, que el servidor ya conoce
 * (`.atenea/papelera`, `.atenea/subidas`) y que no vienen de una petición.
 */
export function abrirCarpetaDeDentro(raiz, absoluta) {
  const rel = relative(raiz, absoluta);
  if (rel === "") return abrirCarpetaDentro(raiz, "");
  if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    throw malPeticion("Esa carpeta no está en la carpeta de archivos.");
  }
  return abrirCarpetaDentro(raiz, rel, { interno: true });
}

/**
 * El camino real de una carpeta (abriéndola), para lo que tiene que salir de este proceso: los programas de fuera
 * (`pdftotext`, `unzip`) no ven nuestros descriptores —su `/proc/self` es el suyo—, así que a ellos hay que darles una
 * ruta de verdad. Se abre una vez y se pregunta por su descriptor; si este sistema no lo cuenta, la ruta tal cual.
 */
export function caminoRealDe(absoluta) {
  let fd = null;
  try {
    fd = openSync(absoluta, constants.O_RDONLY | O_DIRECTORY);
    return caminoDelDescriptor(fd) ?? absoluta;
  } catch {
    return absoluta;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Deja la carpeta del descriptor en `MODO_METADATOS` (0700) si no lo está: las que se crearon con el modo por defecto
 * en una instalación que ya estaba se aprietan al volver a usarlas. Si no es nuestra (no se puede cambiar el modo), se
 * sigue: lo que el servidor cree a partir de ahí ya nace 0700.
 */
function apretarMetadatos(fd) {
  try {
    if ((Number(fstatSync(fd, { bigint: true }).mode) & 0o777) === MODO_METADATOS) return;
    fchmodSync(fd, MODO_METADATOS);
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EACCES") throw error;
  }
}

/**
 * Una carpeta de los metadatos (`.atenea/<nombre>`), abierta y creada si hace falta. Se crea **por el descriptor de su
 * carpeta**: un `mkdirSync(…, { recursive: true })` por la ruta seguía un `.atenea` que fuera un enlace y creaba la
 * carpeta fuera de la raíz. Si `.atenea` es un enlace, esto falla (400) en vez de escribir por él.
 *
 * Y se crea **0700** (`MODO_METADATOS`): es del servicio, no del grupo compartido. En 0755 (o 0770 con el `umask` del
 * módulo) un miembro del grupo podía escribir dentro y plantar un enlace con el que el servidor escribiera fuera.
 *
 * Quien la recibe cierra `fd`.
 */
export function abrirCarpetaDeMetadatos(raiz, nombre = "") {
  const tramos = [METADATOS, ...String(nombre ?? "").split("/").filter(Boolean)];
  let abierta = null;
  try {
    abierta = abrirCarpetaDentro(raiz, "");
    for (const tramo of tramos) {
      let siguiente;
      try {
        siguiente = abierta.subcarpeta(tramo);
      } catch (error) {
        if (!(error instanceof Fallo) || error.estado !== 404) throw error;
        try {
          siguiente = abierta.crearSubcarpeta(tramo, { modo: MODO_METADATOS });
        } catch (creando) {
          if (creando.code !== "EEXIST") throw creando;
          siguiente = abierta.subcarpeta(tramo); // otro lo creó en el mismo momento
        }
      }
      apretarMetadatos(siguiente.fd);
      closeSync(abierta.fd);
      abierta = siguiente;
    }
    return abierta;
  } catch (error) {
    if (abierta !== null) closeSync(abierta.fd);
    throw error;
  }
}

/**
 * Lo que hay en una ruta de la raíz, **preguntándole a la carpeta abierta**: no sigue un enlace en el último tramo ni
 * puede salirse de ella. Es la forma de mirar el tipo, el tamaño o la fecha sin abrir el archivo y sin acabar dando los
 * de fuera.
 *
 * Devuelve `{ inodo, tamano, mtimeNs, modo, esArchivo, esCarpeta, esEnlace }`, o null si no está.
 */
export function lstatDentro(raiz, rel) {
  const limpia = limpiarRuta(rel);
  if (limpia === "") return null;
  const padre = abrirCarpetaDentro(raiz, carpetaDe(limpia));
  try {
    return padre.info(nombreDe(limpia));
  } finally {
    closeSync(padre.fd);
  }
}

/**
 * La ruta tal como está en el disco. Un tramo que no está con esos bytes se busca en su carpeta por su forma
 * normalizada: lo que pide un navegador o un agente puede venir en NFC y el nombre del disco estar en NFD (macOS,
 * `rsync`, Syncthing), y son el mismo archivo. Devuelve null si algún tramo no está.
 *
 * Se pregunta a las carpetas abiertas (por su descriptor), así que un enlace en un tramo de en medio no se sigue. Y si
 * en una carpeta conviven las dos formas del mismo nombre (en Linux son dos archivos), se queda con la pedida y, si no,
 * con la primera por orden: antes era «la primera que diera `readdirSync`» y el resultado cambiaba de una llamada a otra.
 *
 * Es para **leer** lo que ya hay, no para crear: al crear vale la ruta tal como se dijo.
 */
export function rutaEnDisco(raiz, rel) {
  const limpia = limpiarRuta(rel);
  if (limpia === "") return { relativa: "", absoluta: raiz };
  let abierta = null;
  try {
    abierta = abrirCarpetaDentro(raiz, "");
    const tramos = limpia.split("/");
    let actual = "";
    for (const [i, tramo] of tramos.entries()) {
      const nombres = readdirSync(abierta.en());
      const forma = tramo.normalize("NFC");
      const iguales = nombres.filter((n) => n.normalize("NFC") === forma).sort();
      const nombre = nombres.includes(tramo) ? tramo : (iguales[0] ?? null);
      if (nombre === null) return null;
      actual = unirRuta(actual, nombre);
      if (i === tramos.length - 1) {
        // El último se mira sin abrirlo (puede ser un archivo) y sin seguirlo (un enlace no es un documento).
        return abierta.info(nombre) === null ? null : { relativa: actual, absoluta: join(raiz, actual) };
      }
      const siguiente = abierta.subcarpeta(nombre);
      closeSync(abierta.fd);
      abierta = siguiente;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (abierta !== null) closeSync(abierta.fd);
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
