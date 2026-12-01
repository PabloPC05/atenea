// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { codificarQR, type MatrizQR } from './qr.js';

/** Dibuja una matriz de QR como SVG, con su zona de silencio de cuatro módulos (la norma pide 4). */

const MARGEN = 4;

/** El `<svg>` de un QR, con un `path` por cada módulo oscuro. */
export function qrASvg(matriz: MatrizQR, opciones: { modulo?: number; titulo?: string } = {}): string {
  const modulo = opciones.modulo ?? 6;
  const lado = (matriz.tamano + MARGEN * 2) * modulo;
  const partes: string[] = [];

  for (let fila = 0; fila < matriz.tamano; fila += 1) {
    const linea = matriz.modulos[fila] as boolean[];
    let columna = 0;
    while (columna < matriz.tamano) {
      if (linea[columna] !== true) {
        columna += 1;
        continue;
      }
      // Se juntan los módulos oscuros seguidos en un solo rectángulo: el SVG queda mucho más corto.
      let fin = columna;
      while (fin + 1 < matriz.tamano && linea[fin + 1] === true) fin += 1;
      const ancho = (fin - columna + 1) * modulo;
      partes.push(
        `M${(columna + MARGEN) * modulo} ${(fila + MARGEN) * modulo}h${ancho}v${modulo}h-${ancho}z`,
      );
      columna = fin + 1;
    }
  }

  const titulo = opciones.titulo ?? 'Código QR para emparejar un dispositivo con Atenea';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${lado}" height="${lado}" viewBox="0 0 ${lado} ${lado}" role="img" aria-label="${escapar(titulo)}">`,
    `<title>${escapar(titulo)}</title>`,
    `<rect width="${lado}" height="${lado}" fill="#ffffff"/>`,
    `<path fill="#000000" d="${partes.join('')}"/>`,
    '</svg>',
  ].join('');
}

/** El QR de un texto, como `data:` URL, para enseñarlo sin pedir otra cosa. */
export function qrComoDataUrl(texto: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(qrASvg(codificarQR(texto), { modulo: 6 }), 'utf8').toString('base64')}`;
}

function escapar(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
