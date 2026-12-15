// La carrera entre comprobar y usar, en **todas** las operaciones que leen o escriben a partir de una ruta: copiar (un
// archivo y una carpeta), mover, la papelera, recuperar, subir, crear una carpeta, adoptar, el escaneo y `/id`.
//
// Un proceso aparte no para de cambiar el mismo nombre por un enlace simbólico a algo de fuera (ver `atacante.mjs` y
// `atacante-carpeta.mjs`), y mientras tanto se pide la operación muchas veces. Lo que no puede pasar **ni una vez**:
//   · que el contenido de fuera acabe dentro de la raíz (lo que pasaba con `/copiar`: se descargaba después con un GET);
//   · que se escriba, se cree o se borre algo en la carpeta de fuera (mover, subir, crear carpeta, la papelera);
//   · que `/id` dé el tamaño o la fecha de un archivo de fuera (y los apunte en el índice);
//   · que el índice se quede con la ruta de fuera (adoptar y escanear);
//   · un 500 con su traza, o una conexión cortada a medias.
//
// Y cada operación se hace una vez **sin** atacante antes de empezar: si eso no funciona, la prueba no está probando la
// carrera, está probando otra cosa.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { adoptar } from "../src/indice/adopcion.mjs";
import { abrirDentro } from "../src/rutas.mjs";
import { conServidor, escribir } from "./apoyo.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));

/** Lo que hay fuera de la raíz y no puede entrar en ella de ninguna manera. */
const SECRETO = "ESTO-ESTA-FUERA-DE-LA-RAIZ-Y-NO-PUEDE-ENTRAR-NI-SALIR-DE-AHI";
/** Lo que hay dentro. */
const DE_DENTRO = "esto esta dentro de la raiz";
/** Lo que se sube en la prueba de subir. */
const SUBIDO = "esto es lo que se sube, y tambien es de dentro";

/** Arranca el atacante de archivos (un archivo de dentro y un enlace al de fuera) sobre un nombre del disco. */
async function atacarArchivo(raiz) {
  const objetivo = join(raiz, "carrera.txt");
  const plantillas = [join(raiz, ".plantilla-dentro"), join(raiz, ".plantilla-enlace")];
  const proceso = spawn(process.execPath, [join(AQUI, "atacante.mjs"), objetivo, ...plantillas], { stdio: "ignore" });
  await new Promise((listo) => setTimeout(listo, 250));
  return () => proceso.kill("SIGKILL");
}

/** Arranca el atacante de carpetas (la carpeta de dentro y un enlace a la de fuera) sobre un nombre del disco. */
async function atacarCarpeta(raiz) {
  const objetivo = join(raiz, "carrera-dir");
  const proceso = spawn(
    process.execPath,
    [join(AQUI, "atacante-carpeta.mjs"), objetivo, objetivo, join(dirname(raiz), "fuera-dir")],
    { stdio: "ignore" },
  );
  await new Promise((listo) => setTimeout(listo, 250));
  return () => proceso.kill("SIGKILL");
}

/**
 * Todo lo que hay en una carpeta, para comparar antes y después: ruta relativa → su contenido (o «carpeta», o
 * «enlace»). Los enlaces no se siguen: lo que se compara es lo que hay, no a dónde apunta.
 */
function leerArbol(dir) {
  const salida = new Map();
  const visitar = (actual, rel) => {
    let entradas;
    try {
      entradas = readdirSync(actual, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entrada of entradas) {
      const ruta = rel ? `${rel}/${entrada.name}` : entrada.name;
      const absoluta = join(actual, entrada.name);
      let info;
      try {
        info = lstatSync(absoluta);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) {
        salida.set(ruta, "enlace");
        continue;
      }
      if (info.isDirectory()) {
        salida.set(ruta, "carpeta");
        visitar(absoluta, ruta);
        continue;
      }
      try {
        salida.set(ruta, readFileSync(absoluta, "utf8"));
      } catch {
        salida.set(ruta, "ilegible");
      }
    }
  };
  visitar(dir, "");
  return salida;
}

/** Los archivos de dentro de la raíz que llevan ese texto, por su ruta. */
function conEseTexto(raiz, texto) {
  return [...leerArbol(raiz)].filter(([, contenido]) => contenido === texto).map(([ruta]) => ruta);
}

/** Lo que no puede pasar nunca, mire lo que mire la prueba: nada de fuera dentro de la raíz, y fuera como estaba. */
function comprobarSinFugas(raiz, fuera, antes) {
  assert.deepEqual(leerArbol(fuera), antes, "la carpeta de fuera tiene que quedar exactamente como estaba");
  const raizAhora = leerArbol(raiz);
  for (const [ruta, contenido] of raizAhora) {
    assert.ok(!String(contenido).includes(SECRETO), `ha entrado en la raíz lo que estaba fuera: ${ruta}`);
  }
}

/**
 * Hace `cuantas` peticiones con el atacante girando. Un 500 o una conexión cortada son un fallo: la carrera no puede
 * acabar en una traza. Devuelve las que salieron bien.
 */
async function racha(hacer, cuantas) {
  const buenas = [];
  const estados = new Map();
  for (let i = 0; i < cuantas; i++) {
    let respuesta;
    try {
      respuesta = await hacer(i);
    } catch {
      estados.set("cortada", (estados.get("cortada") ?? 0) + 1);
      continue;
    }
    estados.set(respuesta.estado, (estados.get(respuesta.estado) ?? 0) + 1);
    if (respuesta.estado === 200 || respuesta.estado === 201) buenas.push(respuesta);
  }
  const resumen = [...estados].map(([estado, n]) => `${n}×${estado}`).join(" ");
  assert.ok(!estados.has(500), `ninguna petición puede dar un 500 (${resumen})`);
  assert.ok(!estados.has("cortada"), `ninguna petición puede cortarse a medias (${resumen})`);
  return { buenas, resumen };
}

/**
 * Y con una carpeta se espera a verlo antes de empezar: el atacante deja el nombre vacío la mitad del tiempo, y una
 * tanda corta de peticiones podría no pillarlo nunca; entonces la prueba no habría atacado nada. Se pregunta con la
 * ruta más barata que lo distingue (`/archivos`: 400 si es un enlace) hasta que el atacante lo pone.
 */
async function esperarAlEnlace(pedir, carpeta) {
  for (let i = 0; i < 400; i++) {
    const respuesta = await pedir({ ruta: `/archivos?carpeta=${encodeURIComponent(carpeta)}` });
    if (respuesta.estado === 400) return;
  }
  assert.fail(`el atacante no ha llegado a poner el enlace en «${carpeta}»: la prueba no estaría atacando nada`);
}

/** Corre el cuerpo apuntando lo que el servidor escriba en el registro, y comprueba que no ha escrito nada. */
async function sinTrazas(cuerpo) {
  const trazas = [];
  const original = console.error;
  console.error = (...cosas) => {
    trazas.push(cosas.map(String).join(" "));
    original(...cosas);
  };
  try {
    await cuerpo();
  } finally {
    console.error = original;
  }
  assert.deepEqual(trazas, [], `el registro tiene que quedar limpio: ${trazas.slice(0, 3).join(" · ")}`);
}

/** El índice del sistema anterior, con lo justo para que la adopción lo reconozca. */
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
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

/** Un índice viejo de juguete con esas filas (los datos del disco, para que la adopción los case). */
function crearIndiceViejo(rutaBd, raiz, entradas) {
  mkdirSync(dirname(rutaBd), { recursive: true });
  const bd = new DatabaseSync(rutaBd);
  bd.exec(ESQUEMA_VIEJO);
  bd.exec("INSERT INTO meta (key, value) VALUES ('esquema', '1')");
  const insertar = bd.prepare(
    "INSERT INTO files (id, path, inode, size, mtime_ns, sha256, created_at, seen_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL)",
  );
  for (const entrada of entradas) {
    const info = lstatSync(join(raiz, entrada.path), { bigint: true });
    insertar.run(entrada.id, entrada.path, info.ino, info.size, info.mtimeNs, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
  }
  bd.close();
}

test("copiar un archivo con la carrera no trae a la raíz el contenido de fuera", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta }) => {
      const fuera = join(carpeta, "fuera");
      mkdirSync(fuera);
      writeFileSync(join(fuera, "secreto.txt"), SECRETO);
      escribir(config.raiz, "carrera.txt", DE_DENTRO);
      escribir(config.raiz, ".plantilla-dentro", DE_DENTRO);
      symlinkSync(join(fuera, "secreto.txt"), join(config.raiz, ".plantilla-enlace"));

      // Sin atacante, copiar va: así se sabe que lo que se prueba es la carrera.
      const normal = await pedir({ metodo: "POST", ruta: "/copiar", cuerpo: { ruta: "carrera.txt", nombre: "copia-sin-carrera.txt" } });
      assert.equal(normal.estado, 200);
      assert.equal(readFileSync(join(config.raiz, normal.datos.ruta), "utf8"), DE_DENTRO);

      const antes = leerArbol(fuera);
      const parar = await atacarArchivo(config.raiz);
      try {
        const { buenas, resumen } = await racha(
          (i) => pedir({ metodo: "POST", ruta: "/copiar", cuerpo: { ruta: "carrera.txt", nombre: `copia-${i}.txt` } }),
          120,
        );
        assert.ok(buenas.length > 0, `alguna copia tiene que salir bien, o no se está probando nada (${resumen})`);
        for (const { datos } of buenas) {
          assert.equal(readFileSync(join(config.raiz, datos.ruta), "utf8"), DE_DENTRO, "la copia es siempre la de dentro");
        }
      } finally {
        await parar();
      }
      comprobarSinFugas(config.raiz, fuera, antes);
    });
  });
});

test("copiar una carpeta con la carrera no se lleva lo que hay al otro lado del enlace", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta }) => {
      const fuera = join(carpeta, "fuera-dir");
      mkdirSync(fuera);
      writeFileSync(join(fuera, "secreto.txt"), SECRETO);
      escribir(config.raiz, "carrera-dir/dentro.txt", DE_DENTRO);

      // Sin atacante, la carpeta se copia entera.
      const normal = await pedir({ metodo: "POST", ruta: "/copiar", cuerpo: { ruta: "carrera-dir", nombre: "copia-dir-sin-carrera" } });
      assert.equal(normal.estado, 200);
      assert.equal(readFileSync(join(config.raiz, normal.datos.ruta, "dentro.txt"), "utf8"), DE_DENTRO);

      const antes = leerArbol(fuera);
      const parar = await atacarCarpeta(config.raiz);
      try {
        await esperarAlEnlace(pedir, "carrera-dir");
        await racha((i) => pedir({ metodo: "POST", ruta: "/copiar", cuerpo: { ruta: "carrera-dir", nombre: `copia-dir-${i}` } }), 200);
      } finally {
        await parar();
      }
      comprobarSinFugas(config.raiz, fuera, antes);
    });
  });
});

test("mover con la carrera no saca el archivo de la raíz", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta }) => {
      const fuera = join(carpeta, "fuera-dir");
      mkdirSync(fuera);
      writeFileSync(join(fuera, "secreto.txt"), SECRETO);
      mkdirSync(join(config.raiz, "carrera-dir"));
      const cuantos = 60;
      for (let i = 0; i < cuantos; i++) escribir(config.raiz, `movible-${i}.txt`, DE_DENTRO);
      escribir(config.raiz, "movible-sin-carrera.txt", DE_DENTRO);

      // Sin atacante, mover va.
      const normal = await pedir({ metodo: "POST", ruta: "/mover", cuerpo: { ruta: "movible-sin-carrera.txt", carpeta: "carrera-dir" } });
      assert.equal(normal.estado, 200);
      assert.equal(normal.datos.ruta, "carrera-dir/movible-sin-carrera.txt");

      const antes = leerArbol(fuera);
      const parar = await atacarCarpeta(config.raiz);
      try {
        await esperarAlEnlace(pedir, "carrera-dir");
        await racha(
          (i) => pedir({ metodo: "POST", ruta: "/mover", cuerpo: { ruta: `movible-${i}.txt`, carpeta: "carrera-dir" } }),
          cuantos,
        );
      } finally {
        await parar();
      }
      // Ni se ha ido fuera ni se ha perdido: cada uno está en su sitio o dentro de la carpeta, y las dos cosas son dentro
      // de la raíz.
      assert.equal(conEseTexto(config.raiz, DE_DENTRO).length, cuantos + 1, "no se ha perdido ningún archivo");
      comprobarSinFugas(config.raiz, fuera, antes);
    });
  });
});

test("la papelera con la carrera no se lleva por delante un archivo de fuera", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta }) => {
      const fuera = join(carpeta, "fuera-dir");
      mkdirSync(fuera);
      const cuantos = 60;
      for (let i = 0; i < cuantos; i++) {
        escribir(config.raiz, `carrera-dir/v-${i}.txt`, DE_DENTRO);
        // El mismo nombre, fuera: si la carrera se colara, se llevaría a la papelera este.
        writeFileSync(join(fuera, `v-${i}.txt`), SECRETO);
      }
      escribir(config.raiz, "carrera-dir/v-sin-carrera.txt", DE_DENTRO);

      // Sin atacante, a la papelera va.
      const normal = await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { ruta: "carrera-dir/v-sin-carrera.txt" } });
      assert.equal(normal.estado, 200);
      assert.equal(normal.datos.tipo, "archivo");

      const antes = leerArbol(fuera);
      const parar = await atacarCarpeta(config.raiz);
      try {
        await esperarAlEnlace(pedir, "carrera-dir");
        await racha((i) => pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { ruta: `carrera-dir/v-${i}.txt` } }), cuantos);
      } finally {
        await parar();
      }
      // Ni una víctima se ha perdido: cada una está en su carpeta o en la papelera, y las dos cosas son dentro.
      assert.equal(conEseTexto(config.raiz, DE_DENTRO).length, cuantos + 1, "no se ha perdido ningún archivo");
      comprobarSinFugas(config.raiz, fuera, antes);
    });
  });
});

test("recuperar con la carrera no devuelve nada fuera de la raíz", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta }) => {
      const fuera = join(carpeta, "fuera-dir");
      mkdirSync(fuera);
      writeFileSync(join(fuera, "secreto.txt"), SECRETO);
      mkdirSync(join(config.raiz, "carrera-dir"));
      const cuantos = 40;
      const ids = [];
      for (let i = 0; i < cuantos; i++) {
        escribir(config.raiz, `carrera-dir/rec-${i}.txt`, DE_DENTRO);
        const tirado = await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { ruta: `carrera-dir/rec-${i}.txt` } });
        assert.equal(tirado.estado, 200);
        ids.push(tirado.datos.id);
      }
      escribir(config.raiz, "carrera-dir/rec-sin-carrera.txt", DE_DENTRO);
      const suave = await pedir({ metodo: "POST", ruta: "/papelera", cuerpo: { ruta: "carrera-dir/rec-sin-carrera.txt" } });

      // Sin atacante, recuperar va.
      const normal = await pedir({ metodo: "POST", ruta: "/recuperar", cuerpo: { id: suave.datos.id } });
      assert.equal(normal.estado, 200);
      assert.equal(readFileSync(join(config.raiz, normal.datos.ruta), "utf8"), DE_DENTRO);

      const antes = leerArbol(fuera);
      const parar = await atacarCarpeta(config.raiz);
      try {
        await esperarAlEnlace(pedir, "carrera-dir");
        const intentos = await racha((i) => pedir({ metodo: "POST", ruta: "/recuperar", cuerpo: { id: ids[i % ids.length] } }), 100);
        for (const { datos } of intentos.buenas) {
          assert.ok(datos.ruta.startsWith("carrera-dir/"), "vuelve a su carpeta de dentro");
        }
      } finally {
        await parar();
      }
      assert.ok(conEseTexto(config.raiz, DE_DENTRO).length >= cuantos + 1, "no se ha perdido nada en el camino");
      comprobarSinFugas(config.raiz, fuera, antes);
    });
  });
});

test("subir con la carrera no escribe nada fuera de la raíz", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta }) => {
      const fuera = join(carpeta, "fuera-dir");
      mkdirSync(fuera);
      writeFileSync(join(fuera, "secreto.txt"), SECRETO);
      mkdirSync(join(config.raiz, "carrera-dir"));

      // Sin atacante, subir va.
      const normal = await pedir({ metodo: "POST", ruta: "/subir?carpeta=carrera-dir&nombre=subido-sin-carrera.txt", cuerpo: Buffer.from(SUBIDO) });
      assert.equal(normal.estado, 200);
      assert.equal(normal.datos.ruta, "carrera-dir/subido-sin-carrera.txt");
      assert.equal(readFileSync(join(config.raiz, normal.datos.ruta), "utf8"), SUBIDO);

      const antes = leerArbol(fuera);
      const parar = await atacarCarpeta(config.raiz);
      try {
        await esperarAlEnlace(pedir, "carrera-dir");
        await racha(
          (i) => pedir({ metodo: "POST", ruta: `/subir?carpeta=carrera-dir&nombre=subido-${i}.txt`, cuerpo: Buffer.from(SUBIDO) }),
          80,
        );
      } finally {
        await parar();
      }
      comprobarSinFugas(config.raiz, fuera, antes);
    });
  });
});

test("crear una carpeta con la carrera no la crea fuera de la raíz", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta }) => {
      const fuera = join(carpeta, "fuera-dir");
      mkdirSync(fuera);
      writeFileSync(join(fuera, "secreto.txt"), SECRETO);
      mkdirSync(join(config.raiz, "carrera-dir"));

      // Sin atacante, la carpeta se crea.
      const normal = await pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { carpeta: "carrera-dir", nombre: "nueva-sin-carrera" } });
      assert.equal(normal.estado, 200);
      assert.equal(normal.datos.ruta, "carrera-dir/nueva-sin-carrera");

      const antes = leerArbol(fuera);
      const parar = await atacarCarpeta(config.raiz);
      try {
        await esperarAlEnlace(pedir, "carrera-dir");
        await racha(
          (i) => pedir({ metodo: "POST", ruta: "/carpetas", cuerpo: { carpeta: "carrera-dir", nombre: `nueva-${i}` } }),
          80,
        );
      } finally {
        await parar();
      }
      comprobarSinFugas(config.raiz, fuera, antes);
    });
  });
});

test("/id con la carrera no da el tamaño ni la fecha de un archivo de fuera", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta, indice }) => {
      const fuera = join(carpeta, "fuera");
      mkdirSync(fuera);
      writeFileSync(join(fuera, "secreto.txt"), SECRETO);
      escribir(config.raiz, "carrera.txt", "adios");
      escribir(config.raiz, ".plantilla-dentro", "adios");
      symlinkSync(join(fuera, "secreto.txt"), join(config.raiz, ".plantilla-enlace"));

      // Sin atacante, `/id` da el de dentro (y lo deja en el índice).
      const normal = await pedir({ ruta: "/id?ruta=carrera.txt" });
      assert.equal(normal.estado, 200);
      assert.equal(normal.datos.tamano, Buffer.byteLength("adios"));

      const parar = await atacarArchivo(config.raiz);
      try {
        // La fila se borra en cada vuelta para que `/id` vuelva a mirar el disco y a registrar: es donde se colaba el
        // tamaño de fuera.
        const { buenas, resumen } = await racha(async () => {
          indice.bd.prepare("DELETE FROM archivos WHERE ruta = ?").run("carrera.txt");
          return pedir({ ruta: "/id?ruta=carrera.txt" });
        }, 120);
        assert.ok(buenas.length > 0, `algún /id tiene que salir bien (${resumen})`);
        for (const { datos } of buenas) {
          assert.equal(datos.tamano, Buffer.byteLength("adios"), "el tamaño es el del archivo de dentro");
          assert.equal(datos.sha256, null);
        }
        // Y lo que haya quedado en el índice también es de dentro.
        for (const fila of indice.vivos()) {
          assert.equal(fila.tamano, Buffer.byteLength("adios"), `la fila de «${fila.ruta}» tiene el tamaño de dentro`);
        }
      } finally {
        await parar();
      }
    });
  });
});

test("adoptar y escanear con la carrera no meten en el índice lo que hay fuera", async () => {
  await sinTrazas(async () => {
    await conServidor(async ({ pedir, config, carpeta, indice }) => {
      const fuera = join(carpeta, "fuera-dir");
      mkdirSync(fuera);
      writeFileSync(join(fuera, "secreto.txt"), SECRETO);
      escribir(config.raiz, "carrera-dir/dentro.txt", DE_DENTRO);
      const viejo = join(carpeta, "indice-de-antes", "index.sqlite");
      crearIndiceViejo(viejo, config.raiz, [{ id: "f_00000001", path: "carrera-dir/dentro.txt" }]);

      // Sin atacante, la adopción va y el ID se queda.
      const informe = adoptar(indice, { desde: viejo });
      assert.equal(informe.archivos, 1);
      assert.equal(informe.idsCambiados, 0);
      const servido = await pedir({ ruta: "/leer?id=f_00000001" });
      assert.equal(servido.estado, 200);
      assert.equal(servido.datos.texto, DE_DENTRO);

      const antes = leerArbol(fuera);
      const parar = await atacarCarpeta(config.raiz);
      try {
        await esperarAlEnlace(pedir, "carrera-dir");
        for (let i = 0; i < 40; i++) {
          indice.bd.prepare("DELETE FROM archivos WHERE id = ?").run("f_00000001");
          try {
            adoptar(indice, { desde: viejo });
          } catch {
            // que la adopción se queje de algo raro no es el problema: el problema sería dar un ID a lo de fuera
          }
          if (i % 5 === 0) await indice.escanear();
        }
      } finally {
        await parar();
      }
      // Lo que el índice diga, servido por el descriptor, nunca es de fuera.
      for (const fila of indice.vivos()) {
        let abierto;
        try {
          abierto = abrirDentro(config.raiz, fila.ruta);
        } catch {
          continue; // un enlace o algo que ya no está: no se sirve, y es lo correcto
        }
        try {
          assert.ok(!readFileSync(abierto.fd, "utf8").includes(SECRETO), `el índice sirve lo de fuera por «${fila.ruta}»`);
          assert.notEqual(fila.tamano, Buffer.byteLength(SECRETO), `la fila «${fila.ruta}» tiene el tamaño de fuera`);
        } finally {
          closeSync(abierto.fd);
        }
      }
      comprobarSinFugas(config.raiz, fuera, antes);
    });
  });
});
