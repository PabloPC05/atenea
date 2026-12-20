// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// La comprobación previa (preflight) de la prueba de integración: dependencias, rutas y opciones, antes de
// clonar, construir o arrancar nada. Junta todos los problemas y cada uno dice cómo arreglarlo.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { partirFuente, rutaArtefacto } from './piezas.mjs';

export const NODE_MINIMO = '22.18.0';
export const PIEZAS = ['puerta', 'comando', 'correo', 'archivos', 'memoria'];

const ARCHIVOS_BASE = {
  puerta: ['package.json', 'puerta/package.json', 'paquetes/contrato/package.json'],
  comando: ['bin/atenea', 'src/cli.ts'],
  correo: ['servidor/servidor.mjs', 'servidor/prueba/imap-juguete.mjs', 'servidor/prueba/smtp-juguete.mjs', 'web/package.json'],
  archivos: ['servidor/src/principal.mjs', 'web/package.json'],
  memoria: ['bin/cli-memoria.mjs', 'package.json'],
};

const COMO_CONSTRUIR = {
  puerta: 'npm install && npm run build en la raíz del monorepo',
  memoria: 'npm install && npm run build en la carpeta de memoria',
  correo: 'npm install && npm run build en su carpeta web',
  archivos: 'npm install && npm run build en su carpeta web',
};

function compararVersiones(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function partesVersion(texto) {
  const coincidencia = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(texto ?? ''));
  return coincidencia ? coincidencia.slice(1, 4).map(Number) : null;
}

export function cumpleVersionNode(version, minima = NODE_MINIMO) {
  const actual = partesVersion(version);
  const requerida = partesVersion(minima);
  return actual !== null && requerida !== null && compararVersiones(actual, requerida) >= 0;
}

export function necesitaNavegador(puntos) {
  if (!puntos) return true;
  const conjunto = puntos instanceof Set ? puntos : new Set([...puntos].map(String));
  return conjunto.has('2') || conjunto.has('9');
}

export function crearSistema({ env = process.env, plataforma = process.platform, home = homedir() } = {}) {
  return {
    versionNode: process.versions.node,
    plataforma,
    home,
    env,
    disponible: (programa) => {
      try {
        const resultado = spawnSync(programa, ['--version'], { env, stdio: 'ignore', timeout: 5000 });
        return !resultado.error && resultado.status === 0;
      } catch {
        return false;
      }
    },
    existe: (ruta) => existsSync(ruta),
    esDirectorio: (ruta) => {
      try {
        return statSync(ruta).isDirectory();
      } catch {
        return false;
      }
    },
    esArchivo: (ruta) => {
      try {
        return statSync(ruta).isFile();
      } catch {
        return false;
      }
    },
    esRepoGit: (ruta) => {
      const resultado = spawnSync('git', ['-C', ruta, 'rev-parse', '--verify', 'HEAD'], { env, stdio: 'ignore' });
      return !resultado.error && resultado.status === 0;
    },
    leerDirectorio: (ruta) => {
      try {
        return readdirSync(ruta);
      } catch {
        return [];
      }
    },
    bibliotecasFaltantes: (ejecutable, rutasBibliotecas = null) => {
      if (plataforma !== 'linux') return [];
      const envLdd = { ...env };
      if (rutasBibliotecas) envLdd.LD_LIBRARY_PATH = rutasBibliotecas;
      const resultado = spawnSync('ldd', [ejecutable], { env: envLdd, encoding: 'utf8' });
      if (resultado.error) return [];
      const texto = `${resultado.stdout ?? ''}\n${resultado.stderr ?? ''}`;
      const faltan = new Set();
      for (const linea of texto.split('\n')) {
        const coincidencia = /^\s*(\S+)\s+=>\s+not found/.exec(linea);
        if (coincidencia) faltan.add(coincidencia[1]);
      }
      return [...faltan];
    },
    importar: (ruta) => import(pathToFileURL(ruta).href),
  };
}

function revisarArbolLocal({ nombre, ruta, fuente, sinConstruir, sistema, errores }) {
  if (!sistema.existe(ruta)) {
    errores.push(
      `${nombre}: no existe la ruta ${ruta} (--${nombre}=${fuente}). Revisa la ruta o pasa --${nombre}=<url>#<rama>.`,
    );
    return { pendiente: false };
  }
  if (!sistema.esDirectorio(ruta)) {
    errores.push(`${nombre}: ${ruta} no es una carpeta (--${nombre}=${fuente}). Pasa la raíz correcta del repositorio.`);
    return { pendiente: false };
  }
  if (sistema.disponible('git') && !sistema.esRepoGit(ruta)) {
    errores.push(
      `${nombre}: ${ruta} no es un repositorio git con un commit (--${nombre}=${fuente}). Usa un clon de git o pásalo como --${nombre}=<url>#<rama>.`,
    );
  }

  for (const relativa of ARCHIVOS_BASE[nombre] ?? []) {
    const archivo = join(ruta, relativa);
    if (!sistema.existe(archivo)) {
      errores.push(
        `${nombre}: falta ${relativa} en ${ruta} (--${nombre}=${fuente}). Comprueba que --${nombre} sea la raíz correcta del repositorio.`,
      );
    }
  }

  const artefacto = rutaArtefacto(nombre, ruta);
  if (artefacto && !sistema.existe(artefacto)) {
    if (sinConstruir) {
      errores.push(
        `${nombre}: falta ${artefacto} y está activo --sin-construir=1. Construye la pieza (${COMO_CONSTRUIR[nombre]}) o quita --sin-construir=1 para que la prueba la construya.`,
      );
      return { pendiente: false };
    }
    return { pendiente: true };
  }
  return { pendiente: false };
}

/**
 * Comprueba las rutas de las piezas (locales, o ya clonadas si se pasa `dir`) y devuelve los errores y las
 * piezas que habrá que construir. No duplica la lógica de construcción: usa `rutaArtefacto` de `piezas.mjs`.
 */
export function comprobarRutasDePiezas({ piezas, sinConstruir = false, sistema = crearSistema() }) {
  const errores = [];
  const pendientes = [];
  const info = {};

  for (const nombre of PIEZAS) {
    const entrada = piezas?.[nombre];
    const fuente = typeof entrada === 'string' ? entrada : entrada?.fuente;
    if (typeof fuente !== 'string' || fuente.trim() === '') {
      errores.push(`${nombre}: falta la fuente (--${nombre}=<ruta|url#rama>).`);
      info[nombre] = { tipo: null, ruta: null, pendiente: false };
      continue;
    }

    const partes = partirFuente(fuente);
    if (partes.tipo === 'git') {
      if (!partes.url.trim() || !partes.ref.trim()) {
        errores.push(`${nombre}: la fuente git «${fuente}» debe ser <url>#<rama o commit> (--${nombre}=${fuente}).`);
      }
      const dir = typeof entrada === 'object' && entrada?.dir ? resolve(entrada.dir) : null;
      if (!dir) {
        const pendiente = !sinConstruir;
        if (pendiente) pendientes.push(nombre);
        info[nombre] = { tipo: 'git', ruta: null, pendiente };
        continue;
      }
      const revisado = revisarArbolLocal({ nombre, ruta: dir, fuente, sinConstruir, sistema, errores });
      if (revisado.pendiente) pendientes.push(nombre);
      info[nombre] = { tipo: 'git', ruta: dir, pendiente: revisado.pendiente };
      continue;
    }

    const revisado = revisarArbolLocal({ nombre, ruta: partes.ruta, fuente, sinConstruir, sistema, errores });
    if (revisado.pendiente) pendientes.push(nombre);
    info[nombre] = { tipo: 'ruta', ruta: partes.ruta, pendiente: revisado.pendiente };
  }

  return { errores, pendientes, info };
}

function directoriosCachePlaywright(sistema) {
  const env = sistema.env ?? process.env;
  const configurada = env.PLAYWRIGHT_BROWSERS_PATH;
  if (configurada !== undefined && configurada !== '') {
    return configurada === '0' ? [] : [resolve(configurada)];
  }
  const home = env.HOME || env.USERPROFILE || sistema.home;
  if (!home) return [];
  if (sistema.plataforma === 'darwin') return [join(home, 'Library', 'Caches', 'ms-playwright')];
  if (sistema.plataforma === 'win32') return [join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'ms-playwright')];
  const dirs = [];
  if (env.XDG_CACHE_HOME) dirs.push(join(env.XDG_CACHE_HOME, 'ms-playwright'));
  dirs.push(join(home, '.cache', 'ms-playwright'));
  return [...new Set(dirs)];
}

function chromiumEnCache(sistema) {
  const buscados = directoriosCachePlaywright(sistema);
  for (const dir of buscados) {
    if (sistema.leerDirectorio(dir).some((entrada) => String(entrada).startsWith('chromium'))) {
      return { encontrado: true, dir, buscados };
    }
  }
  return { encontrado: false, dir: null, buscados };
}

async function comprobarPlaywright({ opciones, info, sinConstruir, sistema, errores }) {
  let modulo = null;
  let pendienteDeInstalar = false;
  const explicito = opciones.playwright;

  if (typeof explicito === 'string' && explicito.trim() !== '') {
    const abs = resolve(explicito);
    const candidato = sistema.esDirectorio(abs) ? join(abs, 'index.js') : abs;
    if (!sistema.existe(candidato)) {
      errores.push(
        `Playwright: no encuentro el módulo indicado en --playwright=${explicito} (busqué ${candidato}). Pasa la carpeta que contiene index.js o instálalo con «npm install» en la web de Archivos.`,
      );
      return null;
    }
    modulo = candidato;
  } else {
    const archivos = info.archivos;
    const rutaArchivos = archivos?.ruta ?? null;
    if (rutaArchivos && !sistema.existe(rutaArchivos)) return null;
    if (!rutaArchivos && sinConstruir) {
      errores.push(
        'Playwright: con una fuente git y --sin-construir=1 no puedo localizar el módulo antes de clonar. Pasa --playwright=<carpeta> o usa una ruta local para --archivos.',
      );
      return null;
    }
    if (rutaArchivos) {
      const base = join(rutaArchivos, 'web', 'node_modules', 'playwright');
      const candidato = join(base, 'index.js');
      if (sistema.existe(candidato)) {
        modulo = candidato;
      } else if (archivos?.pendiente) {
        pendienteDeInstalar = true;
      } else {
        errores.push(
          `Playwright: falta el módulo en ${base} y no hay una compilación pendiente que lo instale. Ejecuta «npm install» en ${join(rutaArchivos, 'web')} o pasa --playwright=<carpeta>.`,
        );
        return null;
      }
    } else if (!archivos?.pendiente) {
      errores.push(
        'Playwright: no encuentro el módulo de Playwright. Ejecuta «npm install» en la web de Archivos o pasa --playwright=<carpeta>.',
      );
      return null;
    } else {
      pendienteDeInstalar = true;
    }
  }

  if (modulo) {
    let cargado;
    try {
      cargado = await sistema.importar(modulo);
    } catch (error) {
      errores.push(
        `Playwright: no pude cargar ${modulo} (${error.message}). Reinstala con «npm install» en la web de Archivos o usa --playwright=<carpeta>.`,
      );
      return null;
    }
    try {
      const chromium = cargado.chromium ?? cargado.default?.chromium;
      if (!chromium?.executablePath) throw new Error('el módulo no exporta chromium.executablePath');
      const ejecutable = chromium.executablePath();
      if (!sistema.existe(ejecutable)) {
        errores.push(
          `Playwright: el módulo está en ${modulo}, pero no encuentro su Chromium en ${ejecutable}. Ejecuta «npx playwright install chromium» y repite la orden.`,
        );
        return null;
      }
      const bibliotecas = opciones.bibliotecas ?? sistema.env?.ATENEA_PRUEBAS_LD_LIBRARY_PATH ?? null;
      const faltan = sistema.bibliotecasFaltantes(ejecutable, bibliotecas);
      if (faltan.length > 0) {
        const lista = faltan.slice(0, 8).join(', ') + (faltan.length > 8 ? `, … (${faltan.length - 8} más)` : '');
        errores.push(
          `Playwright: a Chromium (${ejecutable}) le faltan bibliotecas del sistema: ${lista}. Instálalas o pásalas con --bibliotecas=<rutas separadas por :> (o ATENEA_PRUEBAS_LD_LIBRARY_PATH) y repite la orden.`,
        );
        return null;
      }
      return 'Playwright';
    } catch (error) {
      errores.push(
        `Playwright: no pude localizar su Chromium desde ${modulo} (${error.message}). Ejecuta «npx playwright install chromium» y repite la orden.`,
      );
    }
    return null;
  }

  if (pendienteDeInstalar) {
    const cache = chromiumEnCache(sistema);
    if (cache.encontrado) return 'Playwright';
    const donde = cache.buscados.length > 0 ? cache.buscados.join(', ') : '(sin carpeta de caché configurada)';
    errores.push(
      `Playwright: falta Chromium para cuando se instale el módulo (busqué en ${donde}). Ejecuta «npx playwright install chromium» y repite la orden.`,
    );
    return null;
  }

  return null;
}

function comprobarOpcionesDeRuta({ opciones, sistema, errores }) {
  const { certificado, clave, trabajo, json } = opciones;
  if (Boolean(certificado) !== Boolean(clave)) {
    const falta = certificado ? '--clave' : '--certificado';
    errores.push(`${falta}: --certificado y --clave se pasan juntos para usar un certificado propio. Añade ${falta}=<ruta>.`);
  } else if (certificado && clave) {
    for (const [opcion, ruta] of [
      ['--certificado', certificado],
      ['--clave', clave],
    ]) {
      const abs = resolve(ruta);
      if (!sistema.existe(abs) || !sistema.esArchivo(abs)) {
        errores.push(`${opcion}: no existe el archivo ${abs}. Revisa la ruta o quita --certificado/--clave para usar el certificado de juguete.`);
      }
    }
  }

  if (trabajo) {
    const abs = resolve(trabajo);
    if (sistema.existe(abs) && !sistema.esDirectorio(abs)) {
      errores.push(`--trabajo: ${abs} existe y no es una carpeta. Elige otra ruta o bórrala.`);
    }
  }

  if (json) {
    const abs = resolve(json);
    const padre = dirname(abs);
    if (!sistema.existe(padre)) {
      errores.push(`--json: no existe la carpeta ${padre}. Créala o usa una ruta dentro de una carpeta existente.`);
    } else if (!sistema.esDirectorio(padre)) {
      errores.push(`--json: ${padre} no es una carpeta.`);
    } else if (sistema.existe(abs) && sistema.esDirectorio(abs)) {
      errores.push(`--json: ${abs} es una carpeta; indica un archivo, por ejemplo ${join(abs, 'resultado.json')}.`);
    }
  }
}

export async function comprobarPreflight({
  fuentes,
  puntos = null,
  sinConstruir = false,
  opciones = {},
  sistema = crearSistema(),
} = {}) {
  const errores = [];
  const comprobaciones = [];

  const piezas = Object.fromEntries(PIEZAS.map((nombre) => [nombre, { fuente: fuentes?.[nombre] }]));
  const rutas = comprobarRutasDePiezas({ piezas, sinConstruir, sistema });
  errores.push(...rutas.errores);

  if (!cumpleVersionNode(sistema.versionNode)) {
    errores.push(
      `Node: se necesita ${NODE_MINIMO} o posterior y tienes v${sistema.versionNode}. Instala una versión más reciente y repite la orden.`,
    );
  } else {
    comprobaciones.push(`Node v${sistema.versionNode}`);
  }

  if (!sistema.disponible('node')) {
    errores.push('node: no está en PATH. Añade la carpeta de Node al PATH para que la prueba pueda lanzar sus procesos.');
  }
  const gitDisponible = sistema.disponible('git');
  if (!gitDisponible) {
    errores.push('git: no está en PATH. Instala git (hace falta para registrar los commits de las piezas y sembrar las notas).');
  } else {
    comprobaciones.push('git');
  }

  if (rutas.pendientes.length > 0 && !sinConstruir) {
    if (!sistema.disponible('npm')) {
      errores.push(
        `npm: no está en PATH y hay que construir [${rutas.pendientes.join(', ')}]. Instala npm (viene con Node), o construye esas piezas y repite con --sin-construir=1.`,
      );
    } else {
      comprobaciones.push('npm');
    }
  }

  if (!necesitaNavegador(puntos)) {
    comprobaciones.push('Playwright no necesario para los puntos pedidos');
  } else {
    const resultado = await comprobarPlaywright({ opciones, info: rutas.info, sinConstruir, sistema, errores });
    if (resultado) comprobaciones.push(resultado);
  }

  comprobarOpcionesDeRuta({ opciones, sistema, errores });

  comprobaciones.push('rutas de las 5 piezas');
  return { errores, comprobaciones, info: rutas.info, pendientes: rutas.pendientes };
}

export function formatearErroresPreflight(errores) {
  const cuantos = errores.length === 1 ? '1 problema' : `${errores.length} problemas`;
  return `La comprobación previa (preflight) encontró ${cuantos}:\n${errores.map((error) => `  - ${error}`).join('\n')}\nCorrige lo indicado y repite la orden.\n`;
}

export function resumenPreflight(comprobaciones) {
  return `preflight: todo listo (${comprobaciones.join(' · ')})\n`;
}
