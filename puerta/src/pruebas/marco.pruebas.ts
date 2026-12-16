// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import { crearPuertaDePrueba, pedir } from './ayuda.js';

/** Por defecto la puerta no se deja enmarcar; con `permitirMarcoMismoOrigen` abre el marco solo al mismo origen. */

const NAVEGADOR = { accept: 'text/html', 'sec-fetch-dest': 'document' };

test('por defecto las páginas HTML siguen con X-Frame-Options: DENY y frame-ancestors none', async () => {
  const puerta = await crearPuertaDePrueba({ apps: [] });
  try {
    const pagina = await pedir(`${puerta.url}/`, { cabeceras: NAVEGADOR });
    assert.equal(pagina.estado, 200);
    assert.equal(pagina.cabeceras.get('x-frame-options'), 'DENY');
    assert.match(pagina.cabeceras.get('content-security-policy') ?? '', /frame-ancestors 'none'/);

    const error = await pedir(`${puerta.url}/no-existe`, { cabeceras: NAVEGADOR });
    assert.equal(error.estado, 404);
    assert.equal(error.cabeceras.get('x-frame-options'), 'DENY');
    assert.match(error.cabeceras.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  } finally {
    await puerta.cerrar();
  }
});

test('con permitirMarcoMismoOrigen, las páginas HTML usan SAMEORIGIN y frame-ancestors self', async () => {
  const puerta = await crearPuertaDePrueba({ apps: [], config: { permitirMarcoMismoOrigen: true } });
  try {
    const pagina = await pedir(`${puerta.url}/`, { cabeceras: NAVEGADOR });
    assert.equal(pagina.estado, 200);
    assert.equal(pagina.cabeceras.get('x-frame-options'), 'SAMEORIGIN');
    const csp = pagina.cabeceras.get('content-security-policy') ?? '';
    assert.match(csp, /frame-ancestors 'self'/);
    assert.doesNotMatch(csp, /frame-ancestors 'none'/);

    const error = await pedir(`${puerta.url}/no-existe`, { cabeceras: NAVEGADOR });
    assert.equal(error.estado, 404);
    assert.equal(error.cabeceras.get('x-frame-options'), 'SAMEORIGIN');
    assert.match(error.cabeceras.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
  } finally {
    await puerta.cerrar();
  }
});
