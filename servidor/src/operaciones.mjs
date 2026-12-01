// Lo que se hace con los archivos: crear carpetas, subir, mover, copiar, tirar a la papelera y recuperar.
//
// **El grupo de la carpeta.** En el sistema anterior un `copyFileSync` dejaba el archivo nuevo con el grupo del proceso
// y no el de su carpeta, y desde entonces la carpeta compartida tenía archivos a los que no llegaba todo el mundo. Aquí
// todo lo que se crea (lo que se sube, lo que se copia, las carpetas nuevas) termina con el grupo de la carpeta donde
// está y los permisos del servicio (0660, o 2770 y setgid si es carpeta), y se comprueba en las pruebas.

import { chmodSync, chownSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { conflicto, malPeticion, noEsta } from "./errores.mjs";
import { nuevoId } from "./ids.mjs";
import { absolutaDe, carpetaDe, exigirCarpeta, limpiarRuta, nombreDe, sanearNombre, unirRuta } from "./rutas.mjs";

/** Los permisos con los que se queda todo lo que crea el servidor: el dueño y su grupo, y nada para el resto. */
export const MODO_ARCHIVO = 0o660;
export const MODO_CARPETA = 0o2770; // con setgid, para que lo que se cree dentro sea del mismo grupo

/** El gid de una carpeta (para que lo que se cree dentro herede su grupo), o null si no se puede mirar. */
function gidDe(carpetaAbs) {
  try {
    return Number(statSync(carpetaAbs, { bigint: true }).gid);
  } catch {
    return null;
  }
}

/**
 * Deja `absoluta` con el grupo de su carpeta y con los permisos del servicio. Se llama siempre al terminar de crear
 * algo: es lo que evita el fallo del sistema anterior.
 *
 * `ejecutable` conserva los bits de ejecución del original (copiar un script no lo tiene que dejar sin poder correr).
 * Si no se puede cambiar el grupo (sin privilegios), se sigue: la carpeta con setgid ya lo habrá heredado.
 */
export function heredarGrupo(absoluta, carpetaAbs, { esCarpeta = false, ejecutable = false } = {}) {
  chmodSync(absoluta, esCarpeta ? MODO_CARPETA : MODO_ARCHIVO | (ejecutable ? 0o110 : 0));
  const gid = gidDe(carpetaAbs);
  if (gid === null) return;
  try {
    chownSync(absoluta, -1, gid);
  } catch (e) {
    if (e.code !== "EPERM") throw e; // sin permiso para cambiar de grupo no es un fallo: se queda el que tenga
  }
}

/** Un nombre que no pise a nadie dentro de la carpeta: «informe (1).pdf», «informe (2).pdf»… */
export function nombreLibre(carpetaAbs, nombre) {
  if (!existsSync(join(carpetaAbs, nombre))) return nombre;
  const punto = nombre.lastIndexOf(".");
  const ext = punto > 0 ? nombre.slice(punto) : "";
  const base = punto > 0 ? nombre.slice(0, punto) : nombre;
  for (let n = 1; n < 10000; n++) {
    const candidato = `${base} (${n})${ext}`;
    if (!existsSync(join(carpetaAbs, candidato))) return candidato;
  }
  throw conflicto(`No hay ningún nombre libre para «${nombre}» en esa carpeta.`);
}

/** Todo lo que se puede hacer con los archivos, sobre el índice y sobre la carpeta raíz. */
export function crearOperaciones({ indice }) {
  const raiz = indice.raiz;

  /** La ruta absoluta de una carpeta que tiene que existir. */
  const carpetaExistente = (rel) => {
    const { absoluta, relativa } = absolutaDe(raiz, rel);
    exigirCarpeta(absoluta, relativa);
    return { absoluta, relativa };
  };

  /** Dónde va un archivo nuevo con ese nombre en esa carpeta (sin crearlo). */
  function prepararDestino(carpetaRel, nombreCrudo) {
    const carpeta = carpetaExistente(carpetaRel);
    const nombre = sanearNombre(nombreCrudo);
    if (!nombre) throw malPeticion("Hace falta un nombre para el archivo.");
    const libre = nombreLibre(carpeta.absoluta, nombre);
    return { carpetaAbs: carpeta.absoluta, carpeta: carpeta.relativa, nombre: libre, absoluta: join(carpeta.absoluta, libre), relativa: unirRuta(carpeta.relativa, libre) };
  }

  /** Da por terminado un archivo recién escrito: le pone el grupo de su carpeta y lo registra en el índice. */
  function terminarArchivo(destino) {
    heredarGrupo(destino.absoluta, destino.carpetaAbs);
    const fila = indice.registrar(destino.relativa);
    return { ...destino, id: fila?.id ?? null };
  }

  /** Una carpeta nueva, con el grupo y el setgid de su carpeta. */
  function crearCarpeta(carpetaRel, nombreCrudo) {
    const padre = carpetaExistente(carpetaRel);
    const nombre = sanearNombre(nombreCrudo);
    if (!nombre) throw malPeticion("Hace falta un nombre para la carpeta.");
    const absoluta = join(padre.absoluta, nombre);
    if (existsSync(absoluta)) throw conflicto(`Ya hay algo que se llama «${nombre}» en esa carpeta.`);
    mkdirSync(absoluta);
    heredarGrupo(absoluta, padre.absoluta, { esCarpeta: true });
    const relativa = unirRuta(padre.relativa, nombre);
    indice.anotarEvento("carpeta_nueva", null, { ruta: relativa });
    return { ruta: relativa };
  }

  /**
   * Mueve o renombra. El ID no cambia (el contrato lo exige): después de mover el archivo, se reubican sus filas en el
   * índice en el acto, sin esperar al escaneo, y también las de todo lo que lleve una carpeta dentro.
   */
  function mover(relCrudo, { carpeta: carpetaDestino = null, nombre: nombreNuevo = null }) {
    const origen = absolutaDe(raiz, limpiarRuta(relCrudo));
    if (!existsSync(origen.absoluta)) throw noEsta(`No existe «${origen.relativa}».`);
    if (origen.relativa === "") throw malPeticion("No se puede mover la carpeta raíz.");
    const esCarpeta = statSync(origen.absoluta).isDirectory();

    const destinoCarpetaRel = carpetaDestino === null ? carpetaDe(origen.relativa) : limpiarRuta(carpetaDestino);
    const destinoCarpeta = carpetaExistente(destinoCarpetaRel);
    const nombre = nombreNuevo === null ? nombreDe(origen.relativa) : sanearNombre(nombreNuevo);
    const relativaNueva = unirRuta(destinoCarpeta.relativa, nombre);
    if (relativaNueva === origen.relativa) return { ruta: relativaNueva, de: origen.relativa };

    const absolutaNueva = join(destinoCarpeta.absoluta, nombre);
    if (existsSync(absolutaNueva)) throw conflicto(`Ya hay algo que se llama «${nombre}» en «${destinoCarpeta.relativa}».`);
    // Una carpeta no puede acabar dentro de sí misma.
    if (esCarpeta && (relativaNueva === origen.relativa || relativaNueva.startsWith(`${origen.relativa}/`))) {
      throw malPeticion("No se puede mover una carpeta dentro de sí misma.");
    }

    renameSync(origen.absoluta, absolutaNueva);
    if (esCarpeta) indice.reubicarCarpeta(origen.relativa, relativaNueva);
    else {
      const fila = indice.porRuta(origen.relativa);
      if (fila) indice.reubicar(fila.id, relativaNueva);
    }
    indice.anotarEvento("archivo_movido", null, { de: origen.relativa, a: relativaNueva });
    return { ruta: relativaNueva, de: origen.relativa };
  }

  /** Copia un árbol entero, heredando el grupo en cada carpeta y cada archivo. Devuelve los archivos copiados. */
  function copiarArbol(origenAbs, destinoAbs) {
    const copiados = [];
    mkdirSync(destinoAbs);
    const padre = carpetaDe(destinoAbs);
    heredarGrupo(destinoAbs, padre, { esCarpeta: true });
    for (const entrada of readdirSync(origenAbs, { withFileTypes: true })) {
      const desde = join(origenAbs, entrada.name);
      const hasta = join(destinoAbs, entrada.name);
      if (entrada.isSymbolicLink()) continue; // un enlace no se copia: no es un documento
      if (entrada.isDirectory()) {
        copiados.push(...copiarArbol(desde, hasta));
        continue;
      }
      if (!entrada.isFile()) continue;
      copyFileSync(desde, hasta);
      const modo = statSync(desde).mode;
      heredarGrupo(hasta, destinoAbs, { ejecutable: (modo & 0o111) !== 0 });
      copiados.push({ origen: desde, destino: hasta });
    }
    return copiados;
  }

  /** Copia: sale un archivo (o una carpeta) nuevo, con su ID nuevo, y el original se queda donde estaba. */
  function copiar(relCrudo, { carpeta: carpetaDestino = null, nombre: nombreNuevo = null }) {
    const origen = absolutaDe(raiz, limpiarRuta(relCrudo));
    if (!existsSync(origen.absoluta)) throw noEsta(`No existe «${origen.relativa}».`);
    if (origen.relativa === "") throw malPeticion("No se puede copiar la carpeta raíz.");
    const esCarpeta = statSync(origen.absoluta).isDirectory();

    const destinoCarpetaRel = carpetaDestino === null ? carpetaDe(origen.relativa) : limpiarRuta(carpetaDestino);
    const destinoCarpeta = carpetaExistente(destinoCarpetaRel);
    const nombre = sanearNombre(nombreNuevo ?? nombreDe(origen.relativa));
    const relativaNueva = unirRuta(destinoCarpeta.relativa, nombre);
    if (esCarpeta && (relativaNueva === origen.relativa || relativaNueva.startsWith(`${origen.relativa}/`))) {
      throw malPeticion("No se puede copiar una carpeta dentro de sí misma.");
    }
    if (esCarpeta) {
      const libre = nombreLibre(destinoCarpeta.absoluta, nombre);
      const absolutaNueva = join(destinoCarpeta.absoluta, libre);
      copiarArbol(origen.absoluta, absolutaNueva);
      const nuevaRel = unirRuta(destinoCarpeta.relativa, libre);
      indice.anotarEvento("carpeta_copiada", null, { de: origen.relativa, a: nuevaRel });
      return { ruta: nuevaRel, de: origen.relativa, tipo: "carpeta" };
    }
    const destino = prepararDestino(destinoCarpeta.relativa, nombre);
    copyFileSync(origen.absoluta, destino.absoluta);
    const ejecutable = (statSync(origen.absoluta).mode & 0o111) !== 0;
    heredarGrupo(destino.absoluta, destino.carpetaAbs, { ejecutable });
    const fila = indice.registrar(destino.relativa);
    return { ruta: destino.relativa, de: origen.relativa, tipo: "archivo", id: fila?.id ?? null };
  }

  /** Padres que hay que crear para `rel` (para recuperar algo cuya carpeta ya no está). */
  function crearPadres(rel) {
    const partes = rel.split("/");
    partes.pop();
    let actual = "";
    for (const parte of partes) {
      const siguiente = unirRuta(actual, parte);
      // Por `absolutaDe`, como el resto: es la única escritura que se saltaba la comprobación de enlaces simbólicos.
      const { absoluta } = absolutaDe(raiz, siguiente);
      if (!existsSync(absoluta)) {
        mkdirSync(absoluta);
        heredarGrupo(absoluta, join(raiz, actual), { esCarpeta: true });
      }
      actual = siguiente;
    }
    return actual;
  }

  // --- la papelera -----------------------------------------------------------------------------------------

  /**
   * Tira a la papelera un archivo (por su ID o por su ruta) o una carpeta (por su ruta). Se apunta dónde estaba para
   * poder devolverlo, y el índice lo marca como borrado (30 días).
   */
  function aLaPapelera({ id = null, ruta = null, sujeto = null } = {}) {
    let fila = null;
    if (id !== null) {
      fila = indice.porId(id);
      if (!fila) throw noEsta(`No existe el documento ${id}.`);
      if (fila.borrado !== null) throw conflicto(`El documento ${id} ya está en la papelera.`);
    } else {
      fila = indice.porRuta(limpiarRuta(ruta));
    }
    const rel = fila ? fila.ruta : limpiarRuta(ruta ?? "");
    if (!rel) throw malPeticion("Dime qué se tira a la papelera.");

    // Por `absolutaDe`, como el resto de las escrituras: si la carpeta de la fila es hoy un enlace simbólico (alguien la
    // cambió después del escaneo, o la adoptó cuando lo era), armar la ruta con `join` movía a la papelera un archivo de
    // fuera de la raíz. Es el mismo defecto que tenía `crearPadres`.
    const { absoluta, relativa } = absolutaDe(raiz, rel);
    if (!existsSync(absoluta)) throw noEsta(`No existe «${rel}».`);
    const esCarpeta = statSync(absoluta).isDirectory();
    if (esCarpeta && fila) throw noEsta(`«${rel}» es una carpeta: díselo por la ruta.`);

    // Un archivo que no estaba en el índice se registra ahora, para que tenga un ID que devolver.
    if (!esCarpeta && !fila) fila = indice.registrar(relativa);
    const idPapelera = esCarpeta ? nuevoId() : fila.id;
    const copia = esCarpeta ? `c-${idPapelera}` : idPapelera;

    mkdirSync(indice.carpetaPapelera, { recursive: true });
    renameSync(absoluta, join(indice.carpetaPapelera, copia));

    indice.anotarEnPapelera({ id: idPapelera, ruta: relativa, tipo: esCarpeta ? "carpeta" : "archivo", nombre: nombreDe(relativa), copia, sujeto });
    if (esCarpeta) indice.borrarCarpetaSuave(relativa);
    else indice.borrarSuave(fila.id, relativa);

    return { id: idPapelera, ruta: relativa, tipo: esCarpeta ? "carpeta" : "archivo" };
  }

  /**
   * Saca algo de la papelera y lo devuelve a donde estaba. Si su sitio está ocupado, se pone al lado con «(1)»; si su
   * carpeta ya no está, se vuelve a crear. Los IDs no cambian.
   */
  function recuperar({ id }) {
    const enPapelera = indice.papeleraPorId(id);
    if (!enPapelera) throw noEsta(`No hay nada en la papelera con el ID ${id}.`);
    const copiaAbs = join(indice.carpetaPapelera, enPapelera.copia);
    if (!existsSync(copiaAbs)) throw noEsta(`La copia de ${id} ya no está en la papelera.`);

    const carpetaRel = crearPadres(enPapelera.ruta);
    const carpetaAbs = join(raiz, carpetaRel);
    const libre = nombreLibre(carpetaAbs, enPapelera.nombre);
    const relNueva = unirRuta(carpetaRel, libre);

    renameSync(copiaAbs, join(carpetaAbs, libre));
    heredarGrupo(join(carpetaAbs, libre), carpetaAbs, { esCarpeta: enPapelera.tipo === "carpeta" });
    indice.quitarDePapelera(id);

    if (enPapelera.tipo === "carpeta") {
      // Vuelven a estar vivos todos los archivos que llevaba dentro, con su ruta de ahora.
      for (const muerto of indice.vivosBajo(enPapelera.ruta)) {
        indice.devolverAVivo(muerto.id, relNueva + muerto.borradoRuta.slice(enPapelera.ruta.length));
      }
      indice.anotarEvento("carpeta_recuperada", null, { ruta: relNueva, de: enPapelera.ruta });
      return { id, ruta: relNueva, tipo: "carpeta", de: enPapelera.ruta };
    }

    const fila = indice.porId(id);
    if (fila) indice.devolverAVivo(id, relNueva);
    else indice.registrar(relNueva);
    return { id, ruta: relNueva, tipo: "archivo", de: enPapelera.ruta };
  }

  return {
    raiz,
    carpetaExistente,
    heredarGrupo,
    nombreLibre,
    prepararDestino,
    terminarArchivo,
    crearCarpeta,
    mover,
    copiar,
    aLaPapelera,
    recuperar,
    crearPadres,
    listaPapelera: indice.listaPapelera,
  };
}
