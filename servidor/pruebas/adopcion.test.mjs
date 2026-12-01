// La adopción del índice del sistema anterior: los IDs no se tocan, los archivos muertos también entran, las citas no
// se pierden y, después de adoptar, un escaneo no cambia ni un ID.
//
// El índice de origen que se usa aquí es de juguete, pero con el esquema exacto del de antes (`files` con su índice
// único parcial, `meta` y `doc_refs`), y sus filas se rellenan con inodos, tamaños y fechas de archivos de verdad.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { adoptar } from "../src/indice/adopcion.mjs";
import { abrirIndice } from "../src/indice/indice.mjs";
import { borrarCarpeta, carpetaTemporal, escribir } from "./apoyo.mjs";

/** El esquema del índice anterior, tal cual. */
const ESQUEMA_VIEJO = `
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  inode INTEGER, size INTEGER, mtime_ns INTEGER,
  sha256 TEXT,
  created_at TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS files_path_live ON files(path) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS files_sha ON files(sha256);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS doc_refs (
  file_id TEXT,
  note_path TEXT NOT NULL, section TEXT, line INTEGER NOT NULL,
  cite_text TEXT NOT NULL,
  cited_path TEXT,
  agent TEXT, reason TEXT, commit_sha TEXT, updated_at TEXT
);
CREATE INDEX IF NOT EXISTS doc_refs_file ON doc_refs(file_id);
CREATE INDEX IF NOT EXISTS doc_refs_nota ON doc_refs(note_path);
`;

/**
 * Un índice de juguete con las rutas que se le digan, rellenado con los datos reales de los archivos de `raiz`.
 * Las que no existen en disco (un archivo que se borró hace tiempo) llevan datos inventados.
 */
function crearIndiceViejo(rutaBd, raiz, entradas) {
  mkdirSync(dirname(rutaBd), { recursive: true });
  const bd = new DatabaseSync(rutaBd);
  bd.exec(ESQUEMA_VIEJO);
  bd.exec("INSERT INTO meta (key, value) VALUES ('esquema', '1')");
  const insertar = bd.prepare(
    "INSERT INTO files (id, path, inode, size, mtime_ns, sha256, created_at, seen_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const e of entradas) {
    let inodo = 999999n;
    let tamano = 0n;
    let mtime = 1735689600000000000n;
    try {
      const st = statSync(join(raiz, e.path), { bigint: true });
      inodo = st.ino;
      tamano = st.size;
      mtime = st.mtimeNs;
    } catch {
      // el archivo ya no está: se queda con los datos inventados
    }
    insertar.run(
      e.id,
      e.path,
      inodo,
      tamano,
      mtime,
      e.sha256 ?? null,
      e.creado ?? "2026-01-01T00:00:00Z",
      e.visto ?? "2026-11-01T00:00:00Z",
      e.borrado ?? null,
    );
  }
  const cita = bd.prepare(
    "INSERT INTO doc_refs (file_id, note_path, section, line, cite_text, cited_path, agent, reason, commit_sha, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  cita.run("f_7k2m9xqa", "Universidad/Matricula.md", "Trámites", 12, "[doc: f_7k2m9xqa · Universidad/Matricula/tasa.pdf]", "Universidad/Matricula/tasa.pdf", "vibe", "lo cité", "abc123", "2026-11-20T10:00:00Z");
  cita.run("f_7k2m9xqa", "Diario.md", null, 3, "[doc: f_7k2m9xqa · Universidad/Matricula/tasa.pdf]", "Universidad/Matricula/tasa.pdf", "vibe", null, null, null);
  bd.close();
}

/** Monta el origen y el destino en una carpeta temporal y los limpia al terminar. */
async function conIndices(cuerpo) {
  const carpeta = carpetaTemporal();
  const raiz = join(carpeta, "archivos");
  const rutaVieja = join(carpeta, "indice", "index.sqlite");
  const indice = abrirIndice({ rutaBd: join(carpeta, "nuevo", "index.sqlite"), raiz, papeleraDias: 30, esperaHashS: 0 });
  try {
    await cuerpo({ indice, raiz, carpeta, rutaVieja });
  } finally {
    indice.cerrar();
    borrarCarpeta(carpeta);
  }
}

test("adoptar un índice del sistema anterior no cambia ningún ID", async () => {
  await conIndices(async ({ indice, raiz, carpeta, rutaVieja }) => {
    escribir(raiz, "Universidad/Matricula/tasa.pdf", "la tasa");
    escribir(raiz, "Universidad/Matricula/foto.png", "una foto");
    escribir(raiz, "notas.txt", "unas notas");
    const entradas = [
      { id: "f_7k2m9xqa", path: "Universidad/Matricula/tasa.pdf", sha256: "a".repeat(64) },
      { id: "f_3hq8z0v2", path: "Universidad/Matricula/foto.png" },
      { id: "f_0tt4v9zw", path: "notas.txt" },
      // Uno que ya no está: el sistema anterior lo guardaba con `deleted_at` y así tiene que llegar. Se borró hace
      // dos días, así que está dentro de los 30 de la papelera (la fecha va relativa a hoy, no escrita a mano).
      { id: "f_9mbr2pqs", path: "Universidad/viejo.pdf", borrado: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString() },
    ];
    crearIndiceViejo(rutaVieja, raiz, entradas);
    const contenidoViejo = readFileSync(rutaVieja);

    const idsAntes = new Set(["f_7k2m9xqa", "f_3hq8z0v2", "f_0tt4v9zw", "f_9mbr2pqs"]);
    const informe = adoptar(indice, { desde: rutaVieja });

    assert.equal(informe.archivos, 4);
    assert.equal(informe.citas, 2);
    assert.equal(informe.idsCambiados, 0);
    assert.deepEqual(informe.conflictos, []);

    // Los IDs son los mismos, uno por uno.
    const idPorRuta = new Map(indice.vivos().map((f) => [f.ruta, f.id]));
    assert.equal(idPorRuta.get("Universidad/Matricula/tasa.pdf"), "f_7k2m9xqa");
    assert.equal(idPorRuta.get("Universidad/Matricula/foto.png"), "f_3hq8z0v2");
    assert.equal(idPorRuta.get("notas.txt"), "f_0tt4v9zw");
    assert.notEqual(indice.porId("f_9mbr2pqs").borrado, null, "los borrados del sistema anterior siguen borrados");
    assert.equal(new Set(idPorRuta.values()).size, idPorRuta.size);
    for (const id of idPorRuta.values()) assert.ok(idsAntes.has(id), `el ID ${id} no estaba en el origen`);

    // Los datos que usan los renombrados se adoptan enteros (y sin perder cifras de 64 bits).
    const tasa = indice.porId("f_7k2m9xqa");
    const st = statSync(join(raiz, "Universidad/Matricula/tasa.pdf"), { bigint: true });
    assert.equal(tasa.inodo, String(st.ino));
    assert.equal(tasa.mtimeNs, String(st.mtimeNs));
    assert.equal(tasa.sha256, "a".repeat(64));

    // Las citas, enteras.
    const citas = indice.bd.prepare("SELECT * FROM citas WHERE archivo_id = ?").all("f_7k2m9xqa");
    assert.equal(citas.length, 2);
    const deMatricula = citas.find((c) => c.nota_ruta === "Universidad/Matricula.md");
    assert.equal(deMatricula.linea, 12);
    assert.equal(deMatricula.commit_sha, "abc123");
    assert.equal(deMatricula.cita, "[doc: f_7k2m9xqa · Universidad/Matricula/tasa.pdf]");
    assert.ok(citas.some((c) => c.nota_ruta === "Diario.md"), "también las citas sin sección ni commit");

    // El archivo de origen no se toca.
    assert.deepEqual(readFileSync(rutaVieja), contenidoViejo, "la adopción no puede escribir en el índice de origen");

    // La prueba de verdad: después de adoptar, un escaneo no cambia ni un ID.
    const resumen = await indice.escanear();
    assert.equal(resumen.nuevos, 0, "el escaneo no puede inventarse archivos que ya tienen ID");
    assert.equal(resumen.movidos, 0);
    assert.equal(resumen.borrados, 0, "el que ya estaba borrado no se vuelve a borrar");
    assert.notEqual(indice.porId("f_9mbr2pqs").borrado, null, "y sigue estando en la papelera, no resucitado");
    const idPorRutaDespues = new Map(indice.vivos().map((f) => [f.ruta, f.id]));
    assert.deepEqual(idPorRutaDespues, idPorRuta, "ningún ID puede cambiar al escanear después de adoptar");
    void carpeta;
  });
});

test("adoptar dos veces no duplica nada, y lo ya adoptado se cuenta aparte", async () => {
  await conIndices(async ({ indice, raiz, rutaVieja }) => {
    escribir(raiz, "notas.txt", "unas notas");
    crearIndiceViejo(rutaVieja, raiz, [{ id: "f_0tt4v9zw", path: "notas.txt" }]);

    const primera = adoptar(indice, { desde: rutaVieja });
    assert.equal(primera.archivos, 1);
    assert.equal(primera.yaEstaban, 0);

    const segunda = adoptar(indice, { desde: rutaVieja });
    assert.equal(segunda.archivos, 0);
    assert.equal(segunda.yaEstaban, 1);
    assert.equal(segunda.citas, 0);
    assert.equal(segunda.citasYaEstaban, 2, "las citas no se duplican al adoptar otra vez");
    assert.equal(segunda.idsCambiados, 0);
    assert.equal(indice.vivos().length, 1);
  });
});

test("simular cuenta lo que haría y no escribe nada", async () => {
  await conIndices(async ({ indice, raiz, rutaVieja }) => {
    escribir(raiz, "notas.txt", "unas notas");
    crearIndiceViejo(rutaVieja, raiz, [{ id: "f_0tt4v9zw", path: "notas.txt" }]);

    const informe = adoptar(indice, { desde: rutaVieja, simular: true });
    assert.equal(informe.simulado, true);
    assert.equal(informe.archivos, 1);
    assert.equal(indice.vivos().length, 0, "simular no puede escribir en el destino");
    assert.equal(Number(indice.bd.prepare("SELECT COUNT(*) AS n FROM citas").get().n), 0);
  });
});

test("un ID que no tiene la forma del contrato se rechaza y sale en el informe", async () => {
  await conIndices(async ({ indice, raiz, rutaVieja }) => {
    escribir(raiz, "notas.txt", "unas notas");
    escribir(raiz, "otra.txt", "otra cosa");
    crearIndiceViejo(rutaVieja, raiz, [
      { id: "f_0tt4v9zw", path: "notas.txt" },
      // Tiene una «i», que no está en el alfabeto de Crockford: la API no podría resolverlo nunca.
      { id: "f_1iiiiiii", path: "otra.txt" },
    ]);

    const informe = adoptar(indice, { desde: rutaVieja });
    assert.equal(informe.archivos, 1);
    assert.equal(informe.conflictos.length, 1);
    assert.equal(informe.conflictos[0].id, "f_1iiiiiii");
    assert.match(informe.conflictos[0].motivo, /forma del contrato/);
    assert.equal(indice.porId("f_1iiiiiii"), null);
    assert.equal(indice.porRuta("otra.txt"), null);
  });
});

test("si el destino ya tiene ese ID en otra ruta, no se pisa: se avisa", async () => {
  await conIndices(async ({ indice, raiz, rutaVieja }) => {
    escribir(raiz, "notas.txt", "unas notas");
    escribir(raiz, "otra.txt", "otra cosa");
    indice.registrar("otra.txt");
    const idOcupado = indice.porRuta("otra.txt").id;

    crearIndiceViejo(rutaVieja, raiz, [{ id: idOcupado, path: "notas.txt" }]);
    const informe = adoptar(indice, { desde: rutaVieja });

    assert.equal(informe.archivos, 0);
    assert.equal(informe.conflictos.length, 1);
    assert.match(informe.conflictos[0].motivo, /ya está en el índice nuevo/);
    assert.equal(indice.porRuta("otra.txt").id, idOcupado, "el destino no se toca");
    assert.equal(indice.porRuta("notas.txt"), null);
  });
});

test("si el origen no es un índice del sistema anterior, se dice y no se toca nada", async () => {
  await conIndices(async ({ indice, rutaVieja }) => {
    mkdirSync(dirname(rutaVieja), { recursive: true });
    const bd = new DatabaseSync(rutaVieja);
    bd.exec("CREATE TABLE cosas (a TEXT)");
    bd.close();
    assert.throws(() => adoptar(indice, { desde: rutaVieja }), /no tiene la tabla «files»/);
    assert.equal(indice.vivos().length, 0);
  });
});
