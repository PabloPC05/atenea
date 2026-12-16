// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import { CSP_PAGINA, cspPagina, responderTexto } from '../http/respuesta.js';
import { CSS_APP } from './estilo.js';

/**
 * Las páginas de error, para quien abre algo en un navegador: en vez del JSON crudo, una pantalla con una
 * frase en cristiano y un sitio a donde ir. La API sigue contestando JSON a quien pide JSON.
 *
 * Cada página lleva su hoja de estilo dentro (con su hash en la política de contenido) y ningún JavaScript:
 * se sirve en cualquier ruta y en cualquiera de los dos orígenes, y con una hoja aparte tendría que acertar
 * con una ruta relativa o con otro origen.
 */

export type DatosDePagina = {
  estado: number;
  /** A dónde lleva «Ir al inicio»: la página de la puerta, con su origen si no se está en el de la web. */
  inicio: string;
  /** El nombre de la app que falla, si el error es de una app (`Correo`). */
  app?: string;
  /** La frase de la propia app, si la dio (`Ese enlace ya no existe`). Se pone como texto, nunca como HTML. */
  detalleDeLaApp?: string;
  /** Si se permite enmarcar la página en un marco del mismo origen. */
  permitirMarcoMismoOrigen?: boolean;
};

type Texto = { titulo: string; detalle: string; reintentar: boolean; entrar: boolean };

function textoDe(estado: number, app: string | undefined): Texto {
  const de = app ?? 'La aplicación';
  switch (estado) {
    case 400:
      return { titulo: 'Esa dirección no es válida', detalle: 'Mira que esté bien escrita o vuelve al inicio.', reintentar: false, entrar: false };
    case 401:
      return { titulo: 'Entra para seguir', detalle: 'Esto es solo para quien ha entrado en su Atenea.', reintentar: false, entrar: true };
    case 403:
      return { titulo: 'No tienes permiso', detalle: 'Con lo que has usado para entrar no se puede abrir esto.', reintentar: false, entrar: false };
    case 404:
      return { titulo: 'No encontramos esa página', detalle: 'La dirección no existe o ya no está aquí.', reintentar: false, entrar: false };
    case 405:
      return { titulo: 'Esto no se abre así', detalle: 'Vuelve al inicio y entra desde ahí.', reintentar: false, entrar: false };
    case 413:
      return { titulo: 'Es demasiado grande', detalle: 'Lo que se ha enviado pasa del tamaño que admite Atenea.', reintentar: false, entrar: false };
    case 421:
      return { titulo: 'Esa no es la dirección de Atenea', detalle: 'Esta instalación contesta en otra dirección: ábrela desde el inicio.', reintentar: false, entrar: false };
    case 429:
      return { titulo: 'Demasiados intentos', detalle: 'Espera unos minutos y vuelve a probar.', reintentar: true, entrar: false };
    case 502:
      return {
        titulo: app ? `${de} no está disponible` : 'No está disponible',
        detalle: `Atenea no consigue hablar con ${app ?? 'la aplicación'} ahora mismo. Suele ser cosa de un momento: prueba otra vez.`,
        reintentar: true,
        entrar: false,
      };
    case 503:
      return { titulo: 'Hay mucha actividad', detalle: 'Prueba otra vez en un momento.', reintentar: true, entrar: false };
    case 504:
      return {
        titulo: app ? `${de} tarda demasiado` : 'Tarda demasiado',
        detalle: `${app ?? 'La aplicación'} no ha contestado a tiempo. Prueba otra vez en un momento.`,
        reintentar: true,
        entrar: false,
      };
    default:
      return estado >= 500
        ? {
            titulo: 'Algo ha fallado',
            detalle: 'No es culpa tuya. Prueba otra vez y, si sigue pasando, avisa a quien administra la instalación.',
            reintentar: true,
            entrar: false,
          }
        : { titulo: 'No se ha podido abrir', detalle: 'Vuelve al inicio y prueba desde ahí.', reintentar: false, entrar: false };
  }
}

/** Escapa lo que va dentro de un texto o de un atributo en comillas dobles. */
export function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** La política de estas páginas: la de la puerta, con su única hoja de estilo por hash. */
const HASH_DEL_ESTILO = createHash('sha256').update(CSS_APP).digest('base64');
export const CSP_ERROR = CSP_PAGINA.replace("style-src 'self'", `style-src 'sha256-${HASH_DEL_ESTILO}'`).replace(
  "script-src 'self'",
  "script-src 'none'",
);

/** Lo que dice la propia app, si cabe en una frase: sin saltos de línea y sin pasarse. */
export function frasePropia(valor: unknown): string | undefined {
  if (typeof valor !== 'string') return undefined;
  const limpio = valor.replace(/\s+/g, ' ').trim();
  return limpio.length > 0 && limpio.length <= 240 ? limpio : undefined;
}

export function htmlDeError(datos: DatosDePagina): string {
  const texto = textoDe(datos.estado, datos.app);
  const detalle = datos.detalleDeLaApp ?? texto.detalle;
  const enlaces = [
    texto.entrar
      ? `<a class="boton" href="${escaparHtml(datos.inicio)}">Entrar</a>`
      : `<a class="boton${texto.reintentar ? ' secundario' : ''}" href="${escaparHtml(datos.inicio)}">Ir al inicio</a>`,
    ...(texto.reintentar ? ['<a class="boton" href="">Probar otra vez</a>'] : []),
  ];
  if (texto.reintentar) enlaces.reverse();
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escaparHtml(texto.titulo)} · Atenea</title>
<style>${CSS_APP}</style>
</head>
<body>
<main class="pagina-error">
  <p class="marca">Atenea</p>
  <h1>${escaparHtml(texto.titulo)}</h1>
  <p>${escaparHtml(detalle)}</p>
  <p class="acciones">${enlaces.join(' ')}</p>
</main>
</body>
</html>
`;
}

/** Contesta con la página de error y el mismo código HTTP que habría llevado el JSON. */
export function responderPaginaDeError(res: ServerResponse, datos: DatosDePagina): void {
  const permitir = datos.permitirMarcoMismoOrigen === true;
  responderTexto(res, datos.estado, htmlDeError(datos), 'text/html; charset=utf-8', {
    'content-security-policy': permitir
      ? cspPagina(true).replace("style-src 'self'", `style-src 'sha256-${HASH_DEL_ESTILO}'`).replace(
          "script-src 'self'",
          "script-src 'none'",
        )
      : CSP_ERROR,
    ...(permitir ? { 'x-frame-options': 'SAMEORIGIN' } : {}),
  });
}
