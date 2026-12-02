// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { codificarQR, matrizComoTexto } from '../qr/qr.js';
import { qrASvg } from '../qr/svg.js';
import { JS_APP } from '../web/javascript.js';
import { HTML_PAGINA } from '../web/pagina.js';
import { CSS_APP } from '../web/estilo.js';

/**
 * El QR del emparejamiento y la página del dueño.
 *
 * Las matrices se comparan con las de una implementación independiente (`qrcode`), calculadas una vez y
 * guardadas aquí como su sha256: si el codificador se rompe, aunque sea en un módulo, salta.
 */

type CasoQR = {
  texto: string;
  opciones: { version?: number; mascara?: number };
  version: number;
  mascara: number;
  tamano: number;
  sha256: string;
};

const CASOS: CasoQR[] = [
  {
    texto: 'atenea://emparejar?codigo=AB2C3D4E&servidor=https://atenea.ejemplo.com',
    opciones: {},
    version: 5,
    mascara: 4,
    tamano: 37,
    sha256: 'a147be9215d7ebb6df48df09a6ee5880610b89577254af11a5507a8971a5ec69',
  },
  {
    texto: 'atenea://emparejar?codigo=AB2C3D4E&servidor=https://atenea.ejemplo.com',
    opciones: { version: 8 },
    version: 8,
    mascara: 4,
    tamano: 49,
    sha256: 'b26eb86141bbf2b9c084a47fc7a1af4e9a16f74f4dfda68706c4a83ec53b4ea3',
  },
  {
    texto: 'hola',
    opciones: {},
    version: 1,
    mascara: 2,
    tamano: 21,
    sha256: '13b14a70ebd14eb259bfdfb9831fc9dea2df2ee574c56f9e74c61f0677728705',
  },
  {
    texto: '',
    opciones: {},
    version: 1,
    mascara: 3,
    tamano: 21,
    sha256: 'de2e48177b471e1c97705057a9ff44a4c139c82cad57da6c631913ce30055fa5',
  },
  {
    texto: 'http://127.0.0.1:8790/',
    opciones: { version: 2 },
    version: 2,
    mascara: 6,
    tamano: 25,
    sha256: 'dbb25272319d2d3fca5632017b3e830ceb66c33355e3a4ea99ed391ee5a738a8',
  },
  {
    texto: 'http://127.0.0.1:8790/',
    opciones: { version: 2, mascara: 5 },
    version: 2,
    mascara: 5,
    tamano: 25,
    sha256: 'ce09042806a4cc57461772b337b99137aa6098c6aed3dcb4e8a679a1ac167145',
  },
  {
    texto: 'A',
    opciones: { version: 1, mascara: 0 },
    version: 1,
    mascara: 0,
    tamano: 21,
    sha256: '3f594cfc1843904d93447f4958be7aa4114f4062fecb67b78c5ea20479846f04',
  },
  {
    texto: '0123456789',
    opciones: { version: 1, mascara: 7 },
    version: 1,
    mascara: 7,
    tamano: 21,
    sha256: '6cbec9318461d5d3579628aa54ab84f280a99baf3226f311dad1d5fec824e578',
  },
  {
    texto: 'áéíóúñ€ 你好',
    opciones: {},
    version: 2,
    mascara: 1,
    tamano: 25,
    sha256: '2bc2b44209af9893e14dc3d83d514451ffb1c207ddd1b1ffa7b62d1a4bf3561f',
  },
  {
    texto: 'x'.repeat(100),
    opciones: {},
    version: 6,
    mascara: 0,
    tamano: 41,
    sha256: '3b1cbac996b5a950f7fb084505c80f58f5a2d87789861f63eb6c2d0a2337e9d0',
  },
  {
    texto: 'z'.repeat(152),
    opciones: {},
    version: 8,
    mascara: 0,
    tamano: 49,
    sha256: '19d4ec42db06784f942fa4f4c12abdc3125e1502f59a2a4fe9e5430a49d3e9ee',
  },
];

test('la matriz del QR es la misma que la de una implementación independiente', () => {
  for (const caso of CASOS) {
    const matriz = codificarQR(caso.texto, caso.opciones);
    assert.equal(matriz.version, caso.version, `versión de «${caso.texto.slice(0, 12)}…»`);
    assert.equal(matriz.mascara, caso.mascara, `máscara de «${caso.texto.slice(0, 12)}…»`);
    assert.equal(matriz.tamano, caso.tamano);
    const huella = createHash('sha256').update(matrizComoTexto(matriz)).digest('hex');
    assert.equal(huella, caso.sha256, `matriz de «${caso.texto.slice(0, 12)}…»`);
  }
});

test('un QR se dibuja en SVG con su zona de silencio', () => {
  const matriz = codificarQR('atenea://emparejar?codigo=AB2C3D4E&servidor=https://atenea.ejemplo.com');
  const svg = qrASvg(matriz, { modulo: 4 });
  const lado = (matriz.tamano + 8) * 4;
  assert.match(svg, new RegExp(`width="${lado}" height="${lado}"`));
  assert.match(svg, /<rect width="\d+" height="\d+" fill="#ffffff"\/>/);
  assert.match(svg, /<path fill="#000000" d="M/);
  assert.match(svg, /<\/svg>$/);
  // Los buscadores de las esquinas son cuadrados llenos: el SVG tiene que tener módulos oscuros arriba.
  assert.ok(svg.includes('M16 16h28v4h-28z'));
});

test('un texto demasiado largo para el nivel M se rechaza con un mensaje claro', () => {
  assert.throws(() => codificarQR('a'.repeat(200)), /demasiado largo/);
  assert.throws(() => codificarQR('a'.repeat(20), { version: 1 }), /no cabe/);
  assert.throws(() => codificarQR('x', { version: 12 }), /no soportada/);
});

test('el JavaScript de la página es sintácticamente válido', () => {
  // Parsea el módulo tal cual: si hay una coma o una llave de menos, esto lanza.
  assert.doesNotThrow(() => new Function(JS_APP));
});

test('la página y su JavaScript se hablan: todos los ids que usa el JS existen en el HTML', () => {
  const idsDelHtml = new Set<string>();
  for (const coincidencia of HTML_PAGINA.matchAll(/\sid="([^"]+)"/g)) {
    const id = coincidencia[1];
    if (id) idsDelHtml.add(id);
  }

  const usados = new Set<string>();
  for (const coincidencia of JS_APP.matchAll(/\$\('([^']+)'\)/g)) {
    const id = coincidencia[1];
    if (id) usados.add(id);
  }

  assert.ok(usados.size >= 10, `el JavaScript solo usa ${usados.size} ids: ¿está vacío?`);
  const faltan = [...usados].filter((id) => !idsDelHtml.has(id));
  assert.deepEqual(faltan, [], `el JavaScript busca ids que no están en la página: ${faltan.join(', ')}`);
});

test('la página no lleva scripts en línea, para que valga una política estricta', () => {
  assert.doesNotMatch(HTML_PAGINA, /<script(?![^>]*\bsrc=)[^>]*>/);
  // Relativas: la página puede vivir en `/atenea/` y no en `/` (v0.7).
  assert.match(HTML_PAGINA, /<script src="app\.js"/);
  assert.match(HTML_PAGINA, /<link rel="stylesheet" href="app\.css">/);
  assert.doesNotMatch(HTML_PAGINA, /onclick=|onload=/);
});

test('la hoja de estilo es CSS sencillo y no se le cuela nada raro', () => {
  assert.match(CSS_APP, /:root/);
  assert.doesNotMatch(CSS_APP, /@import|url\(/);
});
