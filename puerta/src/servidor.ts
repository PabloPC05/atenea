// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { Config } from './config.js';
import { crearContexto, type Contexto } from './contexto.js';
import type { BaseDeDatos } from './db.js';
import { exigirMismoSitio, resolverLlamante } from './auth/llamante.js';
import { agenteDeAvisos } from './dispositivos/dispositivos.js';
import { crearEmisorApns } from './avisos/apns.js';
import { iniciarCentinela, type Centinela } from './avisos/centinela.js';
import type { EmisorAvisos } from './avisos/emisor.js';
import { leerCuerpo } from './http/cuerpo.js';
import { limpiarCaducados } from './db.js';
import { ErrorHttp, noEncontrado, rutaPublicaNoAdmitida, sinSesion } from './http/errores.js';
import { motivoDeRutaProhibida, rutaInvalida } from './http/ruta.js';
import { enRutaPuerta, rutaPropia, zonaDe, type ZonaPeticion } from './http/origen.js';
import { claveDeCabecera } from './auth/llamante.js';
import { quierePagina, rutaDeVuelta, tituloDeApp } from './http/navegador.js';
import { redirigir, responderError, responderErrorCrudo, responderJson } from './http/respuesta.js';
import { responderPaginaDeError } from './web/errores.js';
import { reenviarConFirma } from './proxy.js';
import { appDeLaRuta, buscarRutaPublica, partirRutaDeApp } from './rutas.js';
import { manejarApi } from './rutas/api.js';
import { manejarAuth } from './rutas/auth.js';
import { manejarDispositivos } from './rutas/dispositivos.js';
import { manejarWeb } from './rutas/web.js';
import type { Registro } from './util/registro.js';

/**
 * El servidor de la puerta (contrato §3): una sola dirección, las rutas propias y el reparto por prefijo.
 *
 * Todo lo que no es de la puerta va a la app que toque, firmado; las rutas públicas van sin sesión, con
 * sujeto `anonimo` y sin permisos.
 */

export type OpcionesPuerta = {
  config: Config;
  /** Para las pruebas: una base en memoria o ya abierta. */
  base?: BaseDeDatos;
  registro?: Registro;
  /** El emisor de avisos; si no se pasa, se usa APNs cuando la configuración lo tenga. */
  emisorAvisos?: EmisorAvisos | null;
  reloj?: () => number;
  /** Latido del flujo de eventos, para las pruebas. */
  latidoEventosMs?: number;
  /** Las pruebas no quieren centinela escuchando. */
  sinCentinela?: boolean;
};

export type Puerta = {
  servidor: Server;
  puerto: number;
  /** `http://127.0.0.1:<puerto>`, para las pruebas y para quien llame desde dentro. */
  urlLocal: string;
  contexto: Contexto;
  cerrar(): Promise<void>;
};

/**
 * Si el proceso está vivo. Sin sesión y sin decir nada más: ni la versión ni qué apps hay son asunto de
 * quien llama sin credencial, y los dos son un mapa gratis para quien busque por dónde entrar.
 */
async function salud(res: ServerResponse): Promise<void> {
  responderJson(res, 200, { estado: 'ok' });
}

/**
 * Coge sitio en el aforo de peticiones a la vez, o contesta 503 sin acumular nada en memoria.
 *
 * Lo que se protege es la petición en vuelo (su cuerpo, en memoria), así que el sitio se suelta cuando la
 * app contesta, no cuando termina su respuesta: un flujo largo de una app no puede quedarse con el aforo y
 * dejar fuera a los demás (N2 del informe de comprobación).
 */
function conSitio(ctx: Contexto, hacer: () => Promise<void>): Promise<void> {
  if (!ctx.aforoApp.entrar()) {
    throw new ErrorHttp(
      503,
      'demasiadas_peticiones',
      'Hay demasiadas peticiones a la vez; prueba otra vez en un momento.',
    );
  }
  return hacer().finally(() => ctx.aforoApp.salir());
}

/**
 * A dónde lleva «Ir al inicio» en una página de error: a la página de la puerta. En el origen de la web basta la
 * ruta; en cualquier otro (la API, o un `Host` que no es de la instalación) hace falta el origen entero.
 */
function inicioDe(ctx: Contexto, req: IncomingMessage): string {
  const zona = zonaDe(ctx.config, req);
  return zona === 'web' || zona === 'ambas' ? enRutaPuerta(ctx.config) : `${ctx.config.origen}${enRutaPuerta(ctx.config)}`;
}

/**
 * Cómo se contesta un fallo a quien abre una página en el navegador: con una página, y con el mismo código HTTP
 * que habría llevado el JSON. Si quien pide no es un navegador, `undefined` y se sigue con JSON.
 */
function paginaDeErrorPara(
  ctx: Contexto,
  req: IncomingMessage,
  app?: { nombre: string },
): ((res: ServerResponse, estado: number, detalleDeLaApp?: string) => void) | undefined {
  if (!quierePagina(req)) return undefined;
  const inicio = inicioDe(ctx, req);
  return (res, estado, detalleDeLaApp) => {
    responderPaginaDeError(res, {
      estado,
      inicio,
      ...(app ? { app: tituloDeApp(app) } : {}),
      ...(detalleDeLaApp !== undefined ? { detalleDeLaApp } : {}),
      permitirMarcoMismoOrigen: ctx.config.permitirMarcoMismoOrigen,
    });
  };
}

/**
 * Reenvía a la app que toque. Si la ruta es la web de una app y no hay sesión, se manda a la página de la
 * puerta en vez de dar un 401: es lo que espera un navegador. Si es un navegador, la página de entrar sabe a
 * dónde iba (solo si es una ruta de la web de una app: ver `rutaDeVuelta`) para llevarlo allí tras entrar.
 */
async function manejarApp(
  ctx: Contexto,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  const metodo = (req.method ?? 'GET').toUpperCase();
  const rutaConConsulta = `${url.pathname}${url.search}`;
  const app = appDeLaRuta(ctx.config, rutaConConsulta);
  if (!app) throw noEncontrado(`No hay ninguna app para ${url.pathname}.`);

  const esApi = url.pathname.startsWith(`/api/v1/${app.nombre}`);
  const llamante = resolverLlamante(ctx, req, ctx.reloj());
  if (!llamante) {
    if (!esApi && (metodo === 'GET' || metodo === 'HEAD')) {
      // A la página de la puerta, esté donde esté (v0.7: no tiene por qué ser `/`).
      const vuelta = quierePagina(req) ? rutaDeVuelta(ctx.config, rutaConConsulta) : undefined;
      redirigir(
        res,
        vuelta !== undefined
          ? `${enRutaPuerta(ctx.config)}?volver=${encodeURIComponent(vuelta)}`
          : enRutaPuerta(ctx.config),
      );
      return;
    }
    throw sinSesion();
  }
  exigirMismoSitio(req, llamante, ctx.config);

  const partes = partirRutaDeApp(app, rutaConConsulta);
  if (!partes) throw noEncontrado(`La ruta ${url.pathname} no entra por el prefijo de «${app.nombre}».`);

  await conSitio(ctx, async () => {
    const cuerpo = await leerCuerpo(req, app.tamanoMaximo);
    await reenviarConFirma(res, {
      app,
      rutaApp: partes.rutaApp,
      rutaPublica: partes.rutaPublica,
      portada: ctx.config.rutaPuerta,
      metodo,
      cuerpo,
      sujeto: llamante.sujeto,
      permisos: llamante.permisos,
      cabecerasOriginales: req.headers,
      ...conPagina(paginaDeErrorPara(ctx, req, app)),
    });
  });
}

function conPagina(
  pagina: ((res: ServerResponse, estado: number, detalleDeLaApp?: string) => void) | undefined,
): { paginaDeError?: (res: ServerResponse, estado: number, detalleDeLaApp?: string) => void } {
  return pagina ? { paginaDeError: pagina } : {};
}

/** ¿La ruta entra por este prefijo, con barra o tal cual? */
function entraPor(ruta: string, prefijo: string): boolean {
  return ruta === prefijo || ruta.startsWith(`${prefijo}/`);
}

async function manejar(
  ctx: Contexto,
  req: IncomingMessage,
  res: ServerResponse,
  opciones: OpcionesPuerta,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const metodo = (req.method ?? 'GET').toUpperCase();
  const ruta = url.pathname;

  // Lo que no se reenvía, ni se mira a qué app iba (contrato §3, v0.2).
  const motivo = motivoDeRutaProhibida((req.url ?? '/').split('?')[0] ?? '/', url.pathname);
  if (motivo) throw rutaInvalida(motivo);

  if (metodo === 'OPTIONS') {
    // La puerta no habla CORS: es un solo origen y no se expone a otros.
    res.writeHead(204, { allow: 'GET, HEAD, POST, PUT, PATCH, DELETE' });
    res.end();
    return;
  }

  if (ruta === '/salud') {
    if (metodo !== 'GET' && metodo !== 'HEAD') {
      throw new ErrorHttp(405, 'metodo_no_permitido', '/salud se mira con un GET.');
    }
    await salud(res);
    return;
  }

  // La web y la API, cada una en su origen (v0.7). Con un solo origen, `ambas` y nada cambia.
  const zona = zonaDe(ctx.config, req);
  if (zona === undefined) {
    await descartarCuerpoPequeno(req);
    throw new ErrorHttp(
      421,
      'host_desconocido',
      'Esta puerta no contesta por ese nombre: la web y la API tienen cada una el suyo.',
    );
  }
  if (zona === 'web' && claveDeCabecera(req) !== undefined) {
    await descartarCuerpoPequeno(req);
    throw new ErrorHttp(
      401,
      'clave_fuera_de_la_api',
      `Las claves de las apps y de los agentes van por ${ctx.config.origenApi}, no por la web.`,
    );
  }

  // La página propia de la puerta y su `auth/`, en `rutaPuerta` (`/` por defecto).
  if (ctx.config.rutaPuerta !== '/' && `${ruta}/` === ctx.config.rutaPuerta) {
    if (zona === 'api') return alOtroOrigen(ctx, req, res, metodo, 'web', url);
    redirigir(res, `${ctx.config.rutaPuerta}${url.search}`);
    return;
  }
  const propia = rutaPropia(ctx.config, ruta);
  if (propia !== undefined && esRutaPropia(propia)) {
    if (zona === 'api') return alOtroOrigen(ctx, req, res, metodo, 'web', url);
    const urlPropia = new URL(url);
    urlPropia.pathname = propia;
    if (manejarWeb(req, res, urlPropia, ctx.config.permitirMarcoMismoOrigen)) return;
    await manejarAuth(ctx, req, res, urlPropia);
    return;
  }
  // En la API no hay página: quien abre su dirección en el navegador va a la de la web.
  if (zona === 'api' && ruta === '/' && (metodo === 'GET' || metodo === 'HEAD')) {
    redirigir(res, `${ctx.config.origen}${ctx.config.rutaPuerta}`);
    return;
  }

  if (entraPor(ruta, '/api/v1/passkeys')) {
    await manejarAuth(ctx, req, res, url);
    return;
  }

  // Emparejar y apuntar el token de APNs son cosa del aparato, con su clave: van por la API.
  if (zona === 'web' && (entraPor(ruta, '/api/v1/dispositivos/emparejar') || entraPor(ruta, '/api/v1/dispositivos/avisos'))) {
    return alOtroOrigen(ctx, req, res, metodo, 'api', url);
  }

  if (entraPor(ruta, '/api/v1/dispositivos')) {
    await manejarDispositivos(ctx, req, res, url);
    return;
  }

  if (await manejarApi(ctx, req, res, url, opciones.latidoEventosMs !== undefined ? { latidoEventosMs: opciones.latidoEventosMs } : {})) {
    return;
  }

  // Las rutas públicas, antes de pedir sesión: es lo que la app declara público. Con dos orígenes, cada una
  // en el suyo (v0.7); por el otro, el navegador va al bueno.
  const publica = buscarRutaPublica(ctx.config, `${url.pathname}${url.search}`, metodo);
  if (publica && !enSuZona(zona, publica.origen)) return alOtroOrigen(ctx, req, res, metodo, publica.origen, url);
  if (publica) {
    const partes = partirRutaDeApp(publica.app, `${url.pathname}${url.search}`);
    if (!partes) {
      ctx.registro.error('Una ruta pública no entra por el prefijo de su app', {
        app: publica.app.nombre,
        ruta: publica.ruta,
      });
      throw noEncontrado('Esa ruta pública no encaja con el prefijo de su app; revisa la configuración.');
    }
    await conSitio(ctx, async () => {
      const cuerpo = await leerCuerpo(req, publica.app.tamanoMaximo);
      await reenviarConFirma(res, {
        app: publica.app,
        rutaApp: partes.rutaApp,
        rutaPublica: partes.rutaPublica,
        portada: ctx.config.rutaPuerta,
        metodo,
        cuerpo,
        sujeto: 'anonimo',
        permisos: '',
        cabecerasOriginales: req.headers,
        ...conPagina(paginaDeErrorPara(ctx, req, publica.app)),
      });
    });
    return;
  }

  // Declarada pública pero con otro método: mejor decirlo que contestar un 401 que no explica nada.
  const publicaOtroMetodo = buscarRutaPublica(ctx.config, `${url.pathname}${url.search}`, metodo, {
    ignorarMetodo: true,
  });
  if (publicaOtroMetodo) throw rutaPublicaNoAdmitida(metodo, publicaOtroMetodo.ruta);

  const app = appDeLaRuta(ctx.config, ruta);
  if (app) {
    // La web de cada app vive en el origen de la web (v0.7).
    if (zona === 'api' && !entraPor(ruta, `/api/v1/${app.nombre}`)) return alOtroOrigen(ctx, req, res, metodo, 'web', url);
    await manejarApp(ctx, req, res, url);
    return;
  }

  throw noEncontrado(`No hay nada en ${url.pathname}.`);
}

/**
 * Antes de rechazar por el origen, se lee un cuerpo pequeño (el de un JSON) para que el cliente reciba la
 * respuesta: cortar la conexión con datos sin leer la resetea y el cliente se queda sin saber por qué. Uno
 * grande no se lee: lo corta `responderFallo`, como siempre.
 */
async function descartarCuerpoPequeno(req: IncomingMessage): Promise<void> {
  if (req.complete) return;
  const largo = Number(req.headers['content-length'] ?? '0');
  if (!Number.isFinite(largo) || largo > 64 * 1024 || req.headers['transfer-encoding'] !== undefined) return;
  await new Promise<void>((listo) => {
    req.on('end', listo);
    req.on('error', () => listo());
    req.on('close', () => listo());
    req.resume();
  });
}

/** Las rutas de la página propia de la puerta, ya sin `rutaPuerta` delante. */
function esRutaPropia(propia: string): boolean {
  return ['/', '/app.js', '/app.css', '/favicon.ico'].includes(propia) || entraPor(propia, '/auth');
}

/** ¿Una ruta que vive en `origen` se sirve en esta zona? Con un solo origen, siempre. */
function enSuZona(zona: ZonaPeticion, origen: 'web' | 'api'): boolean {
  return zona === 'ambas' || zona === origen;
}

/**
 * Lo que vive en el otro origen (v0.7). Un navegador (`GET`/`HEAD`) va allí con la misma ruta; lo demás se
 * rechaza con 421 y se dice dónde está, sin repetir la petición ni su cuerpo en otro sitio.
 */
async function alOtroOrigen(
  ctx: Contexto,
  req: IncomingMessage,
  res: ServerResponse,
  metodo: string,
  destino: 'web' | 'api',
  url: URL,
): Promise<void> {
  const origen = destino === 'web' ? ctx.config.origen : ctx.config.origenApi;
  await descartarCuerpoPequeno(req);
  if (metodo === 'GET' || metodo === 'HEAD') {
    redirigir(res, `${origen}${url.pathname}${url.search}`);
    return;
  }
  throw new ErrorHttp(
    421,
    'otro_origen',
    `${url.pathname} va por ${origen}${destino === 'web' ? ' (la web)' : ' (la API)'}.`,
  );
}

function responderFallo(ctx: Contexto, req: IncomingMessage, res: ServerResponse, error: unknown): void {
  // Si el cuerpo no se leyó entero (un 413, por ejemplo), el cliente sigue mandando: se corta al contestar.
  if (!req.complete) {
    res.on('finish', () => {
      if (!req.complete) req.destroy();
    });
  }
  const comoPagina = quierePagina(req);
  if (error instanceof ErrorHttp) {
    if (!res.headersSent) {
      if (comoPagina) responderPaginaDeError(res, { estado: error.estado, inicio: inicioDe(ctx, req), permitirMarcoMismoOrigen: ctx.config.permitirMarcoMismoOrigen });
      else responderError(res, error);
    } else if (!res.writableEnded) res.end();
    return;
  }
  ctx.registro.error('Fallo sin controlar en la puerta', {
    detalle: error instanceof Error ? error.stack ?? error.message : String(error),
  });
  if (!res.headersSent) {
    if (comoPagina) responderPaginaDeError(res, { estado: 500, inicio: inicioDe(ctx, req), permitirMarcoMismoOrigen: ctx.config.permitirMarcoMismoOrigen });
    else responderErrorCrudo(res, 500, 'error_interno', 'Algo se rompió en la puerta; mira su registro.');
  } else if (!res.writableEnded) {
    res.end();
  }
}

/** Monta la puerta y la pone a escuchar en `config.escucha:config.puerto` (el puerto 0 vale para pruebas). */
export async function crearPuerta(opciones: OpcionesPuerta): Promise<Puerta> {
  const { config } = opciones;
  const contexto = crearContexto({
    config,
    ...(opciones.base ? { base: opciones.base } : {}),
    ...(opciones.registro ? { registro: opciones.registro } : {}),
    ...(opciones.emisorAvisos !== undefined ? { emisorAvisos: opciones.emisorAvisos } : {}),
    ...(opciones.reloj ? { reloj: opciones.reloj } : {}),
  });

  // Lo caducado de la vez anterior no se queda para siempre en la base.
  limpiarCaducados(contexto.base, Date.now());

  const emisor: EmisorAvisos | null =
    opciones.emisorAvisos !== undefined
      ? opciones.emisorAvisos
      : config.avisos
        ? crearEmisorApns(config.avisos)
        : null;

  let centinela: Centinela | null = null;
  if (emisor && config.avisos && opciones.sinCentinela !== true) {
    const agente = agenteDeAvisos(contexto.base, contexto.reloj());
    centinela = iniciarCentinela({
      config,
      base: contexto.base,
      emisor,
      registro: contexto.registro,
      sujeto: agente.sujeto,
    });
  }

  const servidor = createServer((req, res) => {
    void manejar(contexto, req, res, opciones).catch((error: unknown) => {
      responderFallo(contexto, req, res, error);
    });
  });

  await new Promise<void>((listo, fallo) => {
    servidor.once('error', fallo);
    servidor.listen(config.puerto, config.escucha, () => {
      servidor.off('error', fallo);
      listo();
    });
  });

  const direccion = servidor.address() as AddressInfo;

  return {
    servidor,
    puerto: direccion.port,
    urlLocal: `http://127.0.0.1:${direccion.port}`,
    contexto,
    async cerrar() {
      centinela?.detener();
      await centinela?.esperar();
      await new Promise<void>((listo) => servidor.close(() => listo()));
      servidor.closeAllConnections();
      await contexto.cerrar();
      await Promise.resolve();
    },
  };
}
