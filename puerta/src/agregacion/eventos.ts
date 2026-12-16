// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage, ServerResponse } from 'node:http';

import { formatearEvento, formatearLatido, leerEventosDeRespuesta } from '@atenea/contrato';

import type { Config } from '../config.js';
import { pedirAApp } from './cliente.js';

/**
 * Los eventos de todas las apps (contrato §8): cada app en su Server-Sent Events, la puerta los junta en
 * `/api/v1/eventos` y respeta el `Last-Event-ID` de quien se reconecta.
 *
 * El sobre que sale de la puerta es `{app, tipo, id, fecha, datos}`, con el `id` de la app dentro y el id
 * SSE con el nombre delante (`correo:12`), para que no se pisen entre apps.
 */

export type EventoDeApp = {
  app: string;
  tipo: string;
  id: string;
  fecha: string;
  datos: unknown;
};

export type OpcionesSeguir = {
  config: Config;
  sujeto: string;
  permisos: string;
  /** El `Last-Event-ID` de quien llama (o `?ultimo=`). */
  ultimo?: string | undefined;
  signal: AbortSignal;
  alEvento: (evento: EventoDeApp) => void;
  alError?: (app: string, error: unknown) => void;
};

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

/** El id que le corresponde a una app a partir del `Last-Event-ID` del cliente. */
export function ultimoDeApp(ultimo: string | undefined, nombreApp: string): string | undefined {
  if (!ultimo) return undefined;
  const prefijo = `${nombreApp}:`;
  if (ultimo.startsWith(prefijo)) return ultimo.slice(prefijo.length);
  // Si viene sin nombre de app, se le pasa a todas: es lo que espera una app sola.
  return ultimo.includes(':') ? undefined : ultimo;
}

function dormir(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolver) => {
    if (signal.aborted) {
      resolver();
      return;
    }
    const temporizador = setTimeout(() => {
      signal.removeEventListener('abort', cortar);
      resolver();
    }, ms);
    function cortar(): void {
      clearTimeout(temporizador);
      resolver();
    }
    signal.addEventListener('abort', cortar, { once: true });
  });
}

async function seguirUnaApp(app: Config['apps'][number], opciones: OpcionesSeguir): Promise<void> {
  let ultimo = ultimoDeApp(opciones.ultimo, app.nombre);
  let intento = 0;

  while (!opciones.signal.aborted) {
    try {
      const respuesta = await pedirAApp({
        app,
        ruta: '/eventos',
        sujeto: opciones.sujeto,
        permisos: opciones.permisos,
        plazoMs: 0,
        senal: opciones.signal,
        cabeceras: ultimo ? { 'last-event-id': ultimo } : {},
      });
      if (!respuesta.ok || !respuesta.body) {
        throw new Error(`/eventos contesta ${respuesta.status}`);
      }
      intento = 0;

      for await (const evento of leerEventosDeRespuesta(respuesta)) {
        if (opciones.signal.aborted) break;
        if (evento.id !== undefined && evento.id.length > 0) ultimo = evento.id;

        let sobre: Record<string, unknown> = {};
        try {
          const datos = JSON.parse(evento.datos) as unknown;
          if (esObjeto(datos)) sobre = datos;
        } catch {
          // Un evento que no es JSON no se puede juntar: se queda fuera y no pasa nada.
          continue;
        }

        const id = typeof sobre['id'] === 'string' && sobre['id'].length > 0 ? sobre['id'] : (evento.id ?? '');
        opciones.alEvento({
          app: app.nombre,
          tipo: typeof sobre['tipo'] === 'string' ? sobre['tipo'] : (evento.tipo ?? 'evento'),
          id,
          fecha: typeof sobre['fecha'] === 'string' ? sobre['fecha'] : new Date().toISOString(),
          datos: sobre['datos'] ?? null,
        });
      }
    } catch (error) {
      if (opciones.signal.aborted) return;
      opciones.alError?.(app.nombre, error);
    }

    if (opciones.signal.aborted) return;
    intento += 1;
    // Espera creciente: 250 ms, 500, 1 s, 2 s, 4 s, 8 s y como mucho 10 s entre intentos.
    await dormir(Math.min(10_000, 250 * 2 ** Math.min(intento - 1, 6)), opciones.signal);
  }
}

/** Sigue los eventos de todas las apps hasta que se corte la señal. */
export async function seguirEventosDeApps(opciones: OpcionesSeguir): Promise<void> {
  await Promise.all(opciones.config.apps.map((app) => seguirUnaApp(app, opciones)));
}

export type OpcionesServirEventos = {
  config: Config;
  req: IncomingMessage;
  res: ServerResponse;
  sujeto: string;
  permisos: string;
  /** Latido cada cuánto; 20 s por defecto. */
  latidoMs?: number;
};

/**
 * Abre el flujo de eventos de la puerta y lo mantiene mientras el cliente siga ahí. Devuelve la función
 * para cerrarlo (la llama el servidor al apagarse).
 */
export function servirEventos(opciones: OpcionesServirEventos): { cerrar(): void } {
  const { res, req } = opciones;
  const control = new AbortController();
  let cerrado = false;

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  // Sin esto, hasta el primer evento el cliente no ve la respuesta y parece que no contesta.
  res.flushHeaders();

  const escribir = (texto: string): void => {
    if (cerrado || res.writableEnded) return;
    res.write(texto);
  };

  const ultimoQuery = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('ultimo');
  const ultimoCabecera = req.headers['last-event-id'];
  const ultimo = Array.isArray(ultimoCabecera) ? ultimoCabecera[0] : (ultimoCabecera ?? ultimoQuery ?? undefined);

  const latido = setInterval(() => escribir(formatearLatido()), opciones.latidoMs ?? 20_000);
  latido.unref?.();

  const cerrar = (): void => {
    if (cerrado) return;
    cerrado = true;
    clearInterval(latido);
    control.abort();
    res.end();
  };

  res.on('close', () => {
    if (!cerrado) {
      cerrado = true;
      clearInterval(latido);
      control.abort();
    }
  });
  req.on('error', cerrar);

  void seguirEventosDeApps({
    config: opciones.config,
    sujeto: opciones.sujeto,
    permisos: opciones.permisos,
    ultimo,
    signal: control.signal,
    alEvento: (evento) => {
      escribir(
        formatearEvento({
          id: `${evento.app}:${evento.id}`,
          datos: {
            app: evento.app,
            tipo: evento.tipo,
            id: evento.id,
            fecha: evento.fecha,
            datos: evento.datos,
          },
        }),
      );
    },
  });

  return { cerrar };
}
