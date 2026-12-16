// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { leerClaveDeArchivo } from '@atenea/contrato';

/**
 * La configuración de la puerta: un archivo JSON y variables `ATENEA_*` que lo retocan (contrato §9).
 *
 * Los secretos no van aquí: aquí van las *rutas* de los archivos donde están las claves. La configuración
 * nunca se escribe en el registro con sus claves dentro.
 */

/** En qué origen vive algo cuando la web y la API van separadas (con un solo origen, en los dos). */
export type Zona = 'web' | 'api';

export type RutaPublica = {
  /** Ruta pública, tal y como la ve quien llama. Un `*` al final vale por cualquier cosa detrás. */
  ruta: string;
  /** Métodos que se admiten. Por defecto, solo `GET` y `HEAD`. */
  metodos: string[];
  /**
   * El origen por el que entra, si la web y la API van separadas (v0.7). Por defecto el de la API, que no
   * tiene cookie: lo que abre cualquiera con un enlace no se sirve en el origen de la sesión.
   */
  origen: Zona;
};

export type AppConfig = {
  nombre: string;
  /** Base del servidor de la app, en 127.0.0.1. */
  url: string;
  /** Clave compartida puerta↔app, ya leída. Nunca se escribe en el registro. */
  clave: Buffer;
  claveArchivo: string;
  rutasPublicas: RutaPublica[];
  /**
   * Si la app tiene web en `/<nombre>/` (la página de la puerta enlaza a ella tras entrar). Por defecto sí, salvo
   * la memoria, que es una capa sin web (contrato §1).
   */
  web: boolean;
  /** Plazo para la búsqueda y los eventos de esta app. */
  plazoMs: number;
  /** Tamaño máximo de cuerpo que se le admite. */
  tamanoMaximo: number;
};

/** Sesión delegada en un proxy de confianza: la cabecera que fija el proxy y, si se quiere, su valor exacto. */
export type SesionExterna = {
  /** El nombre de la cabecera en minúsculas, p. ej. `x-usuario-autenticado`. */
  cabecera: string;
  /** Si está, la cabecera tiene que traer exactamente este valor; si no, basta con que no venga vacía. */
  valor?: string;
};

export type ConfigAvisos = {
  /** La clave `.p8` de APNs de la instalación. */
  clave: Buffer;
  claveArchivo: string;
  equipo: string;
  keyId: string;
  /** El `apns-topic`: el identificador del paquete de la app de iPhone. */
  tema: string;
  entorno: 'produccion' | 'desarrollo';
  /** Se puede cambiar para apuntar a un APNs de juguete en las pruebas. */
  urlBase: string;
};

export type Config = {
  escucha: string;
  puerto: number;
  datos: string;
  /**
   * El origen de la web, sin barra final: el de las passkeys, la cookie de sesión y las webs de las apps. Con
   * un solo origen es también el de la API.
   */
  origen: string;
  /** El origen de la API (apps, agentes, emparejar, enlaces públicos). Con un solo origen, el mismo que `origen`. */
  origenApi: string;
  /** Si la web y la API van en orígenes distintos (v0.7): entonces se mira el `Host` de cada petición. */
  dosOrigenes: boolean;
  /** Orígenes de la web que se aceptan en WebAuthn: `origen` y los de más (por ejemplo, con y sin `www`). */
  origenes: string[];
  /** El dominio de la web. */
  dominio: string;
  rpId: string;
  /**
   * La ruta de la página propia de la puerta (sesión, dispositivos, emparejar) y de su `auth/`, con barra al
   * principio y al final: `/` (lo de siempre) o, si la web comparte dominio con otra, algo como `/atenea/`.
   */
  rutaPuerta: string;
  /** El nombre de la cookie de sesión. */
  cookieNombre: string;
  rpNombre: string;
  sesionDias: number;
  codigoArranqueMinutos: number;
  emparejamientoMinutos: number;
  recuperacionMinutos: number;
  /** Plazo por defecto para hablar con una app. */
  plazoAppMs: number;
  /** Tamaño máximo de cuerpo por defecto. */
  tamanoMaximo: number;
  /** Cuántas peticiones a la vez se reenvían a las apps (cada una lleva su cuerpo en memoria). */
  peticionesSimultaneas: number;
  /** Si se hace caso a `X-Forwarded-For` para los límites (solo si el proxy de casa es quien llama). */
  confiarProxy: boolean;
  /** Sesión delegada en un proxy de confianza: `null` la apaga (por defecto). */
  sesionExterna: SesionExterna | null;
  /** Si se permite enmarcar las páginas HTML en un marco del mismo origen (`false` por defecto). */
  permitirMarcoMismoOrigen: boolean;
  apps: AppConfig[];
  avisos: ConfigAvisos | null;
};

export class ErrorConfiguracion extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorConfiguracion';
  }
}

/** Los nombres de app que la puerta ya usa para sí. */
const NOMBRES_RESERVADOS = new Set([
  'api',
  'auth',
  'salud',
  'passkeys',
  'dispositivos',
  'buscar',
  'eventos',
  'app.js',
  'app.css',
  'favicon.ico',
]);

type JsonCrudo = Record<string, unknown>;

function esObjeto(valor: unknown): valor is JsonCrudo {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function texto(
  bruto: JsonCrudo,
  campo: string,
  variable: string,
  env: NodeJS.ProcessEnv,
  defecto?: string,
): string {
  const deEntorno = env[variable];
  if (deEntorno !== undefined && deEntorno !== '') return deEntorno;
  const valor = bruto[campo];
  if (typeof valor === 'string' && valor.trim().length > 0) return valor.trim();
  if (defecto !== undefined) return defecto;
  throw new ErrorConfiguracion(`Falta «${campo}» en la configuración (o ${variable}).`);
}

function numero(
  bruto: JsonCrudo,
  campo: string,
  variable: string,
  env: NodeJS.ProcessEnv,
  defecto: number,
  minimo: number,
  maximo: number,
): number {
  const deEntorno = env[variable];
  let valor = defecto;
  if (deEntorno !== undefined && deEntorno !== '') valor = Number(deEntorno);
  // Un `null` es «no está»: los JSON que genera una herramienta traen las claves siempre.
  else if (bruto[campo] !== undefined && bruto[campo] !== null) valor = Number(bruto[campo]);
  if (!Number.isFinite(valor) || valor < minimo || valor > maximo) {
    throw new ErrorConfiguracion(
      `«${campo}» tiene que ser un número entre ${minimo} y ${maximo} (o ${variable}); llegó «${String(
        deEntorno ?? bruto[campo] ?? valor,
      )}».`,
    );
  }
  return Math.trunc(valor);
}

/**
 * Un número opcional: ausente, `null` o lo que no sea un número de verdad es «el de por defecto».
 *
 * Un `true` de un JSON escrito a mano no puede acabar en 1 ms de plazo ni en 1 KiB de cuerpo: si el valor no
 * es un número, manda el de por defecto.
 */
function numeroOpcional(valor: unknown, defecto: number): number {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return defecto;
  return valor;
}

function booleano(
  bruto: JsonCrudo,
  campo: string,
  variable: string,
  env: NodeJS.ProcessEnv,
  defecto: boolean,
): boolean {
  const deEntorno = env[variable];
  if (deEntorno !== undefined && deEntorno !== '') {
    if (['1', 'si', 'sí', 'true', 'verdadero'].includes(deEntorno.toLowerCase())) return true;
    if (['0', 'no', 'false', 'falso'].includes(deEntorno.toLowerCase())) return false;
    throw new ErrorConfiguracion(`«${campo}» (o ${variable}) tiene que ser sí o no; llegó «${deEntorno}».`);
  }
  if (typeof bruto[campo] === 'boolean') return bruto[campo] as boolean;
  return defecto;
}

function leerJson(ruta: string): JsonCrudo {
  let contenido: string;
  try {
    contenido = readFileSync(ruta, 'utf8');
  } catch (error) {
    throw new ErrorConfiguracion(
      `No se puede leer la configuración de ${ruta}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    const datos = JSON.parse(contenido) as unknown;
    if (!esObjeto(datos)) throw new Error('el archivo no es un objeto JSON');
    return datos;
  } catch (error) {
    throw new ErrorConfiguracion(
      `La configuración de ${ruta} no es JSON válido: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function normalizarRutasPublicas(valor: unknown, nombreApp: string): RutaPublica[] {
  if (valor === undefined) return [];
  if (!Array.isArray(valor)) {
    throw new ErrorConfiguracion(`«rutasPublicas» de la app «${nombreApp}» tiene que ser una lista.`);
  }
  return valor.map((entrada) => {
    if (typeof entrada === 'string') {
      return { ruta: normalizarPatron(entrada, nombreApp), metodos: ['GET', 'HEAD'], origen: 'api' as Zona };
    }
    if (esObjeto(entrada) && typeof entrada['ruta'] === 'string') {
      const metodos = Array.isArray(entrada['metodos'])
        ? entrada['metodos'].map((m) => String(m).toUpperCase())
        : ['GET', 'HEAD'];
      const origenCrudo = entrada['origen'];
      if (origenCrudo !== undefined && origenCrudo !== null && origenCrudo !== 'web' && origenCrudo !== 'api') {
        throw new ErrorConfiguracion(
          `El «origen» de la ruta pública «${String(entrada['ruta'])}» de «${nombreApp}» es «web» o «api».`,
        );
      }
      const origen: Zona = origenCrudo === 'web' ? 'web' : 'api';
      return { ruta: normalizarPatron(entrada['ruta'], nombreApp), metodos, origen };
    }
    throw new ErrorConfiguracion(
      `Cada ruta pública de «${nombreApp}» es un texto o un objeto con «ruta» y, si hace falta, «metodos» y «origen».`,
    );
  });
}

function normalizarPatron(patron: string, nombreApp: string): string {
  const limpio = patron.trim();
  if (!limpio.startsWith('/')) {
    throw new ErrorConfiguracion(
      `La ruta pública «${limpio}» de la app «${nombreApp}» tiene que empezar por «/».`,
    );
  }
  // Se declara por la ruta pública completa, para que no haya dudas de por dónde entra: o por el prefijo de
  // la API de esa app, o por el de su web.
  const prefijos = [`/api/v1/${nombreApp}`, `/${nombreApp}`];
  const entra = prefijos.some((prefijo) => limpio === prefijo || limpio.startsWith(`${prefijo}/`));
  if (!entra) {
    throw new ErrorConfiguracion(
      `La ruta pública «${limpio}» tiene que empezar por /api/v1/${nombreApp}/ o por /${nombreApp}/.`,
    );
  }
  return limpio;
}

function leerApps(
  bruto: JsonCrudo,
  datosDir: string,
  carpetaClaves: string,
  plazoPorDefecto: number,
  tamanoPorDefecto: number,
  env: NodeJS.ProcessEnv,
): AppConfig[] {
  let crudas: unknown = bruto['apps'];
  const deEntorno = env['ATENEA_APPS'];
  if (deEntorno !== undefined && deEntorno.trim().length > 0) {
    const textoCrudo = deEntorno.trim();
    try {
      crudas = JSON.parse(textoCrudo);
    } catch {
      // Si no es JSON, se toma como ruta a un archivo con la lista.
      const ruta = isAbsolute(textoCrudo) ? textoCrudo : resolve(datosDir, textoCrudo);
      const contenido = leerJson(ruta);
      crudas = Array.isArray(contenido) ? contenido : contenido['apps'];
    }
  }
  if (crudas === undefined) return [];
  if (!Array.isArray(crudas)) {
    throw new ErrorConfiguracion('«apps» tiene que ser una lista de apps.');
  }

  const vistas = new Set<string>();
  const apps: AppConfig[] = [];
  for (const cruda of crudas) {
    if (!esObjeto(cruda)) throw new ErrorConfiguracion('Cada app de «apps» tiene que ser un objeto.');
    const nombre = String(cruda['nombre'] ?? '').trim();
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(nombre)) {
      throw new ErrorConfiguracion(
        `El nombre de app «${nombre}» no vale: minúsculas, números y guiones, empezando por letra.`,
      );
    }
    if (NOMBRES_RESERVADOS.has(nombre)) {
      throw new ErrorConfiguracion(`«${nombre}» es un nombre que la puerta ya usa; elige otro.`);
    }
    if (vistas.has(nombre)) throw new ErrorConfiguracion(`La app «${nombre}» está repetida en la configuración.`);
    vistas.add(nombre);

    const urlCruda = String(cruda['url'] ?? '').trim();
    let url: URL;
    try {
      url = new URL(urlCruda);
    } catch {
      throw new ErrorConfiguracion(`La app «${nombre}» no tiene una «url» válida (llegó «${urlCruda}»).`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ErrorConfiguracion(`La «url» de «${nombre}» tiene que ser http o https; llegó «${url.protocol}».`);
    }

    const claveArchivo = String(cruda['claveArchivo'] ?? join(carpetaClaves, `${nombre}.clave`)).trim();
    const rutaClave = isAbsolute(claveArchivo) ? claveArchivo : resolve(datosDir, claveArchivo);
    let clave: Buffer;
    try {
      clave = leerClaveDeArchivo(rutaClave);
    } catch (error) {
      throw new ErrorConfiguracion(
        `La app «${nombre}» no tiene su clave en ${rutaClave}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    // `null` es «no lo digo», no un 0: el JSON del módulo de NixOS trae las claves siempre.
    const plazoMs = numeroOpcional(cruda['plazoMs'], plazoPorDefecto);
    const tamanoMaximo = numeroOpcional(cruda['tamanoMaximo'], tamanoPorDefecto);

    apps.push({
      nombre,
      url: url.origin + url.pathname.replace(/\/+$/, ''),
      clave,
      claveArchivo: rutaClave,
      rutasPublicas: normalizarRutasPublicas(cruda['rutasPublicas'], nombre),
      // `null` es «no lo digo»; la memoria no tiene web, el resto de apps sí.
      web: typeof cruda['web'] === 'boolean' ? cruda['web'] : nombre !== 'memoria',
      plazoMs: Math.max(1, Math.trunc(plazoMs)),
      tamanoMaximo: Math.max(1024, Math.trunc(tamanoMaximo)),
    });
  }
  return apps;
}

function leerSesionExterna(bruto: JsonCrudo, env: NodeJS.ProcessEnv): SesionExterna | null {
  const deEntorno = env['ATENEA_SESION_EXTERNA_CABECERA'];
  const crudo = bruto['sesionExterna'];
  let cabecera: unknown;
  let valor: unknown;

  if (deEntorno !== undefined && deEntorno !== '') {
    cabecera = deEntorno;
    valor = env['ATENEA_SESION_EXTERNA_VALOR'];
  } else if (crudo !== undefined && crudo !== null) {
    if (!esObjeto(crudo)) {
      throw new ErrorConfiguracion('«sesionExterna» tiene que ser un objeto con «cabecera» (o null).');
    }
    cabecera = crudo['cabecera'];
    valor = env['ATENEA_SESION_EXTERNA_VALOR'] ?? crudo['valor'];
  } else {
    return null;
  }

  if (typeof cabecera !== 'string' || cabecera.trim().length === 0) {
    throw new ErrorConfiguracion('«sesionExterna» necesita «cabecera» (o ATENEA_SESION_EXTERNA_CABECERA).');
  }
  const nombre = cabecera.trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(nombre)) {
    throw new ErrorConfiguracion(
      `La cabecera de «sesionExterna» («${cabecera}») solo puede tener letras, números y guiones.`,
    );
  }
  if (valor !== undefined && valor !== null && typeof valor !== 'string') {
    throw new ErrorConfiguracion('«valor» de «sesionExterna» tiene que ser un texto.');
  }
  const valorTexto = typeof valor === 'string' && valor.length > 0 ? valor : undefined;
  return { cabecera: nombre, ...(valorTexto !== undefined ? { valor: valorTexto } : {}) };
}

function leerAvisos(bruto: JsonCrudo, datosDir: string, env: NodeJS.ProcessEnv): ConfigAvisos | null {
  const crudo = bruto['avisos'];
  if (crudo === undefined || crudo === null) return null;
  if (!esObjeto(crudo)) throw new ErrorConfiguracion('«avisos» tiene que ser un objeto o no estar.');

  const archivoCrudo =
    env['ATENEA_APNS_CLAVE'] ?? (typeof crudo['claveArchivo'] === 'string' ? crudo['claveArchivo'] : '');
  if (archivoCrudo.trim().length === 0) {
    throw new ErrorConfiguracion('«avisos» necesita «claveArchivo» (o ATENEA_APNS_CLAVE) con la clave .p8 de APNs.');
  }
  const claveArchivo = isAbsolute(archivoCrudo) ? archivoCrudo : resolve(datosDir, archivoCrudo);
  let clave: string;
  try {
    clave = readFileSync(claveArchivo, 'utf8');
  } catch (error) {
    throw new ErrorConfiguracion(
      `No se puede leer la clave de APNs de ${claveArchivo}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!clave.includes('BEGIN PRIVATE KEY')) {
    throw new ErrorConfiguracion(`La clave de APNs de ${claveArchivo} no parece un .p8 (falta «BEGIN PRIVATE KEY»).`);
  }

  const equipo = env['ATENEA_APNS_EQUIPO'] ?? String(crudo['equipo'] ?? '');
  const keyId = env['ATENEA_APNS_KEY_ID'] ?? String(crudo['keyId'] ?? '');
  const tema = env['ATENEA_APNS_TEMA'] ?? String(crudo['tema'] ?? '');
  if (!equipo || !keyId || !tema) {
    throw new ErrorConfiguracion('«avisos» necesita «equipo», «keyId» y «tema» (o sus ATENEA_APNS_*).');
  }
  const entornoCrudo = (env['ATENEA_APNS_ENTORNO'] ?? String(crudo['entorno'] ?? 'produccion')).toLowerCase();
  if (entornoCrudo !== 'produccion' && entornoCrudo !== 'desarrollo') {
    throw new ErrorConfiguracion('«entorno» de los avisos tiene que ser «produccion» o «desarrollo».');
  }
  const urlBase = env['ATENEA_APNS_URL'] ?? String(crudo['urlBase'] ?? 'https://api.push.apple.com');

  return {
    clave: Buffer.from(clave, 'utf8'),
    claveArchivo,
    equipo,
    keyId,
    tema,
    entorno: entornoCrudo,
    urlBase,
  };
}

/**
 * Carga la configuración. El archivo es `ATENEA_CONFIG`, o `puerta.json` dentro de la carpeta de datos si
 * aquel no está; si no hay archivo, todo sale de las variables (y sin apps, que es un caso raro pero válido).
 */
export function cargarConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const datosPorDefecto = env['ATENEA_DATOS'] ?? resolve(process.cwd(), 'datos');
  const ruta = env['ATENEA_CONFIG'] ?? join(datosPorDefecto, 'puerta.json');
  const bruto: JsonCrudo = existsSync(ruta) ? leerJson(ruta) : {};

  const datos = texto(bruto, 'datos', 'ATENEA_DATOS', env, datosPorDefecto);
  const carpetaClaves = env['ATENEA_CLAVES'] ?? join(datos, 'claves');

  // Un origen para todo (`origen` o `dominio`, lo de siempre) o uno para la web y otro para la API (v0.7). Lo
  // que no se dice sale del otro: con uno solo, todo funciona como antes.
  const origenCrudo = texto(bruto, 'origen', 'ATENEA_ORIGEN', env, '');
  const dominioCrudo = env['ATENEA_DOMINIO'] ?? (typeof bruto['dominio'] === 'string' ? bruto['dominio'] : '');
  const comun = origenCrudo.length > 0 ? origenCrudo : dominioCrudo.length > 0 ? `https://${dominioCrudo}` : '';
  const webCrudo = texto(bruto, 'origenWeb', 'ATENEA_ORIGEN_WEB', env, '');
  const apiCrudo = texto(bruto, 'origenApi', 'ATENEA_ORIGEN_API', env, '');
  const webTexto = webCrudo || comun || apiCrudo;
  const apiTexto = apiCrudo || comun || webCrudo;
  if (webTexto.length === 0) {
    throw new ErrorConfiguracion(
      'Falta el origen público de la instalación: pon «origen» (o «dominio», o ATENEA_ORIGEN / ATENEA_DOMINIO), o ' +
        '«origenWeb» y «origenApi» si la web y la API van en dominios distintos. Ejemplo: https://atenea.ejemplo.com',
    );
  }

  const origenUrl = leerOrigen(webTexto, 'El origen');
  const origenApiUrl = leerOrigen(apiTexto, 'El origen de la API');
  const origen = origenUrl.origin;
  const origenApi = origenApiUrl.origin;
  const dominio = origenUrl.hostname;
  const dosOrigenes = origen !== origenApi;
  if (dosOrigenes && origenUrl.host === origenApiUrl.host) {
    throw new ErrorConfiguracion(
      `La web («${origen}») y la API («${origenApi}») tienen que ir en dominios distintos: la puerta las distingue ` +
        'por el «Host» de cada petición, y el esquema no llega.',
    );
  }

  const extras = env['ATENEA_ORIGENES_EXTRA'] ?? '';
  const origenesExtra = extras
    .split(',')
    .map((valor) => valor.trim())
    .filter((valor) => valor.length > 0)
    .map((valor) => {
      try {
        return new URL(valor).origin;
      } catch {
        throw new ErrorConfiguracion(`«ATENEA_ORIGENES_EXTRA» trae un origen que no vale: «${valor}».`);
      }
    });
  if (dosOrigenes && origenesExtra.some((extra) => new URL(extra).host === origenApiUrl.host)) {
    throw new ErrorConfiguracion('«ATENEA_ORIGENES_EXTRA» son orígenes de la web: no puede estar el de la API.');
  }

  const rpId = texto(bruto, 'rpId', 'ATENEA_RP_ID', env, dominio).toLowerCase();
  const rpNombre = texto(bruto, 'rpNombre', 'ATENEA_RP_NOMBRE', env, 'Atenea');
  comprobarRpId(rpId, dominio);

  const rutaPuerta = leerRutaPuerta(texto(bruto, 'rutaPuerta', 'ATENEA_RUTA_PUERTA', env, '/'));
  const cookieNombre = texto(bruto, 'cookieNombre', 'ATENEA_COOKIE_NOMBRE', env, 'atenea_sesion');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cookieNombre)) {
    throw new ErrorConfiguracion(`El nombre de la cookie («${cookieNombre}») va con letras, números, «_» y «-».`);
  }
  if (cookieNombre.startsWith('__Host-') && rutaPuerta !== '/') {
    throw new ErrorConfiguracion(
      'Una cookie «__Host-» tiene que ir con «Path=/», y con «rutaPuerta» la puerta la limita a sus rutas: elige otro nombre.',
    );
  }

  const plazoAppMs = numero(bruto, 'plazoAppMs', 'ATENEA_PLAZO_APP_MS', env, 2000, 50, 60_000);
  const tamanoMaximo = numero(
    bruto, 'tamanoMaximo', 'ATENEA_TAMANO_MAXIMO', env, 25 * 1024 * 1024, 1024, 512 * 1024 * 1024,
  );

  const puerto = numero(bruto, 'puerto', 'ATENEA_PUERTO', env, 8790, 1, 65535);
  const escucha = texto(bruto, 'escucha', 'ATENEA_ESCUCHA', env, '127.0.0.1');

  return {
    escucha,
    puerto,
    datos: isAbsolute(datos) ? datos : resolve(process.cwd(), datos),
    origen,
    origenApi,
    dosOrigenes,
    origenes: [origen, ...origenesExtra],
    dominio,
    rpId,
    rpNombre,
    rutaPuerta,
    cookieNombre,
    sesionDias: numero(bruto, 'sesionDias', 'ATENEA_SESION_DIAS', env, 30, 1, 365),
    codigoArranqueMinutos: numero(bruto, 'codigoArranqueMinutos', 'ATENEA_CODIGO_ARRANQUE_MINUTOS', env, 30, 1, 1440),
    emparejamientoMinutos: numero(bruto, 'emparejamientoMinutos', 'ATENEA_EMPAREJAMIENTO_MINUTOS', env, 5, 1, 60),
    recuperacionMinutos: numero(bruto, 'recuperacionMinutos', 'ATENEA_RECUPERACION_MINUTOS', env, 15, 1, 1440),
    plazoAppMs,
    tamanoMaximo,
    peticionesSimultaneas: numero(bruto, 'peticionesSimultaneas', 'ATENEA_PETICIONES_SIMULTANEAS', env, 64, 1, 4096),
    confiarProxy: booleano(bruto, 'confiarProxy', 'ATENEA_CONFIAR_PROXY', env, true),
    sesionExterna: leerSesionExterna(bruto, env),
    permitirMarcoMismoOrigen: booleano(
      bruto,
      'permitirMarcoMismoOrigen',
      'ATENEA_PERMITIR_MARCO_MISMO_ORIGEN',
      env,
      false,
    ),
    apps: comprobarNombresContraRuta(leerApps(bruto, datos, carpetaClaves, plazoAppMs, tamanoMaximo, env), rutaPuerta),
    avisos: leerAvisos(bruto, datos, env),
  };
}

function leerOrigen(texto: string, que: string): URL {
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    throw new ErrorConfiguracion(`${que} («${texto}») no es una URL válida.`);
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new ErrorConfiguracion(`${que} no lleva ruta ni consulta: solo esquema, dominio y, si acaso, el puerto.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ErrorConfiguracion(`${que} es https (o http para probar en local); llegó «${url.protocol}».`);
  }
  return url;
}

/**
 * Las reglas de WebAuthn para el RP ID: el dominio de la web o un sufijo suyo que se pueda registrar. No se
 * puede comprobar la lista de sufijos públicos sin traerla, así que se cierra lo evidente: ni un dominio de
 * primer nivel (`com`), ni un puerto, ni un esquema, ni una IP distinta de la del origen.
 */
function comprobarRpId(rpId: string, dominio: string): void {
  if (rpId === dominio) return;
  if (!/^[a-z0-9.-]+$/.test(rpId) || rpId.startsWith('.') || rpId.endsWith('.') || rpId.includes('..')) {
    throw new ErrorConfiguracion(`El RP ID de las passkeys («${rpId}») es un dominio a secas: sin esquema, puerto ni ruta.`);
  }
  if (dominio !== rpId && !dominio.endsWith(`.${rpId}`)) {
    throw new ErrorConfiguracion(
      `El RP ID de las passkeys («${rpId}») tiene que ser el dominio de la web («${dominio}») o un sufijo suyo.`,
    );
  }
  if (!rpId.includes('.')) {
    throw new ErrorConfiguracion(`El RP ID («${rpId}») no puede ser un dominio de primer nivel: los navegadores lo rechazan.`);
  }
  if (/^[0-9.]+$/.test(dominio)) {
    throw new ErrorConfiguracion('Con una IP, el RP ID es la IP entera (y las passkeys no van sobre IPs: mira DOMINIO.md).');
  }
}

/** La ruta de la página propia de la puerta: `/` o una ruta de segmentos sencillos, con barra al final. */
function leerRutaPuerta(cruda: string): string {
  let ruta = cruda.trim();
  if (!ruta.startsWith('/')) ruta = `/${ruta}`;
  if (!ruta.endsWith('/')) ruta = `${ruta}/`;
  if (ruta !== '/' && !/^(\/[a-z0-9][a-z0-9._-]*)+\/$/.test(ruta)) {
    throw new ErrorConfiguracion(
      `«rutaPuerta» («${cruda}») es «/» o una ruta en minúsculas como «/atenea/», sin «..» ni segmentos vacíos.`,
    );
  }
  const primero = ruta.split('/')[1] ?? '';
  if (ruta !== '/' && ['api', 'salud', 'auth'].includes(primero)) {
    throw new ErrorConfiguracion(`«rutaPuerta» no puede empezar por /${primero}/: esa ruta ya es de la puerta.`);
  }
  return ruta;
}

/** Una app no puede llamarse como el primer segmento de la página de la puerta: las dos querrían esa ruta. */
function comprobarNombresContraRuta(apps: AppConfig[], rutaPuerta: string): AppConfig[] {
  const primero = rutaPuerta.split('/')[1] ?? '';
  const choca = apps.find((app) => app.nombre === primero);
  if (choca) {
    throw new ErrorConfiguracion(`La app «${choca.nombre}» y «rutaPuerta» (${rutaPuerta}) quieren la misma ruta.`);
  }
  return apps;
}

/** Lo que se puede contar de la configuración sin soltar ningún secreto. */
export function resumenConfig(config: Config): Record<string, unknown> {
  return {
    escucha: config.escucha,
    puerto: config.puerto,
    datos: config.datos,
    origen: config.origen,
    ...(config.dosOrigenes ? { origenApi: config.origenApi } : {}),
    rpId: config.rpId,
    rutaPuerta: config.rutaPuerta,
    apps: config.apps.map((app) => ({
      nombre: app.nombre,
      url: app.url,
      rutasPublicas: app.rutasPublicas.length,
      claveArchivo: app.claveArchivo,
    })),
    avisos: config.avisos ? { entorno: config.avisos.entorno, tema: config.avisos.tema } : null,
  };
}

/** La ruta de la base de datos dentro de la carpeta de datos. */
export function rutaBaseDeDatos(config: Config): string {
  return join(config.datos, 'puerta.sqlite');
}
