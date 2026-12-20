// Atenea · Archivos — el servidor de archivos de Atenea.
// Copyright (C) 2026 los autores de Atenea.
// Licencia: AGPL-3.0 (ver LICENSE en la raíz del repositorio).
//
// El arranque del servidor de Archivos.
//
//   ATENEA_ARCHIVOS_RAIZ=/var/lib/atenea-archivos/archivos \
//   ATENEA_ARCHIVOS_INDICE=/var/lib/atenea-archivos/indice/index.sqlite \
//   ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO=/run/credenciales/archivos-clave \
//   node src/principal.mjs
//
// Las variables están en docs/API.md y en el módulo de NixOS. Los secretos, siempre en archivos (§9).

import { pathToFileURL } from "node:url";
import { cargarConfig, leerExclusiones } from "./config.mjs";
import { abrirIndice } from "./indice/indice.mjs";
import { crearOperaciones } from "./operaciones.mjs";
import { crearEspacios } from "./espacios.mjs";
import { crearEnlaces } from "./enlaces.mjs";
import { crearIdempotencia } from "./idempotencia.mjs";
import { crearApi } from "./api.mjs";
import { crearServidor } from "./servidor.mjs";

export const VERSION = "0.1.0";

/** Monta todas las piezas sin ponerse a escuchar (las pruebas lo usan tal cual, con su propia configuración). */
export function montar(config) {
  const indice = abrirIndice({
    rutaBd: config.indice,
    raiz: config.raiz,
    papeleraDias: config.papeleraDias,
    // La ruta de un JSON (o vacía): se lee aquí, no en la configuración, para que el que monta sin ella no abra nada.
    exclusiones: typeof config.exclusiones === "string" ? leerExclusiones(config.exclusiones) : config.exclusiones,
    esperaHashS: config.esperaHashS,
  });
  const operaciones = crearOperaciones({ indice });
  const espacios = crearEspacios({ config, indice, operaciones });
  const enlaces = crearEnlaces({ indice, config });
  const idempotencia = crearIdempotencia({ indice, config });
  const api = crearApi({ config, indice, operaciones, espacios, enlaces, version: VERSION });
  const servidor = crearServidor({ config, indice, api, enlaces, operaciones, idempotencia, version: VERSION });
  return { config, indice, operaciones, espacios, enlaces, idempotencia, api, servidor };
}

/** Arranca: monta, escucha y deja el escaneo periódico en marcha. */
export async function arrancar({ entorno = process.env } = {}) {
  const config = cargarConfig(entorno);
  if (typeof config.espacios === "string") config.espacios = leerEspacios(config.espacios);
  if (!config.claveFirma) {
    throw new Error("falta ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO: sin la clave de la puerta no se puede comprobar ninguna firma");
  }
  const piezas = montar(config);
  const direccion = await piezas.servidor.escuchar();

  console.log(`archivos ${VERSION}: escuchando en http://${direccion.escucha}:${direccion.puerto}`);
  console.log(`  raíz:    ${config.raiz}`);
  console.log(`  índice:  ${config.indice}`);
  console.log(`  papelera: ${config.papeleraDias} días`);
  if (config.espacios?.length) console.log(`  espacios: ${config.espacios.map((e) => e.id).join(", ")}`);

  // Primer escaneo, y luego cada `escaneoMs`. Nunca dos a la vez (el índice lo impide).
  const escanear = async () => {
    try {
      const resumen = await piezas.indice.escanear();
      if (resumen.nuevos || resumen.cambiados || resumen.movidos || resumen.borrados || resumen.purgados) {
        console.log(
          `escaneo: ${resumen.nuevos} nuevos, ${resumen.cambiados} cambiados, ${resumen.movidos} movidos, ${resumen.borrados} borrados, ${resumen.purgados} purgados`,
        );
      }
    } catch (error) {
      console.error("escaneo: falló", error);
    }
  };
  escanear();
  let temporizador = null;
  if (config.escaneoMs > 0) {
    temporizador = setInterval(escanear, config.escaneoMs);
    temporizador.unref?.();
  }
  const idempotencia = setInterval(() => piezas.idempotencia.limpiar(), 3600 * 1000);
  idempotencia.unref?.();

  // La papelera caduca aunque el escaneo esté apagado (`ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS=0`): la purga también corre
  // por su cuenta, que si no apagar el escaneo apagaba la caducidad de los 30 días.
  const purga = setInterval(() => {
    try {
      const purgados = piezas.indice.purgar();
      if (purgados > 0) console.log(`papelera: ${purgados} purgados`);
    } catch (error) {
      console.error("papelera: falló", error);
    }
  }, 3600 * 1000);
  purga.unref?.();

  const cerrar = async () => {
    if (temporizador) clearInterval(temporizador);
    clearInterval(idempotencia);
    clearInterval(purga);
    await piezas.servidor.cerrar();
    piezas.indice.cerrar();
  };

  return { ...piezas, direccion, cerrar };
}

/** Si se ejecuta directamente (y no se importa desde las pruebas), arranca y se queda. */
const ejecutadoDirectamente = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (ejecutadoDirectamente) {
  try {
    const enMarcha = await arrancar();
    const parar = async (senal) => {
      console.log(`\n${senal}: parando…`);
      await enMarcha.cerrar();
      process.exit(0);
    };
    process.on("SIGTERM", () => parar("SIGTERM"));
    process.on("SIGINT", () => parar("SIGINT"));
  } catch (error) {
    console.error("archivos: no se pudo arrancar:", error.message);
    process.exit(1);
  }
}
