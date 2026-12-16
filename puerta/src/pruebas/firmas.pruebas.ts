// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import { firmarPeticion } from '@atenea/contrato';
import { levantarJuguete } from '@atenea/contrato/servidor-juguete';

import { horaDeFirma } from '../util/tiempo.js';
import { CLAVE_CORREO, appConfig, crearAgente, crearPuertaDePrueba, pedir } from './ayuda.js';

/**
 * La hora de la firma (contrato §4.4, v0.2): cada petición que la puerta firma lleva una hora distinta y
 * creciente, porque la app rechaza una firma que ya aceptó.
 *
 * Sin esto, dos peticiones idénticas que salgan en el mismo milisegundo son la misma firma: la app tira la
 * segunda y la puerta lo cuenta como una app caída (el fallo N1 del informe de comprobación).
 */

test('la hora de la firma nunca se repite, aunque el reloj no avance', (t) => {
  // El reloj congelado es el caso malo: dos peticiones en el mismo milisegundo.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const horas = [horaDeFirma(), horaDeFirma(), horaDeFirma()];
    assert.deepEqual(
      horas,
      [horas[0], (horas[0] as number) + 1, (horas[0] as number) + 2],
      'las horas tienen que crecer de una en una',
    );

    const peticion = { metodo: 'GET', ruta: '/buscar?q=hola', sujeto: 'agente:x', permisos: 'leer', cuerpo: '' };
    const firmas = horas.map((hora) => firmarPeticion({ ...peticion, hora }, CLAVE_CORREO));
    assert.equal(new Set(firmas).size, firmas.length, 'horas distintas, firmas distintas');
  } finally {
    t.mock.timers.reset();
  }
});

test('veinte pares de búsquedas idénticas a la vez no pierden resultados ni dicen que la app está caída', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('correo', correo.url, CLAVE_CORREO)] });
  try {
    const agente = crearAgente(puerta.base);
    const cabeceras = { authorization: `Bearer ${agente.clave}` };
    const pares = 20;

    for (let par = 0; par < pares; par += 1) {
      const [uno, dos] = await Promise.all([
        pedir(`${puerta.url}/api/v1/buscar?q=hola`, { cabeceras }),
        pedir(`${puerta.url}/api/v1/buscar?q=hola`, { cabeceras }),
      ]);
      assert.equal(uno.estado, 200, uno.texto);
      assert.equal(dos.estado, 200, dos.texto);
      // La app está viva: nada de «parciales» con motivo «caida».
      assert.equal((uno.json() as { parciales?: unknown }).parciales, undefined, `par ${par + 1}: ${uno.texto}`);
      assert.equal((dos.json() as { parciales?: unknown }).parciales, undefined, `par ${par + 1}: ${dos.texto}`);
    }

    assert.equal(correo.peticiones.length, pares * 2);
    const horas = correo.peticiones.map((peticion) => peticion.cabeceras['x-atenea-hora']);
    assert.equal(new Set(horas).size, horas.length, 'cada firma lleva su propia hora');
    assert.equal(
      correo.peticiones.every((peticion) => peticion.firmaValida),
      true,
      'el juguete no debería haber rechazado ninguna firma',
    );
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});
