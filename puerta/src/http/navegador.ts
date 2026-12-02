// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage } from 'node:http';

import type { AppConfig, Config } from '../config.js';
import { cabecera } from './cuerpo.js';
import { motivoDeRutaProhibida } from './ruta.js';

/**
 * Lo que la puerta distingue cuando quien pide es una persona con un navegador: abrir una página, y volver a
 * donde iba tras entrar.
 */

/**
 * ¿Quien pide es un navegador que abre una página?
 *
 * Solo un `GET` o `HEAD`. Si el navegador dice para qué pide (`Sec-Fetch-Dest`), solo cuenta `document`: un
 * `fetch` de la web, una imagen o un `iframe` no son una página y siguen recibiendo el JSON de siempre. Si no
 * lo dice (otro cliente, una prueba), manda el `Accept`: cuenta quien pide `text/html`. Las apps, los agentes y
 * el comando piden JSON o «cualquier cosa», nunca una página.
 */
export function quierePagina(req: IncomingMessage): boolean {
  const metodo = (req.method ?? 'GET').toUpperCase();
  if (metodo !== 'GET' && metodo !== 'HEAD') return false;
  const destino = cabecera(req.headers, 'sec-fetch-dest');
  if (destino !== undefined) return destino.toLowerCase() === 'document';
  return (cabecera(req.headers, 'accept') ?? '').toLowerCase().includes('text/html');
}

/** El nombre que se ve de una app: `correo` → «Correo», `mi-app` → «Mi app». */
export function tituloDeApp(app: Pick<AppConfig, 'nombre'>): string {
  const texto = app.nombre.replace(/-/g, ' ');
  return `${texto.charAt(0).toUpperCase()}${texto.slice(1)}`;
}

/** Las apps con web, para enlazarlas desde la página de la puerta. La ruta es la de la web de la app. */
export function appsConWeb(config: Config): Array<{ nombre: string; titulo: string; ruta: string }> {
  return config.apps
    .filter((app) => app.web)
    .map((app) => ({ nombre: app.nombre, titulo: tituloDeApp(app), ruta: `/${app.nombre}/` }));
}

const LARGO_MAXIMO = 2048;
/** Controles (también los de C1), espacio y barra invertida: un navegador los quita o los vuelve `/`. */
const PROHIBIDOS = /[\u0000- \u007f-\u009f\\]/;
const ORIGEN_FALSO = 'http://ruta.invalid';

/**
 * La ruta a la que se vuelve tras entrar, **solo si es de este origen y de la web de una app**: es el sitio
 * clásico para un *open redirect*, así que se acepta lo que se sabe bueno y se descarta todo lo demás.
 *
 * Vale `/<app>` o `/<app>/…` (con su consulta) de una app con web. No vale nada que no empiece por una sola
 * `/` (`//otro.com`, `https://otro.com`, `/\otro.com`, `javascript:…`), ni lo que traiga controles, espacios,
 * barras invertidas o las rutas raras del contrato (`%2f`, `..`, `//`), ni la página de la puerta, ni una app
 * que no existe o no tiene web. Devuelve la ruta ya normalizada, o `undefined`.
 */
export function rutaDeVuelta(config: Config, valor: unknown): string | undefined {
  if (typeof valor !== 'string' || valor.length === 0 || valor.length > LARGO_MAXIMO) return undefined;
  if (!valor.startsWith('/') || valor.startsWith('//')) return undefined;
  if (PROHIBIDOS.test(valor) || valor.includes('#')) return undefined;

  let url: URL;
  try {
    url = new URL(valor, ORIGEN_FALSO);
  } catch {
    return undefined;
  }
  if (url.origin !== ORIGEN_FALSO) return undefined;
  if (motivoDeRutaProhibida(valor.split('?')[0] ?? '', url.pathname) !== undefined) return undefined;

  const ruta = url.pathname;
  const esDeUnaApp = config.apps.some(
    (app) => app.web && (ruta === `/${app.nombre}` || ruta.startsWith(`/${app.nombre}/`)),
  );
  return esDeUnaApp ? `${ruta}${url.search}` : undefined;
}
