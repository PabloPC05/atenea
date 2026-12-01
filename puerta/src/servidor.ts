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
import { redirigir, responderError, responderErrorCrudo, responderJson } from './http/respuesta.js';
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
 * Reenvía a la app que toque. Si la ruta es la web de una app y no hay sesión, se manda a la página de la
 * puerta en vez de dar un 401: es lo que espera un navegador.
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
  const llamante = resolverLlamante(ctx.base, req, ctx.reloj());
  if (!llamante) {
    if (!esApi && (metodo === 'GET' || metodo === 'HEAD')) {
      redirigir(res, '/');
      return;
    }
    throw sinSesion();
  }
  exigirMismoSitio(req, llamante);

  const partes = partirRutaDeApp(app, rutaConConsulta);
  if (!partes) throw noEncontrado(`La ruta ${url.pathname} no entra por el prefijo de «${app.nombre}».`);

  await conSitio(ctx, async () => {
    const cuerpo = await leerCuerpo(req, app.tamanoMaximo);
    await reenviarConFirma(res, {
      app,
      rutaApp: partes.rutaApp,
      rutaPublica: partes.rutaPublica,
      metodo,
      cuerpo,
      sujeto: llamante.sujeto,
      permisos: llamante.permisos,
      cabecerasOriginales: req.headers,
    });
  });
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

  if (manejarWeb(req, res, url)) return;

  if (ruta === '/auth' || ruta.startsWith('/auth/') || entraPor(ruta, '/api/v1/passkeys')) {
    await manejarAuth(ctx, req, res, url);
    return;
  }

  if (entraPor(ruta, '/api/v1/dispositivos')) {
    await manejarDispositivos(ctx, req, res, url);
    return;
  }

  if (await manejarApi(ctx, req, res, url, opciones.latidoEventosMs !== undefined ? { latidoEventosMs: opciones.latidoEventosMs } : {})) {
    return;
  }

  // Las rutas públicas, antes de pedir sesión: es lo que la app declara público.
  const publica = buscarRutaPublica(ctx.config, `${url.pathname}${url.search}`, metodo);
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
        metodo,
        cuerpo,
        sujeto: 'anonimo',
        permisos: '',
        cabecerasOriginales: req.headers,
      });
    });
    return;
  }

  // Declarada pública pero con otro método: mejor decirlo que contestar un 401 que no explica nada.
  const publicaOtroMetodo = buscarRutaPublica(ctx.config, `${url.pathname}${url.search}`, metodo, {
    ignorarMetodo: true,
  });
  if (publicaOtroMetodo) throw rutaPublicaNoAdmitida(metodo, publicaOtroMetodo.ruta);

  if (appDeLaRuta(ctx.config, ruta)) {
    await manejarApp(ctx, req, res, url);
    return;
  }

  throw noEncontrado(`No hay nada en ${url.pathname}.`);
}

function responderFallo(ctx: Contexto, req: IncomingMessage, res: ServerResponse, error: unknown): void {
  // Si el cuerpo no se leyó entero (un 413, por ejemplo), el cliente sigue mandando: se corta al contestar.
  if (!req.complete) {
    res.on('finish', () => {
      if (!req.complete) req.destroy();
    });
  }
  if (error instanceof ErrorHttp) {
    if (!res.headersSent) responderError(res, error);
    else if (!res.writableEnded) res.end();
    return;
  }
  ctx.registro.error('Fallo sin controlar en la puerta', {
    detalle: error instanceof Error ? error.stack ?? error.message : String(error),
  });
  if (!res.headersSent) {
    responderErrorCrudo(res, 500, 'error_interno', 'Algo se rompió en la puerta; mira su registro.');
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
