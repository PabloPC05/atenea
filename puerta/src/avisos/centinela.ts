// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { seguirEventosDeApps } from '../agregacion/eventos.js';
import type { Config } from '../config.js';
import type { BaseDeDatos } from '../db.js';
import type { Registro } from '../util/registro.js';

import { tokensActivos } from './almacen.js';
import type { EmisorAvisos } from './emisor.js';

/**
 * El centinela de los avisos (contrato §8): la puerta escucha los eventos de todas las apps y, cuando uno
 * pide aviso, lo manda a los iPhone que tengan su token guardado.
 *
 * La convención con las apps es sencilla: un evento pide aviso si sus `datos` traen
 * `{ "aviso": { "titulo": "...", "cuerpo": "..." } }`. Así una app decide qué merece interrumpir y la puerta
 * no tiene que saber nada del correo.
 */

export type OpcionesCentinela = {
  config: Config;
  base: BaseDeDatos;
  emisor: EmisorAvisos;
  registro: Registro;
  /** El sujeto con el que la puerta se firma a sí misma; es una fila de verdad de la tabla de agentes. */
  sujeto: string;
  signal?: AbortSignal;
};

export type Centinela = {
  /** Corta la escucha y no manda más avisos. */
  detener(): void;
  /** Se resuelve cuando el centinela ha parado. */
  esperar(): Promise<void>;
};

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

/** Saca el aviso de los datos de un evento, si lo pide. */
export function avisoDelEvento(datos: unknown): { titulo: string; cuerpo?: string } | undefined {
  if (!esObjeto(datos)) return undefined;
  const aviso = datos['aviso'];
  if (!esObjeto(aviso)) return undefined;
  const titulo = typeof aviso['titulo'] === 'string' ? aviso['titulo'].trim() : '';
  if (titulo.length === 0) return undefined;
  const cuerpo = typeof aviso['cuerpo'] === 'string' ? aviso['cuerpo'].trim() : undefined;
  return cuerpo ? { titulo, cuerpo } : { titulo };
}

export function iniciarCentinela(opciones: OpcionesCentinela): Centinela {
  const control = new AbortController();
  if (opciones.signal) {
    if (opciones.signal.aborted) control.abort();
    else opciones.signal.addEventListener('abort', () => control.abort(), { once: true });
  }

  const tema = opciones.config.avisos?.tema ?? '';
  if (opciones.config.avisos === null) {
    opciones.registro.info('Sin avisos configurados: el centinela no escucha.');
    return { detener: () => control.abort(), esperar: async () => undefined };
  }

  const espera = seguirEventosDeApps({
    config: opciones.config,
    // Un agente de solo lectura de verdad: tiene su fila, así que la app puede comprobarlo y el dueño revocarlo.
    sujeto: opciones.sujeto,
    permisos: 'leer',
    signal: control.signal,
    alEvento: (evento) => {
      const aviso = avisoDelEvento(evento.datos);
      if (!aviso) return;
      for (const fila of tokensActivos(opciones.base)) {
        void opciones.emisor
          .enviar({
            token: fila.token,
            entorno: fila.entorno === 'desarrollo' ? 'desarrollo' : 'produccion',
            tema,
            titulo: aviso.titulo,
            ...(aviso.cuerpo ? { cuerpo: aviso.cuerpo } : {}),
            datos: { app: evento.app, tipo: evento.tipo, id: evento.id },
          })
          .then((resultado) => {
            if (!resultado.entregado) {
              opciones.registro.aviso('Un aviso no se pudo entregar', {
                app: evento.app,
                motivo: resultado.detalle,
              });
            }
          });
      }
    },
    alError: (app, error) => {
      opciones.registro.aviso('Sin conexión con una app para los avisos', {
        app,
        detalle: error instanceof Error ? error.message : String(error),
      });
    },
  });

  return {
    detener: () => control.abort(),
    esperar: () => espera,
  };
}
