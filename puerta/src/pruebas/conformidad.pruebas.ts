// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import { ejecutarConformidad, resumirConformidad } from '@atenea/contrato/conformidad';
import { levantarJuguete } from '@atenea/contrato/servidor-juguete';

import { CLAVE_CORREO, appConfig, crearAgente, crearPuertaDePrueba, pedir } from './ayuda.js';

/**
 * La batería de conformidad contra el servidor de juguete, y el camino completo por la puerta: lo que la
 * batería exige a una app es lo que la puerta le manda.
 */

test('la app de juguete pasa la batería con la misma clave que usa la puerta', async () => {
  const juguete = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  try {
    const informe = await ejecutarConformidad({ url: juguete.url, clave: CLAVE_CORREO, app: 'correo' });
    const cuenta = resumirConformidad(informe);
    assert.equal(informe.ok, true, JSON.stringify(informe.pruebas.filter((p) => p.estado === 'mal'), null, 2));
    assert.equal(cuenta.mal, 0);
  } finally {
    await juguete.cerrar();
  }
});

test('lo que la puerta firma es lo que la batería espera: búsqueda y eventos por la puerta', async () => {
  const juguete = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', juguete.url, CLAVE_CORREO)],
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const buscar = await pedir(`${puerta.url}/api/v1/buscar?q=factura&limite=5`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(buscar.estado, 200);
    const cuerpo = buscar.json() as { total: number; resultados: Array<Record<string, string>> };
    assert.equal(cuerpo.total, 1);
    const resultado = cuerpo.resultados[0] ?? {};
    for (const campo of ['id', 'tipo', 'titulo', 'resumen', 'fecha', 'ruta_web']) {
      assert.equal(typeof resultado[campo], 'string', `falta ${campo}`);
    }
    assert.match(String(resultado['id']), /^f_[0-9a-z]{8}$/);

    // Y la app dice que las firmas que le llegan por la puerta son buenas.
    assert.ok(juguete.peticiones.length > 0);
    assert.ok(juguete.peticiones.every((peticion) => peticion.firmaValida));
  } finally {
    await puerta.cerrar();
    await juguete.cerrar();
  }
});
