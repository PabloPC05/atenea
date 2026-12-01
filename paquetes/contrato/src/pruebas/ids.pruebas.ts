// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ALFABETO_BASE32,
  base32Crockford,
  esId,
  esIdCorreo,
  esIdDeNota,
  esIdDocumento,
  generarIdCorreo,
  generarIdDocumento,
  normalizarMessageId,
} from '../ids.js';
import { citarCorreo, citarDocumento, citarNota, diaDeFecha } from '../citas.js';

test('el base32 es el de Crockford, en minúscula y con el alfabeto del contrato', () => {
  assert.equal(ALFABETO_BASE32, '0123456789abcdefghjkmnpqrstvwxyz');
  // 16 bits dan cuatro caracteres de 5 bits, y el último se completa con ceros a la derecha.
  assert.equal(base32Crockford(new Uint8Array([0x00, 0x00])), '0000');
  assert.equal(base32Crockford(new Uint8Array([0xff, 0xff]), 4).length, 4);
  // Sin letras que se confundan: ni i, ni l, ni o, ni u.
  assert.doesNotMatch(base32Crockford(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), /[ilou]/);
});

test('un ID de documento es f_ y ocho caracteres, y se reconoce', () => {
  const id = generarIdDocumento();
  assert.match(id, /^f_[0-9a-z]{8}$/);
  assert.equal(esIdDocumento(id), true);
  assert.equal(esId(id), true);
  assert.equal(esIdDocumento('f_ABCDEFGH'), false);
  assert.equal(esIdDocumento('g_abcdefgh'), false);
  assert.equal(esIdDocumento('f_abcdefg'), false);
  assert.equal(esIdDocumento('f_abcdefghi'), false);
  assert.equal(esIdDocumento('f_abcdefgi'), false, 'la «i» no está en el alfabeto');
});

test('el id de una nota es su ruta en la memoria, y se reconoce (contrato v0.5)', () => {
  assert.equal(esIdDeNota('proyectos/atenea.md'), true);
  assert.equal(esIdDeNota('atenea.md'), true);
  assert.equal(esIdDeNota('a/b/c/nota.markdown'), true);
  // No son rutas de nota: sin extensión, con `%`, con `..`, con `\` o con `//`.
  assert.equal(esIdDeNota('proyectos/atenea'), false);
  assert.equal(esIdDeNota('proyectos/atenea%2Emd'), false);
  assert.equal(esIdDeNota('../atenea.md'), false);
  assert.equal(esIdDeNota('proyectos\\atenea.md'), false);
  assert.equal(esIdDeNota('proyectos//atenea.md'), false);
  assert.equal(esIdDeNota('/atenea.md'), false);
  assert.equal(esIdDeNota(''), false);
  // Y un id de documento no es una nota: cada comprobación es la suya.
  assert.equal(esIdDeNota('f_2m9xqa7k'), false);
});

test('el ID del correo sale del Message-ID normalizado y no cambia con la carpeta', () => {
  const uno = generarIdCorreo({ messageId: '<ABC.123@Ejemplo.COM>', cuenta: 'una@ejemplo.com', fecha: '2026-11-26', remitente: 'ana@ejemplo.com' });
  const otro = generarIdCorreo({ messageId: 'abc.123@ejemplo.com', cuenta: 'otra@ejemplo.com', fecha: '2026-12-01', remitente: 'otro@ejemplo.com' });
  assert.equal(uno, otro);
  assert.match(uno, /^c_[0-9a-z]{12}$/);
  assert.equal(esIdCorreo(uno), true);
  assert.equal(esId(uno), true);

  const distinto = generarIdCorreo({ messageId: '<otro@ejemplo.com>', cuenta: 'una@ejemplo.com', fecha: '2026-11-26', remitente: 'ana@ejemplo.com' });
  assert.notEqual(uno, distinto);
});

test('sin Message-ID, el ID del correo sale de cuenta, fecha y remitente', () => {
  const semilla = { cuenta: 'una@ejemplo.com', fecha: '2026-11-26T10:00:00Z', remitente: 'ana@ejemplo.com' };
  const uno = generarIdCorreo(semilla);
  const otro = generarIdCorreo({ ...semilla, fecha: '2026-11-26T10:00:01Z' });
  assert.match(uno, /^c_[0-9a-z]{12}$/);
  assert.notEqual(uno, otro);
  assert.equal(uno, generarIdCorreo({ ...semilla }));
  assert.notEqual(uno, generarIdCorreo({ ...semilla, messageId: '<x@ejemplo.com>' }));
});

test('normalizarMessageId quita ángulos, espacios y mayúsculas', () => {
  assert.equal(normalizarMessageId('  <AbC@Ejemplo.COM>  '), 'abc@ejemplo.com');
  assert.equal(normalizarMessageId('abc@ejemplo.com'), 'abc@ejemplo.com');
  assert.equal(normalizarMessageId('<<doble@ejemplo.com>>'), 'doble@ejemplo.com');
});

test('las citas del contrato se formatean igual que en el documento', () => {
  assert.equal(citarDocumento({ id: 'f_2m9xqa7k', ruta: 'Carpeta/archivo.pdf' }), '[doc: f_2m9xqa7k · Carpeta/archivo.pdf]');
  assert.equal(citarDocumento({ id: 'f_2m9xqa7k', ruta: '/Carpeta/archivo.pdf' }), '[doc: f_2m9xqa7k · Carpeta/archivo.pdf]');
  assert.equal(
    citarCorreo({ id: 'c_3hq8z0v2k1ma', fecha: '2026-11-26T10:00:00Z', asunto: '  Una   factura ' }),
    '[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Una factura»]',
  );
  assert.equal(citarNota('memoria/notas/reunion.md'), '[[reunion]]');
  assert.equal(citarNota('/notas/Idea'), '[[Idea]]');
  assert.equal(diaDeFecha('2026-11-26'), '2026-11-26');
  assert.throws(() => diaDeFecha('no es una fecha'), /no válida/);
});
