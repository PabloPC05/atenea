// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage } from 'node:http';

import type { Config, Zona } from '../config.js';
import { cabecera } from './cuerpo.js';

/**
 * La web en un origen y la API en otro (contrato §3, v0.7).
 *
 * Con un solo origen, todo vale en todas partes, como siempre, y el `Host` no se mira. Con dos, cada petición
 * es de la web o de la API según su `Host`, que es lo que manda el proxy de delante (Caddy lo pasa tal cual;
 * nginx, con `proxy_set_header Host $host`): en la web, la cookie de sesión y las passkeys; en la API, las
 * claves de apps y agentes. Un `Host` que no es ninguno de los dos se rechaza.
 */

/** Dónde cae una petición: en la web, en la API, o en las dos cuando solo hay un origen. */
export type ZonaPeticion = Zona | 'ambas';

/** El `host` de un origen tal y como llega en la cabecera `Host`: sin el puerto por defecto. */
function hostDeOrigen(origen: string): string {
  return new URL(origen).host.toLowerCase();
}

/** La cabecera `Host`, en minúsculas, sin el punto final ni el puerto por defecto. */
export function hostDe(req: IncomingMessage): string | undefined {
  const crudo = (cabecera(req.headers, 'host') ?? '').trim().toLowerCase();
  if (crudo.length === 0) return undefined;
  const sinPuerto = crudo.replace(/:(?:443|80)$/, '');
  return sinPuerto.replace(/\.(?=:\d+$|$)/, '');
}

/**
 * La zona de la petición, o `undefined` si su `Host` no es de la instalación (y entonces se rechaza). Con un
 * solo origen, siempre `ambas`.
 */
export function zonaDe(config: Config, req: IncomingMessage): ZonaPeticion | undefined {
  if (!config.dosOrigenes) return 'ambas';
  const host = hostDe(req);
  if (host === undefined) return undefined;
  if (host === hostDeOrigen(config.origenApi)) return 'api';
  if (config.origenes.some((origen) => hostDeOrigen(origen) === host)) return 'web';
  return undefined;
}

/** ¿Vale la cookie de sesión en esta petición? Solo en la web (o con un solo origen). */
export function admiteCookie(config: Config, req: IncomingMessage): boolean {
  const zona = zonaDe(config, req);
  return zona === 'web' || zona === 'ambas';
}

/** ¿Vale una clave de app o de agente en esta petición? Solo en la API (o con un solo origen). */
export function admiteClave(config: Config, req: IncomingMessage): boolean {
  const zona = zonaDe(config, req);
  return zona === 'api' || zona === 'ambas';
}

/**
 * La ruta de una petición dentro de la página propia de la puerta (`/`, `/app.js`, `/auth/…`), o `undefined`
 * si no entra por `rutaPuerta`. Con `rutaPuerta` en `/`, toda ruta entra tal cual.
 */
export function rutaPropia(config: Config, ruta: string): string | undefined {
  if (config.rutaPuerta === '/') return ruta;
  if (!ruta.startsWith(config.rutaPuerta)) return undefined;
  return `/${ruta.slice(config.rutaPuerta.length)}`;
}

/** Una ruta de la página propia, ya con `rutaPuerta` delante: `enRutaPuerta(config, 'auth/sesion')`. */
export function enRutaPuerta(config: Config, resto = ''): string {
  return `${config.rutaPuerta}${resto.replace(/^\/+/, '')}`;
}

/**
 * Las rutas de la cookie de sesión. Si la puerta tiene el dominio para ella (`rutaPuerta` en `/`), una sola con
 * `Path=/`, como siempre. Si lo comparte con otra web, una por cada ruta de Atenea (su página, `/api/v1` y la
 * web de cada app), para que la cookie no le llegue a la otra web ni choque con las suyas.
 */
export function rutasDeCookie(config: Config): string[] {
  if (config.rutaPuerta === '/') return ['/'];
  return [config.rutaPuerta.replace(/\/$/, ''), '/api/v1', ...config.apps.map((app) => `/${app.nombre}`)];
}

/** El nombre y las rutas de la cookie de sesión de esta instalación. */
export function formaDeCookie(config: Config): { nombre: string; rutas: string[] } {
  return { nombre: config.cookieNombre, rutas: rutasDeCookie(config) };
}
