// Lo que se hace con los archivos: crear carpetas, subir, mover, copiar, tirar a la papelera y recuperar.
//
// **Todo va por descriptores.** La carpeta se abre (`abrirCarpetaDentro`) y lo de dentro se nombra por ella
// (`carpeta.en(nombre)`), así que lo que se comprueba y lo que se usa es lo mismo: cambiar un nombre por un enlace
// simbólico entre la comprobación y el uso ya no lleva a ningún sitio. Antes se comprobaba la ruta y se copiaba, se movía
// o se creaba después con `copyFileSync`/`renameSync`/`mkdirSync`, que siguen los enlaces: con la carrera, `copiar` traía
// a la raíz el contenido de un archivo de fuera (y una escritura podía acabar fuera de la raíz).
//
// **El grupo de la carpeta.** En el sistema anterior un `copyFileSync` dejaba el archivo nuevo con el grupo del proceso
// y no el de su carpeta, y desde entonces la carpeta compartida tenía archivos a los que no llegaba todo el mundo. Aquí
// todo lo que se crea (lo que se sube, lo que se copia, las carpetas nuevas) termina con el grupo de la carpeta donde
// está y los permisos del servicio (0660, o 2770 y setgid si es carpeta), y se comprueba en las pruebas. Se pone sobre el
// descriptor de lo creado (`fchmod`/`fchown`), no por su ruta.

import { closeSync, fchmodSync, fchownSync, fstatSync, linkSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname } from "node:path";
import { Fallo, conflicto, malPeticion, noEsta } from "./errores.mjs";
import { nuevoId } from "./ids.mjs";
import {
  abrirCarpetaDeDentro,
  abrirCarpetaDeMetadatos,
  abrirCarpetaDentro,
  abrirDentro,
  carpetaDe,
  limpiarRuta,
  nombreDe,
  sanearNombre,
  unirRuta,
} from "./rutas.mjs";

/** Los permisos con los que se queda todo lo que crea el servidor: el dueño y su grupo, y nada para el resto. */
export const MODO_ARCHIVO = 0o660;
export const MODO_CARPETA = 0o2770; // con setgid, para que lo que se cree dentro sea del mismo grupo

/** El gid de una carpeta abierta (para que lo que se cree dentro herede su grupo), o null si no se puede mirar. */
function gidDe(abierta) {
  try {
    return Number(fstatSync(abierta.fd, { bigint: true }).gid);
  } catch {
    return null;
  }
}

/**
 * Deja lo que hay detrás de `fd` con el grupo de su carpeta y con los permisos del servicio. Se llama siempre al
 * terminar de crear algo: es lo que evita el fallo del sistema anterior. Y se hace sobre el descriptor, así que no hay
 * forma de acabar cambiando los permisos de un archivo de fuera.
 *
 * `ejecutable` conserva los bits de ejecución del original (copiar un script no lo tiene que dejar sin poder correr).
 * Si no se puede cambiar el grupo (sin privilegios), se sigue: la carpeta con setgid ya lo habrá heredado.
 */
function heredarGrupo(fd, { gid = null, esCarpeta = false, ejecutable = false } = {}) {
  fchmodSync(fd, esCarpeta ? MODO_CARPETA : MODO_ARCHIVO | (ejecutable ? 0o110 : 0));
  if (gid === null) return;
  try {
    fchownSync(fd, -1, gid);
  } catch (e) {
    if (e.code !== "EPERM") throw e; // sin permiso para cambiar de grupo no es un fallo: se queda el que tenga
  }
}

/**
 * Un nombre que no pise a nadie dentro de la carpeta abierta: «informe (1).pdf», «informe (2).pdf»… Se compara por la
 * forma NFC, no por los bytes: `café` en NFC y `café` en NFD (lo que deja un Mac) se ven igual, y una carpeta no puede
 * quedarse con dos nombres que nadie distingue.
 */
export function nombreLibre(carpeta, nombre) {
  const ocupados = carpeta.entradas().map((entrada) => entrada.name.normalize("NFC"));
  const ocupado = (candidato) => ocupados.includes(candidato.normalize("NFC"));
  if (!ocupado(nombre)) return nombre;
  const punto = nombre.lastIndexOf(".");
  const ext = punto > 0 ? nombre.slice(punto) : "";
  const base = punto > 0 ? nombre.slice(0, punto) : nombre;
  for (let n = 1; n < 10000; n++) {
    const candidato = `${base} (${n})${ext}`;
    if (!ocupado(candidato)) return candidato;
  }
  throw conflicto(`No hay ningún nombre libre para «${nombre}» en esa carpeta.`);
}

/** Todo lo que se puede hacer con los archivos, sobre el índice y sobre la carpeta raíz. */
export function crearOperaciones({ indice }) {
  const raiz = indice.raiz;

  /** La carpeta de la papelera, abierta (y creada si no está). */
  const abrirPapelera = () => abrirCarpetaDeMetadatos(raiz, "papelera");

  /** La carpeta de las subidas a medias, abierta (y creada si no está). */
  const abrirSubidas = () => abrirCarpetaDeMetadatos(raiz, "subidas");

  /** La carpeta de las copias para leer con un programa de fuera, abierta (y creada si no está). */
  const abrirLectura = () => abrirCarpetaDeMetadatos(raiz, "lectura");

  /** Una carpeta de la raíz que tiene que existir, abierta (404 si no está). Quien llama cierra el descriptor. */
  const carpetaExistente = (rel) => abrirCarpetaDentro(raiz, rel);

  /**
   * Un nombre libre en la carpeta y lo que se cree con él, **sin pisar**: si alguien se adelanta (un `EEXIST`), se
   * prueba el siguiente nombre libre. Crear con un nombre y comprobar antes de crearlo son dos cosas distintas.
   */
  function conNombreLibre(carpeta, nombre, crear) {
    for (let intento = 0; intento < 50; intento++) {
      const candidato = nombreLibre(carpeta, nombre);
      try {
        return { nombre: candidato, hecho: crear(candidato) };
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
    throw conflicto(`No hay ningún nombre libre para «${nombre}» en esa carpeta.`);
  }

  /** Copia los bytes de un descriptor a otro (los dos ya abiertos y comprobados). */
  function copiarBytes(origen, destino) {
    const trozo = Buffer.alloc(1024 * 1024);
    for (;;) {
      const leidos = readSync(origen, trozo, 0, trozo.length, null);
      if (leidos === 0) return;
      writeSync(destino, trozo, 0, leidos, null);
    }
  }

  /** Dónde iría un archivo nuevo con ese nombre en esa carpeta (sin crear nada): la carpeta y el nombre libre. */
  function prepararDestino(carpetaRel, nombreCrudo) {
    const carpeta = carpetaExistente(carpetaRel);
    try {
      const nombre = sanearNombre(nombreCrudo);
      if (!nombre) throw malPeticion("Hace falta un nombre para el archivo.");
      return { carpeta: carpeta.relativa, nombre: nombreLibre(carpeta, nombre) };
    } finally {
      closeSync(carpeta.fd);
    }
  }

  /**
   * Deja en su sitio un archivo que ya está escrito en un temporal del servidor (una subida a medias) y lo da de alta.
   *
   * El temporal se abre por la carpeta que lo tiene y el destino se nombra por la carpeta abierta: ni un enlace en el
   * camino ni uno plantado en el nombre pueden llevar el archivo fuera de la raíz. Se enlaza (`link`) en vez de renombrar
   * porque `link` **no pisa**: si el nombre se ocupó entre elegirlo y usarlo, se prueba el siguiente.
   *
   * **Un temporal que es un enlace no se enlaza**: `link` no lo sigue, así que dejaba en la raíz un nombre que apunta
   * fuera con el nombre del documento (basura del servidor; no se servía, pero no la tenía que crear). Se dice 400 y no
   * se enlaza; y lo que se enlaza se mira después, para no dejarlo ni en la carrera de comprobar y enlazar.
   */
  function guardar(carpetaRel, nombreCrudo, temporal) {
    const carpeta = carpetaExistente(carpetaRel);
    const origen = abrirCarpetaDeDentro(raiz, dirname(temporal));
    try {
      const nombre = sanearNombre(nombreCrudo);
      if (!nombre) throw malPeticion("Hace falta un nombre para el archivo.");
      const enTemporal = basename(temporal);
      const enMedio = origen.info(enTemporal);
      if (enMedio === null) throw noEsta("La subida a medias ya no está donde estaba.");
      const falloEnlace = () => malPeticion("La subida a medias es un enlace simbólico: no es un archivo del servidor.");
      if (enMedio.esEnlace) throw falloEnlace();
      const { nombre: libre } = conNombreLibre(carpeta, nombre, (candidato) => {
        linkSync(origen.en(enTemporal), carpeta.en(candidato));
        if (carpeta.info(candidato)?.esEnlace) {
          unlinkSync(carpeta.en(candidato)); // se coló entre la comprobación y el `link`: se deshace
          throw falloEnlace();
        }
      });
      unlinkSync(origen.en(enTemporal));
      const relativa = unirRuta(carpeta.relativa, libre);
      const info = carpeta.info(libre);
      const abierto = carpeta.abrirArchivo(libre);
      try {
        heredarGrupo(abierto.fd, { gid: gidDe(carpeta) });
      } finally {
        closeSync(abierto.fd);
      }
      const fila = indice.registrar(relativa, info);
      return { id: fila?.id ?? null, ruta: relativa, tamano: info?.tamano ?? null };
    } finally {
      closeSync(origen.fd);
      closeSync(carpeta.fd);
    }
  }

  /** Una carpeta nueva, con el grupo y el setgid de su carpeta. */
  function crearCarpeta(carpetaRel, nombreCrudo) {
    const padre = carpetaExistente(carpetaRel);
    try {
      const nombre = sanearNombre(nombreCrudo);
      if (!nombre) throw malPeticion("Hace falta un nombre para la carpeta.");
      const nueva = padre.crearSubcarpeta(nombre); // 409 si ya hay algo con ese nombre
      try {
        heredarGrupo(nueva.fd, { gid: gidDe(padre), esCarpeta: true });
      } finally {
        closeSync(nueva.fd);
      }
      const relativa = nueva.relativa;
      indice.anotarEvento("carpeta_nueva", null, { ruta: relativa });
      return { ruta: relativa };
    } finally {
      closeSync(padre.fd);
    }
  }

  /**
   * Mueve o renombra. El ID no cambia (el contrato lo exige): después de mover el archivo, se reubican sus filas en el
   * índice en el acto, sin esperar al escaneo, y también las de todo lo que lleve una carpeta dentro.
   */
  function mover(relCrudo, { carpeta: carpetaDestino = null, nombre: nombreNuevo = null }) {
    const relOrigen = limpiarRuta(relCrudo);
    if (relOrigen === "") throw malPeticion("No se puede mover la carpeta raíz.");
    const padreOrigen = abrirCarpetaDentro(raiz, carpetaDe(relOrigen));
    try {
      const nombreOrigen = nombreDe(relOrigen);
      // Lo que hay, sin seguir un enlace: un enlace no es un documento de la carpeta (y renombrarlo lo movería a él).
      const info = padreOrigen.info(nombreOrigen);
      if (info === null) throw noEsta(`No existe «${relOrigen}».`);
      if (info.esEnlace) throw malPeticion(`«${relOrigen}» es un enlace simbólico: no es un documento de la carpeta.`);
      const esCarpeta = info.esCarpeta;

      const destinoCarpetaRel = carpetaDestino === null ? carpetaDe(relOrigen) : limpiarRuta(carpetaDestino);
      const nombre = nombreNuevo === null ? nombreOrigen : sanearNombre(nombreNuevo);
      const relativaNueva = unirRuta(destinoCarpetaRel, nombre);
      if (relativaNueva === relOrigen) return { ruta: relativaNueva, de: relOrigen };

      const padreDestino = abrirCarpetaDentro(raiz, destinoCarpetaRel);
      try {
        // Una carpeta no puede acabar dentro de sí misma.
        if (esCarpeta && relativaNueva.startsWith(`${relOrigen}/`)) {
          throw malPeticion("No se puede mover una carpeta dentro de sí misma.");
        }
        if (padreDestino.info(nombre) !== null) throw conflicto(`Ya hay algo que se llama «${nombre}» en «${destinoCarpetaRel}».`);
        // Los dos nombres van por el descriptor de su carpeta: el `rename` mueve lo que se comprobó, no lo que haya
        // ahora en la ruta.
        renameSync(padreOrigen.en(nombreOrigen), padreDestino.en(nombre));
      } finally {
        closeSync(padreDestino.fd);
      }
      if (esCarpeta) indice.reubicarCarpeta(relOrigen, relativaNueva);
      else {
        const fila = indice.porRuta(relOrigen);
        if (fila) indice.reubicar(fila.id, relativaNueva);
      }
      indice.anotarEvento("archivo_movido", null, { de: relOrigen, a: relativaNueva });
      return { ruta: relativaNueva, de: relOrigen };
    } finally {
      closeSync(padreOrigen.fd);
    }
  }

  /**
   * Copia un árbol entero, carpeta por carpeta y archivo por archivo, **abriendo cada cosa por el descriptor de su
   * carpeta**: un enlace que aparezca a mitad no se sigue (se salta, como el escaneo), y lo que se copia es lo que se
   * abrió. Devuelve las rutas copiadas.
   */
  function copiarArbol(origen, destino) {
    const copiados = [];
    for (const entrada of origen.entradas()) {
      if (entrada.isSymbolicLink()) continue; // un enlace no se copia: no es un documento
      if (entrada.isDirectory()) {
        let subOrigen;
        try {
          subOrigen = origen.subcarpeta(entrada.name);
        } catch {
          continue; // se ha ido, o ya no es una carpeta
        }
        let subDestino;
        try {
          subDestino = destino.crearSubcarpeta(entrada.name);
          heredarGrupo(subDestino.fd, { gid: gidDe(destino), esCarpeta: true });
        } catch (error) {
          closeSync(subOrigen.fd);
          if (error.code === "EEXIST") continue; // no se pisa: se deja lo que había
          throw error;
        }
        try {
          copiados.push(...copiarArbol(subOrigen, subDestino));
        } finally {
          closeSync(subOrigen.fd);
          closeSync(subDestino.fd);
        }
        continue;
      }
      if (!entrada.isFile()) continue;
      let abierto;
      try {
        abierto = origen.abrirArchivo(entrada.name);
      } catch {
        continue; // un enlace, algo que ya no está o algo que no se puede leer: no se copia (y se sigue)
      }
      try {
        const { nombre: libre, hecho: fdNuevo } = conNombreLibre(destino, entrada.name, (candidato) => {
          const fd = destino.crearArchivo(candidato);
          try {
            copiarBytes(abierto.fd, fd);
            heredarGrupo(fd, { gid: gidDe(destino), ejecutable: (abierto.datos.modo & 0o111) !== 0 });
            return fd;
          } catch (error) {
            closeSync(fd);
            throw error;
          }
        });
        closeSync(fdNuevo);
        copiados.push(unirRuta(destino.relativa, libre));
      } finally {
        closeSync(abierto.fd);
      }
    }
    return copiados;
  }

  /** Copia: sale un archivo (o una carpeta) nuevo, con su ID nuevo, y el original se queda donde estaba. */
  function copiar(relCrudo, { carpeta: carpetaDestino = null, nombre: nombreNuevo = null }) {
    const relOrigen = limpiarRuta(relCrudo);
    if (relOrigen === "") throw malPeticion("No se puede copiar la carpeta raíz.");
    const padreOrigen = abrirCarpetaDentro(raiz, carpetaDe(relOrigen));
    try {
      const nombreOrigen = nombreDe(relOrigen);
      const info = padreOrigen.info(nombreOrigen);
      if (info === null) throw noEsta(`No existe «${relOrigen}».`);
      const esCarpeta = info.esCarpeta;

      const destinoCarpetaRel = carpetaDestino === null ? carpetaDe(relOrigen) : limpiarRuta(carpetaDestino);
      const nombre = sanearNombre(nombreNuevo ?? nombreOrigen);
      if (esCarpeta && unirRuta(destinoCarpetaRel, nombre).startsWith(`${relOrigen}/`)) {
        throw malPeticion("No se puede copiar una carpeta dentro de sí misma.");
      }

      const destino = abrirCarpetaDentro(raiz, destinoCarpetaRel);
      try {
        if (esCarpeta) {
          const origenCarpeta = padreOrigen.subcarpeta(nombreOrigen); // 400 si es un enlace
          try {
            const { nombre: libre, hecho: nueva } = conNombreLibre(destino, nombre, (candidato) => {
              const creada = destino.crearSubcarpeta(candidato);
              heredarGrupo(creada.fd, { gid: gidDe(destino), esCarpeta: true });
              return creada;
            });
            try {
              copiarArbol(origenCarpeta, nueva);
            } finally {
              closeSync(nueva.fd);
            }
            const nuevaRel = unirRuta(destino.relativa, libre);
            indice.anotarEvento("carpeta_copiada", null, { de: relOrigen, a: nuevaRel });
            return { ruta: nuevaRel, de: relOrigen, tipo: "carpeta" };
          } finally {
            closeSync(origenCarpeta.fd);
          }
        }

        // Un archivo: se lee del descriptor que se abrió (400 si es un enlace, 404 si no está) y se escribe en uno nuevo
        // de la carpeta abierta. Lo que se copia son los bytes que se abrieron.
        const abierto = abrirDentro(raiz, relOrigen);
        try {
          const { nombre: libre, hecho: fdNuevo } = conNombreLibre(destino, nombre, (candidato) => {
            const fd = destino.crearArchivo(candidato);
            try {
              copiarBytes(abierto.fd, fd);
              heredarGrupo(fd, { gid: gidDe(destino), ejecutable: (abierto.datos.modo & 0o111) !== 0 });
              return fd;
            } catch (error) {
              closeSync(fd);
              throw error;
            }
          });
          closeSync(fdNuevo);
          const relativa = unirRuta(destino.relativa, libre);
          const fila = indice.registrar(relativa, destino.info(libre));
          return { ruta: relativa, de: relOrigen, tipo: "archivo", id: fila?.id ?? null };
        } finally {
          closeSync(abierto.fd);
        }
      } finally {
        closeSync(destino.fd);
      }
    } finally {
      closeSync(padreOrigen.fd);
    }
  }

  /**
   * Las carpetas que faltan para `rel`, creadas **por descriptores** (para recuperar algo cuya carpeta ya no está).
   * Devuelve la carpeta de su padre, abierta: quien llama cierra el descriptor.
   */
  function crearPadres(rel) {
    const partes = rel.split("/");
    partes.pop();
    let abierta = abrirCarpetaDentro(raiz, "");
    try {
      for (const parte of partes) {
        let siguiente;
        try {
          siguiente = abierta.subcarpeta(parte);
        } catch (error) {
          if (error instanceof Fallo && error.estado === 404) {
            try {
              siguiente = abierta.crearSubcarpeta(parte);
              heredarGrupo(siguiente.fd, { gid: gidDe(abierta), esCarpeta: true });
            } catch (creando) {
              if (creando.code !== "EEXIST") throw creando;
              siguiente = abierta.subcarpeta(parte); // otro la creó en el mismo momento
            }
          } else {
            throw error;
          }
        }
        closeSync(abierta.fd);
        abierta = siguiente;
      }
      return abierta;
    } catch (error) {
      closeSync(abierta.fd);
      throw error;
    }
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

    // Por el descriptor de su carpeta: si la carpeta de la fila es hoy un enlace simbólico (alguien la cambió después
    // del escaneo, o la adoptó cuando lo era), esto no mueve a la papelera un archivo de fuera de la raíz. Antes se
    // armaba la ruta con `join` y el `rename` seguía el enlace; era una escritura fuera de la raíz, y destructiva.
    const padre = abrirCarpetaDentro(raiz, carpetaDe(rel));
    try {
      const info = padre.info(nombreDe(rel));
      if (info === null) throw noEsta(`No existe «${rel}».`);
      if (info.esEnlace) throw malPeticion(`«${rel}» es un enlace simbólico: no es un documento de la carpeta.`);
      const esCarpeta = info.esCarpeta;
      if (esCarpeta && fila) throw noEsta(`«${rel}» es una carpeta: díselo por la ruta.`);

      // Un archivo que no estaba en el índice se registra ahora, para que tenga un ID que devolver.
      if (!esCarpeta && !fila) fila = indice.registrar(rel, info);
      const idPapelera = esCarpeta ? nuevoId() : fila.id;
      const copia = esCarpeta ? `c-${idPapelera}` : idPapelera;

      const papelera = abrirPapelera();
      try {
        renameSync(padre.en(nombreDe(rel)), papelera.en(copia));
      } finally {
        closeSync(papelera.fd);
      }

      indice.anotarEnPapelera({ id: idPapelera, ruta: rel, tipo: esCarpeta ? "carpeta" : "archivo", nombre: nombreDe(rel), copia, sujeto });
      if (esCarpeta) indice.borrarCarpetaSuave(rel);
      else indice.borrarSuave(fila.id, rel);

      return { id: idPapelera, ruta: rel, tipo: esCarpeta ? "carpeta" : "archivo" };
    } finally {
      closeSync(padre.fd);
    }
  }

  /**
   * Saca algo de la papelera y lo devuelve a donde estaba. Si su sitio está ocupado, se pone al lado con «(1)»; si su
   * carpeta ya no está, se vuelve a crear. Los IDs no cambian.
   */
  function recuperar({ id }) {
    const enPapelera = indice.papeleraPorId(id);
    if (!enPapelera) throw noEsta(`No hay nada en la papelera con el ID ${id}.`);
    const papelera = abrirPapelera();
    try {
      if (papelera.info(enPapelera.copia) === null) throw noEsta(`La copia de ${id} ya no está en la papelera.`);

      const destino = crearPadres(enPapelera.ruta);
      try {
        // Un archivo se enlaza (y `link` no pisa: si se adelantaron, se prueba el siguiente nombre); una carpeta se
        // renombra, que es lo único que vale para una carpeta.
        const { nombre: libre } = conNombreLibre(destino, enPapelera.nombre, (candidato) => {
          if (enPapelera.tipo === "carpeta") renameSync(papelera.en(enPapelera.copia), destino.en(candidato));
          else {
            linkSync(papelera.en(enPapelera.copia), destino.en(candidato));
            unlinkSync(papelera.en(enPapelera.copia));
          }
        });
        const puesto = enPapelera.tipo === "carpeta" ? destino.subcarpeta(libre) : destino.abrirArchivo(libre);
        try {
          heredarGrupo(puesto.fd, { gid: gidDe(destino), esCarpeta: enPapelera.tipo === "carpeta" });
        } finally {
          closeSync(puesto.fd);
        }

        const relNueva = unirRuta(destino.relativa, libre);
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
      } finally {
        closeSync(destino.fd);
      }
    } finally {
      closeSync(papelera.fd);
    }
  }

  return {
    raiz,
    carpetaExistente,
    prepararDestino,
    guardar,
    crearCarpeta,
    mover,
    copiar,
    aLaPapelera,
    recuperar,
    crearPadres,
    abrirPapelera,
    abrirSubidas,
    abrirLectura,
    listaPapelera: indice.listaPapelera,
  };
}
