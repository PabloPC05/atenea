// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/**
 * La AGPL-3.0 en el código y en lo que se distribuye (contrato §11): cada fuente dice de qué licencia es, y la
 * imagen y el paquete llevan el LICENSE con el programa. Se comprueba sin red y sin construir nada.
 */

const RAIZ = fileURLToPath(new URL('../../../', import.meta.url));

function fuentesDe(carpeta: string): string[] {
  const salida: string[] = [];
  for (const entrada of readdirSync(carpeta)) {
    const ruta = join(carpeta, entrada);
    if (statSync(ruta).isDirectory()) salida.push(...fuentesDe(ruta));
    else if (entrada.endsWith('.ts')) salida.push(ruta);
  }
  return salida;
}

test('cada fuente dice que es AGPL-3.0', () => {
  const fuentes = [
    ...fuentesDe(join(RAIZ, 'puerta', 'src')),
    ...fuentesDe(join(RAIZ, 'paquetes', 'contrato', 'src')),
  ];
  assert.ok(fuentes.length >= 40, `solo se han visto ${fuentes.length} fuentes`);

  const sinCabecera = fuentes.filter((ruta) => {
    const primerasLineas = readFileSync(ruta, 'utf8').split('\n', 10).join('\n');
    return !primerasLineas.includes('SPDX-License-Identifier: AGPL-3.0-only');
  });
  assert.deepEqual(sinCabecera, [], 'estas fuentes no dicen que son AGPL-3.0');
});

test('el LICENSE va con lo que se distribuye: ni fuera de la imagen ni fuera del paquete', () => {
  const dockerignore = readFileSync(join(RAIZ, '.dockerignore'), 'utf8');
  assert.doesNotMatch(dockerignore, /^LICENSE$/m, 'la imagen no puede quedarse sin la licencia');

  const dockerfile = readFileSync(join(RAIZ, 'puerta', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /COPY LICENSE/, 'el Dockerfile tiene que copiar el LICENSE a la imagen');

  const paquete = readFileSync(join(RAIZ, 'nixos', 'paquete.nix'), 'utf8');
  assert.match(paquete, /install -Dm644 LICENSE \$out\/share\/licenses\//, 'el paquete tiene que instalar el LICENSE');

  // Y el LICENSE es de verdad la AGPL-3.0.
  const licencia = readFileSync(join(RAIZ, 'LICENSE'), 'utf8');
  assert.match(licencia, /GNU AFFERO GENERAL PUBLIC LICENSE/);
});
