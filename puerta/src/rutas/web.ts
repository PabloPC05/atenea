// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage, ServerResponse } from 'node:http';

import { metodoNoPermitido } from '../http/errores.js';
import { responderHtml, responderSinContenido, responderTexto } from '../http/respuesta.js';
import { HTML_PAGINA } from '../web/pagina.js';
import { JS_APP } from '../web/javascript.js';
import { CSS_APP } from '../web/estilo.js';

/**
 * La web del dueño: la página, su JavaScript y su hoja de estilo. Todo lo demás de `/<app>/` lo sirve cada
 * app, a través de la puerta.
 */

const TIPOS: Record<string, string> = {
  '/app.js': 'text/javascript; charset=utf-8',
  '/app.css': 'text/css; charset=utf-8',
};

export function manejarWeb(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  permitirMarcoMismoOrigen = false,
): boolean {
  const metodo = (req.method ?? 'GET').toUpperCase();
  const ruta = url.pathname;

  if (ruta === '/' || ruta === '') {
    if (metodo !== 'GET' && metodo !== 'HEAD') throw metodoNoPermitido('La página se pide con un GET.');
    responderHtml(res, HTML_PAGINA, {}, { permitirMarcoMismoOrigen });
    return true;
  }

  if (ruta === '/app.js') {
    if (metodo !== 'GET' && metodo !== 'HEAD') throw metodoNoPermitido('Este archivo se pide con un GET.');
    responderTexto(res, 200, JS_APP, TIPOS['/app.js'] as string);
    return true;
  }

  if (ruta === '/app.css') {
    if (metodo !== 'GET' && metodo !== 'HEAD') throw metodoNoPermitido('Este archivo se pide con un GET.');
    responderTexto(res, 200, CSS_APP, TIPOS['/app.css'] as string);
    return true;
  }

  if (ruta === '/favicon.ico') {
    responderSinContenido(res);
    return true;
  }

  return false;
}
