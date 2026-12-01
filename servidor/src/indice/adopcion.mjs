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
import { limpiarRuta } from "../rutas.mjs";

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
    const buscar = indice.bd.prepare("SELECT id, ruta FROM archivos WHERE id = ?");
    const enDestino = new Map(indice.bd.prepare("SELECT id, ruta FROM archivos").all().map((f) => [f.id, f.ruta]));

    if (!simular) indice.bd.exec("BEGIN");
    try {
      for (const fila of filas) {
        const id = String(fila.id);
        if (!idValido(id)) {
          informe.conflictos.push({ id, ruta: String(fila.path), motivo: "el ID no tiene la forma del contrato (f_ y 8 caracteres)" });
          continue;
        }
        let ruta;
        try {
          ruta = limpiarRuta(fila.path);
        } catch {
          informe.conflictos.push({ id, ruta: String(fila.path), motivo: "la ruta no vale en el índice nuevo" });
          continue;
        }
        if (ruta !== String(fila.path)) informe.rutasNormalizadas++;
        if (fila.deleted_at !== null) informe.archivosViejos++;

        if (enDestino.has(id)) {
          if (enDestino.get(id) === ruta) {
            informe.yaEstaban++;
            continue;
          }
          informe.conflictos.push({ id, ruta, motivo: `ese ID ya está en el índice nuevo con la ruta «${enDestino.get(id)}»` });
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
        const yaEsta = indice.bd.prepare("SELECT 1 AS hay FROM citas WHERE archivo_id = ? AND nota_ruta = ? AND linea = ? LIMIT 1");
        for (const c of leerCitas.all()) {
          const archivoId = c.file_id === null ? null : String(c.file_id);
          if (yaEsta.get(archivoId, String(c.note_path), Number(c.line ?? 0))) {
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

    // La comprobación que de verdad importa: ningún ID ha cambiado. Se comparan los del origen con los del destino.
    informe.idsCambiados = 0;
    for (const fila of filas) {
      const id = String(fila.id);
      if (!idValido(id)) continue;
      const encontrado = simular ? null : buscar.get(id);
      if (!simular && encontrado === undefined) {
        const yaEstaba = enDestino.has(id);
        if (!yaEstaba) informe.conflictos.push({ id, ruta: String(fila.path), motivo: "se ha perdido al escribir" });
      }
    }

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
