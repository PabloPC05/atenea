// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage, ServerResponse } from 'node:http';

import { tienePermiso } from '@atenea/contrato';

import type { Contexto } from '../contexto.js';
import { resolverLlamante } from '../auth/llamante.js';
import { buscarEnApps, decodificarSiguiente, limiteValido } from '../agregacion/buscar.js';
import { servirEventos } from '../agregacion/eventos.js';
import { ErrorHttp, metodoNoPermitido, peticionInvalida, sinPermiso, sinSesion } from '../http/errores.js';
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

    // El cursor es la cadena opaca que devolvió la puerta en `siguiente` (contrato §5, v0.4).
    const despues = url.searchParams.get('despues');
    let cursores: Record<string, string> | undefined;
    if (despues !== null && despues.length > 0) {
      cursores = decodificarSiguiente(despues);
      if (cursores === undefined) {
        throw peticionInvalida(
          'Ese «despues» no es un cursor de la puerta: es la cadena que devuelve en «siguiente».',
          'despues_invalido',
        );
      }
    }
    const resultado = await buscarEnApps(ctx.config, {
      q: url.searchParams.get('q') ?? '',
      limite: limiteValido(url.searchParams.get('limite')),
      ...(cursores !== undefined ? { cursores } : {}),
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

    // Un tope por sujeto: cada flujo abre una conexión por app y se queda abierta.
    if (!ctx.abrirFlujo(llamante.sujeto)) {
      throw new ErrorHttp(
        429,
        'demasiados_flujos',
        'Ya tienes demasiados flujos de eventos abiertos: cierra alguno antes de abrir otro.',
      );
    }
    let flujo: { cerrar(): void };
    try {
      flujo = servirEventos({
        config: ctx.config,
        req,
        res,
        sujeto: llamante.sujeto,
        permisos: llamante.permisos,
        ...(opciones.latidoEventosMs !== undefined ? { latidoMs: opciones.latidoEventosMs } : {}),
      });
    } catch (error) {
      // Si no se pudo ni abrir, el sitio del sujeto se suelta en el acto.
      ctx.cerrarFlujo(llamante.sujeto);
      throw error;
    }
    ctx.flujos.add(flujo);
    res.on('close', () => {
      ctx.flujos.delete(flujo);
      ctx.cerrarFlujo(llamante.sujeto);
    });
    return true;
  }

  return false;
}
