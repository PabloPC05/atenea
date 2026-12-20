#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// La prueba de integración de la fase 1: levanta las piezas de verdad, juntas, en 127.0.0.1, y comprueba que
// casan (contrato v0.6). Lo único que se imita es lo de fuera: los proveedores de correo, Apple (un APNs de
// juguete) y el proxy con HTTPS. Nada contra servicios reales.
//
//   node pruebas/integracion/integracion.mjs --puerta=<url#rama|ruta> --correo=… --archivos=… --memoria=…
//
// El README de esta carpeta cuenta las opciones, qué hace cada punto y qué hace falta en la máquina.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  cargarJuguetesDeCorreo,
  escucharEventos,
  esperar,
  esperarA,
  levantarApnsJuguete,
  levantarProxyHttps,
  mensajeDeJuguete,
  pedir,
  pedirCrudo,
} from './medio.mjs';
import { generarCertificado } from './certificado-juguete.mjs';
import { ampliacion } from './ampliacion.mjs';
import {
  ORIGEN,
  PUERTOS,
  arrancarPiezas,
  codigoDeArranque,
  construirPiezas,
  elegirPuertos,
  esperarArranque,
  parar,
  prepararInstalacion,
  prepararPieza,
  __dirname,
} from './piezas.mjs';
import {
  comprobarPreflight,
  comprobarRutasDePiezas,
  formatearErroresPreflight,
  resumenPreflight,
} from './preflight.mjs';

/* ---------------------------------------------------------------------------------------------------------- */
/* Argumentos                                                                                                  */
/* ---------------------------------------------------------------------------------------------------------- */

const REPOS = {
  atenea: 'https://github.com/PabloPC05/atenea.git',
  correo: 'https://github.com/PabloPC05/atenea-correo.git',
  archivos: 'https://github.com/PabloPC05/atenea-archivos.git',
  memoria: 'https://github.com/PabloPC05/atenea-memoria.git',
};

// El monorepo ya trae todas las piezas: por defecto se usan las rutas locales (no se clona nada), y cada pieza
// puede seguir dándose como `url#rama` para probar, por ejemplo, una rama que aún no está integrada.
const RAIZ = resolve(__dirname, '..', '..');

const POR_DEFECTO = {
  puerta: RAIZ,
  comando: join(RAIZ, 'cli'),
  correo: join(RAIZ, 'apps', 'correo'),
  archivos: join(RAIZ, 'apps', 'archivos'),
  memoria: join(RAIZ, 'apps', 'memoria'),
};

function leerArgumentos(argumentos) {
  const opciones = {};
  const sueltos = [];
  for (const argumento of argumentos) {
    const coincidencia = /^--([^=]+)(?:=(.*))?$/.exec(argumento);
    if (!coincidencia) {
      sueltos.push(argumento);
      continue;
    }
    const [, clave, valor] = coincidencia;
    opciones[clave] = valor ?? '1';
  }
  return { opciones, sueltos };
}

const { opciones, sueltos } = leerArgumentos(process.argv.slice(2));

if (opciones.ayuda || opciones.help || sueltos.includes('-h')) {
  process.stdout.write(`${readFileSync(join(__dirname, 'README.md'), 'utf8')}\n`);
  process.exit(0);
}

if (opciones.playwright) opciones.playwright = resolve(opciones.playwright);

const PIEZAS = {
  puerta: opciones.puerta ?? POR_DEFECTO.puerta,
  comando: opciones.comando ?? POR_DEFECTO.comando,
  correo: opciones.correo ?? POR_DEFECTO.correo,
  archivos: opciones.archivos ?? POR_DEFECTO.archivos,
  memoria: opciones.memoria ?? POR_DEFECTO.memoria,
};
const PUNTOS = opciones.puntos ? new Set(String(opciones.puntos).split(',').map((p) => p.trim())) : null;
const CONSERVAR = opciones.conservar === '1' || opciones.conservar === 'true';
const SIN_CONSTRUIR = opciones['sin-construir'] === '1';
const SOLO_COMPROBAR = opciones['solo-comprobar'] === '1' || opciones['solo-comprobar'] === 'true';
const SALIDA_JSON = opciones.json ?? null;
// Por defecto, puertos que da el sistema (en la máquina trabajan otros a la vez); `--puertos=contrato` pide los 879x.
const PUERTOS_LIBRES = opciones.puertos !== 'contrato';

const preflight = await comprobarPreflight({
  fuentes: PIEZAS,
  puntos: PUNTOS,
  sinConstruir: SIN_CONSTRUIR,
  opciones,
});
const LISTO = preflight.errores.length === 0;
if (LISTO) process.stdout.write(resumenPreflight(preflight.comprobaciones));

/* ---------------------------------------------------------------------------------------------------------- */
/* El informe de la prueba                                                                                     */
/* ---------------------------------------------------------------------------------------------------------- */

const resultados = [];
let puntoActual = 'preparación';

function apuntar(nombre, estado, detalle = '') {
  resultados.push({ punto: puntoActual, nombre, estado, detalle });
  const marca = estado === 'bien' ? 'bien ' : estado === 'mal' ? 'MAL  ' : 'no se pudo';
  process.stdout.write(`  ${marca} · ${nombre}${detalle ? `\n         ${detalle}` : ''}\n`);
}
const bien = (nombre, detalle) => apuntar(nombre, 'bien', detalle);
const mal = (nombre, detalle) => apuntar(nombre, 'mal', detalle);
const noSePudo = (nombre, detalle) => apuntar(nombre, 'no se pudo', detalle);

function seccion(titulo) {
  puntoActual = titulo;
  process.stdout.write(`\n== ${titulo}\n`);
}

const log = (linea) => process.stdout.write(`${linea}\n`);

/* ---------------------------------------------------------------------------------------------------------- */
/* Utilidades de la prueba                                                                                     */
/* ---------------------------------------------------------------------------------------------------------- */

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** La clave de un agente (o de un dispositivo) para `Authorization: Bearer`. */
const conClave = (clave, extra = {}) => ({ Authorization: `Bearer ${clave}`, ...extra });

/** Una llamada a la puerta con la clave de un agente. */
async function porLaPuerta(ruta, { clave, metodo = 'GET', cuerpo = null, cabeceras = {}, plazoMs = 60_000, base } = {}) {
  const url = `${base ?? `http://127.0.0.1:${PUERTOS.puerta}`}${ruta}`;
  return pedir(url, { metodo, cuerpo, cabeceras: clave ? conClave(clave, cabeceras) : cabeceras, plazoMs });
}

/** Un hijo, sin bloquear el bucle de eventos (los juguetes de fuera viven aquí dentro). */
function ejecutar(programa, argumentos, { cwd, env = {}, entrada = null, plazoMs = 180_000 } = {}) {
  return new Promise((resolver) => {
    const hijo = spawn(programa, argumentos, { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
    let salida = '';
    let errores = '';
    const temporizador = setTimeout(() => hijo.kill('SIGKILL'), plazoMs);
    hijo.stdout.on('data', (trozo) => (salida += trozo));
    hijo.stderr.on('data', (trozo) => (errores += trozo));
    hijo.on('error', (error) => {
      clearTimeout(temporizador);
      resolver({ codigo: -1, salida, errores: `${errores}${error.message}` });
    });
    hijo.on('close', (codigo) => {
      clearTimeout(temporizador);
      resolver({ codigo, salida, errores });
    });
    if (entrada !== null) hijo.stdin.end(entrada);
    else hijo.stdin.end();
  });
}

async function ejecutarComando(piezas, { clave, entorno = {}, argumentos = [] }) {
  const carpeta = piezas.comando.dir;
  const resultado = await ejecutar('node', [join(carpeta, 'bin', 'atenea'), ...argumentos], {
    cwd: piezas.comando.dir,
    env: {
      ATENEA_URL: `http://127.0.0.1:${PUERTOS.puerta}`,
      ATENEA_CLAVE_ARCHIVO: clave,
      ATENEA_PLAZO: '60000',
      ...entorno,
    },
  });
  return { codigo: resultado.codigo, salida: resultado.salida.trim(), errores: resultado.errores.trim() };
}

/* ---------------------------------------------------------------------------------------------------------- */
/* El guion                                                                                                    */
/* ---------------------------------------------------------------------------------------------------------- */

const trabajo = LISTO && !SOLO_COMPROBAR ? (opciones.trabajo ? resolve(opciones.trabajo) : mkdtempSync(join(tmpdir(), 'atenea-integracion-'))) : null;
if (trabajo) mkdirSync(trabajo, { recursive: true });

const piezas = {};
const procesos = {};
let juguetes = null;
let proxy = null;
let instalacion = null;

async function preparar() {
  seccion('preparación: las piezas y lo que se imita de fuera');
  log(`· árbol de trabajo: ${trabajo}`);
  await elegirPuertos({ libres: PUERTOS_LIBRES });
  log(`· puertos (${PUERTOS_LIBRES ? 'libres, los dio el sistema' : 'los del contrato'}): puerta ${PUERTOS.puerta}, correo ${PUERTOS.correo}, archivos ${PUERTOS.archivos}, memoria ${PUERTOS.memoria}, proxy HTTPS ${PUERTOS.proxy}`);

  for (const nombre of ['puerta', 'comando', 'correo', 'archivos', 'memoria']) {
    const pieza = await prepararPieza({ nombre, fuente: PIEZAS[nombre], trabajo, log });
    piezas[nombre] = pieza;
    log(`· ${nombre}: ${pieza.rama} ${pieza.commit.slice(0, 7)} (${pieza.fuente.includes('#') ? pieza.fuente : pieza.dir})`);
  }

  const rutasClonadas = comprobarRutasDePiezas({
    piezas: Object.fromEntries(Object.entries(piezas).map(([nombre, pieza]) => [nombre, { fuente: pieza.fuente, dir: pieza.dir }])),
    sinConstruir: SIN_CONSTRUIR,
  });
  if (rutasClonadas.errores.length > 0) throw new Error(formatearErroresPreflight(rutasClonadas.errores).trim());

  await construirPiezas(piezas, { log: (l) => log(l), sinConstruir: SIN_CONSTRUIR });

  // Los juguetes de fuera.
  const correoJuguetes = await cargarJuguetesDeCorreo(piezas.correo.dir);
  const imap = await correoJuguetes.levantarImap({
    cuentas: [
      {
        usuario: 'ana@ejemplo.com',
        contrasena: 'contrasena-de-juguete',
        carpetas: {
          INBOX: {
            uidValidez: 1,
            mensajes: [
              {
                fuente: mensajeDeJuguete({
                  asunto: 'La tasa de la matrícula',
                  cuerpo: 'Hola: te paso la tasa de la matrícula del curso. Un saludo.',
                  id: 'tasa-0001@ejemplo.com',
                  // Reciente, para que la ventana de la primera sincronización lo traiga.
                  fecha: new Date().toUTCString(),
                }),
                flags: [],
              },
              {
                // En HTML, para poder comprobar que la API manda el `html` y no solo la clave vacía.
                fuente: mensajeDeJuguete({
                  asunto: 'El presupuesto del trimestre',
                  cuerpo: '<html><body><p>El presupuesto del trimestre va en el adjunto.</p></body></html>',
                  id: 'presupuesto-0001@ejemplo.com',
                  fecha: new Date().toUTCString(),
                  html: true,
                }),
                flags: [],
              },
            ],
          },
        },
      },
    ],
  });
  const smtp = await correoJuguetes.levantarSmtp({ usuarios: { 'ana@ejemplo.com': 'contrasena-de-juguete' } });
  const apns = await levantarApnsJuguete();
  // El certificado del proxy: el que se dé con `--certificado` y `--clave`, o uno de usar y tirar que se genera ahora.
  const { certificado, clave } =
    opciones.certificado && opciones.clave
      ? { certificado: readFileSync(resolve(opciones.certificado)), clave: readFileSync(resolve(opciones.clave)) }
      : generarCertificado();
  proxy = await levantarProxyHttps({ puerto: PUERTOS.proxy, destino: PUERTOS.puerta, certificado, clave });
  juguetes = { imap, smtp, apns };
  log(`· juguetes: IMAP ${imap.puerto}, SMTP ${smtp.puerto}, APNs ${apns.puerto}, proxy HTTPS ${proxy.puerto}`);

  instalacion = await prepararInstalacion({ trabajo, piezas, juguetes, log });
  log('· configuración y secretos escritos (claves en archivos, 0600)');
}

async function levantar() {
  seccion('punto 1: el arranque de las cuatro piezas');
  const arrancados = await arrancarPiezas({ piezas, instalacion, registro: instalacion.registro, log });
  Object.assign(procesos, arrancados);
  await esperarArranque({ procesos, log });

  const salud = async (nombre, url, sinFirma = false) => {
    const respuesta = await pedir(url, { plazoMs: 5000 }).catch((error) => ({ estado: 0, json: null, texto: error.message }));
    return { nombre, respuesta, sinFirma };
  };

  const puerta = await salud('puerta', `http://127.0.0.1:${PUERTOS.puerta}/salud`, true);
  bien(`la puerta contesta /salud en su puerto (${PUERTOS.puerta})`, pretty(puerta.respuesta));

  const apps = [
    ['correo', `http://127.0.0.1:${PUERTOS.correo}/salud`],
    ['archivos', `http://127.0.0.1:${PUERTOS.archivos}/salud`],
    ['memoria', `http://127.0.0.1:${PUERTOS.memoria}/salud`],
  ];
  for (const [nombre, url] of apps) {
    const respuesta = await pedir(url, { plazoMs: 5000 }).catch((error) => ({ estado: 0, json: null, texto: error.message }));
    if (respuesta.estado === 200) bien(`${nombre} contesta /salud sin firma`, pretty(respuesta));
    else if (respuesta.estado === 401) mal(`${nombre} contesta /salud sin firma`, `401 · la pieza pide firma para la señal de vida (${pretty(respuesta)})`);
    else mal(`${nombre} contesta /salud`, `HTTP ${respuesta.estado} ${respuesta.texto?.slice(0, 200)}`);
  }

  // El código del primer arranque, que la puerta dice una vez en su registro.
  const registro = procesos.puerta.salida();
  const codigo = codigoDeArranque(registro);
  if (codigo) bien('la puerta dice el código del primer arranque (un solo uso, 30 minutos)', `«${codigo}»`);
  else mal('la puerta dice el código del primer arranque', `no lo encontré en su registro:\n${registro.slice(-600)}`);

  // Ninguna app se expone en otra dirección que 127.0.0.1.
  const escuchas = readFileSync('/proc/net/tcp', 'utf8')
    .split('\n')
    .slice(1)
    .map((linea) => linea.trim().split(/\s+/))
    .filter((campos) => campos.length > 3 && campos[3] === '0A')
    .map((campos) => {
      const [dir, puertoHex] = campos[1].split(':');
      const octetos = [0, 2, 4, 6].map((i) => parseInt(dir.slice(i, i + 2), 16));
      return { direccion: octetos.reverse().join('.'), puerto: parseInt(puertoHex, 16) };
    });
  for (const [nombre, puerto] of [
    ['correo', PUERTOS.correo],
    ['archivos', PUERTOS.archivos],
    ['memoria', PUERTOS.memoria],
    ['puerta', PUERTOS.puerta],
  ]) {
    const donde = escuchas.filter((e) => e.puerto === puerto).map((e) => e.direccion);
    if (donde.length === 0) noSePudo(`${nombre} escucha solo en 127.0.0.1`, `no vi el puerto ${puerto} en /proc/net/tcp`);
    else if (donde.every((d) => d === '127.0.0.1')) bien(`${nombre} escucha solo en 127.0.0.1 (puerto ${puerto})`);
    else mal(`${nombre} escucha en ${donde.join(', ')}`, `el contrato §3 pide 127.0.0.1; el puerto ${puerto} está en ${donde.join(', ')}`);
  }

  return codigo;
}

function pretty(respuesta) {
  const json = respuesta.json;
  if (json) return JSON.stringify(json).slice(0, 300);
  return String(respuesta.texto ?? '').slice(0, 200);
}

/* ------------------------------------------------ punto 2 ------------------------------------------------- */

async function dueno(codigoArranque) {
  seccion('punto 2: el dueño en la web (Chromium, autenticador de WebAuthn virtual)');
  if (!codigoArranque) {
    noSePudo('el dueño en la web', 'sin el código del primer arranque no se puede registrar la passkey');
    return null;
  }
  const playwright = opciones.playwright ?? join(piezas.archivos.dir, 'web', 'node_modules', 'playwright');
  const bibliotecas = opciones.bibliotecas ?? process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH ?? null;
  const salida = await ejecutar(
    'node',
    [
      join(__dirname, 'dueno.mjs'),
      `--url=${ORIGEN}`,
      `--codigo-arranque=${codigoArranque}`,
      `--playwright=${playwright}`,
      '--extras=5',
      ...(bibliotecas ? [`--bibliotecas=${bibliotecas}`] : []),
    ],
    { cwd: __dirname, plazoMs: 240_000 },
  );
  const linea = String(salida.salida ?? '')
    .split('\n')
    .find((l) => l.startsWith('RESULTADO '));
  if (!linea) {
    noSePudo('el dueño en la web', `el navegador no dio resultado:\n${String(salida.errores ?? '').slice(-1500)}${String(salida.salida ?? '').slice(-800)}`);
    return null;
  }
  const datos = JSON.parse(linea.slice('RESULTADO '.length));
  for (const resultado of datos.resultados ?? []) apuntar(resultado.nombre, resultado.estado, resultado.detalle);
  if (datos.error) noSePudo('el navegador terminó el recorrido', datos.error);
  return datos;
}

/* ------------------------------------------------ punto 3 ------------------------------------------------- */

async function emparejar(datosDueno) {
  seccion('punto 3: emparejar un agente y preguntar quién llama');
  if (!datosDueno?.codigoAgente) {
    noSePudo('emparejar', 'la web no dio un código de emparejamiento');
    return {};
  }

  const base = `http://127.0.0.1:${PUERTOS.puerta}`;
  const agenteCrudo = datosDueno.codigoAgente;
  // Se manda como lo escribiría una persona: en minúsculas y con un guion en medio (§4.2: no distingue
  // mayúsculas, e ignora espacios y guiones).
  const comoPersona = `${agenteCrudo.slice(0, 4).toLowerCase()}-${agenteCrudo.slice(4).toLowerCase()}`;
  const emparejado = await pedir(`${base}/api/v1/dispositivos/emparejar`, {
    metodo: 'POST',
    cuerpo: JSON.stringify({ codigo: comoPersona, nombre: 'agente de la prueba' }),
  });

  if (emparejado.estado !== 201 || !emparejado.json?.clave) {
    mal('el código de la web empareja un agente (sin distinguir mayúsculas ni guiones)', `HTTP ${emparejado.estado} ${pretty(emparejado)}`);
    return {};
  }
  const { clave, sujeto, permisos, tipo, nombre } = emparejado.json;
  bien('el código de la web empareja un agente (sin distinguir mayúsculas ni guiones)', `sujeto ${sujeto} · ${tipo} · «${nombre}» · ${permisos}`);

  // La clave es de 32 bytes en base64url y se enseña una sola vez.
  const pareceBase64url = /^[A-Za-z0-9_-]{43}$/.test(clave);
  if (pareceBase64url) bien('la clave del agente son 32 bytes en base64url', `${clave.length} caracteres`);
  else mal('la clave del agente son 32 bytes en base64url', `«${clave.slice(0, 12)}…» (${clave.length} caracteres)`);

  const archivoClave = join(trabajo, 'clave-agente');
  writeFileSync(archivoClave, `${clave}\n`, { mode: 0o600 });

  const quien = await porLaPuerta('/api/v1/dispositivos/quien', { clave });
  if (quien.estado === 200 && quien.json?.sujeto) {
    const tiene = ['sujeto', 'tipo', 'nombre', 'permisos'].every((campo) => quien.json[campo] !== undefined);
    if (tiene) bien('GET /api/v1/dispositivos/quien dice quién llama y con qué permisos', JSON.stringify(quien.json));
    else mal('GET /api/v1/dispositivos/quien devuelve las cuatro cosas del contrato (§4.3)', JSON.stringify(quien.json));
  } else {
    mal('GET /api/v1/dispositivos/quien', `HTTP ${quien.estado} ${pretty(quien)}`);
  }

  // El código es de un solo uso: el mismo otra vez no vale.
  const repetido = await pedir(`${base}/api/v1/dispositivos/emparejar`, {
    metodo: 'POST',
    cuerpo: JSON.stringify({ codigo: agenteCrudo, nombre: 'otra vez' }),
  });
  if (repetido.estado >= 400 && repetido.estado < 500) bien('el código de emparejamiento es de un solo uso', `HTTP ${repetido.estado}`);
  else mal('el código de emparejamiento es de un solo uso', `la segunda vez dio HTTP ${repetido.estado}`);

  // Y el de solo «leer», para el punto 6.
  let claveLector = null;
  if (datosDueno.codigoLector) {
    const lector = await pedir(`${base}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      cuerpo: JSON.stringify({ codigo: datosDueno.codigoLector, nombre: 'agente de solo leer' }),
    });
    if (lector.estado === 201) {
      claveLector = lector.json.clave;
      const suyos = String(lector.json.permisos ?? '');
      if (!suyos.includes('gestionar') && !suyos.includes('enviar') && suyos.includes('leer')) bien('el agente de solo «leer» tiene solo ese permiso', suyos);
      else mal('el agente de solo «leer» tiene solo ese permiso', `le dieron «${suyos}»`);
    } else {
      noSePudo('emparejar el agente de solo «leer»', `HTTP ${lector.estado} ${pretty(lector)}`);
    }
  }

  // Los cinco agentes del punto 10: los códigos caducan a los 5 minutos, así que se canjean ya.
  const agentes = [];
  for (const [i, extra] of (datosDueno.codigosExtra ?? []).entries()) {
    const r = await pedir(`${base}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      cuerpo: JSON.stringify({ codigo: extra.codigo, nombre: `agente ${i + 1} de la prueba` }),
    });
    if (r.estado === 201 && r.json?.clave) agentes.push({ clave: r.json.clave, sujeto: r.json.sujeto, nombre: r.json.nombre, permisos: r.json.permisos });
    else mal(`emparejar el agente extra ${i + 1}`, `HTTP ${r.estado} ${pretty(r)}`);
  }
  if (agentes.length > 0) bien(`emparejar ${agentes.length} agentes más para el punto 10, cada uno con sus permisos`, agentes.map((a) => `${a.nombre}: ${[].concat(a.permisos).join(',')}`).join(' · '));

  return { clave, claveLector, archivoClave, sujeto, agentes };
}

/* ------------------------------------------------ punto 4 ------------------------------------------------- */

async function conElComando({ clave, archivoClave }) {
  seccion('punto 4: con el comando `atenea` de verdad');

  const permisos = await ejecutarComando(piezas, { clave: archivoClave, argumentos: ['permisos'] });
  if (permisos.codigo === 0 && permisos.salida.length > 0) bien('`atenea permisos` dice quién es la clave', unaLinea(permisos.salida));
  else mal('`atenea permisos`', `salió ${permisos.codigo}: ${unaLinea(permisos.errores || permisos.salida)}`);

  const salud = await ejecutarComando(piezas, { clave: archivoClave, argumentos: ['salud'] });
  if (salud.codigo === 0) bien('`atenea salud` ve la puerta en pie', unaLinea(salud.salida));
  else mal('`atenea salud`', `salió ${salud.codigo}: ${unaLinea(salud.errores || salud.salida)}`);

  // --- Lo que hay que tener en Archivos antes de buscar: una carpeta y un documento con la palabra ---
  const carpeta = await porLaPuerta('/api/v1/archivos/carpetas', {
    clave,
    metodo: 'POST',
    cuerpo: JSON.stringify({ carpeta: '', nombre: 'prueba' }),
  });
  if (carpeta.estado === 200 || carpeta.estado === 201 || carpeta.estado === 409) {
    const semilla = await porLaPuerta('/api/v1/archivos/subir?carpeta=prueba&nombre=tasa-de-la-matricula.txt', {
      clave,
      metodo: 'POST',
      cuerpo: Buffer.from('Notas de la tasa de la matrícula del curso.\n', 'utf8'),
      cabeceras: { 'content-type': 'text/plain' },
    });
    if (semilla.estado === 200 || semilla.estado === 201) bien('Archivos tiene un documento con «tasa» para la búsqueda juntada', (semilla.json?.id ?? '') + ' · prueba/tasa-de-la-matricula.txt');
    else mal('sembrar un documento en Archivos', `HTTP ${semilla.estado} ${pretty(semilla)}`);
  } else {
    mal('crear la carpeta «prueba» en Archivos', `HTTP ${carpeta.estado} ${pretty(carpeta)}`);
  }

  // --- La búsqueda juntada en las tres apps ---
  const buscar = await ejecutarComando(piezas, { clave: archivoClave, argumentos: ['buscar', 'tasa', '--json'] });
  let busqueda = null;
  try {
    busqueda = JSON.parse(buscar.salida);
  } catch {
    busqueda = null;
  }
  if (buscar.codigo === 0 && busqueda) {
    const apps = [...new Set((busqueda.resultados ?? []).map((r) => r.app))];
    const caidas = busqueda.caidas;
    const sigue = busqueda.siguiente;
    bien('`atenea buscar` junta las tres apps', `${(busqueda.resultados ?? []).length} resultado(s) de [${apps.join(', ')}] · total ${busqueda.total}`);
    if (['correo', 'archivos', 'memoria'].every((app) => apps.includes(app))) bien('la búsqueda trae algo de correo, archivos y memoria', apps.join(', '));
    else noSePudo('la búsqueda trae algo de las tres apps', `solo salió [${apps.join(', ')}]: ${unaLinea(JSON.stringify((busqueda.resultados ?? []).map((r) => r.app)))}`);
    if (Array.isArray(caidas)) bien('la búsqueda juntada dice `caidas`, las apps que no contestaron', JSON.stringify(caidas));
    else mal('la búsqueda juntada dice `caidas` (§7, v0.4)', `no viene o no es una lista: ${JSON.stringify(caidas)}`);
    if (sigue === null || sigue === undefined || typeof sigue === 'string') bien('el cursor de la búsqueda juntada es una cadena (o no hay más)', JSON.stringify(sigue));
    else mal('el cursor de la búsqueda juntada es una cadena (§5)', `es ${typeof sigue}: ${JSON.stringify(sigue)}`);

    // `ruta_web` (§7): la ruta de la app, o `null` en una app sin web como la memoria (v0.5).
    const deMemoria = (busqueda.resultados ?? []).filter((r) => r.app === 'memoria');
    const deArchivos = (busqueda.resultados ?? []).filter((r) => r.app === 'archivos');
    if (deMemoria.length > 0 && deMemoria.every((r) => r.ruta_web === null)) bien('en la memoria, `ruta_web` es `null` (§7, v0.5)', `${deMemoria.length} resultado(s)`);
    else if (deMemoria.length === 0) noSePudo('en la memoria, `ruta_web` es `null`', 'la búsqueda no trajo nada de la memoria');
    else mal('en la memoria, `ruta_web` es `null` (§7, v0.5)', JSON.stringify(deMemoria.map((r) => r.ruta_web)));
    if (deArchivos.length > 0 && deArchivos.every((r) => typeof r.ruta_web === 'string' && r.ruta_web.startsWith('/archivos/'))) bien('en Archivos, `ruta_web` es su ruta en la web', deArchivos.map((r) => r.ruta_web).join(', '));
    else if (deArchivos.length === 0) noSePudo('en Archivos, `ruta_web` es su ruta en la web', 'la búsqueda no trajo nada de Archivos');
    else mal('en Archivos, `ruta_web` es su ruta en la web (§7)', JSON.stringify(deArchivos.map((r) => r.ruta_web)));
  } else {
    mal('`atenea buscar` junta las tres apps', `salió ${buscar.codigo}: ${unaLinea(buscar.errores || buscar.salida)}`);
  }

  // El cursor, de verdad: con `limite=1` hay `siguiente`, y con él se pide la página siguiente por la puerta.
  const primera = await porLaPuerta('/api/v1/buscar?q=tasa&limite=1', { clave });
  if (primera.estado === 200 && typeof primera.json?.siguiente === 'string') {
    const segunda = await porLaPuerta(`/api/v1/buscar?q=tasa&limite=1&despues=${encodeURIComponent(primera.json.siguiente)}`, { clave });
    const idsPrimera = new Set((primera.json.resultados ?? []).map((r) => `${r.app}:${r.id}`));
    const repetidos = (segunda.json?.resultados ?? []).filter((r) => idsPrimera.has(`${r.app}:${r.id}`));
    if (segunda.estado === 200 && repetidos.length === 0) bien('el cursor de cadena de la búsqueda juntada pagina de verdad', `«${primera.json.siguiente}» → otra página sin repetir`);
    else mal('el cursor de cadena de la búsqueda juntada pagina de verdad', `HTTP ${segunda.estado} · repetidos: ${JSON.stringify(repetidos.map((r) => r.id))}`);
  } else {
    mal('la búsqueda juntada da un `siguiente` con el que seguir (limite=1)', `HTTP ${primera.estado} ${pretty(primera)}`);
  }

  // --- Un archivo de ~20 MiB, por trozos de 8 MiB, y bajarlo idéntico ---
  const tamano = 20 * 1024 * 1024 + 12345;
  const contenido = randomBytes(tamano);
  const huella = sha256(contenido);
  const archivo = join(trabajo, 'grande.bin');
  writeFileSync(archivo, contenido);

  // (a) con el comando: un solo cuerpo en crudo (lo que hace `archivos subir`)
  const subidaComando = await ejecutarComando(piezas, {
    clave: archivoClave,
    entorno: { ATENEA_PLAZO: '120000' },
    argumentos: ['archivos', 'subir', archivo, '--a', 'prueba'],
  });
  let idComando = null;
  if (subidaComando.codigo === 0) {
    idComando = extraerId(subidaComando.salida);
    bien('`atenea archivos subir` sube 20 MiB por la puerta', unaLinea(subidaComando.salida));
  } else {
    mal('`atenea archivos subir` sube 20 MiB por la puerta', `salió ${subidaComando.codigo}: ${unaLinea(subidaComando.errores || subidaComando.salida)}`);
  }

  if (idComando) {
    const bajado = await porLaPuerta(`/api/v1/archivos/descargar?id=${encodeURIComponent(idComando)}`, { clave, plazoMs: 120_000 });
    if (bajado.estado === 200) {
      const recibido = Buffer.from(bajado.texto, 'binary');
      // `pedir` lee texto: se vuelve a pedir en binario para no falsear la huella.
      const binario = await fetch(`http://127.0.0.1:${PUERTOS.puerta}/api/v1/archivos/descargar?id=${encodeURIComponent(idComando)}`, {
        headers: conClave(clave),
      }).then(async (r) => Buffer.from(await r.arrayBuffer()));
      if (sha256(binario) === huella) bien('lo bajado es idéntico (sha256) a lo subido con el comando', `${binario.length} bytes`);
      else mal('lo bajado es idéntico (sha256) a lo subido con el comando', `sha256 ${sha256(binario).slice(0, 16)}… ≠ ${huella.slice(0, 16)}… (${binario.length} de ${tamano} bytes)`);
      void recibido;
    } else {
      mal('descargar lo subido con el comando', `HTTP ${bajado.estado} ${pretty(bajado)}`);
    }
  }

  // Lo que no cabe en el tope de la puerta (25 MiB): el §5 dice que lo grande va por trozos de 8 MiB. Se prueba con
  // el comando y se apunta lo que pase, que es lo que hay que saber.
  const grandeDeMas = join(trabajo, 'grande-de-mas.bin');
  writeFileSync(grandeDeMas, randomBytes(26 * 1024 * 1024));
  const pasado = await ejecutarComando(piezas, {
    clave: archivoClave,
    entorno: { ATENEA_PLAZO: '120000' },
    argumentos: ['archivos', 'subir', grandeDeMas, '--a', 'prueba'],
  });
  if (pasado.codigo === 0) {
    bien('`atenea archivos subir` sube 26 MiB, por encima del tope de 25 MiB de la puerta', unaLinea(pasado.salida));
  } else {
    mal(
      '`atenea archivos subir` sube 26 MiB (por encima del tope de la puerta, §5: lo grande va por trozos de 8 MiB)',
      `salió ${pasado.codigo}: ${unaLinea(pasado.errores || pasado.salida)}`,
    );
  }

  // (b) por trozos de 8 MiB, a través de la puerta (§5): preparar, tres trozos, cerrar.
  const trozo = 8 * 1024 * 1024;
  const preparar = await porLaPuerta('/api/v1/archivos/subidas', {
    clave,
    metodo: 'POST',
    cuerpo: JSON.stringify({ carpeta: 'prueba', nombre: 'grande-por-trozos.bin', bytes: tamano }),
  });
  if (preparar.estado === 200 || preparar.estado === 201) {
    const idSubida = preparar.json?.id ?? preparar.json?.subida?.id;
    let desde = 0;
    let trozosBien = 0;
    while (desde < tamano) {
      const hasta = Math.min(desde + trozo, tamano);
      const parte = contenido.subarray(desde, hasta);
      const respuesta = await porLaPuerta(`/api/v1/archivos/subidas/${encodeURIComponent(idSubida)}/trozos?desde=${desde}`, {
        clave,
        metodo: 'PUT',
        cuerpo: parte,
        cabeceras: { 'content-type': 'application/octet-stream' },
        plazoMs: 120_000,
      });
      if (respuesta.estado >= 400) {
        mal('subir por trozos de 8 MiB a través de la puerta', `el trozo de ${desde} dio HTTP ${respuesta.estado} ${pretty(respuesta)}`);
        break;
      }
      trozosBien += 1;
      desde = hasta;
    }
    if (desde >= tamano) {
      const cerrar = await porLaPuerta(`/api/v1/archivos/subidas/${encodeURIComponent(idSubida)}/cerrar`, { clave, metodo: 'POST', cuerpo: '{}' });
      const id = cerrar.json?.id;
      if ((cerrar.estado === 200 || cerrar.estado === 201) && id) {
        const binario = await fetch(`http://127.0.0.1:${PUERTOS.puerta}/api/v1/archivos/descargar?id=${encodeURIComponent(id)}`, {
          headers: conClave(clave),
        }).then(async (r) => Buffer.from(await r.arrayBuffer()));
        const igual = sha256(binario) === huella;
        if (igual) bien(`subir 20 MiB por trozos de 8 MiB a través de la puerta y bajarlo idéntico (${trozosBien} trozos)`, `f_${String(id).slice(2)} · ${binario.length} bytes`);
        else mal('subir por trozos y bajarlo idéntico', `sha256 ${sha256(binario).slice(0, 16)}… ≠ ${huella.slice(0, 16)}… (${binario.length} de ${tamano} bytes)`);
      } else {
        mal('cerrar la subida por trozos', `HTTP ${cerrar.estado} ${pretty(cerrar)}`);
      }
    }
  } else {
    mal('preparar una subida por trozos por la puerta', `HTTP ${preparar.estado} ${pretty(preparar)}`);
  }

  // --- La misma Idempotency-Key no repite el efecto (la puerta la reenvía a la app, §5) ---
  const claveIdem = `prueba-${Date.now()}`;
  const notaIdem = { ruta: 'temas/idempotencia.md', contenido: '---\nname: Idempotencia\ndescription: Una vez\n---\n# Idempotencia\n\nUna sola vez.\n' };
  const primeraIdem = await porLaPuerta('/api/v1/memoria/notas', {
    clave,
    metodo: 'POST',
    cuerpo: JSON.stringify(notaIdem),
    cabeceras: { 'Idempotency-Key': claveIdem },
  });
  const segundaIdem = await porLaPuerta('/api/v1/memoria/notas', {
    clave,
    metodo: 'POST',
    cuerpo: JSON.stringify(notaIdem),
    cabeceras: { 'Idempotency-Key': claveIdem },
  });
  const mismoCommit = primeraIdem.json?.commit && primeraIdem.json.commit === segundaIdem.json?.commit;
  if ((primeraIdem.estado === 201 || primeraIdem.estado === 200) && segundoIntento(segundaIdem) && mismoCommit) {
    bien('la misma Idempotency-Key no repite el efecto (la puerta la reenvía y la memoria la recuerda)', `${primeraIdem.json.commit.slice(0, 8)} · repetida devuelve la misma respuesta`);
  } else {
    mal(
      'la misma Idempotency-Key no repite el efecto (§5)',
      `primera: HTTP ${primeraIdem.estado} ${pretty(primeraIdem)} · segunda: HTTP ${segundaIdem.estado} ${pretty(segundaIdem)}`,
    );
  }

  // --- Una nota con `/` en su ruta, que cita un f_… y un c_…, y sus usos en la memoria ---
  const documento = await porLaPuerta('/api/v1/archivos/archivos?carpeta=prueba', { clave });
  const idDocumento = (documento.json?.archivos ?? documento.json?.elementos ?? []).find((a) => String(a.id ?? '').startsWith('f_'))?.id;
  const correoBuscado = await porLaPuerta('/api/v1/correo/buscar?q=tasa&limite=1', { clave });
  const idCorreo = correoBuscado.json?.resultados?.[0]?.id;

  if (idDocumento && idCorreo) {
    const nota = [
      '---',
      'name: Citas',
      'description: Lo que la prueba cita',
      '---',
      '# Citas',
      '',
      `Fuentes: [doc: ${idDocumento} · prueba/grande.bin]`,
      `Correo: [correo: ${idCorreo} · 2026-12-02 · «La tasa de la matrícula»]`,
      '',
    ].join('\n');
    const rutaNota = 'proyectos/citas-de-la-prueba.md';
    const escribir = await ejecutar('node', [join(piezas.comando.dir, 'bin', 'atenea'), 'memoria', 'crear', rutaNota, '--texto', '-'], {
      cwd: piezas.comando.dir,
      env: { ATENEA_URL: `http://127.0.0.1:${PUERTOS.puerta}`, ATENEA_CLAVE_ARCHIVO: archivoClave },
      entrada: nota,
      plazoMs: 60_000,
    });
    if (escribir.codigo === 0) bien('`atenea memoria crear` crea una nota con `/` en su ruta', rutaNota);
    else mal('`atenea memoria crear` con `/` en la ruta', `salió ${escribir.codigo}: ${unaLinea(escribir.errores || escribir.salida)}`);

    for (const [que, id] of [
      ['documento', idDocumento],
      ['correo', idCorreo],
    ]) {
      const usos = await porLaPuerta(`/api/v1/memoria/usos/${encodeURIComponent(id)}`, { clave });
      const encontrado = (usos.json?.usos ?? []).find((uso) => String(uso.id ?? uso.nota ?? '').includes('citas-de-la-prueba'));
      if (usos.estado === 200 && encontrado) bien(`la memoria dice qué nota cita ese ${que} (GET /api/v1/memoria/usos/${id.slice(0, 3)}…)`, `${encontrado.id ?? encontrado.nota} · línea ${encontrado.linea} · ${encontrado.cita}`);
      else mal(`la memoria dice qué nota cita ese ${que}`, `HTTP ${usos.estado} · ${JSON.stringify(usos.json).slice(0, 300)}`);
    }

    const usosComando = await ejecutarComando(piezas, { clave: archivoClave, argumentos: ['usos', idDocumento] });
    if (usosComando.codigo === 0 && usosComando.salida.includes('citas-de-la-prueba')) bien('`atenea usos f_…` da la nota que lo cita', unaLinea(usosComando.salida));
    else mal('`atenea usos f_…`', `salió ${usosComando.codigo}: ${unaLinea(usosComando.errores || usosComando.salida)}`);
  } else {
    noSePudo('una nota que cita un f_… y un c_…', `no encontré el documento (${idDocumento}) o el correo (${idCorreo})`);
  }

  // --- Leer un correo: `destacado` y `html` si el servidor ya los manda ---
  if (idCorreo) {
    const leido = await porLaPuerta(`/api/v1/correo/correos/${encodeURIComponent(idCorreo)}`, { clave });
    if (leido.estado === 200) {
      const correo = leido.json?.correo ?? leido.json;
      const tieneDestacado = Object.prototype.hasOwnProperty.call(correo ?? {}, 'destacado');
      if (tieneDestacado) bien('el correo leído dice si está `destacado`', `destacado: ${JSON.stringify(correo.destacado)}`);
      else mal('el correo leído dice si está `destacado`', `no viene en la respuesta: ${unaLinea(JSON.stringify(Object.keys(correo ?? {})))}`);
      const tieneHtml = Object.prototype.hasOwnProperty.call(correo ?? {}, 'html');
      if (tieneHtml) bien('el correo leído trae el `html` (puede ser null si el mensaje no lo tiene)', `html: ${correo.html === null ? 'null' : `${String(correo.html).length} caracteres`}`);
      else noSePudo('el correo leído trae el `html`', 'la respuesta no lleva la clave `html` (la web lo pinta si llega)');
      const asunto = correo?.asunto ?? correo?.titulo;
      if (String(asunto ?? '').length > 0) bien('el correo leído trae el asunto y el texto', `${asunto} · ${String(correo?.texto ?? correo?.extracto ?? '').slice(0, 60)}`);
      else mal('el correo leído trae el asunto y el texto', unaLinea(JSON.stringify(correo ?? {}).slice(0, 300)));
    } else {
      mal('leer un correo por la API', `HTTP ${leido.estado} ${pretty(leido)}`);
    }

    // El correo en HTML: el `html` no es solo la clave, lleva el cuerpo cuando el mensaje lo trae.
    const enHtml = await porLaPuerta('/api/v1/correo/buscar?q=presupuesto&limite=1', { clave });
    const idHtml = enHtml.json?.resultados?.[0]?.id;
    if (idHtml) {
      const leidoHtml = await porLaPuerta(`/api/v1/correo/correos/${encodeURIComponent(idHtml)}`, { clave });
      const correoHtml = leidoHtml.json?.correo ?? leidoHtml.json;
      if (typeof correoHtml?.html === 'string' && correoHtml.html.includes('<p>')) bien('un correo en HTML trae su `html` con el cuerpo', `${correoHtml.html.length} caracteres · ${unaLinea(correoHtml.html)}`);
      else mal('un correo en HTML trae su `html` con el cuerpo', `html: ${JSON.stringify(correoHtml?.html)?.slice(0, 200)}`);
    } else {
      noSePudo('un correo en HTML trae su `html` con el cuerpo', 'no encontré el correo en HTML (¿lo sincronizó Correo?)');
    }

    const leerComando = await ejecutarComando(piezas, { clave: archivoClave, argumentos: ['correo', 'leer', idCorreo] });
    if (leerComando.codigo === 0 && leerComando.salida.length > 0) bien('`atenea correo leer c_…` lo lee', unaLinea(leerComando.salida));
    else mal('`atenea correo leer c_…`', `salió ${leerComando.codigo}: ${unaLinea(leerComando.errores || leerComando.salida)}`);
  } else {
    noSePudo('leer un correo', 'no encontré un c_… en la búsqueda');
  }

  return { idDocumento, idCorreo };
}

/** El `f_…` que salga en la salida de una escritura del comando. */
function extraerId(salida) {
  const coincidencia = /\bf_[0-9a-z]{8}\b/.exec(salida);
  return coincidencia ? coincidencia[0] : null;
}

/** La segunda vez de una escritura idempotente: 200/201 con el mismo resultado, o un 4xx que también vale (409). */
const segundoIntento = (respuesta) => respuesta.estado === 200 || respuesta.estado === 201 || respuesta.estado === 409;

const unaLinea = (texto) => String(texto ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);

/* ------------------------------------------------ punto 5 ------------------------------------------------- */

async function eventosYAvisos({ clave }) {
  seccion('punto 5: un correo nuevo, su evento por la puerta y el aviso al iPhone');

  const token = 'ab'.repeat(32); // 64 caracteres, como un token de APNs de verdad
  const apuntado = await porLaPuerta('/api/v1/dispositivos/avisos', {
    clave,
    metodo: 'POST',
    cuerpo: JSON.stringify({ token, entorno: 'desarrollo' }),
  });
  if (apuntado.estado === 201) bien('el dispositivo apunta su token de APNs en la puerta', token.slice(0, 12) + '…');
  else mal('apuntar el token de APNs', `HTTP ${apuntado.estado} ${pretty(apuntado)}`);

  // El flujo de eventos de la puerta, con la clave del agente.
  const flujo = await escucharEventos(`http://127.0.0.1:${PUERTOS.puerta}/api/v1/eventos`, {
    cabeceras: conClave(clave),
    plazoMs: 90_000,
  }).catch((error) => ({ estado: 0, error: error.message, cerrar: async () => {} }));

  if (!flujo || flujo.estado !== 200) {
    mal('abrir /api/v1/eventos de la puerta', `HTTP ${flujo?.estado} ${flujo?.error ?? ''}`);
    return;
  }
  bien('abrir /api/v1/eventos de la puerta (SSE)', `HTTP ${flujo.estado} · ${flujo.cabecerasDeRespuesta.get('content-type')}`);

  // Un correo nuevo en el IMAP de juguete.
  const fuente = mensajeDeJuguete({
    de: 'Luis <luis@ejemplo.com>',
    asunto: 'Factura de la luz',
    cuerpo: 'Te paso la factura de la luz de este mes.',
    id: `factura-${Date.now()}@ejemplo.com`,
    fecha: new Date().toUTCString(),
  });
  const uid = juguetes.imap.nuevo({ cuenta: 'ana@ejemplo.com', carpeta: 'INBOX', fuente, flags: [] });

  let evento = null;
  try {
    evento = await flujo
      .esperar((e) => e.json?.tipo === 'correo_nuevo', 60_000)
      .catch(() => null);
  } catch {
    evento = null;
  }

  if (!evento) {
    mal('un correo nuevo llega como evento `correo_nuevo` por la puerta', `no llegó en 60 s (el correo entró en el IMAP con uid ${uid})`);
    await flujo.cerrar();
    return;
  }
  bien('un correo nuevo llega como evento `correo_nuevo` por /api/v1/eventos', `id «${evento.id}»`);

  const idConApp = String(evento.id ?? '');
  if (/^correo:.+/.test(idConApp)) bien('el id del evento es `<app>:<id>` (§8, v0.4)', idConApp);
  else mal('el id del evento es `<app>:<id>` (§8, v0.4)', `«${idConApp}»`);

  const datos = evento.json?.datos ?? {};
  const aviso = datos.aviso;
  if (aviso && typeof aviso.titulo === 'string' && aviso.titulo.length > 0) bien('el evento trae `datos.aviso` con `titulo` (§8, v0.6)', JSON.stringify(aviso).slice(0, 160));
  else mal('el evento trae `datos.aviso` con `titulo` (§8, v0.6)', JSON.stringify(datos).slice(0, 300));

  // La reconexión: se le devuelve el id tal cual lo recibió (§8) y la puerta reparte a cada app el suyo, que sigue
  // desde ahí sin repetir lo que ya llegó. Como entre medias entró otro correo (el de «Factura de la luz»), lo que
  // tiene que llegar es ese, y no otra vez el primero.
  const numero = (id) => Number(String(id ?? '').split(':').pop());
  const despues = [];
  for (const eventoVisto of flujo.eventos) {
    if (eventoVisto.json?.tipo === 'correo_nuevo' && numero(eventoVisto.id) > numero(idConApp)) despues.push(eventoVisto);
  }
  const reconexion = await escucharEventos(`http://127.0.0.1:${PUERTOS.puerta}/api/v1/eventos`, {
    cabeceras: conClave(clave),
    lastEventId: idConApp,
    plazoMs: 30_000,
  }).catch((error) => ({ estado: 0, error: error.message, cerrar: async () => {} }));
  if (reconexion.estado === 200) {
    const reenviado = await reconexion
      .esperar((e) => e.json?.tipo === 'correo_nuevo' && numero(e.id) > numero(idConApp), 25_000)
      .catch(() => null);
    if (reenviado) {
      const repiteElViejo = numero(reenviado.id) <= numero(idConApp);
      if (!repiteElViejo) bien('reconectar con `Last-Event-ID` sigue desde ahí: lo que pasó mientras no estaba, sin repetir lo viejo', `«${idConApp}» → «${reenviado.id}»`);
      else mal('reconectar con `Last-Event-ID` no repite lo ya visto', `volvió «${reenviado.id}»`);
    } else {
      noSePudo('reconectar con `Last-Event-ID` sigue desde ahí', `no llegó nada después de «${idConApp}» en 25 s`);
    }
  } else {
    noSePudo('reconectar con `Last-Event-ID`', `HTTP ${reconexion.estado}`);
  }
  await reconexion.cerrar?.();
  await flujo.cerrar();

  // Todos los `avisos` que se vieron en los eventos, para compararlos con lo que llegó al APNs de juguete.
  const titulos = flujo.eventos.map((e) => e.json?.datos?.aviso?.titulo).filter((t) => typeof t === 'string');
  void despues;

  // El aviso al APNs de juguete: la puerta escucha los eventos como un dispositivo más y manda el aviso.
  const avisoEntregado = await juguetes.apns.esperarAviso(token, 30_000);
  if (avisoEntregado) {
    const titulo = avisoEntregado.json?.aps?.alert?.title;
    bien('la puerta manda el aviso al APNs de juguete para el dispositivo con token', `POST ${avisoEntregado.ruta} · aps.alert.title «${titulo}» · tema ${avisoEntregado.tema}`);
    if (String(titulo ?? '').length > 0 && (titulos.length === 0 || titulos.includes(String(titulo)))) {
      bien('el aviso lleva el `titulo` de un evento que pidió aviso', `«${titulo}» de [${titulos.join(', ')}]`);
    } else {
      mal('el aviso lleva el `titulo` de un evento que pidió aviso', `«${titulo}» no está entre [${titulos.join(', ')}]`);
    }
    if (String(avisoEntregado.autorizacion ?? '').startsWith('bearer ')) bien('el aviso va firmado con el JWT ES256 de la `.p8`', `bearer ${String(avisoEntregado.autorizacion).slice(7, 27)}…`);
    else mal('el aviso va firmado con el JWT ES256 de la `.p8`', String(avisoEntregado.autorizacion ?? '(sin autorización)'));
  } else {
    mal('la puerta manda el aviso al APNs de juguete', `no llegó a ${juguetes.apns.urlBase} en 30 s (recibidos: ${juguetes.apns.recibidos.length})`);
  }
}

/* ------------------------------------------------ punto 6 ------------------------------------------------- */

async function loQueNoDebePasar({ clave, claveLector }) {
  seccion('punto 6: lo que no debe pasar');

  // (a) Sin la firma de la puerta, nada (salvo /salud).
  const directas = [
    ['correo', `http://127.0.0.1:${PUERTOS.correo}/correos`],
    ['correo (un correo)', `http://127.0.0.1:${PUERTOS.correo}/correos/c_000000000000`],
    ['archivos', `http://127.0.0.1:${PUERTOS.archivos}/archivos?carpeta=`],
    ['archivos (descargar)', `http://127.0.0.1:${PUERTOS.archivos}/descargar?ruta=x`],
    ['memoria', `http://127.0.0.1:${PUERTOS.memoria}/notas`],
    ['memoria (buscar)', `http://127.0.0.1:${PUERTOS.memoria}/buscar?q=tasa`],
  ];
  for (const [nombre, url] of directas) {
    const respuesta = await pedir(url, { plazoMs: 5000 }).catch((error) => ({ estado: 0, texto: error.message }));
    if (respuesta.estado === 401) bien(`${nombre} sin la firma de la puerta: 401`);
    else mal(`${nombre} sin la firma de la puerta`, `dio HTTP ${respuesta.estado}: ${String(respuesta.texto).slice(0, 200)}`);
  }
  for (const [nombre, url] of [
    ['archivos', `http://127.0.0.1:${PUERTOS.archivos}/salud`],
    ['memoria', `http://127.0.0.1:${PUERTOS.memoria}/salud`],
  ]) {
    const respuesta = await pedir(url, { plazoMs: 5000 }).catch((error) => ({ estado: 0, texto: error.message }));
    if (respuesta.estado === 200) bien(`${nombre} deja pasar /salud sin firma (la señal de vida)`);
    else mal(`${nombre} deja pasar /salud sin firma`, `HTTP ${respuesta.estado}`);
  }

  // Las apps no dicen nada de la instalación en /salud.
  const saludArchivos = await pedir(`http://127.0.0.1:${PUERTOS.archivos}/salud`, { plazoMs: 5000 });
  const clavesSalud = Object.keys(saludArchivos.json ?? {});
  const sobra = clavesSalud.filter((c) => !['estado', 'app', 'version'].includes(c));
  if (sobra.length === 0) bien('/salud de Archivos no cuenta nada del índice ni de la papelera', clavesSalud.join(', '));
  else mal('/salud de Archivos no cuenta nada del índice ni de la papelera', `lleva ${sobra.join(', ')}`);

  // (b) Rutas raras: fuera, antes de mirar a qué app van (§3, v0.2).
  const raras = [
    ['un separador codificado', '/api/v1/archivos/..%2f..%2fetc%2fpasswd'],
    ['/%2f suelto', '/%2f'],
    ['un %00', '/api/v1/correo/correos/c_1%00'],
    ['dos barras seguidas', '/api/v1/archivos//archivos'],
    ['un %5c', '/api/v1/archivos%5c..%5cetc'],
    ['un .. en el camino', '/api/v1/archivos/../correo/correos'],
    ['un .. que decodifica a separador', '/api/v1/archivos/%2e%2e/correo/correos'],
  ];
  for (const [que, ruta] of raras) {
    // En crudo: `fetch` normaliza un `/a/../b` antes de mandarlo y la puerta no llegaría a verlo.
    const respuesta = await pedirCrudo(ruta, { puerto: PUERTOS.puerta, plazoMs: 5000 }).catch((error) => ({ estado: 0, texto: error.message }));
    if (respuesta.estado === 400) bien(`la puerta corta ${que} con 400`, ruta);
    else mal(`la puerta corta ${que} con 400`, `${ruta} → HTTP ${respuesta.estado}`);
  }

  // Y la ruta de una nota con sus `/` no es rara: pasa tal cual (§6).
  const nota = await porLaPuerta('/api/v1/memoria/notas/proyectos/atenea.md', { clave });
  if (nota.estado === 200) bien('una ruta de nota con sus `/` pasa tal cual (§6)', '/api/v1/memoria/notas/proyectos/atenea.md');
  else mal('una ruta de nota con sus `/` pasa tal cual (§6)', `HTTP ${nota.estado} ${pretty(nota)}`);

  // (c) Un agente con solo «leer» no escribe.
  if (claveLector) {
    const escrituras = [
      ['archivos (subir)', '/api/v1/archivos/subir?carpeta=prueba&nombre=no.txt', 'POST', 'no'],
      ['archivos (carpeta)', '/api/v1/archivos/carpetas', 'POST', JSON.stringify({ carpeta: '', nombre: 'no' })],
      ['memoria (nota)', '/api/v1/memoria/notas', 'POST', JSON.stringify({ ruta: 'temas/no.md', contenido: '# no\n' })],
      ['correo (marcar)', '/api/v1/correo/correos/c_000000000000?marcar_leido=1', 'GET', null],
    ];
    for (const [nombre, ruta, metodo, cuerpo] of escrituras) {
      const respuesta = await porLaPuerta(ruta, { clave: claveLector, metodo, cuerpo });
      if (respuesta.estado === 403) bien(`${nombre} con un agente de solo «leer»: 403`);
      else mal(`${nombre} con un agente de solo «leer»`, `dio HTTP ${respuesta.estado}: ${String(respuesta.texto).slice(0, 200)}`);
    }

    // Y no vale colar los permisos en una cabecera: la puerta las tira y pone las suyas (§3, v0.2).
    const colado = await porLaPuerta('/api/v1/memoria/notas', {
      clave: claveLector,
      metodo: 'POST',
      cuerpo: JSON.stringify({ ruta: 'temas/no.md', contenido: '# no\n' }),
      cabeceras: { 'X-Atenea-Permisos': 'leer,enviar,gestionar', 'X-Atenea-Sujeto': 'sesion:el-dueno' },
    });
    if (colado.estado === 403) bien('las X-Atenea-* del cliente no valen: la puerta las tira', `sigue siendo 403 (${String(colado.texto).slice(0, 120)})`);
    else mal('las X-Atenea-* del cliente no valen: la puerta las tira', `con los permisos colados dio HTTP ${colado.estado}`);

    // Y la lectura, en cambio, sí.
    const lectura = await porLaPuerta('/api/v1/memoria/notas/proyectos/atenea.md', { clave: claveLector });
    if (lectura.estado === 200) bien('el agente de solo «leer» sí lee', '/api/v1/memoria/notas/proyectos/atenea.md');
    else mal('el agente de solo «leer» sí lee', `HTTP ${lectura.estado}`);
  } else {
    noSePudo('un agente de solo «leer» no puede escribir', 'no hubo clave de solo leer');
  }

  // (d) Sin clave, la puerta no deja pasar a las apps.
  const sinClave = await pedir(`http://127.0.0.1:${PUERTOS.puerta}/api/v1/correo/correos`, { plazoMs: 5000 });
  if (sinClave.estado === 401) bien('sin clave, la puerta no deja pasar a las apps: 401');
  else mal('sin clave, la puerta no deja pasar a las apps', `dio HTTP ${sinClave.estado}`);

  // (e) Una app caída no frena a las demás: la puerta la pone en `caidas` y contesta con el resto en su plazo (§7).
  // Se para la de Archivos, que es de las que se lanzaron aquí (con su PID, como manda el §11 de las pruebas).
  await parar(procesos.archivos);
  const empezado = Date.now();
  const conCaida = await porLaPuerta('/api/v1/buscar?q=tasa&limite=5', { clave, plazoMs: 15_000 }).catch((error) => ({ estado: 0, texto: error.message }));
  const tardanza = Date.now() - empezado;
  if (conCaida.estado === 200) {
    const caidas = Array.isArray(conCaida.json?.caidas) ? conCaida.json.caidas : null;
    const apps = [...new Set((conCaida.json?.resultados ?? []).map((r) => r.app))];
    if (caidas === null) mal('con Archivos caída, la búsqueda juntada dice `caidas` (§7)', 'no viene `caidas` o no es una lista');
    else if (!caidas.includes('archivos')) mal('con Archivos caída, la búsqueda juntada dice `caidas` (§7)', `caidas: ${JSON.stringify(caidas)}`);
    else if (apps.length === 0) mal('con Archivos caída, la búsqueda juntada sigue dando el resto', `no vino nada de [${apps.join(', ')}]`);
    else bien('con Archivos caída, la búsqueda juntada dice `caidas` y sigue con el resto (§7)', `caidas: ${JSON.stringify(caidas)} · contestaron [${apps.join(', ')}] en ${tardanza} ms`);
  } else {
    mal('con Archivos caída, la búsqueda juntada sigue en pie', `HTTP ${conCaida.estado} ${String(conCaida.texto ?? '').slice(0, 200)}`);
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Terminar                                                                                                    */
/* ---------------------------------------------------------------------------------------------------------- */

async function terminar() {
  for (const proceso of Object.values(procesos)) await parar(proceso).catch(() => {});
  if (juguetes?.imap?.cerrar) await juguetes.imap.cerrar().catch(() => {});
  if (juguetes?.smtp?.cerrar) await juguetes.smtp.cerrar().catch(() => {});
  if (juguetes?.apns?.cerrar) await juguetes.apns.cerrar().catch(() => {});
  if (proxy?.cerrar) await proxy.cerrar().catch(() => {});
}

function resumen() {
  const cuentas = { bien: 0, mal: 0, 'no se pudo': 0 };
  for (const resultado of resultados) cuentas[resultado.estado] += 1;
  const malos = resultados.filter((r) => r.estado === 'mal');
  const noPudo = resultados.filter((r) => r.estado === 'no se pudo');

  process.stdout.write(`\n================ RESUMEN ================\n`);
  process.stdout.write(`${cuentas.bien} bien · ${cuentas.mal} mal · ${cuentas['no se pudo']} no se pudo\n`);
  if (malos.length > 0) {
    process.stdout.write(`\nFALLOS:\n`);
    for (const malo of malos) process.stdout.write(`- [${malo.punto}] ${malo.nombre}\n    ${unaLinea(malo.detalle)}\n`);
  }
  if (noPudo.length > 0) {
    process.stdout.write(`\nNO SE PUDO:\n`);
    for (const pendiente of noPudo) process.stdout.write(`- [${pendiente.punto}] ${pendiente.nombre}\n    ${unaLinea(pendiente.detalle)}\n`);
  }
  process.stdout.write(`\ncommits probados:\n`);
  for (const nombre of ['puerta', 'comando', 'correo', 'archivos', 'memoria']) {
    const pieza = piezas[nombre];
    if (pieza) process.stdout.write(`- ${nombre}: ${pieza.rama} ${pieza.commit}\n`);
  }
  return { cuentas, resultados, commits: Object.fromEntries(Object.entries(piezas).map(([n, p]) => [n, { rama: p.rama, commit: p.commit }])) };
}

async function main() {
  // `--puntos=1,2,3` para correr solo algunos; sin él, los diez.
  const filtro = (numero) => !PUNTOS || PUNTOS.has(String(numero));
  // Un punto que se rompe no se lleva por delante los siguientes: se apunta y se sigue.
  const intentar = async (nombre, fn) => {
    try {
      return await fn();
    } catch (error) {
      noSePudo(nombre, error.message);
      return null;
    }
  };
  try {
    await preparar();
    const codigoArranque = filtro('1') || filtro('2') ? await levantar() : await levantarSinPunto1();
    const datosDueno = filtro('2') ? await intentar('el dueño en la web', () => dueno(codigoArranque)) : null;
    const agente = filtro('3') ? (await intentar('emparejar un agente', () => emparejar(datosDueno))) ?? {} : {};
    if (filtro('4')) await intentar('con el comando `atenea`', () => conElComando(agente));
    if (filtro('5')) await intentar('eventos y avisos', () => eventosYAvisos(agente));
    // Los puntos 7 a 10 (la ampliación) van antes del 6: el 6 acaba parando Archivos para ver que la puerta sigue con las demás.
    const mas = ampliacion(contextoAmpliado());
    if (filtro('7')) await intentar('los enlaces compartidos', () => mas.enlaces(agente));
    if (filtro('8')) await intentar('enviar correo', () => mas.envios(agente));
    if (filtro('9')) await intentar('recuperar la passkey', () => mas.recuperacion({ ...agente, codigoArranque }));
    if (filtro('10')) await intentar('varios a la vez', () => mas.varios(agente));
    if (filtro('6')) await intentar('lo que no debe pasar', () => loQueNoDebePasar(agente));
  } finally {
    const final = resumen();
    if (SALIDA_JSON) await writeFile(resolve(SALIDA_JSON), `${JSON.stringify(final, null, 2)}\n`);
    await terminar();
    if (!CONSERVAR) {
      await new Promise((resolver) => rmSync(trabajo, { recursive: true, force: true, maxRetries: 5 }, resolver));
    } else {
      log(`\n· se conserva el árbol de trabajo en ${trabajo}`);
    }
  }
}

/** Lo que necesitan los puntos 7 a 10 (`ampliacion.mjs`) del guion: sus utilidades y lo que se levantó. */
function contextoAmpliado() {
  return {
    opciones,
    bien,
    mal,
    noSePudo,
    apuntar,
    seccion,
    log,
    unaLinea,
    pretty,
    porLaPuerta,
    ejecutar,
    ejecutarComando,
    piezas: () => piezas,
    juguetes: () => juguetes,
    instalacion: () => instalacion,
    procesos: () => procesos,
  };
}

/** Levantar sin comprobar el punto 1 (cuando se pide `--puntos` sin él), pero con todo en pie. */
async function levantarSinPunto1() {
  const arrancados = await arrancarPiezas({ piezas, instalacion, registro: instalacion.registro, log });
  Object.assign(procesos, arrancados);
  await esperarArranque({ procesos, log });
  return codigoDeArranque(procesos.puerta.salida());
}

if (!LISTO) {
  process.stderr.write(formatearErroresPreflight(preflight.errores));
  process.exitCode = 1;
} else if (!SOLO_COMPROBAR) {
  main().catch(async (error) => {
    process.stderr.write(`\nLa prueba se paró: ${error.stack ?? error.message}\n`);
    await terminar();
    process.exitCode = 1;
  });
}
