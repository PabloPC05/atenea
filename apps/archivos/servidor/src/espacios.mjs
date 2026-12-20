// Los espacios de trabajo (raíces adicionales configurables) y los perfiles de sincronización selectiva por
// dispositivo. La bóveda principal se comporta como siempre: este módulo no toca su índice ni sus IDs `f_…`.
//
// Todo lo que toca el disco de un espacio pasa por los ayudantes de `rutas.mjs` (descriptores, sin seguir enlaces y
// sin salirse de la raíz), igual que la bóveda.

import { closeSync, fchmodSync, fchownSync, fstatSync, mkdirSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { basename } from "node:path";
import { Fallo, conflicto, malPeticion, noEsta, sinPermiso } from "./errores.mjs";
import { abrirCarpetaDentro, abrirDentro, carpetaDe, limpiarRuta, nombreDe, rutaEnDisco, sanearNombre, unirRuta } from "./rutas.mjs";
import { ahoraIso, msAIso } from "./tiempo.mjs";

const MODO_ARCHIVO = 0o660;
const MODO_CARPETA = 0o2770;

const gidDe = (abierta) => {
  try {
    return Number(fstatSync(abierta.fd, { bigint: true }).gid);
  } catch {
    return null;
  }
};

function heredarGrupo(fd, { gid = null, esCarpeta = false } = {}) {
  try {
    fchmodSync(fd, esCarpeta ? MODO_CARPETA : MODO_ARCHIVO);
  } catch (e) {
    if (e.code !== "EPERM" && e.code !== "EACCES") throw e;
  }
  if (gid === null) return;
  try {
    fchownSync(fd, -1, gid);
  } catch (e) {
    if (e.code !== "EPERM") throw e;
  }
}

/** Escapa un texto para un glob: `*` y `?` según si cruzan barras o no. */
function globARegex(patron, { cruzaBarras = false } = {}) {
  let out = "";
  for (let i = 0; i < patron.length; i++) {
    const c = patron[i];
    if (c === "*") {
      if (patron[i + 1] === "*") {
        out += ".*";
        i++;
      } else {
        out += cruzaBarras ? ".*" : "[^/]*";
      }
    } else if (c === "?") {
      out += "[^/]";
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return out;
}

const coincideGlobBase = (texto, patron) => {
  try {
    return new RegExp(`^${globARegex(patron, { cruzaBarras: true })}$`).test(texto);
  } catch {
    return false;
  }
};

const coincideGlobRuta = (ruta, patron) => {
  try {
    return new RegExp(`^${globARegex(patron)}$`).test(ruta);
  } catch {
    return false;
  }
};

/** Un patrón de `.stignore` (o de las exclusiones de un espacio) contra una ruta relativa. */
export function coincideIgnorar(ruta, patronCrudo) {
  if (typeof patronCrudo !== "string") return false;
  let patron = patronCrudo.trim().replace(/\\/g, "/");
  if (patron === "" || patron.startsWith("#")) return false;
  if (patron.startsWith("!")) return false; // las negaciones no se usan aquí
  const anclado = patron.startsWith("/");
  patron = patron.replace(/^\/+/, "").replace(/\/+$/, "");
  if (patron === "") return false;
  if (patron.includes("/")) {
    const partes = ruta.split("/");
    // `*` no cruza barras: se prueba la ruta entera y, para que un patrón de carpeta ignore lo que lleva dentro,
    // cada prefijo también (el recorrido ya poda el árbol, pero las lecturas directas también lo respetan).
    if (coincideGlobRuta(ruta, patron)) return true;
    for (let i = 1; i < partes.length; i++) {
      if (coincideGlobRuta(partes.slice(0, i).join("/"), patron)) return true;
    }
    return false;
  }
  const partes = ruta.split("/");
  if (anclado) return coincideGlobBase(partes[0] ?? "", patron);
  return partes.some((p) => coincideGlobBase(p, patron));
}

/** ¿Está esta ruta excluida por las exclusiones del espacio o por las reglas `ignorar` del perfil? */
function excluida(rutaRel, exclusiones, ignorar = []) {
  if (rutaRel === "") return false;
  const trozos = rutaRel.split("/");
  if (exclusiones.carpetas?.some((c) => rutaRel === c || rutaRel.startsWith(`${c}/`))) return true;
  if (exclusiones.nombres?.some((n) => trozos.includes(n))) return true;
  if (exclusiones.prefijos?.some((p) => trozos.some((t) => t.startsWith(p)))) return true;
  if (exclusiones.patrones?.some((p) => coincideIgnorar(rutaRel, p))) return true;
  if (ignorar.some((p) => coincideIgnorar(rutaRel, p))) return true;
  return false;
}

/** ¿Alguna ruta de la cadena (esta o una carpeta de encima) está excluida? */
function excluidaCadena(rutaRel, exclusiones, ignorar = []) {
  if (rutaRel === "") return false;
  const trozos = rutaRel.split("/");
  let actual = "";
  for (let i = 0; i < trozos.length; i++) {
    actual = unirRuta(actual, trozos[i]);
    if (excluida(actual, exclusiones, ignorar)) return true;
  }
  return false;
}

/** Una ruta con algún tramo que empieza por `.` queda fuera del manifiesto y no se toca por la API de espacios. */
function esRutaOculta(rutaRel) {
  return rutaRel.split("/").some((trozo) => trozo.trim().startsWith("."));
}

/** Un nombre crudo (antes de sanearlo) que intenta guardar algo oculto en algún tramo. */
function esNombreOculto(nombreCrudo) {
  return String(nombreCrudo ?? "")
    .split(/[\\/]/)
    .some((trozo) => trozo.trim().startsWith("."));
}

function rechazarRutaOculta(rutaRel) {
  if (esRutaOculta(rutaRel)) {
    throw malPeticion(`«${rutaRel}» es una ruta oculta: no se expone en el manifiesto ni se puede cambiar por la API de espacios.`);
  }
}

/** ¿La carpeta abierta tiene dentro algo que el manifiesto no enseña (oculto, excluido o ignorado por el perfil)? */
function subarbolProtegido(carpetaAbierta, relDir, exclusiones, ignorar) {
  for (const entrada of carpetaAbierta.entradas()) {
    if (entrada.name.startsWith(".")) return true;
    const relHija = unirRuta(relDir, entrada.name);
    if (excluida(relHija, exclusiones, ignorar) || excluidaCadena(relHija, exclusiones, ignorar)) return true;
    if (entrada.isSymbolicLink()) continue;
    if (!entrada.isDirectory()) continue;
    let sub;
    try {
      sub = carpetaAbierta.subcarpeta(entrada.name);
    } catch {
      return true;
    }
    try {
      if (subarbolProtegido(sub, relHija, exclusiones, ignorar)) return true;
    } finally {
      closeSync(sub.fd);
    }
  }
  return false;
}

/** Los patrones de un perfil guardado (`ignorar_json`) como lista de textos. */
function ignorarDeFila(fila) {
  if (!fila) return [];
  try {
    const datos = JSON.parse(fila.ignorar_json ?? "[]");
    return Array.isArray(datos) ? datos.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

const ID_DISPOSITIVO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** El perfil de sincronización: patrones `ignorar`, espacios, solo lectura y fecha. */
export function crearEspacios({ config, indice, operaciones }) {
  const boveda = {
    id: "boveda",
    nombre: "Bóveda",
    raiz: config.raiz,
    indexarIds: true,
    soloLectura: false,
    exclusiones: { carpetas: [], nombres: [], prefijos: [], patrones: [] },
  };
  const configurados = (Array.isArray(config.espacios) ? config.espacios : []).map((e) => {
    const exclusiones = Array.isArray(e.exclusiones)
      ? { carpetas: [], nombres: [], prefijos: [], patrones: [...e.exclusiones] }
      : {
          carpetas: [...(e.exclusiones?.carpetas ?? [])],
          nombres: [...(e.exclusiones?.nombres ?? [])],
          prefijos: [...(e.exclusiones?.prefijos ?? [])],
          patrones: [...(e.exclusiones?.patrones ?? [])],
        };
    return {
      id: e.id,
      nombre: e.nombre ?? e.id,
      raiz: e.raiz,
      indexarIds: e.indexarIds ?? false,
      soloLectura: e.soloLectura ?? false,
      exclusiones,
    };
  });
  const listaEspacios = [boveda, ...configurados];

  const obtener = (id) => {
    const espacio = listaEspacios.find((e) => e.id === id);
    if (!espacio) throw noEsta(`No existe el espacio «${id}».`);
    return espacio;
  };

  const publica = (e) => ({ id: e.id, nombre: e.nombre, indexarIds: e.indexarIds, soloLectura: e.soloLectura });

  const reglasDePerfil = (espacio, dispositivo) => {
    if (dispositivo === null || dispositivo === undefined || dispositivo === "") {
      return { inactivo: false, soloLectura: false, ignorar: [] };
    }
    const perfil = perfilDe(validarDispositivo(dispositivo), espacio.id);
    if (!perfil) return { inactivo: false, soloLectura: false, ignorar: [] };
    return { inactivo: !perfil.activo, soloLectura: perfil.solo_lectura, ignorar: perfil.ignorar };
  };

  const asegurarEscritura = (espacio, dispositivo = null) => {
    if (espacio.soloLectura) throw sinPermiso(`El espacio «${espacio.id}» es de solo lectura.`);
    const reglas = reglasDePerfil(espacio, dispositivo);
    if (reglas.inactivo) {
      throw sinPermiso(`El perfil del dispositivo «${dispositivo}» para el espacio «${espacio.id}» está inactivo.`);
    }
    if (reglas.soloLectura) {
      throw sinPermiso(`El perfil del dispositivo «${dispositivo}» para el espacio «${espacio.id}» es de solo lectura.`);
    }
    return reglas;
  };

  /** La carpeta de un espacio, abierta y comprobada (con sus tramos creados si `crear`). */
  function abrirCarpeta(raiz, rel, { crear = false } = {}) {
    const limpia = limpiarRuta(rel);
    let abierta;
    try {
      abierta = abrirCarpetaDentro(raiz, "");
    } catch (error) {
      if (!crear) throw error;
      try {
        mkdirSync(raiz, { recursive: true });
      } catch {
        throw error;
      }
      abierta = abrirCarpetaDentro(raiz, "");
    }
    try {
      for (const tramo of limpia.split("/").filter(Boolean)) {
        let siguiente;
        try {
          siguiente = abierta.subcarpeta(tramo);
        } catch (error) {
          if (!crear || !(error instanceof Fallo) || error.estado !== 404) throw error;
          try {
            siguiente = abierta.crearSubcarpeta(tramo);
            heredarGrupo(siguiente.fd, { gid: gidDe(abierta), esCarpeta: true });
          } catch (creando) {
            if (creando.code !== "EEXIST") throw creando;
            siguiente = abierta.subcarpeta(tramo);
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

  function listar(id, rutaCruda = "") {
    const espacio = obtener(id);
    const rel = limpiarRuta(rutaCruda ?? "");
    rechazarRutaOculta(rel);
    if (excluidaCadena(rel, espacio.exclusiones)) throw noEsta(`No existe la carpeta «${rel}».`);
    const abierta = abrirCarpetaDentro(espacio.raiz, rel);
    try {
      const entradas = [];
      for (const entrada of abierta.entradas()) {
        if (entrada.name.startsWith(".")) continue;
        if (entrada.isSymbolicLink()) continue;
        if (!entrada.isDirectory() && !entrada.isFile()) continue;
        const relHija = unirRuta(abierta.relativa, entrada.name);
        const esCarpeta = entrada.isDirectory();
        if (excluida(relHija, espacio.exclusiones)) continue;
        const datos = abierta.info(entrada.name);
        if (datos === null || datos.esEnlace) continue;
        entradas.push({
          nombre: entrada.name,
          ruta: relHija,
          tipo: esCarpeta ? "carpeta" : "archivo",
          tamano: esCarpeta ? null : datos.tamano,
          modificado: msAIso(datos.mtimeNs === null ? Date.now() : Number(datos.mtimeNs) / 1_000_000),
        });
      }
      entradas.sort((a, b) => {
        if (a.tipo !== b.tipo) return a.tipo === "carpeta" ? -1 : 1;
        return a.nombre.localeCompare(b.nombre, "es", { numeric: true });
      });
      return { espacio: espacio.id, ruta: abierta.relativa, entradas };
    } finally {
      closeSync(abierta.fd);
    }
  }

  function abrirArchivo(id, rutaCruda) {
    const espacio = obtener(id);
    const rel = limpiarRuta(rutaCruda ?? "");
    if (rel === "") throw malPeticion("La carpeta raíz no es un documento.");
    rechazarRutaOculta(rel);
    if (excluidaCadena(rel, espacio.exclusiones)) throw noEsta(`No existe el archivo «${rel}».`);
    const enDisco = rutaEnDisco(espacio.raiz, rel);
    if (!enDisco) throw noEsta(`No existe el archivo «${rel}».`);
    const abierto = abrirDentro(espacio.raiz, enDisco.relativa);
    return { espacio, abierto, relativa: enDisco.relativa };
  }

  /** Copia el temporal de la subida al destino de forma atómica (temporal en la misma carpeta y `rename`). */
  function subir(id, rutaCruda, temporal, { dispositivo = null } = {}) {
    const espacio = obtener(id);
    const reglas = asegurarEscritura(espacio, dispositivo);
    if (!temporal) throw malPeticion("No ha llegado ningún cuerpo que subir.");
    const rel = limpiarRuta(rutaCruda ?? "");
    if (rel === "") throw malPeticion("Dime la ruta del archivo que subir.");
    rechazarRutaOculta(rel);
    if (excluidaCadena(rel, espacio.exclusiones, reglas.ignorar)) throw malPeticion(`Esa ruta está excluida del espacio «${espacio.id}».`);
    const nombre = nombreDe(rel);
    const carpetaRel = carpetaDe(rel);
    const padre = abrirCarpeta(espacio.raiz, carpetaRel, { crear: true });
    try {
      const existente = padre.info(nombre);
      if (existente !== null && existente.esCarpeta) throw conflicto(`Ya hay una carpeta que se llama «${nombre}».`);
      if (existente !== null && existente.esEnlace) throw malPeticion(`«${rel}» es un enlace simbólico: no es un documento del espacio.`);

      const temporalNombre = basename(temporal);
      const subidas = operaciones.abrirSubidas();
      let origen;
      try {
        origen = subidas.abrirArchivo(temporalNombre);
      } finally {
        closeSync(subidas.fd);
      }
      const tmp = `.atenea-subiendo-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      let fd = null;
      try {
        fd = padre.crearArchivo(tmp, MODO_ARCHIVO);
        const trozo = Buffer.alloc(1024 * 1024);
        let leidos;
        let total = 0;
        for (;;) {
          leidos = readSync(origen.fd, trozo, 0, trozo.length, null);
          if (leidos === 0) break;
          let escrito = 0;
          while (escrito < leidos) escrito += writeSync(fd, trozo, escrito, leidos - escrito, null);
          total += leidos;
        }
        heredarGrupo(fd, { gid: gidDe(padre) });
        closeSync(fd);
        fd = null;
        renameSync(padre.en(tmp), padre.en(nombre));
        return { ruta: unirRuta(padre.relativa, nombre), tamano: total };
      } catch (error) {
        if (fd !== null) closeSync(fd);
        rmSync(padre.en(tmp), { force: true });
        throw error;
      } finally {
        closeSync(origen.fd);
      }
    } finally {
      closeSync(padre.fd);
    }
  }

  function crearCarpeta(id, { ruta: rutaCruda, carpeta: carpetaCruda = null, nombre: nombreCrudo = null }, { dispositivo = null } = {}) {
    const espacio = obtener(id);
    const reglas = asegurarEscritura(espacio, dispositivo);
    let rel;
    if (rutaCruda !== undefined && rutaCruda !== null && String(rutaCruda).trim() !== "") {
      rel = limpiarRuta(rutaCruda);
      rechazarRutaOculta(rel);
    } else {
      const base = limpiarRuta(carpetaCruda ?? "");
      rechazarRutaOculta(base);
      if (esNombreOculto(nombreCrudo)) {
        throw malPeticion(`«${nombreCrudo}» es un nombre oculto: no se renombra ni se puede crear por la API de espacios.`);
      }
      const nombre = sanearNombre(nombreCrudo ?? "");
      if (!nombre) throw malPeticion("Hace falta un nombre para la carpeta.");
      rel = unirRuta(base, nombre);
    }
    if (rel === "") throw malPeticion("La carpeta raíz ya existe.");
    rechazarRutaOculta(rel);
    if (excluidaCadena(rel, espacio.exclusiones, reglas.ignorar)) throw malPeticion(`Esa ruta está excluida del espacio «${espacio.id}».`);
    const padre = abrirCarpeta(espacio.raiz, carpetaDe(rel), { crear: true });
    try {
      const nombre = sanearNombre(nombreDe(rel));
      if (!nombre) throw malPeticion("Hace falta un nombre para la carpeta.");
      const nueva = padre.crearSubcarpeta(nombre);
      try {
        heredarGrupo(nueva.fd, { gid: gidDe(padre), esCarpeta: true });
      } finally {
        closeSync(nueva.fd);
      }
      return { ruta: nueva.relativa, espacio: espacio.id };
    } finally {
      closeSync(padre.fd);
    }
  }

  function mover(id, { de: deCrudo, a: aCrudo }, { dispositivo = null } = {}) {
    const espacio = obtener(id);
    const reglas = asegurarEscritura(espacio, dispositivo);
    const de = limpiarRuta(deCrudo ?? "");
    const a = limpiarRuta(aCrudo ?? "");
    if (de === "" || a === "") throw malPeticion("Dime la ruta de origen y la de destino.");
    rechazarRutaOculta(de);
    rechazarRutaOculta(a);
    if (excluidaCadena(de, espacio.exclusiones, reglas.ignorar)) throw noEsta(`No existe «${de}».`);
    if (excluidaCadena(a, espacio.exclusiones, reglas.ignorar)) throw malPeticion(`Esa ruta está excluida del espacio «${espacio.id}».`);
    if (de !== a && a.startsWith(`${de}/`)) throw malPeticion("No se puede mover una carpeta dentro de sí misma.");
    if (de === a) return { de, ruta: a, espacio: espacio.id };
    const padreOrigen = abrirCarpetaDentro(espacio.raiz, carpetaDe(de));
    try {
      const info = padreOrigen.info(nombreDe(de));
      if (info === null) throw noEsta(`No existe «${de}».`);
      if (info.esEnlace) throw malPeticion(`«${de}» es un enlace simbólico: no es un documento del espacio.`);
      if (info.esCarpeta) {
        const sub = padreOrigen.subcarpeta(nombreDe(de));
        try {
          if (subarbolProtegido(sub, de, espacio.exclusiones, reglas.ignorar)) {
            throw malPeticion(`«${de}» contiene rutas protegidas y no se puede mover.`);
          }
        } finally {
          closeSync(sub.fd);
        }
      }
      const padreDestino = abrirCarpeta(espacio.raiz, carpetaDe(a), { crear: true });
      try {
        const nombreDestino = sanearNombre(nombreDe(a));
        if (!nombreDestino) throw malPeticion("Hace falta un nombre para el destino.");
        if (padreDestino.info(nombreDestino) !== null) throw conflicto(`Ya hay algo que se llama «${nombreDestino}» en esa carpeta.`);
        renameSync(padreOrigen.en(nombreDe(de)), padreDestino.en(nombreDestino));
        return { de, ruta: unirRuta(padreDestino.relativa, nombreDestino), espacio: espacio.id };
      } finally {
        closeSync(padreDestino.fd);
      }
    } finally {
      closeSync(padreOrigen.fd);
    }
  }

  function borrar(id, rutaCruda, { dispositivo = null } = {}) {
    const espacio = obtener(id);
    const reglas = asegurarEscritura(espacio, dispositivo);
    const rel = limpiarRuta(rutaCruda ?? "");
    if (rel === "") throw malPeticion("No se puede borrar la raíz del espacio.");
    rechazarRutaOculta(rel);
    if (excluidaCadena(rel, espacio.exclusiones, reglas.ignorar)) throw noEsta(`No existe «${rel}».`);
    const padre = abrirCarpetaDentro(espacio.raiz, carpetaDe(rel));
    try {
      const nombre = nombreDe(rel);
      const info = padre.info(nombre);
      if (info === null) throw noEsta(`No existe «${rel}».`);
      if (info.esEnlace) throw malPeticion(`«${rel}» es un enlace simbólico: no es un documento del espacio.`);
      if (info.esCarpeta) {
        const sub = padre.subcarpeta(nombre);
        try {
          if (subarbolProtegido(sub, rel, espacio.exclusiones, reglas.ignorar)) {
            throw malPeticion(`«${rel}» contiene rutas protegidas y no se puede borrar.`);
          }
        } finally {
          closeSync(sub.fd);
        }
        rmSync(padre.en(nombre), { recursive: true, force: true });
      } else rmSync(padre.en(nombre), { force: true });
      return { ruta: rel, borrado: true, espacio: espacio.id };
    } finally {
      closeSync(padre.fd);
    }
  }

  // --- perfiles de sincronización selectiva ---------------------------------------------------------------

  const bs = () => indice.bd;
  const preparar = (sql) => bs().prepare(sql);

  function perfilesDe(dispositivoId = null) {
    const filas = dispositivoId === null
      ? preparar("SELECT dispositivo_id, espacio_id, activo, ignorar_json, solo_lectura, actualizado_en FROM perfiles_sync ORDER BY dispositivo_id, espacio_id").all()
      : preparar("SELECT dispositivo_id, espacio_id, activo, ignorar_json, solo_lectura, actualizado_en FROM perfiles_sync WHERE dispositivo_id = ? ORDER BY espacio_id").all(dispositivoId);
    return filas.map((f) => ({
      dispositivo_id: f.dispositivo_id,
      espacio_id: f.espacio_id,
      espacio: f.espacio_id,
      activo: Number(f.activo) !== 0,
      ignorar: ignorarDeFila(f),
      ignorar_json: f.ignorar_json,
      solo_lectura: Number(f.solo_lectura) !== 0,
      actualizado_en: f.actualizado_en,
    }));
  }

  function perfilDe(dispositivoId, espacioId) {
    const fila = preparar("SELECT dispositivo_id, espacio_id, activo, ignorar_json, solo_lectura, actualizado_en FROM perfiles_sync WHERE dispositivo_id = ? AND espacio_id = ?").get(dispositivoId, espacioId);
    return fila
      ? {
          dispositivo_id: fila.dispositivo_id,
          espacio_id: fila.espacio_id,
          espacio: fila.espacio_id,
          activo: Number(fila.activo) !== 0,
          ignorar: ignorarDeFila(fila),
          ignorar_json: fila.ignorar_json,
          solo_lectura: Number(fila.solo_lectura) !== 0,
          actualizado_en: fila.actualizado_en,
        }
      : null;
  }

  const validarDispositivo = (id) => {
    if (typeof id !== "string" || !ID_DISPOSITIVO.test(id)) {
      throw malPeticion("El id del dispositivo tiene que ser [A-Za-z0-9][A-Za-z0-9._-]{0,79}.");
    }
    return id;
  };

  function normalizarEntradaPerfil(crudo, espacioDefault = null) {
    if (crudo === null || typeof crudo !== "object" || Array.isArray(crudo)) {
      throw malPeticion("Cada perfil tiene que ser un objeto JSON.");
    }
    const espacio = crudo.espacio ?? crudo.espacio_id ?? crudo.id ?? espacioDefault;
    if (typeof espacio !== "string" || espacio === "") throw malPeticion("Cada perfil necesita «espacio».");
    obtener(espacio);
    if (crudo.activo !== undefined && typeof crudo.activo !== "boolean") throw malPeticion("«activo» tiene que ser verdadero o falso.");
    const soloLectura = crudo.solo_lectura ?? crudo.soloLectura;
    if (soloLectura !== undefined && typeof soloLectura !== "boolean") throw malPeticion("«solo_lectura» tiene que ser verdadero o falso.");
    const ignorar = crudo.ignorar ?? crudo.ignorar_json ?? [];
    if (!Array.isArray(ignorar) || !ignorar.every((p) => typeof p === "string")) {
      throw malPeticion("«ignorar» tiene que ser una lista de patrones de texto.");
    }
    return {
      espacio,
      activo: crudo.activo ?? true,
      ignorar: ignorar.map((p) => p.trim()).filter((p) => p !== ""),
      solo_lectura: soloLectura ?? false,
    };
  }

  function guardarPerfiles(dispositivoIdCrudo, cuerpo) {
    const dispositivo = validarDispositivo(dispositivoIdCrudo);
    const body = cuerpo && typeof cuerpo === "object" && !Array.isArray(cuerpo) ? cuerpo : {};
    const fuente = body.perfiles ?? body.espacios;
    const porDefecto = {
      activo: body.activo,
      ignorar: body.ignorar ?? body.ignorar_json,
      solo_lectura: body.solo_lectura ?? body.soloLectura,
    };

    // Un solo espacio en la raíz actualiza solo ese (no borra los demás), conservando lo que no se diga.
    if (fuente === undefined && (body.espacio !== undefined || body.espacio_id !== undefined || body.id !== undefined)) {
      const idEspacio = body.espacio ?? body.espacio_id ?? body.id;
      obtener(idEspacio);
      const existente = perfilDe(dispositivo, idEspacio);
      const fondo = existente
        ? { activo: existente.activo, ignorar: existente.ignorar, solo_lectura: existente.solo_lectura }
        : {};
      const entrada = normalizarEntradaPerfil({
        ...fondo,
        ...porDefecto,
        ...body,
        ignorar: body.ignorar ?? body.ignorar_json ?? fondo.ignorar,
        activo: body.activo ?? porDefecto.activo ?? fondo.activo,
        solo_lectura: body.solo_lectura ?? body.soloLectura ?? fondo.solo_lectura,
      });
      const ahora = ahoraIso();
      preparar(
        "INSERT INTO perfiles_sync (dispositivo_id, espacio_id, activo, ignorar_json, solo_lectura, actualizado_en) VALUES (?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(dispositivo_id, espacio_id) DO UPDATE SET activo = excluded.activo, ignorar_json = excluded.ignorar_json, solo_lectura = excluded.solo_lectura, actualizado_en = excluded.actualizado_en",
      ).run(dispositivo, entrada.espacio, entrada.activo ? 1 : 0, JSON.stringify(entrada.ignorar), entrada.solo_lectura ? 1 : 0, ahora);
      return perfilesDe(dispositivo);
    }

    if (fuente === undefined) throw malPeticion("Dime qué espacios sincroniza el dispositivo: «espacios» o «perfiles».");
    const entradas = [];
    if (Array.isArray(fuente)) {
      if (fuente.every((e) => typeof e === "string")) {
        for (const id of fuente) entradas.push(normalizarEntradaPerfil({ ...porDefecto, espacio: id, activo: body.activo ?? true }, id));
      } else {
        for (const e of fuente) entradas.push(normalizarEntradaPerfil({ ...porDefecto, ...e, ...(e?.espacio === undefined && e?.id !== undefined ? {} : {}) }));
      }
    } else if (fuente !== null && typeof fuente === "object") {
      for (const [id, valor] of Object.entries(fuente)) {
        const base = typeof valor === "boolean" ? { activo: valor } : valor ?? {};
        entradas.push(normalizarEntradaPerfil({ ...porDefecto, ...base, espacio: id }, id));
      }
    } else {
      throw malPeticion("«espacios» tiene que ser una lista o un objeto.");
    }

    const ahora = ahoraIso();
    const borrar = preparar("DELETE FROM perfiles_sync WHERE dispositivo_id = ?");
    const insertar = preparar(
      "INSERT INTO perfiles_sync (dispositivo_id, espacio_id, activo, ignorar_json, solo_lectura, actualizado_en) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(dispositivo_id, espacio_id) DO UPDATE SET activo = excluded.activo, ignorar_json = excluded.ignorar_json, solo_lectura = excluded.solo_lectura, actualizado_en = excluded.actualizado_en",
    );
    borrar.run(dispositivo);
    for (const entrada of entradas) {
      insertar.run(dispositivo, entrada.espacio, entrada.activo ? 1 : 0, JSON.stringify(entrada.ignorar), entrada.solo_lectura ? 1 : 0, ahora);
    }
    return perfilesDe(dispositivo);
  }

  // --- el manifiesto ---------------------------------------------------------------------------------------

  function manifiesto(id, { desde = null, dispositivo = null } = {}) {
    const espacio = obtener(id);
    let ignorar = [];
    if (dispositivo !== null && dispositivo !== undefined && dispositivo !== "") {
      const perfil = perfilDe(validarDispositivo(dispositivo), espacio.id);
      if (perfil && !perfil.activo) return { espacio: espacio.id, generadoEn: ahoraIso(), entradas: [] };
      if (perfil) ignorar = perfil.ignorar;
    }
    const entradas = [];
    const visitar = (abierta, relDir) => {
      let lista;
      try {
        lista = abierta.entradas();
      } catch {
        return;
      }
      for (const entrada of lista) {
        if (entrada.name.startsWith(".")) continue;
        if (entrada.isSymbolicLink()) continue;
        if (!entrada.isDirectory() && !entrada.isFile()) continue;
        const rel = unirRuta(relDir, entrada.name);
        const esCarpeta = entrada.isDirectory();
        if (excluida(rel, espacio.exclusiones, ignorar) || excluidaCadena(rel, espacio.exclusiones, ignorar)) continue;
        const datos = abierta.info(entrada.name);
        if (datos === null || datos.esEnlace) continue;
        const modificadoMs = Number(datos.mtimeNs) / 1_000_000;
        if (desde === null || modificadoMs >= desde) {
          entradas.push({
            ruta: rel,
            tipo: esCarpeta ? "carpeta" : "archivo",
            tamano: esCarpeta ? null : datos.tamano,
            modificadoMs,
            ...(esCarpeta ? {} : { huella: `${datos.tamano}-${datos.mtimeNs}` }),
          });
        }
        if (esCarpeta) {
          let sub;
          try {
            sub = abierta.subcarpeta(entrada.name);
          } catch {
            continue;
          }
          try {
            visitar(sub, rel);
          } finally {
            closeSync(sub.fd);
          }
        }
      }
    };
    const raizAbierta = abrirCarpetaDentro(espacio.raiz, "");
    try {
      visitar(raizAbierta, "");
    } finally {
      closeSync(raizAbierta.fd);
    }
    entradas.sort((a, b) => (a.ruta < b.ruta ? -1 : a.ruta > b.ruta ? 1 : 0));
    return { espacio: espacio.id, generadoEn: ahoraIso(), entradas };
  }

  return {
    boveda,
    listaEspacios,
    publica,
    obtener,
    listar,
    abrirArchivo,
    subir,
    crearCarpeta,
    mover,
    borrar,
    perfilesDe,
    perfilDe,
    guardarPerfiles,
    manifiesto,
    coincideIgnorar,
  };
}
