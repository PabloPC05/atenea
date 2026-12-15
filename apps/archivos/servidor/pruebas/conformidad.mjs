#!/usr/bin/env node
// Pasar la batería de conformidad de la puerta contra este servidor.
//
// La batería vive en el repo `atenea` (`paquetes/contrato/`), y a día de hoy todavía no está escrita: este guion está
// preparado para cuando lo esté. Qué hace:
//
//   1. Busca la batería: en `--contrato <carpeta>`, o en `ATENEA_CONTRATO`, o en un `../atenea/paquetes/contrato` (el
//      repo de al lado, como está en una máquina de desarrollo).
//   2. Monta este servidor con una carpeta temporal y una clave de usar y tirar, en un puerto libre de 127.0.0.1.
//   3. Le pasa a la batería, por el entorno, cómo llegar:
//         ATENEA_ARCHIVOS_URL      la dirección del servidor (http://127.0.0.1:<puerto>)
//         ATENEA_ARCHIVOS_CLAVE    la clave compartida con la que firmar las peticiones
//         ATENEA_ARCHIVOS_RAIZ     la carpeta de los archivos (por si la batería quiere mirar en el disco)
//   4. Lanza la batería (`npm test` si tiene `package.json`; si no, `node --test` sobre sus `.mjs`) y devuelve su código.
//
// Si la batería no está, no es un fallo: lo dice, cuenta lo que hay que hacer y sale con 0. Mientras tanto, la batería
// propia (`pruebas/contrato.test.mjs`, que se pasa con `npm run pruebas`) comprueba lo mismo por secciones.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { montar } from "../src/principal.mjs";

const AQUI = dirname(dirname(fileURLToPath(import.meta.url)));
const CLAVE = randomBytes(32).toString("base64url");

const AYUDA = `conformidad: pasa la batería de conformidad de la puerta contra este servidor.

  node pruebas/conformidad.mjs [--contrato <carpeta>] [--verbose]

  --contrato  dónde está la batería (paquetes/contrato del repo atenea). También vale ATENEA_CONTRATO.
              Si no se dice, se busca en ../atenea/paquetes/contrato y en ../../atenea/paquetes/contrato.

Mientras la batería no exista, esto solo lo dice y sale bien. La batería propia está en pruebas/contrato.test.mjs.
`;

function argumentos(argv) {
  const salida = { verbose: false, contrato: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") salida.ayuda = true;
    else if (a === "--verbose" || a === "-v") salida.verbose = true;
    else if (a === "--contrato") {
      salida.contrato = argv[++i] ?? null;
      if (!salida.contrato) throw new Error("falta la carpeta de --contrato");
    } else throw new Error(`no entiendo «${a}»`);
  }
  return salida;
}

/** Dónde está la batería, si está. */
function buscarBateria(indicada) {
  const candidatos = [
    indicada,
    process.env.ATENEA_CONTRATO,
    resolve(AQUI, "..", "..", "atenea", "paquetes", "contrato"),
    resolve(AQUI, "..", "..", "..", "atenea", "paquetes", "contrato"),
    resolve(AQUI, "..", "atenea", "paquetes", "contrato"),
  ].filter(Boolean);
  for (const candidato of candidatos) {
    if (!existsSync(candidato)) continue;
    if (!statSync(candidato).isDirectory()) continue;
    return { carpeta: candidato };
  }
  return null;
}

/** Cómo se lanza la batería: con npm si tiene package.json; si no, node --test sobre sus propios archivos. */
function comoLanzarla(carpeta) {
  if (existsSync(join(carpeta, "package.json"))) {
    return { orden: "npm", argumentos: ["test", "--silent"], cwd: carpeta };
  }
  return { orden: process.execPath, argumentos: ["--test", "--disable-warning=ExperimentalWarning"], cwd: carpeta };
}

async function principal() {
  let opciones;
  try {
    opciones = argumentos(process.argv.slice(2));
  } catch (error) {
    console.error(`conformidad: ${error.message}\n\n${AYUDA}`);
    return 2;
  }
  if (opciones.ayuda) {
    process.stdout.write(AYUDA);
    return 0;
  }

  const bateria = buscarBateria(opciones.contrato);
  if (!bateria) {
    console.log("conformidad: la batería de conformidad de la puerta todavía no está.");
    console.log("");
    console.log("  Se espera en `paquetes/contrato/` del repo `atenea`. Cuando esté, se pasa así:");
    console.log("");
    console.log("    node pruebas/conformidad.mjs --contrato <ruta a atenea/paquetes/contrato>");
    console.log("");
    console.log("  y esta es la interfaz que se le da (lo que tiene que leer la batería):");
    console.log("    ATENEA_ARCHIVOS_URL      la dirección del servidor de juguete");
    console.log("    ATENEA_ARCHIVOS_CLAVE    la clave con la que firmar las peticiones de la puerta");
    console.log("    ATENEA_ARCHIVOS_RAIZ     la carpeta de los archivos que sirve");
    console.log("");
    console.log("  Mientras tanto, la batería propia (pruebas/contrato.test.mjs) comprueba el contrato por secciones:");
    console.log("");
    console.log("    npm run pruebas");
    console.log("");
    return 0;
  }

  // El servidor de juguete: una carpeta temporal, un puerto libre y una clave de usar y tirar.
  const carpeta = mkdtempSync(join(tmpdir(), "atenea-conformidad-"));
  const config = {
    raiz: join(carpeta, "archivos"),
    indice: join(carpeta, "indice", "index.sqlite"),
    metadatos: ".atenea",
    escucha: "127.0.0.1",
    puerto: 0,
    urlPublica: "https://atenea.ejemplo.com",
    claveFirma: CLAVE,
    maxSubida: 1024 * 1024 * 1024,
    maxTrozo: 16 * 1024 * 1024,
    maxEnlace: 100 * 1024 * 1024,
    papeleraDias: 30,
    escaneoMs: 0,
    idempotenciaMs: 24 * 3600 * 1000,
    maxTexto: 100_000,
    exclusiones: "",
    esperaHashS: 0,
  };
  const piezas = montar(config);
  const { puerto } = await piezas.servidor.escuchar();
  console.log(`conformidad: el servidor está en http://127.0.0.1:${puerto}`);
  console.log(`conformidad: la batería está en ${bateria.carpeta}`);

  try {
    const { orden, argumentos: lista, cwd } = comoLanzarla(bateria.carpeta);
    const codigo = await new Promise((bien) => {
      const hijo = spawn(orden, lista, {
        cwd,
        stdio: opciones.verbose ? "inherit" : ["ignore", "inherit", "inherit"],
        env: {
          ...process.env,
          ATENEA_ARCHIVOS_URL: `http://127.0.0.1:${puerto}`,
          ATENEA_ARCHIVOS_CLAVE: CLAVE,
          ATENEA_ARCHIVOS_RAIZ: config.raiz,
        },
      });
      hijo.on("error", (error) => {
        console.error(`conformidad: no se pudo lanzar la batería: ${error.message}`);
        bien(1);
      });
      hijo.on("close", (codigoDeSalida) => bien(codigoDeSalida ?? 1));
    });
    if (codigo === 0) console.log("conformidad: la batería ha pasado.");
    else console.error(`conformidad: la batería ha fallado (código ${codigo}).`);
    return codigo;
  } finally {
    await piezas.servidor.cerrar();
    piezas.indice.cerrar();
    rmSync(carpeta, { recursive: true, force: true });
  }
}

process.exitCode = await principal();
