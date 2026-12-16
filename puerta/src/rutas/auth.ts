// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Contexto } from '../contexto.js';
import {
  hayPasskeys,
  listarPasskeys,
  opcionesDeRegistro,
  opcionesDeSesion,
  quitarPasskey,
  verificarRegistro,
  verificarSesion,
} from '../auth/passkeys.js';
import {
  buscarSesion,
  cookieDeBorrado,
  cookieDeSesion,
  crearSesion,
  revocarSesion,
} from '../auth/sesiones.js';
import { exigirMismoSitio, resolverLlamante } from '../auth/llamante.js';
import { leerCookie, leerJson } from '../http/cuerpo.js';
import { ErrorHttp, metodoNoPermitido, noEncontrado, sinSesion } from '../http/errores.js';
import { appsConWeb, rutaDeVuelta } from '../http/navegador.js';
import { admiteCookie, enRutaPuerta, formaDeCookie } from '../http/origen.js';
import { redirigir, responderJson, responderSinContenido } from '../http/respuesta.js';

/**
 * El inicio de sesión con passkeys (contrato §4.1): registro con el código de la instalación, entrada,
 * salida, la orden de recuperación por enlace de un solo uso y la lista de passkeys.
 */

const LIMITE = 64 * 1024;
const COOKIE_SEGURA = true;

function textoOpcional(valor: unknown): string | undefined {
  return typeof valor === 'string' && valor.trim().length > 0 ? valor.trim() : undefined;
}

function limitarInicio(ctx: Contexto, req: IncomingMessage): void {
  if (!ctx.limitadorInicio.permitir(`${ctx.origenDe(req)}:auth`)) {
    throw new ErrorHttp(
      429,
      'demasiados_intentos',
      'Demasiados intentos seguidos desde aquí: espera unos minutos y vuelve a probar.',
    );
  }
}

function estadoDeLaSesion(
  ctx: Contexto,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ahoraMs: number,
): void {
  const llamante = resolverLlamante(ctx, req, ahoraMs);
  const esExterna = llamante?.tipo === 'sesion' && llamante.sesionId === 'externa';
  const volver = url.searchParams.has('volver')
    ? { volver: rutaDeVuelta(ctx.config, url.searchParams.get('volver')) ?? null }
    : {};

  if (esExterna) {
    const ahora = new Date(ahoraMs).toISOString();
    responderJson(res, 200, {
      necesitaConfigurar: false,
      externa: true,
      sesion: { id: 'externa', creada: ahora, caduca: ahora },
      passkeys: listarPasskeys(ctx.base).length,
      servidor: ctx.config.origenApi,
      apps: appsConWeb(ctx.config),
      ...volver,
    });
    return;
  }

  const testigo = admiteCookie(ctx.config, req) ? leerCookie(req.headers, ctx.config.cookieNombre) : undefined;
  const sesion = testigo ? buscarSesion(ctx.base, testigo, ahoraMs) : undefined;
  responderJson(res, 200, {
    necesitaConfigurar: !hayPasskeys(ctx.base),
    sesion: sesion
      ? { id: sesion.id, creada: new Date(sesion.creada_en).toISOString(), caduca: new Date(sesion.caduca_en).toISOString() }
      : null,
    passkeys: listarPasskeys(ctx.base).length,
    // La dirección que se escribe en las apps y en los agentes (v0.7): la de la API. Solo con la sesión abierta.
    ...(sesion ? { servidor: ctx.config.origenApi } : {}),
    // Las apps con web, para enlazarlas desde la página: rutas del origen de la web, nunca el de la API.
    ...(sesion ? { apps: appsConWeb(ctx.config) } : {}),
    // A dónde volver tras entrar, si la página lo pide (`?volver=`): solo una ruta de la web de una app de este
    // origen; cualquier otra cosa sale como `null` y la página no se mueve (contra el *open redirect*).
    ...volver,
  });
}

async function abrirSesion(
  ctx: Contexto,
  res: ServerResponse,
  propietarioId: string,
  ahoraMs: number,
): Promise<{ id: string; caduca: string }> {
  const sesion = crearSesion(ctx.base, propietarioId, ahoraMs, ctx.config.sesionDias);
  res.setHeader(
    'set-cookie',
    cookieDeSesion(sesion.testigo, sesion.caducaEn, ahoraMs, COOKIE_SEGURA, formaDeCookie(ctx.config)),
  );
  return { id: sesion.id, caduca: new Date(sesion.caducaEn).toISOString() };
}

/**
 * Las rutas de `/auth/*` y las passkeys de `/api/v1/passkeys`. Devuelve `false` si la ruta no es suya.
 *
 * Las de `/auth/*` llegan aquí ya sin `rutaPuerta` delante (v0.7): con `/atenea/`, `/atenea/auth/sesion` es
 * `/auth/sesion` para esta función.
 */
export async function manejarAuth(
  ctx: Contexto,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const metodo = (req.method ?? 'GET').toUpperCase();
  const ruta = url.pathname;
  const ahoraMs = ctx.reloj();

  if (ruta === '/auth/recuperacion') {
    if (metodo !== 'GET' && metodo !== 'HEAD') throw metodoNoPermitido('La recuperación se abre con un GET.');
    const testigo = url.searchParams.get('testigo') ?? '';
    const portada = enRutaPuerta(ctx.config);
    redirigir(res, testigo.length > 0 ? `${portada}?recuperacion=${encodeURIComponent(testigo)}` : portada);
    return true;
  }

  if (ruta === '/auth/sesion') {
    if (metodo !== 'GET') throw metodoNoPermitido('Para entrar, usa /auth/sesion/verificar con un POST.');
    estadoDeLaSesion(ctx, req, res, url, ahoraMs);
    return true;
  }

  if (ruta === '/auth/sesion/opciones') {
    if (metodo !== 'POST') throw metodoNoPermitido('Esta ruta es un POST.');
    limitarInicio(ctx, req);
    const opciones = await opcionesDeSesion(ctx.base, ctx.config, ahoraMs);
    responderJson(res, 200, opciones);
    return true;
  }

  if (ruta === '/auth/sesion/verificar') {
    if (metodo !== 'POST') throw metodoNoPermitido('Esta ruta es un POST.');
    limitarInicio(ctx, req);
    const cuerpo = await leerJson(req, LIMITE);
    const resultado = await verificarSesion(
      ctx.base,
      ctx.config,
      { desafio: textoOpcional(cuerpo['desafio']), credencial: cuerpo['credencial'] },
      ahoraMs,
    );
    const sesion = await abrirSesion(ctx, res, resultado.propietarioId, ahoraMs);
    responderJson(res, 200, { sesion });
    return true;
  }

  if (ruta === '/auth/registro/opciones') {
    if (metodo !== 'POST') throw metodoNoPermitido('Esta ruta es un POST.');
    limitarInicio(ctx, req);
    const cuerpo = await leerJson(req, LIMITE);
    const opciones = await opcionesDeRegistro(
      ctx.base,
      ctx.config,
      { codigo: textoOpcional(cuerpo['codigo']), testigo: textoOpcional(cuerpo['testigo']) },
      ahoraMs,
    );
    responderJson(res, 200, opciones);
    return true;
  }

  if (ruta === '/auth/registro/verificar') {
    if (metodo !== 'POST') throw metodoNoPermitido('Esta ruta es un POST.');
    limitarInicio(ctx, req);
    const cuerpo = await leerJson(req, LIMITE);
    const resultado = await verificarRegistro(
      ctx.base,
      ctx.config,
      {
        desafio: textoOpcional(cuerpo['desafio']),
        credencial: cuerpo['credencial'],
        codigo: textoOpcional(cuerpo['codigo']),
        testigo: textoOpcional(cuerpo['testigo']),
      },
      ahoraMs,
    );
    const propietario = ctx.base.consultarUno<{ propietario_id: string }>(
      'SELECT propietario_id FROM passkeys WHERE id = ?',
      resultado.passkeyId,
    );
    const sesion = propietario
      ? await abrirSesion(ctx, res, propietario.propietario_id, ahoraMs)
      : null;
    responderJson(res, 200, { passkey: resultado.passkeyId, sesion });
    return true;
  }

  if (ruta === '/auth/salir') {
    if (metodo !== 'POST') throw metodoNoPermitido('Para salir, un POST.');
    const llamante = resolverLlamante(ctx, req, ahoraMs);
    if (llamante) exigirMismoSitio(req, llamante, ctx.config);
    if (llamante?.sesionId) revocarSesion(ctx.base, llamante.sesionId, ahoraMs);
    res.setHeader('set-cookie', cookieDeBorrado(COOKIE_SEGURA, formaDeCookie(ctx.config)));
    responderSinContenido(res);
    return true;
  }

  if (ruta === '/api/v1/passkeys') {
    if (metodo !== 'GET') throw metodoNoPermitido('Para borrar una passkey, usa DELETE con su id.');
    const llamante = resolverLlamante(ctx, req, ahoraMs);
    if (!llamante || llamante.tipo !== 'sesion') {
      throw sinSesion('Esta lista pide la sesión del dueño en la web.');
    }
    responderJson(res, 200, { passkeys: listarPasskeys(ctx.base) });
    return true;
  }

  const passkey = /^\/api\/v1\/passkeys\/([^/]+)$/.exec(ruta);
  if (passkey) {
    if (metodo !== 'DELETE') throw metodoNoPermitido('Para borrar una passkey, un DELETE.');
    const llamante = resolverLlamante(ctx, req, ahoraMs);
    if (!llamante || llamante.tipo !== 'sesion') throw sinSesion('Para borrar una passkey, la sesión del dueño.');
    exigirMismoSitio(req, llamante, ctx.config);
    quitarPasskey(ctx.base, decodeURIComponent(passkey[1] ?? ''));
    responderSinContenido(res);
    return true;
  }

  if (ruta.startsWith('/auth/') || ruta === '/auth') throw noEncontrado(`No hay ninguna ruta ${ruta}.`);
  return false;
}
