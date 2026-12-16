// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { Config } from '../config.js';
import { pedirAApp } from './cliente.js';

/**
 * La búsqueda de todas las apps (contrato §7): cada una en su prefijo, todas a la vez, con un plazo por app
 * para que una lenta no frene a las demás.
 *
 * La respuesta sigue la v0.4/v0.5: los resultados llevan el nombre de la app, `caidas` dice cuáles no
 * contestaron bien o a tiempo, `ruta_web` puede ser `null` (una app sin web, como la memoria) y `siguiente`
 * es **una sola cadena opaca** con el cursor de cada app dentro, que se vuelve a abrir cuando llega en
 * `?despues=`.
 */

export type ResultadoBusqueda = {
  /** De qué app viene; lo añade la puerta. */
  app: string;
  id: string;
  tipo: string;
  titulo: string;
  resumen: string;
  fecha: string;
  /** La ruta en la web de la app, o `null` si la app no tiene web (contrato §7, v0.5). */
  ruta_web: string | null;
};

export type Parcial = {
  app: string;
  motivo: 'plazo' | 'caida' | 'respuesta_mala';
  detalle: string;
};

export type Busqueda = {
  total: number;
  resultados: ResultadoBusqueda[];
  /** Las apps que no contestaron bien o a tiempo (contrato §7, v0.4). Va siempre, aunque esté vacía. */
  caidas: string[];
  /** El motivo de cada caída, para quien lo quiera mirar. Extra de la puerta, no lo pide el contrato. */
  parciales?: Parcial[];
  /** El cursor de la página siguiente, con el de cada app dentro (contrato §5, v0.4). */
  siguiente?: string;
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

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

/**
 * Los seis campos del contrato: `id`, `tipo`, `titulo` y `fecha` son cadenas; `resumen` es una cadena o
 * `null` (atenea-archivos lo manda así cuando no hay extracto) y `ruta_web` es una cadena o `null` (una app
 * sin web, como la memoria).
 */
function resultadoValido(valor: unknown): valor is Record<string, unknown> {
  if (!esObjeto(valor)) return false;
  for (const campo of ['id', 'tipo', 'titulo', 'fecha']) {
    if (typeof valor[campo] !== 'string') return false;
  }
  const resumen = valor['resumen'];
  if (resumen !== null && typeof resumen !== 'string') return false;
  const rutaWeb = valor['ruta_web'];
  return rutaWeb === null || typeof rutaWeb === 'string';
}

/** Pasa un resultado de la app a la forma de la puerta: `resumen` siempre cadena y `ruta_web` con su `null`. */
function normalizarResultado(app: string, valor: Record<string, unknown>): ResultadoBusqueda {
  return {
    app,
    id: String(valor['id']),
    tipo: String(valor['tipo']),
    titulo: String(valor['titulo']),
    // La v0.5 manda `""` si no hay extracto; una app que mande `null` se entiende igual, sin perder el resultado.
    resumen: typeof valor['resumen'] === 'string' ? valor['resumen'] : '',
    fecha: String(valor['fecha']),
    // Un `null` es «esta app no tiene web»: se queda en `null`, no se inventa una ruta.
    ruta_web: typeof valor['ruta_web'] === 'string' ? valor['ruta_web'] : null,
  };
}

/** El cursor de la página siguiente: una sola cadena opaca, con el cursor de cada app dentro. */
export function codificarSiguiente(cursores: Record<string, string>): string {
  return Buffer.from(JSON.stringify(cursores), 'utf8').toString('base64url');
}

/**
 * Abre el cursor de `?despues=`. Devuelve `undefined` si no es un cursor de la puerta: el contrato pide una
 * cadena opaca, no un objeto JSON ni el cursor de una app sola.
 */
export function decodificarSiguiente(valor: string): Record<string, string> | undefined {
  let datos: unknown;
  try {
    datos = JSON.parse(Buffer.from(valor, 'base64url').toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
  if (!esObjeto(datos)) return undefined;
  const cursores: Record<string, string> = {};
  for (const [app, cursor] of Object.entries(datos)) {
    if (typeof cursor !== 'string') return undefined;
    cursores[app] = cursor;
  }
  return cursores;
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
  despues?: string,
): Promise<RespuestaDeApp> {
  try {
    // Cada app pagina a su manera: se le pasa su cursor, no el de la página entera.
    const consulta = new URLSearchParams(parametros);
    if (despues !== undefined && despues.length > 0) consulta.set('despues', despues);
    const respuesta = await pedirAApp({
      app,
      ruta: `/buscar?${consulta.toString()}`,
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
        detalle: `${crudos.length - buenos.length} resultado(s) sin la forma del contrato`,
      });
    }
    const siguiente = typeof cuerpo['siguiente'] === 'string' && cuerpo['siguiente'].length > 0
      ? cuerpo['siguiente']
      : undefined;
    return {
      bien: true,
      app: app.nombre,
      total: cuerpo['total'],
      resultados: buenos.map((resultado) => normalizarResultado(app.nombre, resultado)),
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
  entrada: {
    q: string;
    limite: number;
    /**
     * Los cursores que venían en `?despues=`, ya abiertos. Si están, solo se pregunta a las apps que tienen
     * uno: las demás ya dijeron que no tenían más, y volver a preguntarles repetiría su primera página.
     */
    cursores?: Record<string, string>;
    llamante: { sujeto: string; permisos: string };
  },
): Promise<Busqueda> {
  const parametros = new URLSearchParams({ q: entrada.q, limite: String(entrada.limite) });
  const apps = entrada.cursores === undefined
    ? config.apps
    : config.apps.filter((app) => entrada.cursores?.[app.nombre] !== undefined);
  const respuestas = await Promise.all(
    apps.map((app) => preguntarAApp(app, parametros, entrada.llamante, entrada.cursores?.[app.nombre])),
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

  const busqueda: Busqueda = {
    total,
    resultados,
    caidas: [...new Set(parciales.map((parcial) => parcial.app))],
  };
  if (parciales.length > 0) busqueda.parciales = parciales;
  if (Object.keys(siguiente).length > 0) busqueda.siguiente = codificarSiguiente(siguiente);
  return busqueda;
}
