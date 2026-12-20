// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// Las cuatro piezas de la prueba de integración: de dónde salen, cómo se construyen y cómo se arrancan
// **como las arrancaría su paquete** (Node y su entrada, con su configuración de verdad y los secretos en
// archivos, contrato §9), no como las arrancan sus pruebas.

import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { esperar, esperarA, pedir, puertosLibres } from './medio.mjs';

/* ---------------------------------------------------------------------------------------------------------- */
/* Traer las piezas                                                                                            */
/* ---------------------------------------------------------------------------------------------------------- */

/** `url#rama` o una ruta local. Lo local no se toca: se usa tal cual. */
export function partirFuente(fuente) {
  const almohadilla = fuente.lastIndexOf('#');
  if (almohadilla > 0 && !fuente.startsWith('/')) {
    return { tipo: 'git', url: fuente.slice(0, almohadilla), ref: fuente.slice(almohadilla + 1) };
  }
  return { tipo: 'ruta', ruta: resolve(fuente) };
}

async function ejecutar(programa, argumentos, { cwd, env = {}, silencio = true } = {}) {
  return new Promise((resolver, rechazar) => {
    const hijo = spawn(programa, argumentos, {
      cwd,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
      stdio: ['ignore', silencio ? 'pipe' : 'inherit', 'pipe'],
    });
    let salida = '';
    hijo.stdout?.on('data', (trozo) => (salida += trozo));
    hijo.stderr?.on('data', (trozo) => (salida += trozo));
    hijo.on('error', rechazar);
    hijo.on('close', (codigo) => resolver({ codigo, salida }));
  });
}

/**
 * Deja la pieza en el árbol de trabajo: si es un remoto, un clon limpio de su rama; si es una ruta, tal cual.
 * Devuelve la carpeta y el commit con el que se va a probar (lo que va al informe).
 */
export async function prepararPieza({ nombre, fuente, trabajo, clonar = true, log = () => {} }) {
  const partes = partirFuente(fuente);
  let dir;
  if (partes.tipo === 'ruta') {
    dir = partes.ruta;
  } else {
    dir = join(trabajo, 'piezas', nombre);
    if (existsSync(join(dir, '.git'))) {
      log(`· ${nombre}: ya estaba clonado en ${dir}`);
    } else {
      mkdirSync(dirname(dir), { recursive: true });
      const clon = await ejecutar('git', ['clone', '--quiet', '--branch', partes.ref, partes.url, dir]);
      if (clon.codigo !== 0) throw new Error(`No pude clonar ${partes.url} (${partes.ref}): ${clon.salida.trim()}`);
    }
    if (!clonar) log(`· ${nombre}: se usa el clon que ya había`);
  }
  const commit = (await ejecutar('git', ['rev-parse', 'HEAD'], { cwd: dir })).salida.trim();
  const rama = (await ejecutar('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).salida.trim();
  return { nombre, dir, commit, rama, fuente };
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Construir (lo que el Dockerfile o el paquete construyen antes de arrancar)                                   */
/* ---------------------------------------------------------------------------------------------------------- */

async function npm(dir, argumentos, { env = {} } = {}) {
  const resultado = await ejecutar('npm', argumentos, { cwd: dir, env });
  if (resultado.codigo !== 0) {
    throw new Error(`npm ${argumentos.join(' ')} falló en ${dir}:\n${resultado.salida.slice(-4000)}`);
  }
  return resultado;
}

const ARTEFACTOS = {
  puerta: ['puerta', 'dist', 'main.js'],
  memoria: ['dist', 'cli.js'],
  correo: ['web', 'dist', 'index.html'],
  archivos: ['web', 'dist', 'index.html'],
};

export function rutaArtefacto(nombre, dir) {
  const partes = ARTEFACTOS[nombre];
  return partes ? join(dir, ...partes) : null;
}

export function necesitaConstruccion(nombre, dir) {
  const artefacto = rutaArtefacto(nombre, dir);
  return artefacto !== null && !existsSync(artefacto);
}

/** Compila lo que haga falta, y solo lo que haga falta. Una compilación pesada a la vez (contrato §11). */
export async function construirPiezas(piezas, { log = () => {}, sinConstruir = false } = {}) {
  if (sinConstruir) {
    log('· construcción saltada (--sin-construir)');
    return;
  }

  const puerta = piezas.puerta;
  if (necesitaConstruccion('puerta', puerta.dir)) {
    log(`· puerta (${puerta.commit.slice(0, 7)}): npm install y build`);
    if (!existsSync(join(puerta.dir, 'node_modules'))) {
      await npm(puerta.dir, ['install', '--no-audit', '--no-fund']);
    }
    await npm(puerta.dir, ['run', 'build']);
  }

  const memoria = piezas.memoria;
  if (necesitaConstruccion('memoria', memoria.dir)) {
    log(`· memoria (${memoria.commit.slice(0, 7)}): npm install y build`);
    if (!existsSync(join(memoria.dir, 'node_modules'))) {
      await npm(memoria.dir, ['install', '--no-audit', '--no-fund']);
    }
    await npm(memoria.dir, ['run', 'build']);
  }

  for (const nombre of ['correo', 'archivos']) {
    const pieza = piezas[nombre];
    const web = join(pieza.dir, 'web');
    if (necesitaConstruccion(nombre, pieza.dir)) {
      log(`· ${nombre} (${pieza.commit.slice(0, 7)}): la web, npm install y build`);
      if (!existsSync(join(web, 'node_modules'))) {
        await npm(web, ['install', '--no-audit', '--no-fund']);
      }
      await npm(web, ['run', 'build']);
    }
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* La configuración y los secretos (archivos, nunca variables con el secreto dentro)                            */
/* ---------------------------------------------------------------------------------------------------------- */

// Los del contrato (§3) y, además, el del proxy de juguete: hace falta un nombre y un puerto para que el
// navegador pueda registrar passkeys (`https://atenea.ejemplo.com:<puerto>`), y el origen de la puerta lleva
// el puerto tal cual para que el `origin` de WebAuthn cuadre con el que manda el navegador.
export const PUERTOS_DEL_CONTRATO = { puerta: 8790, correo: 8791, archivos: 8792, memoria: 8781, memoriaMcp: 8782, proxy: 8443 };

/**
 * Los puertos de esta ejecución. Son un objeto que se queda como está: `elegirPuertos` cambia sus valores y los que
 * lo importaron los ven.
 */
export const PUERTOS = { ...PUERTOS_DEL_CONTRATO };

/** El origen público de esta instalación de juguete: el que va en la puerta, en Archivos y en Correo. */
export let ORIGEN = `https://atenea.ejemplo.com:${PUERTOS.proxy}`;

/**
 * Elige los puertos: los del contrato (`libres: false`) o, por defecto, unos que el sistema da libres, porque en la
 * máquina trabajan otros a la vez y los 879x fijos se pisarían. Hay que llamarla antes de escribir ninguna
 * configuración.
 */
export async function elegirPuertos({ libres = true } = {}) {
  if (libres) {
    const nombres = Object.keys(PUERTOS_DEL_CONTRATO);
    const dados = await puertosLibres(nombres.length);
    nombres.forEach((nombre, i) => {
      PUERTOS[nombre] = dados[i];
    });
  } else {
    Object.assign(PUERTOS, PUERTOS_DEL_CONTRATO);
  }
  ORIGEN = `https://atenea.ejemplo.com:${PUERTOS.proxy}`;
  return { ...PUERTOS };
}

/** Una clave compartida: 32 bytes al azar en hexadecimal, en un archivo 0600. */
function claveEnArchivo(ruta) {
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
  chmodSync(ruta, 0o600);
  return ruta;
}

/** La `.p8` de APNs de juguete: una clave EC en PKCS#8, que es lo que lee la puerta. */
function claveApns(ruta) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  writeFileSync(ruta, pem, { mode: 0o600 });
  chmodSync(ruta, 0o600);
  return ruta;
}

/**
 * Escribe todo lo que necesitan las piezas: claves compartidas, la `.p8`, los juguetes de fuera, la
 * configuración de la puerta, el catálogo de cuentas de Correo y el `config.toml` de la memoria (con su
 * escucha de Atenea encendida y una carpeta de notas de juguete).
 */
export async function prepararInstalacion({ trabajo, piezas, juguetes, log = () => {} }) {
  const claves = join(trabajo, 'claves');
  const datos = join(trabajo, 'datos');
  const registro = join(trabajo, 'registro');
  for (const carpeta of [claves, datos, registro]) mkdirSync(carpeta, { recursive: true });

  const rutaClave = {
    correo: claveEnArchivo(join(claves, 'correo.clave')),
    archivos: claveEnArchivo(join(claves, 'archivos.clave')),
    memoria: claveEnArchivo(join(claves, 'memoria.clave')),
  };
  const claveAvisos = claveApns(join(claves, 'apns.p8'));

  // --- Correo: su carpeta de datos, el catálogo de cuentas y el secreto de la cuenta (0600 en su carpeta) ---
  const datosCorreo = join(datos, 'correo');
  const secretosCorreo = join(datosCorreo, 'secretos');
  mkdirSync(secretosCorreo, { recursive: true, mode: 0o700 });
  const contrasenaImap = 'contrasena-de-juguete';
  writeFileSync(join(secretosCorreo, 'cuenta-ana.clave'), contrasenaImap, { mode: 0o600 });
  const catalogo = {
    version: 1,
    cuentas: [
      {
        id: 'aaaa0001',
        correo: 'ana@ejemplo.com',
        tipo: 'imap',
        nombre: 'Ana (IMAP de juguete)',
        remitentes: [{ name: 'Ana', address: 'ana@ejemplo.com' }],
        config: {
          imap: { host: '127.0.0.1', puerto: juguetes.imap.puerto, tls: false, usuario: 'ana@ejemplo.com', clave: { fichero: 'cuenta-ana.clave' } },
          // El SMTP de juguete es en claro: `exigirTls: false` es el interruptor que Correo tiene para pruebas (por defecto
          // un envío exige TLS y falla si el servidor no lo ofrece).
          smtp: { host: '127.0.0.1', puerto: juguetes.smtp.puerto, tls: false, exigirTls: false },
        },
      },
    ],
  };
  const rutaCatalogo = join(datosCorreo, 'cuentas.json');
  writeFileSync(rutaCatalogo, `${JSON.stringify(catalogo, null, 2)}\n`, { mode: 0o600 });

  // --- Archivos: la carpeta raíz, el índice y la web construida ---
  const datosArchivos = join(datos, 'archivos');
  mkdirSync(join(datosArchivos, 'archivos'), { recursive: true });
  mkdirSync(join(datosArchivos, 'indice'), { recursive: true });

  // --- La memoria: su carpeta, el repo de notas de juguete y el config.toml con `[atenea]` ---
  const datosMemoria = join(datos, 'memoria');
  const repoNotas = join(datosMemoria, 'repo');
  mkdirSync(repoNotas, { recursive: true });
  await sembrarNotas(repoNotas);
  const configMemoria = join(datosMemoria, 'config.toml');
  await writeFile(
    configMemoria,
    [
      `data_dir = "${datosMemoria}"`,
      'branch = "main"',
      'author_domain = "ejemplo.com"',
      'log_level = "info"',
      '',
      '[listen]',
      'address = "127.0.0.1"',
      `port = ${PUERTOS.memoriaMcp}`,
      '',
      '# La escucha de Atenea (contrato §3), encendida: es la que está detrás de la puerta.',
      '[atenea]',
      `key_file = "${rutaClave.memoria}"`,
      'address = "127.0.0.1"',
      `port = ${PUERTOS.memoria}`,
      '',
    ].join('\n'),
  );

  // --- La puerta: su configuración con el origen, las cuatro apps y los avisos ---
  const datosPuerta = join(datos, 'puerta');
  mkdirSync(datosPuerta, { recursive: true });
  const configPuerta = {
    escucha: '127.0.0.1',
    puerto: PUERTOS.puerta,
    datos: datosPuerta,
    origen: ORIGEN,
    apps: [
      // Lo público de cada app, como en `puerta.ejemplo.json`: la vuelta del consentimiento de Correo y los enlaces
      // compartidos de Archivos (con `PUT`, para los de subida).
      {
        nombre: 'correo',
        url: `http://127.0.0.1:${PUERTOS.correo}`,
        claveArchivo: rutaClave.correo,
        rutasPublicas: ['/api/v1/correo/oauth/volver'],
      },
      {
        nombre: 'archivos',
        url: `http://127.0.0.1:${PUERTOS.archivos}`,
        claveArchivo: rutaClave.archivos,
        rutasPublicas: [{ ruta: '/api/v1/archivos/compartido/*', metodos: ['GET', 'HEAD', 'PUT'] }, '/archivos/compartido/*'],
      },
      { nombre: 'memoria', url: `http://127.0.0.1:${PUERTOS.memoria}`, claveArchivo: rutaClave.memoria },
    ],
    avisos: {
      claveArchivo: claveAvisos,
      equipo: 'EQUIPO0001',
      keyId: 'LLAVE00001',
      tema: 'com.ejemplo.atenea',
      entorno: 'desarrollo',
      // El APNs de juguete, en 127.0.0.1 (contrato §11: nada contra Apple).
      urlBase: juguetes.apns.urlBase,
    },
  };
  const rutaConfigPuerta = join(datosPuerta, 'puerta.json');
  await writeFile(rutaConfigPuerta, `${JSON.stringify(configPuerta, null, 2)}\n`);

  return {
    claves: rutaClave,
    claveAvisos,
    datos: { puerta: datosPuerta, correo: datosCorreo, archivos: datosArchivos, memoria: datosMemoria },
    config: { puerta: rutaConfigPuerta, memoria: configMemoria },
    catalogo: rutaCatalogo,
    repoNotas,
    registro,
    datosCorreo,
  };
}

/** La memoria necesita un repo de notas que ya exista: uno de juguete, con `memory.toml` y cuatro notas. */
async function sembrarNotas(repo) {
  const git = (argumentos) => ejecutar('git', argumentos, { cwd: repo });
  // Si ya hay un repo con su primer commit (se está repitiendo la prueba en la misma carpeta), se deja como está.
  const ya = await git(['rev-parse', '--verify', 'HEAD']);
  if (ya.codigo === 0) return;
  await git(['init', '--quiet', '--initial-branch=main']);
  await git(['config', 'user.name', 'Semilla']);
  await git(['config', 'user.email', 'semilla@ejemplo.com']);
  const archivos = {
    'memory.toml': [
      '[folders]',
      'allowed = ["yo", "personas", "temas", "proyectos", "archivo"]',
      'archive = "archivo"',
      'index_full = ["yo"]',
      '',
      '[notes]',
      'superseded_field = "sustituida_por"',
      '',
    ].join('\n'),
    'yo/yo.md': '---\nname: Yo\ndescription: Quién soy y lo que llevo\n---\n# Yo\n\nPersona de ejemplo de la instalación de juguete. La tasa de la matrícula la miro en la nota de la universidad.\n',
    'temas/universidad.md':
      '---\nname: Universidad\ndescription: La carrera y la tasa de la matrícula\n---\n# Universidad\n\nLa tasa de la matrícula del curso se paga en octubre.\n',
    'proyectos/atenea.md':
      '---\nname: Atenea\ndescription: Lo que llevo de la suite\n---\n# Atenea\n\nLa memoria es una capa invisible: los agentes la escriben cuando se les pide.\n',
    'personas/ana.md': '---\nname: Ana\ndescription: Amiga de la facultad\n---\n# Ana\n\nNos escribimos por correo; la tasa de la matrícula la comentamos en una nota.\n',
  };
  for (const [ruta, contenido] of Object.entries(archivos)) {
    const absoluta = join(repo, ...ruta.split('/'));
    await mkdir(dirname(absoluta), { recursive: true });
    await writeFile(absoluta, contenido);
  }
  await git(['add', '-A']);
  const commit = await git(['commit', '--quiet', '-m', 'Notas de juguete de la prueba de integración']);
  if (commit.codigo !== 0) throw new Error(`No pude sembrar el repo de notas: ${commit.salida}`);
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Arrancar y parar                                                                                            */
/* ---------------------------------------------------------------------------------------------------------- */

/** Arranca un proceso, le lleva el registro a un archivo y guarda su PID para no matar a nadie más. */
export function arrancar(nombre, programa, argumentos, { cwd, env = {}, registro, log = () => {} }) {
  const rutaRegistro = join(registro, `${nombre}.log`);
  const descriptor = openSync(rutaRegistro, 'a');
  const hijo = spawn(programa, argumentos, {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: process.env.LANG ?? 'C.UTF-8',
      ...env,
    },
    stdio: ['ignore', descriptor, descriptor],
  });
  log(`· ${nombre}: pid ${hijo.pid}, registro en ${rutaRegistro}`);
  const proceso = {
    nombre,
    hijo,
    pid: hijo.pid,
    registro: rutaRegistro,
    salida: () => leerRegistro(rutaRegistro),
    vivo: () => hijo.exitCode === null && hijo.signalCode === null,
  };
  hijo.on('exit', (codigo, senal) => {
    proceso.codigoSalida = codigo;
    proceso.senalSalida = senal;
  });
  return proceso;
}

function leerRegistro(ruta) {
  try {
    return readFileSync(ruta, 'utf8');
  } catch {
    return '';
  }
}

/** Para el proceso y espera a que se vaya; si no se va, lo mata. Solo con el PID que se lanzó aquí. */
export async function parar(proceso, { plazoMs = 10_000 } = {}) {
  if (!proceso || proceso.hijo.exitCode !== null || proceso.hijo.signalCode !== null) return;
  proceso.hijo.kill('SIGTERM');
  const fin = Date.now() + plazoMs;
  while (Date.now() < fin) {
    if (proceso.hijo.exitCode !== null || proceso.hijo.signalCode !== null) return;
    await esperar(100);
  }
  proceso.hijo.kill('SIGKILL');
  await esperar(200);
}

/** Arranca las cuatro piezas con su configuración de verdad y espera a que cada una conteste. */
export async function arrancarPiezas({ piezas, instalacion, registro, log = () => {} }) {
  const procesos = {};

  procesos.memoria = arrancar('memoria', 'node', ['bin/cli-memoria.mjs', 'serve', '--config', instalacion.config.memoria], {
    cwd: piezas.memoria.dir,
    registro,
    log,
  });
  procesos.correo = arrancar('correo', 'node', ['servidor.mjs'], {
    cwd: join(piezas.correo.dir, 'servidor'),
    env: {
      ATENEA_CORREO_DATOS: instalacion.datosCorreo,
      ATENEA_CORREO_CUENTAS: instalacion.catalogo,
      ATENEA_CLAVE_PUERTA: instalacion.claves.correo,
      ATENEA_CORREO_PUERTO: String(PUERTOS.correo),
      ATENEA_CORREO_HOST: '127.0.0.1',
      ATENEA_URL: ORIGEN,
      // Cada cuánto mira el buzón: con el IDLE del proveedor de juguete no hace falta más, y así la prueba
      // no espera cinco minutos a ver un correo nuevo.
      ATENEA_CORREO_CADA_IMAP: '3000',
      // El reloj de los envíos retenidos (los de «deshacer»): cada segundo, para no esperar de más.
      ATENEA_CORREO_ENVIOS: '1000',
      ATENEA_CORREO_RETENCION: '0',
      ATENEA_CORREO_WEB: join(piezas.correo.dir, 'web', 'dist'),
    },
    registro,
    log,
  });
  procesos.archivos = arrancar('archivos', 'node', ['--disable-warning=ExperimentalWarning', 'src/principal.mjs'], {
    cwd: join(piezas.archivos.dir, 'servidor'),
    env: {
      ATENEA_ARCHIVOS_RAIZ: join(instalacion.datos.archivos, 'archivos'),
      ATENEA_ARCHIVOS_INDICE: join(instalacion.datos.archivos, 'indice', 'index.sqlite'),
      ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO: instalacion.claves.archivos,
      ATENEA_ARCHIVOS_PUERTO: String(PUERTOS.archivos),
      ATENEA_ARCHIVOS_ESCUCHA: '127.0.0.1',
      ATENEA_ARCHIVOS_WEB: join(piezas.archivos.dir, 'web', 'dist'),
      ATENEA_ARCHIVOS_URL_PUBLICA: ORIGEN,
    },
    registro,
    log,
  });
  procesos.puerta = arrancar('puerta', 'node', ['puerta/dist/main.js'], {
    cwd: piezas.puerta.dir,
    env: { ATENEA_CONFIG: instalacion.config.puerta },
    registro,
    log,
  });

  return procesos;
}

/** Espera a que la puerta y las tres apps contesten en su puerto del contrato. */
export async function esperarArranque({ procesos, puertos = PUERTOS, plazoMs = 90_000, log = () => {} }) {
  const esperanzas = [
    ['puerta', `http://127.0.0.1:${puertos.puerta}/salud`],
    ['correo', `http://127.0.0.1:${puertos.correo}/salud`],
    ['archivos', `http://127.0.0.1:${puertos.archivos}/salud`],
    ['memoria', `http://127.0.0.1:${puertos.memoria}/salud`],
  ];
  for (const [nombre, url] of esperanzas) {
    const proceso = procesos[nombre];
    try {
      await esperarA(
        async () => {
          if (proceso && !proceso.vivo()) {
            throw new Error(`«${nombre}» se murió: ${proceso.salida().slice(-1500)}`);
          }
          try {
            // 200 o 401: las dos cosas dicen que el HTTP está en pie.
            const respuesta = await pedir(url, { plazoMs: 2000 });
            return respuesta.estado === 200 || respuesta.estado === 401;
          } catch {
            return false;
          }
        },
        { plazoMs, cadaMs: 300, que: `que «${nombre}» conteste en ${url}` },
      );
      log(`· ${nombre}: en pie`);
    } catch (error) {
      throw new Error(`No arrancó «${nombre}»: ${error.message}`);
    }
  }
}

/** El código del primer arranque, que la puerta dice una sola vez en su registro. */
export function codigoDeArranque(registro) {
  const coincidencia = /([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(registro);
  return coincidencia ? coincidencia[1] : null;
}

export const __dirname = dirname(fileURLToPath(import.meta.url));
