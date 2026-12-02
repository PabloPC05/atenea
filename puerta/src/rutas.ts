// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { Config } from './config.js';

/**
 * Las rutas públicas del contrato (§3): lo que una app declara público pasa por la puerta sin sesión, con
 * sujeto `anonimo` y sin permisos; la app comprueba el token y sus límites.
 *
 * La declaración usa la ruta pública completa (`/api/v1/archivos/compartido/*` o `/archivos/compartido/*`)
 * para que no haya dudas de por dónde entra.
 */

export type Coincidencia = {
  app: Config['apps'][number];
  /** La ruta pública, sin consulta. */
  ruta: string;
  /** El origen por el que entra, si la web y la API van separadas (v0.7). */
  origen: 'web' | 'api';
};

/** Quita la consulta de una ruta. */
export function sinConsulta(ruta: string): string {
  const corte = ruta.indexOf('?');
  return corte === -1 ? ruta : ruta.slice(0, corte);
}

function coincide(patron: string, ruta: string): boolean {
  if (patron.endsWith('*')) return ruta.startsWith(patron.slice(0, -1));
  return patron === ruta;
}

/**
 * Busca si la petición cae en una ruta pública declarada por alguna app.
 *
 * Con `ignorarMetodo` se contesta si el camino está declarado aunque el método no valga: así se puede
 * contestar 405 en vez de un 401 confuso.
 */
export function buscarRutaPublica(
  config: Config,
  rutaConConsulta: string,
  metodo: string,
  opciones: { ignorarMetodo?: boolean } = {},
): Coincidencia | undefined {
  const ruta = sinConsulta(rutaConConsulta);
  const metodoMayusculas = metodo.toUpperCase();
  for (const app of config.apps) {
    for (const declarada of app.rutasPublicas) {
      if (!coincide(declarada.ruta, ruta)) continue;
      if (opciones.ignorarMetodo === true) return { app, ruta, origen: declarada.origen };
      const valeElMetodo =
        declarada.metodos.includes(metodoMayusculas) ||
        (metodoMayusculas === 'HEAD' && declarada.metodos.includes('GET'));
      if (valeElMetodo) return { app, ruta, origen: declarada.origen };
    }
  }
  return undefined;
}

/**
 * Parte una ruta pública en la app y la ruta que se le manda. Devuelve `undefined` si la ruta no entra por
 * el prefijo de esa app (una declaración que no encaja con la app es un error de configuración).
 */
export function partirRutaDeApp(
  app: Config['apps'][number],
  rutaConConsulta: string,
): { rutaApp: string; rutaPublica: string } | undefined {
  const prefijoApi = `/api/v1/${app.nombre}`;
  const prefijoWeb = `/${app.nombre}`;

  if (rutaConConsulta === prefijoApi || rutaConConsulta.startsWith(`${prefijoApi}/`) || rutaConConsulta.startsWith(`${prefijoApi}?`)) {
    const resto = rutaConConsulta.slice(prefijoApi.length);
    return { rutaApp: resto.startsWith('?') ? `/${resto}` : resto.length === 0 ? '/' : resto, rutaPublica: rutaConConsulta };
  }
  if (rutaConConsulta === prefijoWeb || rutaConConsulta.startsWith(`${prefijoWeb}/`) || rutaConConsulta.startsWith(`${prefijoWeb}?`)) {
    const resto = rutaConConsulta.slice(prefijoWeb.length);
    return { rutaApp: resto.startsWith('?') ? `/${resto}` : resto.length === 0 ? '/' : resto, rutaPublica: rutaConConsulta };
  }
  return undefined;
}

/** La app cuyo prefijo casa con la ruta, si hay alguna. */
export function appDeLaRuta(config: Config, rutaConConsulta: string): Config['apps'][number] | undefined {
  const ruta = sinConsulta(rutaConConsulta);
  const api = /^\/api\/v1\/([^/]+)/.exec(ruta);
  if (api?.[1]) return config.apps.find((app) => app.nombre === api[1]);
  const web = /^\/([^/]+)/.exec(ruta);
  if (web?.[1]) {
    const candidata = config.apps.find((app) => app.nombre === web[1]);
    if (candidata) return candidata;
  }
  return undefined;
}
