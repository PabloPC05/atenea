// La adopción del índice del sistema anterior: los IDs no se tocan, los archivos muertos también entran, las citas no
// se pierden y, después de adoptar, un escaneo no cambia ni un ID.
//
// El índice de origen que se usa aquí es de juguete, pero con el esquema exacto del de antes (`files` con su índice
// único parcial, `meta` y `doc_refs`), y sus filas se rellenan con inodos, tamaños y fechas de archivos de verdad.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

test("un nombre en NFD (macOS, rsync, Syncthing) se adopta tal cual, y no cambia de ID al escanear", async () => {
  // `limpiarRuta` normaliza a NFC; un nombre que en el disco está en NFD («café» con la e y el acento sueltos) se
  // adoptaba con otra forma, así que el escaneo siguiente no lo reconocía: daba de baja la fila adoptada y le ponía un
  // ID nuevo al archivo. Es justo lo que la adopción tiene que impedir.
  await conIndices(async ({ indice, raiz, rutaVieja }) => {
    const enNfd = "cafe\u0301.txt";
    escribir(raiz, enNfd, "un café");
    crearIndiceViejo(rutaVieja, raiz, [{ id: "f_0tt4v9zw", path: enNfd }]);

    const informe = adoptar(indice, { desde: rutaVieja });
    assert.equal(informe.archivos, 1);
    assert.deepEqual(informe.conflictos, []);
    assert.equal(indice.porId("f_0tt4v9zw").ruta, enNfd, "la ruta se adopta con los bytes que tiene en el disco");

    const resumen = await indice.escanear();
    assert.equal(resumen.nuevos, 0, "el escaneo no puede inventarse un archivo que ya estaba");
    assert.equal(resumen.borrados, 0, "ni dar de baja la fila adoptada");
    assert.equal(indice.porRuta(enNfd).id, "f_0tt4v9zw");
    assert.equal(indice.porId("f_0tt4v9zw").borrado, null);
  });
});

test("el caso espejo de NFD: el índice en NFC y el disco en NFD, se avisa y el ID se conserva", async () => {
  // El revés del anterior: el índice trae el nombre en NFC (los archivos pasaron por macOS después de indexarse) y en
  // el disco está en NFD. La fila se adoptaba con la forma del índice, el escaneo siguiente no la reconocía —ni por
  // ruta, ni por inodo, ni por contenido, porque la adopción no trae sha256— y el ID se perdía en silencio. Ahora se
  // adopta el nombre del disco, se dice en el informe, y el ID se queda.
  await conIndices(async ({ indice, raiz, rutaVieja }) => {
    const enNfd = "cafe\u0301.txt";
    const enNfc = enNfd.normalize("NFC");
    assert.notEqual(enNfd, enNfc);
    escribir(raiz, enNfd, "un café");
    crearIndiceViejo(rutaVieja, raiz, [{ id: "f_0tt4v9zw", path: enNfc }]);

    const informe = adoptar(indice, { desde: rutaVieja });
    assert.equal(informe.archivos, 1);
    assert.deepEqual(informe.conflictos, []);
    assert.equal(informe.idsCambiados, 0);
    assert.equal(informe.nombresDelDisco.length, 1, "la adopción avisa de que el nombre se ha tomado del disco");
    assert.deepEqual(informe.nombresDelDisco[0], { id: "f_0tt4v9zw", indice: enNfc, disco: enNfd });
    assert.equal(indice.porId("f_0tt4v9zw").ruta, enNfd, "la ruta adoptada es la del disco, byte a byte");

    const resumen = await indice.escanear();
    assert.equal(resumen.nuevos, 0, "el escaneo no puede inventarse un archivo que ya estaba");
    assert.equal(resumen.borrados, 0, "ni dar de baja la fila adoptada");
    assert.equal(indice.porRuta(enNfd).id, "f_0tt4v9zw");
    assert.equal(indice.porId("f_0tt4v9zw").borrado, null, "el ID tiene que seguir vivo");
  });
});

test("una ruta que se queda vacía se cuenta como conflicto y no se adopta", async () => {
  await conIndices(async ({ indice, raiz, rutaVieja }) => {
    escribir(raiz, "notas.txt", "unas notas");
    crearIndiceViejo(rutaVieja, raiz, [
      { id: "f_0tt4v9zw", path: "notas.txt" },
      { id: "f_1nnnnnnn", path: "./" },
    ]);

    const informe = adoptar(indice, { desde: rutaVieja });
    assert.equal(informe.archivos, 1);
    assert.equal(informe.conflictos.length, 1);
    assert.equal(informe.conflictos[0].id, "f_1nnnnnnn");
    assert.match(informe.conflictos[0].motivo, /ruta/);
    assert.equal(indice.porId("f_1nnnnnnn"), null);
    assert.equal(indice.vivos().length, 1, "no puede quedar un documento con la ruta vacía");
  });
});

test("adoptar dos veces no duplica las citas de un documento que ya no está (file_id nulo)", async () => {
  await conIndices(async ({ indice, rutaVieja }) => {
    crearIndiceViejo(rutaVieja, indice.raiz, []);
    // Una cita sin documento (el sistema anterior también las tenía: `file_id` nulo).
    const viejo = new DatabaseSync(rutaVieja);
    viejo.prepare("INSERT INTO doc_refs (file_id, note_path, section, line, cite_text, cited_path, agent, reason, commit_sha, updated_at) VALUES (NULL, ?, NULL, ?, ?, NULL, NULL, NULL, NULL, NULL)").run("Diario.md", 7, "una cita suelta");
    viejo.close();

    const primera = adoptar(indice, { desde: rutaVieja });
    assert.equal(primera.citas, 3, "las dos de juguete y la suelta");
    const segunda = adoptar(indice, { desde: rutaVieja });
    assert.equal(segunda.citas, 0, "adoptar otra vez no puede duplicar nada");
    assert.equal(segunda.citasYaEstaban, 3);
    assert.equal(Number(indice.bd.prepare("SELECT COUNT(*) AS n FROM citas WHERE archivo_id IS NULL").get().n), 1, "la cita sin documento no se duplica");
  });
});

test("el informe cuenta los IDs que no acaban en el mismo estado, no solo si la fila existe", async () => {
  await conIndices(async ({ indice, raiz, rutaVieja }) => {
    escribir(raiz, "notas.txt", "unas notas");
    // En el destino ese documento ya existe con su ID, pero en la papelera: el ID no ha cambiado, pero el estado sí.
    const enDestino = indice.registrar("notas.txt");
    indice.borrarSuave(enDestino.id, "notas.txt");

    crearIndiceViejo(rutaVieja, raiz, [{ id: enDestino.id, path: "notas.txt" }]);
    const informe = adoptar(indice, { desde: rutaVieja });
    assert.equal(informe.yaEstaban, 1);
    assert.equal(informe.idsCambiados, 1, "antes siempre decía 0: ahora se mira la ruta y el estado");
    assert.deepEqual(informe.conflictos, []);
  });
});

test("--simular no crea el índice de destino (la CLI de verdad)", async () => {
  // `--simular` abría el índice de destino, y abrirlo hace `mkdirSync` y crea el fichero: la documentación decía «simular
  // no escribe». Ahora la simulación va sobre una base en memoria.
  const servidor = dirname(dirname(fileURLToPath(import.meta.url)));
  const carpeta = carpetaTemporal();
  const raiz = join(carpeta, "archivos");
  const rutaVieja = join(carpeta, "viejo", "index.sqlite");
  const destino = join(carpeta, "nuevo", "index.sqlite");
  try {
    escribir(raiz, "notas.txt", "unas notas");
    crearIndiceViejo(rutaVieja, raiz, [{ id: "f_0tt4v9zw", path: "notas.txt" }]);

    const entorno = { ...process.env };
    delete entorno.LD_LIBRARY_PATH; // el del sistema aquí rompe `node`
    const salida = execFileSync(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", join("bin", "adoptar-indice.mjs"), "--desde", rutaVieja, "--indice", destino, "--raiz", raiz, "--simular"],
      { cwd: servidor, encoding: "utf8", env: entorno },
    );
    assert.match(salida, /simulación: no se escribe nada/);
    assert.match(salida, /archivos adoptados: +1/);
    assert.equal(existsSync(destino), false, "simular no puede crear el fichero del índice");
  } finally {
    borrarCarpeta(carpeta);
  }
});
