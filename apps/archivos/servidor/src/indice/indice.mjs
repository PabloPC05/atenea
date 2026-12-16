// Atenea · Archivos — el servidor de archivos de Atenea.
// Copyright (C) 2026 los autores de Atenea.
// Licencia: AGPL-3.0 (ver LICENSE en la raíz del repositorio).
//
// El índice: un ID fijo por archivo (`f_` y 8 caracteres, §6) en una SQLite, y el escaneo que lo mantiene al día.
//
// Un renombrado no puede cambiar el ID —lo guardan las citas de la memoria— así que al escanear hay que reconocer el
// archivo que ya estaba, de más fiable a menos:
//
//   1. La misma ruta con los mismos datos (inodo, tamaño y fecha): no ha cambiado; solo se apunta que se ha visto.
//   2. La ruta es nueva, pero acaba de desaparecer un archivo con el mismo inodo, tamaño y fecha: es un `mv` (el mismo
//      archivo en otra ruta). El inodo solo no basta: el sistema los reutiliza, y entonces un archivo nuevo se
//      quedaría con el ID de un muerto.
//   3. La ruta es nueva y el contenido es el de un archivo que ya no está: es como renombra un editor que guarda en un
//      temporal y luego lo pone en su sitio. Se compara el sha256, y solo si el tamaño coincide.
//   4. Si nada de eso encaja, ID nuevo.
//
// Consecuencia, y es a propósito: **editar y renombrar a la vez es un archivo nuevo** (ni el inodo con la misma fecha
// ni el contenido son los del anterior). Editar sin renombrar conserva el ID, que es lo que importa.
//
// Un archivo que ya no está no se borra de la tabla: se le pone `borrado` (borrado suave) y se guarda dónde estaba,
// para que una cita vieja se pueda resolver y para poder recuperarlo de la papelera. Pasados los días de la papelera se
// elimina la fila.

import { createHash } from "node:crypto";
import { closeSync, createReadStream, mkdirSync, rmSync } from "node:fs";
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ESQUEMA, ESQUEMA_VERSION } from "./esquema.mjs";
import { malPeticion } from "../errores.mjs";
import { nuevoId } from "../ids.mjs";
import { METADATOS, abrirCarpetaDeMetadatos, abrirCarpetaDentro, abrirDentro, carpetaDe, lstatDentro } from "../rutas.mjs";
import { ahoraIso, isoAMs, msAIso, plano } from "../tiempo.mjs";

/** Lo que no se indexa: herramientas y sincronizadores, no documentos. Se puede ampliar con un JSON en la configuración. */
export const EXCLUSIONES_POR_DEFECTO = {
  prefijos: [METADATOS],
  nombres: ["node_modules", ".git", ".venv", "__pycache__", "target", ".stversions", ".stfolder", ".stignore", ".stfolder"],
  patrones: ["*.pyc", ".DS_Store", "._*", "Thumbs.db", "desktop.ini", "*.partial"],
  /** Los conflictos de los sincronizadores no son documentos: se cuentan y se avisan, sin ID. */
  conflictos: ["*.sync-conflict-*"],
};

const COLUMNAS = "id, ruta, inodo, tamano, mtime_ns, sha256, creado, visto, borrado, borrado_ruta";

/** De la fila cruda de SQLite (con enteros de 64 bits, que como número de JavaScript perderían cifras) a la del índice. */
function aFila(fila) {
  if (!fila) return null;
  const entero = (v) => (v === null || v === undefined ? null : String(v));
  return {
    id: fila.id,
    ruta: fila.ruta,
    inodo: entero(fila.inodo),
    tamano: fila.tamano === null || fila.tamano === undefined ? null : Number(fila.tamano),
    mtimeNs: entero(fila.mtime_ns),
    sha256: fila.sha256 ?? null,
    creado: fila.creado,
    visto: fila.visto,
    borrado: fila.borrado ?? null,
    borradoRuta: fila.borrado_ruta ?? null,
  };
}

const coincidePorInodo = (a, b) => a.inodo !== null && b.inodo !== null && a.inodo === b.inodo && a.tamano === b.tamano && a.mtimeNs === b.mtimeNs;

/**
 * El sha256 de un archivo, leyéndolo por trozos (un vídeo de 10 GB no cabe en memoria). Con un número se lee **por ese
 * descriptor** (ya abierto y comprobado, ver `abrirDentro`), que es como se hashea aquí: la ruta comprobada y abierta
 * después dejaría la ventana de la carrera abierta también para el hash.
 */
export async function hashear(fuente) {
  const h = createHash("sha256");
  const flujo =
    typeof fuente === "number"
      ? createReadStream(null, { fd: fuente, autoClose: false, start: 0 })
      : createReadStream(fuente);
  for await (const trozo of flujo) h.update(trozo);
  return h.digest("hex");
}

/**
 * El índice abierto. Crea la base si no está y la deja en modo WAL (para que el escaneo y las peticiones no se
 * estorben). Todo lo que lee enteros de 64 bits los lee como BigInt, para no perder cifras de `mtime_ns` e `inodo`.
 */
export function abrirIndice({ rutaBd, raiz, papeleraDias = 30, exclusiones = {}, esperaHashS = 60 }) {
  mkdirSync(dirname(rutaBd), { recursive: true });
  mkdirSync(raiz, { recursive: true });

  const bd = new DatabaseSync(rutaBd);
  bd.exec("PRAGMA journal_mode = WAL");
  bd.exec("PRAGMA busy_timeout = 5000");
  bd.exec("PRAGMA foreign_keys = ON");
  bd.exec(ESQUEMA);

  const reglas = {
    prefijos: [...EXCLUSIONES_POR_DEFECTO.prefijos, ...(exclusiones.prefijos ?? [])],
    nombres: [...EXCLUSIONES_POR_DEFECTO.nombres, ...(exclusiones.nombres ?? [])],
    patrones: [...EXCLUSIONES_POR_DEFECTO.patrones, ...(exclusiones.patrones ?? [])],
    conflictos: [...EXCLUSIONES_POR_DEFECTO.conflictos, ...(exclusiones.conflictos ?? [])],
    // Solo se piden de fuera: carpetas enteras que no entran (`Universidad/Apuntes`) y carpetas de las que solo entran sus
    // subcarpetas, no los archivos que haya sueltos en ellas (`Universidad`). Rutas relativas a la raíz, con `/`.
    carpetas: (exclusiones.carpetas ?? []).map((c) => c.replace(/^\/+|\/+$/g, "")),
    archivosSueltos: (exclusiones.archivosSueltos ?? []).map((c) => c.replace(/^\/+|\/+$/g, "")),
  };

  // Un juego de sentencias preparadas y reutilizadas; todas leen los enteros como BigInt.
  const sentencias = new Map();
  const preparar = (sql) => {
    let s = sentencias.get(sql);
    if (!s) {
      s = bd.prepare(sql);
      if (typeof s.setReadBigInts === "function") s.setReadBigInts(true);
      sentencias.set(sql, s);
    }
    return s;
  };
  const hacer = (sql, ...args) => preparar(sql).run(...args);
  const uno = (sql, ...args) => aFila(preparar(sql).get(...args));

  const emisor = new EventEmitter();

  // --- meta ------------------------------------------------------------------------------------------------

  const leerMeta = (clave) => {
    const fila = preparar("SELECT valor FROM meta WHERE clave = ?").get(clave);
    return fila ? fila.valor : null;
  };
  const ponerMeta = (clave, valor) => hacer("INSERT INTO meta (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor", clave, String(valor));

  if (leerMeta("esquema") === null) ponerMeta("esquema", ESQUEMA_VERSION);
  ponerMeta("programa", "atenea-archivos");

  // --- exclusiones -----------------------------------------------------------------------------------------

  const coincidePatron = (nombre, patron) => {
    const escapar = (s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escapar(patron).replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i").test(nombre);
  };

  /** ¿Esta ruta no entra en el índice? Un trozo del camino que empieza por un prefijo excluido, una carpeta con ese
   * nombre, o (si es archivo) un patrón del nombre. */
  const excluida = (rel, esCarpeta) => {
    const trozos = rel.split("/");
    if (reglas.carpetas.some((c) => rel === c || rel.startsWith(`${c}/`))) return true;
    if (!esCarpeta && reglas.archivosSueltos.some((c) => trozos.length === (c === "" ? 1 : c.split("/").length + 1) && rel.startsWith(c === "" ? "" : `${c}/`))) return true;
    if (reglas.prefijos.some((p) => trozos.some((t) => t.startsWith(p)))) return true;
    if (trozos.some((t) => reglas.nombres.includes(t))) return true;
    if (!esCarpeta) {
      const nombre = trozos[trozos.length - 1];
      if (reglas.patrones.some((p) => coincidePatron(nombre, p))) return true;
    }
    return false;
  };

  const esConflicto = (nombre) => reglas.conflictos.some((p) => coincidePatron(nombre, p));

  // --- eventos ---------------------------------------------------------------------------------------------

  /** Apunta un evento (§8) y avisa a quien esté escuchando. `datos` es lo que va dentro del evento. */
  function anotarEvento(tipo, id, datos = {}) {
    const fecha = ahoraIso();
    const r = hacer("INSERT INTO eventos (tipo, id, fecha, datos) VALUES (?, ?, ?, ?)", tipo, id ?? null, fecha, JSON.stringify(datos));
    const evento = { secuencia: Number(r.lastInsertRowid), tipo, id: id ?? null, fecha, datos };
    emisor.emit("evento", evento);
    return evento;
  }

  /** Los eventos desde una secuencia (para `Last-Event-ID`). */
  const eventosDesde = (secuencia, limite = 200) =>
    preparar("SELECT secuencia, tipo, id, fecha, datos FROM eventos WHERE secuencia > ? ORDER BY secuencia LIMIT ?")
      .all(secuencia, limite)
      .map((f) => ({ secuencia: Number(f.secuencia), tipo: f.tipo, id: f.id, fecha: f.fecha, datos: JSON.parse(f.datos) }));

  const ultimaSecuencia = () => {
    const f = preparar("SELECT COALESCE(MAX(secuencia), 0) AS s FROM eventos").get();
    return Number(f.s);
  };

  // --- consultas sencillas ---------------------------------------------------------------------------------

  const porId = (id) => uno(`SELECT ${COLUMNAS} FROM archivos WHERE id = ?`, id);
  const porRuta = (ruta) => uno(`SELECT ${COLUMNAS} FROM archivos WHERE ruta = ? AND borrado IS NULL`, ruta);
  const vivos = () => preparar(`SELECT ${COLUMNAS} FROM archivos WHERE borrado IS NULL`).all().map(aFila);
  const borrados = () => preparar(`SELECT ${COLUMNAS} FROM archivos WHERE borrado IS NOT NULL ORDER BY borrado DESC`).all().map(aFila);
  /** Lo mismo, con otro nombre: dentro de `escanear`, `borrados` es la lista del resumen. */
  const bajas = borrados;

  /** Todas las rutas vivas con su ID, de una vez (para listar una carpeta sin preguntar una por una). */
  function idsEnCarpeta(carpeta) {
    const prefijo = carpeta ? `${carpeta}/` : "";
    const filas = preparar(`SELECT id, ruta FROM archivos WHERE borrado IS NULL AND substr(ruta, 1, ?) = ?`).all(prefijo.length, prefijo);
    return new Map(filas.map((f) => [f.ruta, f.id]));
  }

  /** El ID de un archivo, registrándolo si no estaba (lo que hacía `archivos id` en el sistema anterior). Las carpetas
   * no tienen ID: el contrato se lo da a los documentos, y el escaneo solo mira archivos. */
  function registrar(rel, info = null) {
    const existente = porRuta(rel);
    if (existente) return existente;
    // Lo que hay, preguntándole a la carpeta abierta (`lstatDentro`): no sigue un enlace en el nombre ni puede salirse de
    // la raíz, así que no se le da un ID —ni se le apuntan el inodo y el tamaño— a un archivo de fuera. Antes se
    // comprobaba la ruta y se miraba con `statSync`, que sigue los enlaces: con la carrera, la fila se quedaba con el
    // inodo y el tamaño de un archivo de fuera.
    const datos = info ?? lstatDentro(raiz, rel);
    if (datos === null) return null;
    if (datos.esEnlace) throw malPeticion(`«${rel}» es un enlace simbólico: no es un documento de la carpeta.`);
    if (!datos.esArchivo) return null; // una carpeta no es un documento (§6): no tiene ID
    const ahora = ahoraIso();
    const id = nuevoId();
    hacer(
      "INSERT INTO archivos (id, ruta, inodo, tamano, mtime_ns, sha256, creado, visto, borrado, borrado_ruta) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)",
      id,
      rel,
      datos.inodo,
      datos.tamano,
      datos.mtimeNs,
      ahora,
      ahora,
    );
    anotarEvento("archivo_nuevo", id, { ruta: rel });
    return porId(id);
  }

  /** El borrado suave: el archivo (y la fila) dejan de estar vivos, pero se pueden recuperar. */
  function borrarSuave(id, rutaBorrado = null) {
    const fila = porId(id);
    if (!fila || fila.borrado !== null) return null;
    const ahora = ahoraIso();
    hacer("UPDATE archivos SET borrado = ?, borrado_ruta = ?, visto = ? WHERE id = ?", ahora, rutaBorrado ?? fila.ruta, ahora, id);
    anotarEvento("archivo_borrado", id, { ruta: fila.ruta });
    return porId(id);
  }

  /** Sacar de la papelera: la fila vuelve a estar viva, en la ruta donde esté ahora. */
  function devolverAVivo(id, ruta) {
    hacer("UPDATE archivos SET borrado = NULL, borrado_ruta = NULL, ruta = ?, visto = ? WHERE id = ?", ruta, ahoraIso(), id);
    anotarEvento("archivo_recuperado", id, { ruta });
    return porId(id);
  }

  /** La ruta nueva de un archivo que se acaba de mover o renombrar, sin esperar al escaneo. */
  function reubicar(id, rutaNueva) {
    hacer("UPDATE archivos SET ruta = ?, visto = ? WHERE id = ?", rutaNueva, ahoraIso(), id);
    return porId(id);
  }

  /** Lo mismo, para una carpeta entera: todas las rutas que empiezan por la vieja pasan a la nueva. */
  function reubicarCarpeta(de, a) {
    const prefijoViejo = `${de}/`;
    const prefijoNuevo = `${a}/`;
    const filas = preparar("SELECT id, ruta FROM archivos WHERE borrado IS NULL AND substr(ruta, 1, ?) = ?").all(prefijoViejo.length, prefijoViejo);
    const ahora = ahoraIso();
    for (const fila of filas) {
      hacer("UPDATE archivos SET ruta = ?, visto = ? WHERE id = ?", prefijoNuevo + fila.ruta.slice(prefijoViejo.length), ahora, fila.id);
    }
    return filas.length;
  }

  /** El borrado suave de todo lo que hay dentro de una carpeta (cuando se tira la carpeta entera). */
  function borrarCarpetaSuave(rel) {
    const prefijo = `${rel}/`;
    const filas = preparar("SELECT id, ruta FROM archivos WHERE borrado IS NULL AND substr(ruta, 1, ?) = ?").all(prefijo.length, prefijo);
    const ahora = ahoraIso();
    for (const fila of filas) hacer("UPDATE archivos SET borrado = ?, borrado_ruta = ?, visto = ? WHERE id = ?", ahora, fila.ruta, ahora, fila.id);
    return filas.length;
  }

  /** Los archivos que la papelera tiene de una carpeta, para devolverlos a la vida con su ruta de antes. */
  function vivosBajo(rel) {
    const prefijo = `${rel}/`;
    return preparar(`SELECT ${COLUMNAS} FROM archivos WHERE borrado IS NOT NULL AND substr(borrado_ruta, 1, ?) = ?`).all(prefijo.length, prefijo).map(aFila);
  }

  // --- la papelera -----------------------------------------------------------------------------------------

  /** Apunta en la papelera dónde estaba algo que se acaba de tirar, para poder devolverlo a su sitio. */
  function anotarEnPapelera({ id, ruta, tipo, nombre, copia, sujeto = null }) {
    hacer("INSERT INTO papelera (id, ruta, tipo, nombre, borrado, copia, sujeto) VALUES (?, ?, ?, ?, ?, ?, ?)", id, ruta, tipo, nombre, ahoraIso(), copia, sujeto);
  }

  /** Una fila de la papelera por su ID. */
  const papeleraPorId = (id) => {
    const fila = preparar("SELECT id, ruta, tipo, nombre, borrado, copia, sujeto FROM papelera WHERE id = ?").get(id);
    return fila ? { ...fila } : null;
  };

  const quitarDePapelera = (id) => hacer("DELETE FROM papelera WHERE id = ?", id);

  /** Lo que hay en la papelera, lo más reciente primero. */
  function listaPapelera({ limite = 50, despues = null } = {}) {
    const todos = preparar("SELECT id, ruta, tipo, nombre, borrado, copia, sujeto FROM papelera ORDER BY borrado DESC, id ASC")
      .all()
      .map((f) => ({ ...f }));
    const desde = despues === null ? 0 : todos.findIndex((f) => f.id === despues) + 1;
    const pagina = todos.slice(desde, desde + limite);
    return {
      total: todos.length,
      elementos: pagina.map((f) => ({ ...f, caduca: msAIso(isoAMs(f.borrado) + papeleraDias * 24 * 3600 * 1000) })),
      siguiente: desde + limite < todos.length ? pagina[pagina.length - 1].id : null,
    };
  }

  // --- papelera: purgar lo que lleva más días del contrato ---------------------------------------------------

  /**
   * Vacía la papelera de una vez: borra todo lo que hay en `.atenea/papelera/` y las filas de `papelera` y `archivos`
   * (con sus citas) que estaban borradas. Devuelve cuántos elementos de la papelera se han eliminado.
   */
  function vaciarPapelera() {
    let eliminados = 0;
    // La carpeta, abierta por su descriptor: vaciarla no sigue un `.atenea` que sea un enlace ni borra nada de fuera.
    const papelera = abrirCarpetaDeMetadatos(raiz, "papelera");
    try {
      for (const entrada of papelera.entradas()) {
        rmSync(papelera.en(entrada.name), { force: true, recursive: true });
      }
    } finally {
      closeSync(papelera.fd);
    }

    const enPapelera = preparar("SELECT id FROM papelera").all().map((f) => f.id);
    for (const id of enPapelera) {
      hacer("DELETE FROM papelera WHERE id = ?", id);
      eliminados++;
    }
    const borrados = preparar("SELECT id FROM archivos WHERE borrado IS NOT NULL").all().map((f) => f.id);
    for (const id of borrados) {
      hacer("DELETE FROM citas WHERE archivo_id = ?", id);
      hacer("DELETE FROM archivos WHERE id = ?", id);
    }
    return eliminados;
  }

  /** Borra de verdad lo que lleva `papeleraDias` en la papelera (la fila y la copia del archivo). */
  function purgar(ahora = Date.now()) {
    const limite = ahora - papeleraDias * 24 * 3600 * 1000;
    let purgados = 0;

    // La papelera, abierta por su descriptor: borrar por la ruta (`join(raiz, METADATOS, …)`) con `.atenea` cambiada por
    // un enlace borraba lo que hubiera al otro lado, y en modo recursivo.
    const papelera = abrirCarpetaDeMetadatos(raiz, "papelera");
    try {
      // 1. Lo que está en la papelera: su copia y su fila.
      const enPapelera = preparar("SELECT id, copia, borrado FROM papelera").all().map((f) => ({ id: f.id, copia: f.copia, borrado: f.borrado }));
      for (const p of enPapelera) {
        if (isoAMs(p.borrado) >= limite) continue;
        rmSync(papelera.en(p.copia), { force: true, recursive: true });
        hacer("DELETE FROM papelera WHERE id = ?", p.id);
        purgados++;
      }

      // 2. Las filas del índice que llevan borradas más días: se van, y con ellas su copia (si la hubiera).
      const viejos = preparar(`SELECT ${COLUMNAS} FROM archivos WHERE borrado IS NOT NULL`).all().map(aFila).filter((f) => isoAMs(f.borrado) < limite);
      for (const fila of viejos) {
        rmSync(papelera.en(fila.id), { force: true, recursive: true });
        hacer("DELETE FROM archivos WHERE id = ?", fila.id);
        hacer("DELETE FROM citas WHERE archivo_id = ?", fila.id);
        purgados++;
      }
    } finally {
      closeSync(papelera.fd);
    }
    return purgados;
  }

  // --- el escaneo ------------------------------------------------------------------------------------------

  /**
   * Recorre la raíz y devuelve lo que hay ahora: ruta → { inodo, tamano, mtimeNs }, y los conflictos que se saltan.
   *
   * Se recorre **por descriptores de carpeta**: de cada entrada se mira lo que hay en la carpeta abierta (`lstat`, que no
   * sigue el nombre) y cada subcarpeta se abre desde la de su padre. Antes se hacía `statSync(join(...))`, que sigue los
   * enlaces: con la carrera, el índice apuntaba el inodo y el tamaño de un archivo de fuera.
   */
  function recorrerDisco() {
    const encontrados = new Map();
    let conflictos = 0;
    const visitar = (abierta, relDir) => {
      let entradas;
      try {
        entradas = abierta.entradas();
      } catch {
        return;
      }
      for (const entrada of entradas) {
        const rel = relDir ? `${relDir}/${entrada.name}` : entrada.name;
        if (entrada.isSymbolicLink()) continue; // un enlace no es un documento
        if (entrada.isDirectory()) {
          if (excluida(rel, true)) continue;
          let sub;
          try {
            sub = abierta.subcarpeta(entrada.name);
          } catch {
            continue; // se la han llevado, o ya es un enlace: no es una carpeta de documentos
          }
          try {
            visitar(sub, rel);
          } finally {
            closeSync(sub.fd);
          }
          continue;
        }
        if (!entrada.isFile()) continue;
        if (esConflicto(entrada.name)) {
          conflictos++;
          continue;
        }
        if (excluida(rel, false)) continue;
        const st = abierta.info(entrada.name);
        if (st === null || !st.esArchivo) continue; // se lo han llevado (o es un enlace) mientras mirábamos
        encontrados.set(rel, { inodo: st.inodo, tamano: st.tamano, mtimeNs: st.mtimeNs });
      }
    };
    let abierta = null;
    try {
      abierta = abrirCarpetaDentro(raiz, "");
    } catch {
      return { encontrados, conflictos };
    }
    try {
      visitar(abierta, "");
    } finally {
      closeSync(abierta.fd);
    }
    return { encontrados, conflictos };
  }

  /** Lo más que se hashea en una pasada, y lo que se espera antes de hashear algo que se acaba de escribir. */
  const TOPE_HASH_BYTES = 512 * 1024 * 1024;

  /**
   * El sha256 de una ruta de la raíz, **por el descriptor que se abre y se comprueba** (`abrirDentro`): hashear por la
   * ruta dejaba la misma ventana de la carrera abierta. Null si no se puede abrir (se ha ido, es un enlace).
   */
  async function hashearDentro(rel) {
    let abierto;
    try {
      abierto = abrirDentro(raiz, rel);
    } catch {
      return null;
    }
    try {
      return await hashear(abierto.fd);
    } catch {
      return null;
    } finally {
      closeSync(abierto.fd);
    }
  }

  /**
   * Pone al día el índice con la carpeta. Devuelve el resumen de lo que ha cambiado.
   *
   * `hashear: false` deja el sha256 para después (en una pasada aparte, como el sistema anterior): es lo caro.
   */
  async function escanear({ hashear: calcularHash = true, topeHashBytes = TOPE_HASH_BYTES, ahora = Date.now(), emitir = true } = {}) {
    const { encontrados, conflictos } = recorrerDisco();
    const ahoraTexto = ahoraIso();

    const nuevos = [];
    const cambiados = [];
    const movidos = [];
    const borrados = [];
    const recuperados = [];
    const hasheados = [];

    /**
     * Una baja reciente (dentro de los días de la papelera) cuyo archivo ha vuelto: se queda con su ID y con sus datos
     * de ahora. Se apunta como `archivo_recuperado`, que es lo que es.
     */
    const revivir = (fila, rel, info) => {
      hacer(
        "UPDATE archivos SET ruta = ?, inodo = ?, tamano = ?, mtime_ns = ?, borrado = NULL, borrado_ruta = NULL, visto = ? WHERE id = ?",
        rel,
        info?.inodo ?? fila.inodo,
        info?.tamano ?? fila.tamano,
        info?.mtimeNs ?? fila.mtimeNs,
        ahoraTexto,
        fila.id,
      );
      recuperados.push({ id: fila.id, ruta: rel, deBorrado: fila.borrado });
      if (emitir) anotarEvento("archivo_recuperado", fila.id, { ruta: rel });
    };

    const vivosPorRuta = new Map(vivos().map((f) => [f.ruta, f]));
    const vistos = new Set();
    const pendientes = new Map(); // ruta nueva sin fila todavía

    // 1. Las rutas que ya estaban: o no han cambiado, o su contenido es otro.
    for (const [rel, info] of encontrados) {
      const fila = vivosPorRuta.get(rel);
      if (!fila) {
        pendientes.set(rel, info);
        continue;
      }
      vistos.add(fila.id);
      if (fila.inodo === info.inodo && fila.tamano === info.tamano && fila.mtimeNs === info.mtimeNs) {
        hacer("UPDATE archivos SET visto = ? WHERE id = ?", ahoraTexto, fila.id);
        continue;
      }
      // Editado en su sitio: el ID se queda; el sha256 ya no vale y se vuelve a calcular.
      hacer("UPDATE archivos SET inodo = ?, tamano = ?, mtime_ns = ?, sha256 = NULL, visto = ? WHERE id = ?", info.inodo, info.tamano, info.mtimeNs, ahoraTexto, fila.id);
      cambiados.push({ id: fila.id, ruta: rel });
      if (emitir) anotarEvento("archivo_cambiado", fila.id, { ruta: rel });
    }

    // 2. Lo que estaba y ha desaparecido: puede ser un movimiento, un renombrado… o que se haya borrado.
    const desaparecidos = [...vivosPorRuta.values()].filter((f) => !vistos.has(f.id));

    // 2b. Y lo que se dio de baja hace poco (dentro de los días de la papelera) vuelve a ser candidato: un archivo que
    //     sale y entra de la carpeta —`rsync`, una copia de seguridad que se restaura, un conflicto de Syncthing o un
    //     `mv` que el escaneo pilla en medio— tiene que conservar su ID, como hacía el sistema anterior. Lo que se tiró a
    //     la papelera a propósito no entra: su copia sigue en `.atenea/papelera/` y recuperarlo es cosa de `/recuperar`.
    const limitePapelera = ahora - papeleraDias * 24 * 3600 * 1000;
    const enLaPapelera = new Set(preparar("SELECT id FROM papelera").all().map((f) => f.id));
    const revivibles = bajas().filter((f) => f.borrado !== null && isoAMs(f.borrado) >= limitePapelera && !enLaPapelera.has(f.id));

    // 3. Movimientos: la ruta es nueva y hay un desaparecido —o uno que se dio de baja hace poco— con el mismo inodo,
    //    tamaño y fecha. El que vuelve se queda como estaba de vivo, con su ruta nueva y sus datos de ahora.
    const quedan = new Map(pendientes);
    const sinCasar = []; // los que se pueden casar por el contenido (vivos que se fueron y bajas recientes)
    const porBorrar = []; // de esos, solo los vivos: si no casan, se dan de baja
    for (const fila of [...desaparecidos, ...revivibles]) {
      const esVivo = fila.borrado === null;
      let casada = null;
      for (const [rel, info] of quedan) {
        if (coincidePorInodo(fila, info)) {
          casada = rel;
          break;
        }
      }
      if (casada === null) {
        sinCasar.push(fila);
        if (esVivo) porBorrar.push(fila);
        continue;
      }
      const info = quedan.get(casada);
      quedan.delete(casada);
      if (esVivo) {
        hacer("UPDATE archivos SET ruta = ?, visto = ? WHERE id = ?", casada, ahoraTexto, fila.id);
        movidos.push({ id: fila.id, de: fila.ruta, a: casada });
        if (emitir) anotarEvento("archivo_movido", fila.id, { de: fila.ruta, a: casada });
        continue;
      }
      revivir(fila, casada, info);
    }
    // 4. Renombrados por el contenido: mismo tamaño y mismo sha256 que uno que ya no está (editor que guarda en un
    //    temporal y luego lo pone en su sitio). Solo si el tamaño coincide, que entonces el hash decide.
    const porTamano = new Map();
    for (const fila of sinCasar) {
      if (fila.sha256 === null) continue;
      const lista = porTamano.get(fila.tamano) ?? [];
      lista.push(fila);
      porTamano.set(fila.tamano, lista);
    }
    const sobran = [];
    for (const [rel, info] of quedan) {
      const candidatos = porTamano.get(info.tamano) ?? [];
      let casada = null;
      if (candidatos.length > 0) {
        const sha = await hashearDentro(rel);
        casada = sha === null ? null : (candidatos.find((f) => f.sha256 === sha) ?? null);
        hasheados.push({ id: casada?.id ?? null, ruta: rel });
      }
      if (!casada) {
        sobran.push([rel, info]);
        continue;
      }
      porTamano.set(casada.tamano, (porTamano.get(casada.tamano) ?? []).filter((f) => f.id !== casada.id));
      if (casada.borrado === null) {
        hacer("UPDATE archivos SET ruta = ?, inodo = ?, mtime_ns = ?, visto = ? WHERE id = ?", rel, info.inodo, info.mtimeNs, ahoraTexto, casada.id);
        movidos.push({ id: casada.id, de: casada.ruta, a: rel });
        if (emitir) anotarEvento("archivo_movido", casada.id, { de: casada.ruta, a: rel });
      } else {
        revivir(casada, rel, info);
      }
      // Ya está casado: no puede volver a darse de baja en el paso 6.
      const enSinCasar = sinCasar.indexOf(casada);
      if (enSinCasar >= 0) sinCasar.splice(enSinCasar, 1);
      const enPorBorrar = porBorrar.indexOf(casada);
      if (enPorBorrar >= 0) porBorrar.splice(enPorBorrar, 1);
    }

    // 5. Lo que de verdad es nuevo: un ID nuevo.
    for (const [rel, info] of sobran) {
      const id = nuevoId();
      hacer(
        "INSERT INTO archivos (id, ruta, inodo, tamano, mtime_ns, sha256, creado, visto, borrado, borrado_ruta) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)",
        id,
        rel,
        info.inodo,
        info.tamano,
        info.mtimeNs,
        ahoraTexto,
        ahoraTexto,
      );
      nuevos.push({ id, ruta: rel });
      if (emitir) anotarEvento("archivo_nuevo", id, { ruta: rel });
    }

    // 6. Lo que sigue sin casar es que ya no está: borrado suave (30 días, recuperable).
    for (const fila of porBorrar) {
      hacer("UPDATE archivos SET borrado = ?, borrado_ruta = ?, visto = ? WHERE id = ?", ahoraTexto, fila.ruta, ahoraTexto, fila.id);
      borrados.push({ id: fila.id, ruta: fila.ruta });
      if (emitir) anotarEvento("archivo_borrado", fila.id, { ruta: fila.ruta });
    }

    // 7. El sha256 que falte, con un tope de bytes por pasada, y sin tocar lo que se acaba de escribir (puede estar a
    //    medio escribir: por eso se espera un minuto).
    let bytesHasheados = 0;
    if (calcularHash) {
      const espera = ahora - esperaHashS * 1000;
      const pendientesDeHash = preparar(`SELECT ${COLUMNAS} FROM archivos WHERE sha256 IS NULL AND borrado IS NULL`).all().map(aFila);
      for (const fila of pendientesDeHash) {
        if (bytesHasheados >= topeHashBytes) break;
        if (fila.mtimeNs === null) continue;
        // Solo se hashea lo que lleva un rato quieto: lo que se acaba de escribir puede estar a medio escribir.
        if (esperaHashS > 0 && Number(fila.mtimeNs) / 1_000_000 > espera) continue;
        const sha = await hashearDentro(fila.ruta);
        if (sha === null) continue; // si no se puede leer, se probará en la siguiente pasada
        hacer("UPDATE archivos SET sha256 = ? WHERE id = ?", sha, fila.id);
        bytesHasheados += fila.tamano ?? 0;
        hasheados.push({ id: fila.id, ruta: fila.ruta });
      }
    }

    ponerMeta("ultimo_escaneo", ahoraTexto);
    const purgados = purgar(ahora);

    return {
      nuevos: nuevos.length,
      cambiados: cambiados.length,
      movidos: movidos.length,
      borrados: borrados.length,
      recuperados: recuperados.length,
      hasheados: hasheados.length,
      purgados,
      conflictos,
      total: encontrados.size,
      detalle: { nuevos, cambiados, movidos, borrados, recuperados },
      fecha: ahoraTexto,
    };
  }

  // Un escaneo a la vez: el de atrás (el temporizador) y el de delante (una búsqueda) no se pisan.
  let enCurso = null;
  let ultimo = null;

  /** Escanea; si ya hay uno en marcha, espera a ese (no se lanzan dos a la vez). */
  async function escanearSiHaceFalta({ maxAntiguedadMs = 0, ...opciones } = {}) {
    if (enCurso) return enCurso;
    const ultimoTexto = leerMeta("ultimo_escaneo");
    if (maxAntiguedadMs > 0 && ultimoTexto !== null && Date.now() - isoAMs(ultimoTexto) < maxAntiguedadMs) return ultimo;
    enCurso = (async () => {
      try {
        ultimo = await escanear(opciones);
        return ultimo;
      } finally {
        enCurso = null;
      }
    })();
    return enCurso;
  }

  // --- búsqueda por nombre ---------------------------------------------------------------------------------

  /**
   * Busca por el nombre (sin mayúsculas ni acentos; con varias palabras, todas), dentro de una carpeta si se dice.
   * Se hace aquí y no en SQL porque SQLite no quita los acentos y «matrícula» tiene que salir con «matricula».
   */
  function porNombre(consulta, { en = "", limite = 50, despues = null } = {}) {
    const terminos = plano(consulta).split(/\s+/).filter(Boolean);
    if (terminos.length === 0) return { total: 0, resultados: [], siguiente: null };
    const prefijo = en ? `${en}/` : "";
    const filas = vivos().filter((f) => {
      if (en && !f.ruta.startsWith(prefijo)) return false;
      const buscable = plano(f.ruta);
      return terminos.every((t) => buscable.includes(t));
    });
    // Lo más reciente primero; a igualdad de fecha, por ruta (para que la página sea siempre la misma).
    const nano = (f) => (f.mtimeNs === null ? 0n : BigInt(f.mtimeNs));
    filas.sort((a, b) => {
      const na = nano(a);
      const nb = nano(b);
      if (na !== nb) return na > nb ? -1 : 1;
      return a.ruta.localeCompare(b.ruta);
    });
    const desde = despues === null ? 0 : filas.findIndex((f) => f.id === despues) + 1;
    const pagina = filas.slice(desde, desde + limite);
    return { total: filas.length, resultados: pagina, siguiente: desde + limite < filas.length ? pagina[pagina.length - 1].id : null };
  }

  // --- estado ----------------------------------------------------------------------------------------------

  function estadisticas() {
    const total = Number(preparar("SELECT COUNT(*) AS n FROM archivos WHERE borrado IS NULL").get().n);
    const enPapelera = Number(preparar("SELECT COUNT(*) AS n FROM archivos WHERE borrado IS NOT NULL").get().n);
    const sinHash = Number(preparar("SELECT COUNT(*) AS n FROM archivos WHERE borrado IS NULL AND sha256 IS NULL").get().n);
    return { total, enPapelera, sinHash, ultimoEscaneo: leerMeta("ultimo_escaneo") };
  }

  return {
    bd,
    raiz,
    papeleraDias,
    emisor,
    anotarEvento,
    eventosDesde,
    ultimaSecuencia,
    porId,
    porRuta,
    vivos,
    borrados,
    idsEnCarpeta,
    registrar,
    borrarSuave,
    devolverAVivo,
    reubicar,
    reubicarCarpeta,
    borrarCarpetaSuave,
    vivosBajo,
    anotarEnPapelera,
    papeleraPorId,
    quitarDePapelera,
    listaPapelera,
    vaciarPapelera,
    purgar,
    escanear,
    escanearSiHaceFalta,
    porNombre,
    estadisticas,
    metadatos: join(raiz, METADATOS),
    carpetaPapelera: join(raiz, METADATOS, "papelera"),
    carpetaSubidas: join(raiz, METADATOS, "subidas"),
    /** El nombre del archivo de una ruta (para los títulos). */
    nombreDe: (ruta) => (ruta ? ruta.split("/").pop() : ""),
    carpetaDe,
    cerrar: () => {
      sentencias.clear();
      bd.close();
    },
  };
}
