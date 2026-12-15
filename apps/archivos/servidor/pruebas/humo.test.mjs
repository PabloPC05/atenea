// La prueba de humo: que el servidor arranca de verdad desde lo que hay en git.
//
// Existe porque el fallo que encontró la auditoría no se vio en su momento: `servidor/src/indice/` no estaba en el
// repositorio (el `.gitignore` se llevaba por delante cualquier carpeta llamada `indice`), así que un clon limpio no
// arrancaba y las 89 pruebas morían todas en el mismo `import`. En la carpeta del autor pasaba todo, porque los ficheros
// estaban ahí sin estar en git. De ahí las dos comprobaciones de aquí:
//
//   1. que el código que hay en el disco no lo esté ignorando git (así un `indice/` en el `.gitignore` no puede volver
//      a dejar código fuera sin que salte algo);
//   2. que el servidor se monte, escuche, conteste `/salud`, pida firma y se pare, con `arrancar` y su configuración
//      de verdad (no con piezas de laboratorio).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { arrancar, montar, VERSION } from "../src/principal.mjs";
import { borrarCarpeta, carpetaTemporal } from "./apoyo.mjs";

/** La carpeta `servidor/` y la raíz del repositorio (dos niveles más arriba). */
const AQUI = dirname(fileURLToPath(import.meta.url));
const SERVIDOR = dirname(AQUI);
const REPOSITORIO = dirname(SERVIDOR);

test("el código del disco no está ignorado por git (el PR tiene que traer todo lo que hace falta)", (t) => {
  if (!existsSync(join(REPOSITORIO, ".git"))) {
    t.skip("no hay repositorio git aquí: no se puede comprobar lo que ignora el .gitignore");
    return;
  }
  let ignorados;
  try {
    ignorados = execFileSync("git", ["-C", REPOSITORIO, "ls-files", "--others", "--ignored", "--exclude-standard", "--", "servidor"], {
      encoding: "utf8",
    });
  } catch (error) {
    t.skip(`no se pudo preguntar a git (${error.message}): se salta`);
    return;
  }
  const rutas = ignorados.split("\n").filter(Boolean);
  assert.deepEqual(rutas, [], `git se está tragando código del servidor (revisa el .gitignore): ${rutas.join(", ")}`);

  // Y lo que está en `src/` es todo del repositorio: si falta un módulo, `montar` no existe y esto no arranca.
  assert.equal(typeof montar, "function");
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test("el servidor arranca, escucha, contesta /salud, pide firma y se para", async () => {
  const carpeta = carpetaTemporal("atenea-humo-");
  const clave = join(carpeta, "clave");
  writeFileSync(clave, "clave-de-prueba-para-la-firma-puerta-app\n");
  const entorno = {
    ATENEA_ARCHIVOS_RAIZ: join(carpeta, "archivos"),
    ATENEA_ARCHIVOS_INDICE: join(carpeta, "indice", "index.sqlite"),
    ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO: clave,
    ATENEA_ARCHIVOS_ESCUCHA: "127.0.0.1",
    ATENEA_ARCHIVOS_PUERTO: "0",
    ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS: "0",
  };
  const enMarcha = await arrancar({ entorno });
  try {
    const base = `http://127.0.0.1:${enMarcha.direccion.puerto}`;

    const salud = await fetch(`${base}/salud`);
    assert.equal(salud.status, 200);
    const datos = await salud.json();
    assert.equal(datos.estado, "bien");
    assert.equal(datos.app, "archivos");

    const sinFirma = await fetch(`${base}/archivos`);
    assert.equal(sinFirma.status, 401, "sin la firma de la puerta no se atiende nada");

    // Y un escaneo de la carpeta vacía no se cae.
    const resumen = await enMarcha.indice.escanear();
    assert.equal(resumen.total, 0);
  } finally {
    await enMarcha.cerrar();
    borrarCarpeta(carpeta);
  }
});
