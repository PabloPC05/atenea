// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import { ejecutarConformidad, resumirConformidad } from '../conformidad.js';
import { levantarJuguete } from '../servidor-juguete.js';

const CLAVE = Buffer.from('clave-de-la-bateria-de-conformidad-0123456789');

test('la batería da por bueno el servidor de juguete', async () => {
  const juguete = await levantarJuguete({ clave: CLAVE, nombre: 'juguete' });
  try {
    const informe = await ejecutarConformidad({ url: juguete.url, clave: CLAVE, app: 'juguete' });
    const cuenta = resumirConformidad(informe);
    assert.equal(informe.ok, true, JSON.stringify(informe.pruebas, null, 2));
    assert.equal(cuenta.mal, 0);
    assert.ok(cuenta.bien >= 10, `solo pasaron ${cuenta.bien} pruebas`);
    assert.equal(cuenta.omitida, 0);
    assert.ok(informe.pruebas.some((prueba) => prueba.nombre.includes('sin firma')));
    assert.ok(informe.pruebas.some((prueba) => prueba.nombre.includes('más de 30 s')));
    assert.ok(informe.pruebas.some((prueba) => prueba.nombre.includes('cuerpo')));
    assert.ok(
      informe.pruebas.some((prueba) => prueba.nombre.includes('firma repetida') && prueba.estado === 'bien'),
      'la batería tiene que probar que una firma repetida se rechaza (contrato v0.2)',
    );
  } finally {
    await juguete.cerrar();
  }
});

test('la batería caza una app que no mira la firma', async () => {
  const juguete = await levantarJuguete({
    clave: CLAVE,
    nombre: 'despistado',
    soloParaProbarLaBateria: { noVerificarFirma: true },
  });
  try {
    const informe = await ejecutarConformidad({ url: juguete.url, clave: CLAVE, app: 'despistado' });
    assert.equal(informe.ok, false);
    const malas = informe.pruebas.filter((prueba) => prueba.estado === 'mal').map((prueba) => prueba.nombre);
    assert.ok(malas.some((nombre) => nombre.includes('sin firma')), malas.join(', '));
    assert.ok(malas.some((nombre) => nombre.includes('otra clave')), malas.join(', '));
    assert.ok(malas.some((nombre) => nombre.includes('firma repetida')), malas.join(', '));
  } finally {
    await juguete.cerrar();
  }
});

test('la batería acepta una app sin web y las rutas de notas (contrato v0.5)', async () => {
  const juguete = await levantarJuguete({
    clave: CLAVE,
    nombre: 'memoria',
    documentos: [
      {
        id: 'proyectos/atenea.md',
        tipo: 'nota',
        titulo: 'Atenea',
        resumen: 'La nota del proyecto',
        fecha: '2026-12-01T10:00:00Z',
        ruta_web: null,
      },
    ],
  });
  try {
    const informe = await ejecutarConformidad({ url: juguete.url, clave: CLAVE, app: 'memoria' });
    assert.equal(informe.ok, true, JSON.stringify(informe.pruebas, null, 2));
    const forma = informe.pruebas.find((prueba) => prueba.nombre === 'busca con la forma del contrato');
    assert.equal(forma?.estado, 'bien', 'una app sin web manda «ruta_web: null» y eso es del contrato');
    const ids = informe.pruebas.find((prueba) => prueba.nombre === 'los IDs de la búsqueda son del contrato');
    assert.equal(ids?.estado, 'bien', 'el id de una nota es su ruta, no hace falta que empiece por «f_»');
  } finally {
    await juguete.cerrar();
  }
});

test('una app que no está se nota en el informe', async () => {
  const informe = await ejecutarConformidad({
    url: 'http://127.0.0.1:1',
    clave: CLAVE,
    app: 'fantasma',
    plazoMs: 1500,
  });
  assert.equal(informe.ok, false);
  // Lo que no se puede ni preguntar sale mal; los IDs no se pueden probar sin resultados, así que se omiten.
  const cuenta = resumirConformidad(informe);
  assert.ok(cuenta.mal >= 8, `solo ${cuenta.mal} pruebas salieron mal`);
  assert.ok(informe.pruebas.every((prueba) => prueba.estado !== 'bien'));
});
