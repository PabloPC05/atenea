import type { IncomingMessage, ServerResponse } from 'node:http';

import { tienePermiso } from '@atenea/contrato';

import type { Contexto } from '../contexto.js';
import { resolverLlamante } from '../auth/llamante.js';
import { buscarEnApps, limiteValido } from '../agregacion/buscar.js';
import { servirEventos } from '../agregacion/eventos.js';
import { metodoNoPermitido, sinPermiso, sinSesion } from '../http/errores.js';
import { responderJson } from '../http/respuesta.js';

/**
 * La búsqueda y los eventos de todas las apps (contrato §7 y §8), en `/api/v1/buscar` y `/api/v1/eventos`.
 * Las dos piden el permiso `leer`.
 */

export type OpcionesApi = {
  /** Latido del flujo de eventos; las pruebas lo bajan para no esperar. */
  latidoEventosMs?: number;
};

export async function manejarApi(
  ctx: Contexto,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  opciones: OpcionesApi = {},
): Promise<boolean> {
  const metodo = (req.method ?? 'GET').toUpperCase();
  const ruta = url.pathname;
  const ahoraMs = ctx.reloj();

  if (ruta === '/api/v1/buscar') {
    if (metodo !== 'GET') throw metodoNoPermitido('La búsqueda se pide con un GET.');
    const llamante = resolverLlamante(ctx.base, req, ahoraMs);
    if (!llamante) throw sinSesion('La búsqueda pide sesión o una clave con «leer».');
    if (!tienePermiso(llamante.permisos, 'leer')) throw sinPermiso('leer');

    const resultado = await buscarEnApps(ctx.config, {
      q: url.searchParams.get('q') ?? '',
      limite: limiteValido(url.searchParams.get('limite')),
      llamante: { sujeto: llamante.sujeto, permisos: llamante.permisos },
    });
    responderJson(res, 200, resultado);
    return true;
  }

  if (ruta === '/api/v1/eventos') {
    if (metodo !== 'GET') throw metodoNoPermitido('Los eventos se siguen con un GET.');
    const llamante = resolverLlamante(ctx.base, req, ahoraMs);
    if (!llamante) throw sinSesion('Los eventos piden sesión o una clave con «leer».');
    if (!tienePermiso(llamante.permisos, 'leer')) throw sinPermiso('leer');

    const flujo = servirEventos({
      config: ctx.config,
      req,
      res,
      sujeto: llamante.sujeto,
      permisos: llamante.permisos,
      ...(opciones.latidoEventosMs !== undefined ? { latidoMs: opciones.latidoEventosMs } : {}),
    });
    ctx.flujos.add(flujo);
    res.on('close', () => ctx.flujos.delete(flujo));
    return true;
  }

  return false;
}
