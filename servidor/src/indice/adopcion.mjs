// Adoptar el índice del sistema anterior: `files` y `doc_refs` de su `index.sqlite` pasan a `archivos` y `citas` de
// este, **sin cambiar ningún ID**. Es lo que permite que las citas que ya existen en la memoria («[doc: f_7k2m9xqa ·
// Carpeta/archivo.pdf]») sigan apuntando a lo mismo después de mudarse al servidor genérico.
//
// El archivo de origen no se toca: se trabaja sobre una copia en un temporal (con su `-wal` y su `-shm`, que en WAL
// llevan lo que todavía no se ha volcado), así que ni siquiera hace falta que se pueda escribir en él.
//
// Qué se comprueba antes de dar nada por adoptado:
//   · que las tablas `files` y `meta` estén (si no, no es un índice de los de antes);
//   · que cada `id` tenga la forma del contrato (`f_` y 8 caracteres de base32 de Crockford): uno que no la tenga se
//     rechaza y sale en el informe, porque adoptarlo sería meter en el índice un ID que la API no puede resolver;
//   · que no haya dos vivos con la misma ruta (el índice viejo lo prohibía con un índice único, pero un archivo de otra
//     procedencia podría no tenerlo);
//   · que un ID que ya estuviera en el destino no apunte a otra ruta.

import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ALFABETO, LARGO } from "../ids.mjs";
import { METADATOS, rutaEnDisco } from "../rutas.mjs";

/**
 * La ruta de una fila del índice viejo, como está en el disco: se quitan `.`, `..`, la carpeta de metadatos y los NUL, y
 * nada más. **No se normaliza el Unicode**: `limpiarRuta` (la de la API) pasa a NFC, y un nombre que en el disco está en
 * NFD —macOS, `rsync`, Syncthing— se adoptaba con otra forma que el archivo no tiene. El escaneo siguiente no lo
 * reconocía, daba de baja la fila adoptada y le ponía un ID nuevo: justo lo que la adopción tiene que impedir.
 */
export function limpiarRutaAdoptada(crudo) {
  const trozos = [];
  for (const trozo of String(crudo ?? "").split("/")) {
    if (trozo === "" || trozo === ".") continue;
    if (trozo === "..") throw new Error("la ruta se sale de la carpeta de archivos");
    if (trozo === METADATOS) throw new Error(`«${METADATOS}» es una carpeta reservada del servidor`);
    if (trozo.includes("\0")) throw new Error("la ruta lleva un byte nulo");
    trozos.push(trozo);
  }
  return trozos.join("/");
}

/** ¿Tiene la forma de un ID del contrato? */
function idValido(id) {
  if (typeof id !== "string" || !id.startsWith("f_")) return false;
  const cuerpo = id.slice(2);
  return cuerpo.length === LARGO && [...cuerpo].every((c) => ALFABETO.includes(c));
}

/** Las tablas que tiene una base de datos. */
function tablas(bd) {
  return new Set(bd.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((f) => f.name));
}

/** Abre una copia del índice viejo en un temporal. Devuelve la conexión y la carpeta que hay que borrar al final. */
function abrirCopia(rutaOrigen) {
  const carpeta = mkdtempSync(join(tmpdir(), "atenea-adopcion-"));
  const destino = join(carpeta, basename(rutaOrigen));
  copyFileSync(rutaOrigen, destino);
  for (const sufijo of ["-wal", "-shm"]) {
    if (existsSync(`${rutaOrigen}${sufijo}`)) copyFileSync(`${rutaOrigen}${sufijo}`, `${destino}${sufijo}`);
  }
  const bd = new DatabaseSync(destino);
  return { bd, carpeta };
}

/** Los enteros de 64 bits del índice viejo, como BigInt (para escribirlos sin perder cifras). */
const aBigInt = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return BigInt(Math.trunc(v));
  const texto = String(v).trim();
  return texto === "" ? null : BigInt(texto);
};

/**
 * Adopta el índice de `desde` en `indice`. Con `simular` cuenta lo que haría sin escribir nada.
 *
 * Devuelve el informe: cuántos archivos y citas se han adoptado, cuáles ya estaban y qué no se ha podido adoptar (y
 * por qué). Nunca escribe en `desde`.
 */
export function adoptar(indice, { desde, simular = false, ahora = new Date().toISOString().replace(/\.\d{3}Z$/, "Z") } = {}) {
  if (!desde) throw new Error("hay que decir de qué índice se adopta");
  if (!existsSync(desde)) throw new Error(`no existe el índice ${desde}`);

  const informe = {
    origen: desde,
    simulado: simular,
    archivos: 0,
    yaEstaban: 0,
    citas: 0,
    citasYaEstaban: 0,
    idsCambiados: 0,
    rutasNormalizadas: 0,
    /** Las filas que se adoptan con el nombre del disco, que está en la otra forma que el del índice (NFC/NFD). */
    nombresDelDisco: [],
    conflictos: [],
    archivosViejos: 0,
    fecha: ahora,
  };

  const { bd: viejo, carpeta } = abrirCopia(desde);
  try {
    const hay = tablas(viejo);
    if (!hay.has("files")) throw new Error(`${desde} no parece un índice de los de antes: no tiene la tabla «files»`);
    if (hay.has("meta")) {
      const fila = viejo.prepare("SELECT value FROM meta WHERE key = 'esquema'").get();
      if (fila) informe.esquemaOrigen = fila.value;
    }

    const leerArchivos = viejo.prepare("SELECT id, path, inode, size, mtime_ns, sha256, created_at, seen_at, deleted_at FROM files");
    if (typeof leerArchivos.setReadBigInts === "function") leerArchivos.setReadBigInts(true);
    const filas = leerArchivos.all();

    // Una comprobación antes de escribir nada: dos vivos con la misma ruta romperían el índice único del destino.
    const rutasVivas = new Map();
    for (const fila of filas) {
      if (fila.deleted_at !== null) continue;
      const ruta = String(fila.path);
      if (rutasVivas.has(ruta)) informe.conflictos.push({ id: fila.id, ruta, motivo: "dos vivos con la misma ruta" });
      rutasVivas.set(ruta, fila.id);
    }

    const insertar = indice.bd.prepare(
      "INSERT INTO archivos (id, ruta, inodo, tamano, mtime_ns, sha256, creado, visto, borrado, borrado_ruta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const buscar = indice.bd.prepare("SELECT id, ruta, borrado FROM archivos WHERE id = ?");
    const enDestino = new Map(indice.bd.prepare("SELECT id, ruta FROM archivos").all().map((f) => [f.id, f.ruta]));

    // Los IDs que no se han adoptado (y por qué), para no volver a contarlos en la comprobación del final.
    const conflictivos = new Set();
    const conflictoDe = (id, ruta, motivo) => {
      conflictivos.add(id);
      informe.conflictos.push({ id, ruta, motivo });
    };

    // Los nombres que el disco tiene en la otra forma que el índice (NFC el índice, NFD el disco: lo que deja macOS al
    // sincronizar). Se adopta el del disco: con la forma del índice, el escaneo siguiente no reconocía la fila —ni por
    // ruta, ni por inodo, ni por contenido, porque la adopción no trae sha256— y el ID se perdía en silencio, que es el
    // mismo síntoma que B.2 al revés. Se dice en el informe, que para eso está.
    const delDisco = new Map(); // id → { id, indice, disco }
    const rutaDelDisco = (id, ruta, esViejo) => {
      if (esViejo) return ruta; // lo que ya no está en el disco no tiene forma que mirar
      const enDisco = rutaEnDisco(indice.raiz, ruta);
      if (!enDisco || enDisco.relativa === ruta) return ruta;
      if (!delDisco.has(id)) delDisco.set(id, { id, indice: ruta, disco: enDisco.relativa });
      return enDisco.relativa;
    };

    if (!simular) indice.bd.exec("BEGIN");
    try {
      for (const fila of filas) {
        const id = String(fila.id);
        if (!idValido(id)) {
          conflictoDe(id, String(fila.path), "el ID no tiene la forma del contrato (f_ y 8 caracteres)");
          continue;
        }
        const esViejo = fila.deleted_at !== null && fila.deleted_at !== undefined;
        let ruta;
        try {
          ruta = limpiarRutaAdoptada(fila.path);
        } catch {
          conflictoDe(id, String(fila.path), "la ruta no vale en el índice nuevo");
          continue;
        }
        if (ruta === "") {
          conflictoDe(id, String(fila.path), "la ruta se queda vacía al limpiarla");
          continue;
        }
        if (ruta !== String(fila.path)) informe.rutasNormalizadas++;
        ruta = rutaDelDisco(id, ruta, esViejo);
        if (esViejo) informe.archivosViejos++;

        if (enDestino.has(id)) {
          if (enDestino.get(id) === ruta) {
            informe.yaEstaban++;
            continue;
          }
          conflictoDe(id, ruta, `ese ID ya está en el índice nuevo con la ruta «${enDestino.get(id)}»`);
          continue;
        }
        if (simular) {
          informe.archivos++;
          continue;
        }
        try {
          insertar.run(
            id,
            ruta,
            aBigInt(fila.inode),
            aBigInt(fila.size),
            aBigInt(fila.mtime_ns),
            fila.sha256 === null || fila.sha256 === undefined ? null : String(fila.sha256),
            String(fila.created_at),
            String(fila.seen_at),
            fila.deleted_at === null || fila.deleted_at === undefined ? null : String(fila.deleted_at),
            // El sistema anterior no guardaba dónde estaba un borrado: la ruta de la fila es lo más cerca que hay.
            fila.deleted_at === null || fila.deleted_at === undefined ? null : ruta,
          );
          informe.archivos++;
        } catch (e) {
          informe.conflictos.push({ id, ruta, motivo: `no se pudo escribir: ${e.message}` });
        }
      }

      // Las citas (doc_refs), para que no se pierda qué nota citaba qué documento. Adoptar dos veces no las duplica:
      // si ya hay una cita igual (mismo documento, misma nota y misma línea), no se vuelve a escribir.
      if (hay.has("doc_refs")) {
        const leerCitas = viejo.prepare("SELECT file_id, note_path, section, line, cite_text, cited_path, agent, reason, commit_sha, updated_at FROM doc_refs");
        if (typeof leerCitas.setReadBigInts === "function") leerCitas.setReadBigInts(true);
        const insertarCita = indice.bd.prepare(
          "INSERT INTO citas (archivo_id, nota_ruta, seccion, linea, cita, ruta_citada, agente, motivo, commit_sha, actualizado) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        // `archivo_id = NULL` no casa nunca en SQL: la cita que no tiene documento se busca con `IS NULL`, o se
        // duplicaría en cada adopción.
        const yaEsta = indice.bd.prepare("SELECT 1 AS hay FROM citas WHERE archivo_id = ? AND nota_ruta = ? AND linea = ? LIMIT 1");
        const yaEstaSinDocumento = indice.bd.prepare("SELECT 1 AS hay FROM citas WHERE archivo_id IS NULL AND nota_ruta = ? AND linea = ? LIMIT 1");
        for (const c of leerCitas.all()) {
          const archivoId = c.file_id === null || c.file_id === undefined ? null : String(c.file_id);
          const existe = archivoId === null
            ? yaEstaSinDocumento.get(String(c.note_path), Number(c.line ?? 0))
            : yaEsta.get(archivoId, String(c.note_path), Number(c.line ?? 0));
          if (existe) {
            informe.citasYaEstaban++;
            continue;
          }
          informe.citas++;
          if (simular) continue;
          insertarCita.run(
            archivoId,
            String(c.note_path),
            c.section === null ? null : String(c.section),
            Number(c.line ?? 0),
            String(c.cite_text),
            c.cited_path === null ? null : String(c.cited_path),
            c.agent === null ? null : String(c.agent),
            c.reason === null ? null : String(c.reason),
            c.commit_sha === null ? null : String(c.commit_sha),
            c.updated_at === null ? null : String(c.updated_at),
          );
        }
      }

      if (!simular) indice.bd.exec("COMMIT");
    } catch (e) {
      if (!simular) indice.bd.exec("ROLLBACK");
      throw e;
    }

    // La comprobación que de verdad importa: ningún ID ha cambiado. Se mira el del origen contra el del destino y se
    // compara la ruta y el estado (vivo o en la papelera); que la fila exista no basta. Si un ID no está, se avisa y se
    // cuenta como perdido, no como cambiado.
    informe.idsCambiados = 0;
    if (!simular) {
      for (const fila of filas) {
        const id = String(fila.id);
        if (!idValido(id) || conflictivos.has(id)) continue;
        let ruta;
        try {
          ruta = limpiarRutaAdoptada(fila.path);
        } catch {
          continue;
        }
        if (ruta === "") continue;
        const estabaBorrado = fila.deleted_at !== null && fila.deleted_at !== undefined;
        ruta = rutaDelDisco(id, ruta, estabaBorrado);
        const enDestinoFila = buscar.get(id);
        if (!enDestinoFila) {
          conflictoDe(id, ruta, "se ha perdido al escribir");
          continue;
        }
        const estaBorrado = enDestinoFila.borrado !== null && enDestinoFila.borrado !== undefined;
        if (enDestinoFila.ruta !== ruta || estaBorrado !== estabaBorrado) informe.idsCambiados++;
      }
    }

    // Lo que se ha adoptado con el nombre del disco, no con el del índice (ver `rutaDelDisco`).
    informe.nombresDelDisco = [...delDisco.values()];

    indice.anotarEvento("indice_adoptado", null, {
      origen: basename(desde),
      archivos: informe.archivos,
      citas: informe.citas,
    });

    return informe;
  } finally {
    viejo.close();
    rmSync(carpeta, { recursive: true, force: true });
  }
}

export { idValido };
