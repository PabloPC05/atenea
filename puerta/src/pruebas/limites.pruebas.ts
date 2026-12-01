// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';

import { levantarJuguete } from '@atenea/contrato/servidor-juguete';

import { origenDeLlamada } from '../http/cuerpo.js';
import {
  CLAVE_CORREO,
  appConfig,
  crearPuertaDePrueba,
  pedir,
  registrarDueno,
} from './ayuda.js';

/**
 * De dónde viene quien llama, para los límites de intentos (contrato §3: la puerta vive detrás del proxy).
 *
 * Lo que se prueba: que el cliente no elija su cubo con una cabecera, y que un sitio no deje sin emparejar a
 * otro.
 */

function peticionFalsa(remota: string, reenviada?: string): IncomingMessage {
  return {
    headers: reenviada === undefined ? {} : { 'x-forwarded-for': reenviada },
    socket: { remoteAddress: remota },
  } as unknown as IncomingMessage;
}

test('la IP del limitador es el último salto de X-Forwarded-For, no lo que invente el cliente', () => {
  // El proxy de casa añade a la derecha; lo de la izquierda es del cliente y no vale.
  assert.equal(origenDeLlamada(peticionFalsa('127.0.0.1', '9.9.9.9, 1.2.3.4'), true), '1.2.3.4');
  assert.equal(origenDeLlamada(peticionFalsa('127.0.0.1', '203.0.113.9'), true), '203.0.113.9');
  // IPv6 con corchetes y puerto, y con la zona fuera.
  assert.equal(origenDeLlamada(peticionFalsa('::1', '[2001:db8::1]:443'), true), '2001:db8::1');
  // Si el último salto no es una dirección, no se usa: se queda la conexión.
  assert.equal(origenDeLlamada(peticionFalsa('127.0.0.1', '203.0.113.9, no-es-una-ip'), true), '127.0.0.1');
  assert.equal(origenDeLlamada(peticionFalsa('127.0.0.1', '203.0.113.9, '), true), '203.0.113.9');
  // Sin confiar en el proxy, manda la conexión.
  assert.equal(origenDeLlamada(peticionFalsa('127.0.0.1', '203.0.113.9'), false), '127.0.0.1');
  // Y si quien llama no es el proxy de casa (una dirección pública), la cabecera no se cree.
  assert.equal(origenDeLlamada(peticionFalsa('198.51.100.4', '203.0.113.9'), true), '198.51.100.4');
});

test('60 intentos con una X-Forwarded-For distinta cada uno no esquivan el límite', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    config: { confiarProxy: true },
  });
  try {
    const estados = new Set<number>();
    for (let intento = 0; intento < 25; intento += 1) {
      const respuesta = await pedir(`${puerta.url}/api/v1/dispositivos/emparejar`, {
        metodo: 'POST',
        json: { codigo: 'AAAA-AAAA', nombre: 'A la fuerza' },
        cabeceras: { 'x-forwarded-for': `10.0.0.${intento}, 203.0.113.9` },
      });
      estados.add(respuesta.estado);
    }
    assert.deepEqual([...estados].sort(), [401, 429], `estados vistos: ${[...estados].join(', ')}`);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('los fallos de un sitio no dejan al dueño de otro sin poder emparejar', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    config: { confiarProxy: true },
  });
  try {
    const atacante = { 'x-forwarded-for': '198.51.100.1' };
    let ultima = 0;
    for (let intento = 0; intento < 25; intento += 1) {
      const respuesta = await pedir(`${puerta.url}/api/v1/dispositivos/emparejar`, {
        metodo: 'POST',
        json: { codigo: 'AAAA-AAAA', nombre: 'A la fuerza' },
        cabeceras: atacante,
      });
      ultima = respuesta.estado;
      if (ultima === 429) break;
    }
    assert.equal(ultima, 429, 'el atacante debería estar cortado');

    const { cookie } = await registrarDueno(puerta.url, puerta.base);
    const pareja = await pedir(`${puerta.url}/api/v1/dispositivos/parejas`, {
      metodo: 'POST',
      json: { permisos: ['leer'] },
      cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(pareja.estado, 201, pareja.texto);
    const { codigo } = pareja.json() as { codigo: string };

    const delDueno = await pedir(`${puerta.url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo, nombre: 'iPhone del dueño' },
      cabeceras: { 'x-forwarded-for': '198.51.100.2' },
    });
    assert.equal(delDueno.estado, 201, 'el dueño, desde su IP, puede emparejar: su cubo está libre');
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});
