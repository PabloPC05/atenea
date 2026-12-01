// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { Config } from '../config.js';
import { pedirAApp } from './cliente.js';

/**
 * La búsqueda de todas las apps (contrato §7): cada una en su prefijo, todas a la vez, con un plazo por app
 * para que una lenta no frene a las demás, y las que fallan, en `parciales`.
 */

export type ResultadoBusqueda = {
  /** De qué app viene; lo añade la puerta. */
  app: string;
  id: string;
  tipo: string;
  titulo: string;
  resumen: string;
  fecha: string;
  ruta_web: string;
};

export type Parcial = {
  app: string;
  motivo: 'plazo' | 'caida' | 'respuesta_mala';
  detalle: string;
};

export type Busqueda = {
  total: number;
  resultados: ResultadoBusqueda[];
  /** Las apps que no pudieron aportar todo lo suyo. Si no hay ninguna, no se manda. */
  parciales?: Parcial[];
  /**
   * El cursor de la página siguiente de cada app, con su nombre delante (§5): cada app pagina a su manera y la
   * puerta no inventa un cursor común. Solo salen las que dicen que hay más.
   */
  siguiente?: Record<string, string>;
};

type RespuestaDeApp =
  | {
      bien: true;
      app: string;
      total: number;
      resultados: ResultadoBusqueda[];
      parciales: Parcial[];
      siguiente?: string;
    }
  | { bien: false; parcial: Parcial };

const CAMPOS = ['id', 'tipo', 'titulo', 'resumen', 'fecha', 'ruta_web'] as const;

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function resultadoValido(valor: unknown): valor is Record<(typeof CAMPOS)[number], string> {
  if (!esObjeto(valor)) return false;
  return CAMPOS.every((campo) => typeof valor[campo] === 'string');
}

/** Normaliza el límite del contrato: 50 por defecto, 200 como mucho. */
export function limiteValido(crudo: string | null): number {
  const numero = Number.parseInt(crudo ?? '', 10);
  if (!Number.isFinite(numero) || numero <= 0) return 50;
  return Math.min(numero, 200);
}

async function preguntarAApp(
  app: Config['apps'][number],
  parametros: URLSearchParams,
  llamante: { sujeto: string; permisos: string },
): Promise<RespuestaDeApp> {
  try {
    const respuesta = await pedirAApp({
      app,
      ruta: `/buscar?${parametros.toString()}`,
      sujeto: llamante.sujeto,
      permisos: llamante.permisos,
      plazoMs: app.plazoMs,
    });
    if (!respuesta.ok) {
      return {
        bien: false,
        parcial: { app: app.nombre, motivo: 'caida', detalle: `contesta ${respuesta.status}` },
      };
    }
    const cuerpo = (await respuesta.json()) as unknown;
    if (!esObjeto(cuerpo) || typeof cuerpo['total'] !== 'number' || !Array.isArray(cuerpo['resultados'])) {
      return {
        bien: false,
        parcial: { app: app.nombre, motivo: 'respuesta_mala', detalle: 'no tiene la forma del contrato' },
      };
    }

    const crudos = cuerpo['resultados'];
    const buenos = crudos.filter(resultadoValido);
    const parciales: Parcial[] = [];
    if (buenos.length !== crudos.length) {
      parciales.push({
        app: app.nombre,
        motivo: 'respuesta_mala',
        detalle: `${crudos.length - buenos.length} resultado(s) sin los seis campos del contrato`,
      });
    }
    const siguiente = typeof cuerpo['siguiente'] === 'string' && cuerpo['siguiente'].length > 0
      ? cuerpo['siguiente']
      : undefined;
    return {
      bien: true,
      app: app.nombre,
      total: cuerpo['total'],
      resultados: buenos.map((resultado) => ({ app: app.nombre, ...resultado })),
      parciales,
      ...(siguiente !== undefined ? { siguiente } : {}),
    };
  } catch (error) {
    const nombre = error instanceof Error ? error.name : '';
    const esPlazo = nombre === 'TimeoutError' || nombre === 'AbortError';
    return {
      bien: false,
      parcial: {
        app: app.nombre,
        motivo: esPlazo ? 'plazo' : 'caida',
        detalle: esPlazo ? `no contestó en ${app.plazoMs} ms` : 'no se pudo hablar con ella',
      },
    };
  }
}

export async function buscarEnApps(
  config: Config,
  entrada: { q: string; limite: number; despues?: string; llamante: { sujeto: string; permisos: string } },
): Promise<Busqueda> {
  const parametros = new URLSearchParams({ q: entrada.q, limite: String(entrada.limite) });
  if (entrada.despues !== undefined && entrada.despues.length > 0) parametros.set('despues', entrada.despues);
  const respuestas = await Promise.all(
    config.apps.map((app) => preguntarAApp(app, parametros, entrada.llamante)),
  );

  const resultados: ResultadoBusqueda[] = [];
  const parciales: Parcial[] = [];
  const siguiente: Record<string, string> = {};
  let total = 0;
  for (const respuesta of respuestas) {
    if (!respuesta.bien) {
      parciales.push(respuesta.parcial);
      continue;
    }
    total += respuesta.total;
    resultados.push(...respuesta.resultados);
    parciales.push(...respuesta.parciales);
    if (respuesta.siguiente !== undefined) siguiente[respuesta.app] = respuesta.siguiente;
  }

  const busqueda: Busqueda = { total, resultados };
  if (parciales.length > 0) busqueda.parciales = parciales;
  if (Object.keys(siguiente).length > 0) busqueda.siguiente = siguiente;
  return busqueda;
}
