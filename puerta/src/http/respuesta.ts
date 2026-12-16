// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { ServerResponse } from 'node:http';

import { ErrorHttp } from './errores.js';

/**
 * Las respuestas de la puerta, todas con el mismo formato de error del contrato (§5) y con las cabeceras
 * de seguridad puestas de una vez.
 */

export type Cabeceras = Record<string, string>;

const BASE: Cabeceras = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

/** La política de la página del dueño: nada de fuera, y el JavaScript, desde la propia puerta. */
export const CSP_PAGINA = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** La misma política, con el marco abierto solo al mismo origen cuando se permite incrustar la puerta. */
export function cspPagina(permitirMarcoMismoOrigen = false): string {
  return permitirMarcoMismoOrigen
    ? CSP_PAGINA.replace("frame-ancestors 'none'", "frame-ancestors 'self'")
    : CSP_PAGINA;
}

export function responderJson(res: ServerResponse, estado: number, cuerpo: unknown, extra: Cabeceras = {}): void {
  const texto = JSON.stringify(cuerpo);
  res.writeHead(estado, {
    ...BASE,
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(texto)),
    ...extra,
  });
  res.end(texto);
}

export function responderTexto(
  res: ServerResponse,
  estado: number,
  texto: string,
  tipo = 'text/plain; charset=utf-8',
  extra: Cabeceras = {},
): void {
  res.writeHead(estado, {
    ...BASE,
    'content-type': tipo,
    'content-length': String(Buffer.byteLength(texto)),
    ...extra,
  });
  res.end(texto);
}

export function responderHtml(
  res: ServerResponse,
  html: string,
  cabeceras: Cabeceras = {},
  opciones: { permitirMarcoMismoOrigen?: boolean } = {},
): void {
  const permitir = opciones.permitirMarcoMismoOrigen === true;
  responderTexto(res, 200, html, 'text/html; charset=utf-8', {
    'content-security-policy': cspPagina(permitir),
    ...(permitir ? { 'x-frame-options': 'SAMEORIGIN' } : {}),
    ...cabeceras,
  });
}

export function responderSinContenido(res: ServerResponse, estado = 204): void {
  res.writeHead(estado, { ...BASE });
  res.end();
}

export function redirigir(res: ServerResponse, destino: string, estado = 302): void {
  res.writeHead(estado, { ...BASE, location: destino });
  res.end();
}

export function responderError(res: ServerResponse, error: ErrorHttp): void {
  responderJson(res, error.estado, { error: { codigo: error.codigo, mensaje: error.message } });
}

export function responderErrorCrudo(
  res: ServerResponse,
  estado: number,
  codigo: string,
  mensaje: string,
): void {
  responderJson(res, estado, { error: { codigo, mensaje } });
}
