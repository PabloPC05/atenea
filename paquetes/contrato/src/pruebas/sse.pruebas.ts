// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import { formatearEvento, formatearLatido, leerEventos, type EventoSSE } from '../sse.js';

async function* trozos(partes: string[]): AsyncGenerator<string> {
  for (const parte of partes) {
    yield parte;
    await Promise.resolve();
  }
}

async function recoger(partes: string[]): Promise<EventoSSE[]> {
  const eventos: EventoSSE[] = [];
  for await (const evento of leerEventos(trozos(partes))) eventos.push(evento);
  return eventos;
}

test('un evento se escribe con id, tipo y datos', () => {
  assert.equal(
    formatearEvento({ id: '12', tipo: 'correo.nuevo', datos: { tipo: 'correo.nuevo' } }),
    'id: 12\nevent: correo.nuevo\ndata: {"tipo":"correo.nuevo"}\n\n',
  );
  assert.equal(formatearEvento({ datos: 'dos\nlíneas' }), 'data: dos\ndata: líneas\n\n');
  assert.equal(formatearLatido(), ': latido\n\n');
});

test('el lector junta los eventos aunque los trozos corten por donde sea', async () => {
  const texto = 'id: 1\nevent: uno\ndata: {"a":1}\n\nid: 2\ndata: {"a":2}\n\ndata: {"a":3}\n\n';
  const entero = await recoger([texto]);
  // El último id se queda para los eventos siguientes, como manda la norma de Server-Sent Events.
  assert.deepEqual(entero, [
    { id: '1', tipo: 'uno', datos: '{"a":1}' },
    { id: '2', datos: '{"a":2}' },
    { id: '2', datos: '{"a":3}' },
  ]);

  const partido = await recoger(texto.split(''));
  assert.deepEqual(partido, entero);

  const aTrozos = await recoger([texto.slice(0, 7), texto.slice(7, 25), texto.slice(25)]);
  assert.deepEqual(aTrozos, entero);
});

test('el lector acepta CRLF, comentarios y datos de varias líneas', async () => {
  const eventos = await recoger([
    ': un latido\r\n',
    'id: 7\r\n',
    'event: dos\r\n',
    'data: primera\r\n',
    'data: segunda\r\n',
    '\r\n',
  ]);
  assert.deepEqual(eventos, [{ id: '7', tipo: 'dos', datos: 'primera\nsegunda' }]);
});

test('el id se queda el último que se vio, como dice la norma', async () => {
  const eventos = await recoger(['id: 1\ndata: a\n\n', 'data: b\n\n', 'id: 2\ndata: c\n\n']);
  assert.deepEqual(eventos, [
    { id: '1', datos: 'a' },
    { id: '1', datos: 'b' },
    { id: '2', datos: 'c' },
  ]);
});

test('un flujo que no trae eventos no da ninguno', async () => {
  assert.deepEqual(await recoger([': solo latidos\n\n']), []);
  assert.deepEqual(await recoger([]), []);
});
