// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// Las pruebas del preflight de la integración: `node --test pruebas/integracion/preflight.pruebas.mjs`.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  comprobarPreflight,
  crearSistema,
  cumpleVersionNode,
  formatearErroresPreflight,
  necesitaNavegador,
  PIEZAS,
} from './preflight.mjs';

const ARCHIVOS = {
  puerta: ['package.json', 'puerta/package.json', 'paquetes/contrato/package.json'],
  comando: ['bin/atenea', 'src/cli.ts'],
  correo: ['servidor/servidor.mjs', 'servidor/prueba/imap-juguete.mjs', 'servidor/prueba/smtp-juguete.mjs', 'web/package.json'],
  archivos: ['servidor/src/principal.mjs', 'web/package.json'],
  memoria: ['bin/cli-memoria.mjs', 'package.json'],
};

const ARTEFACTOS = {
  puerta: ['puerta/dist/main.js'],
  memoria: ['dist/cli.js'],
  correo: ['web/dist/index.html'],
  archivos: ['web/dist/index.html'],
};

const integracion = fileURLToPath(new URL('./integracion.mjs', import.meta.url));

function escribir(base, ruta, contenido = 'x\n') {
  const absoluta = join(base, ...ruta.split('/'));
  mkdirSync(dirname(absoluta), { recursive: true });
  writeFileSync(absoluta, contenido);
}

function git(cwd, argumentos) {
  const resultado = spawnSync('git', argumentos, { cwd, encoding: 'utf8' });
  assert.equal(resultado.status, 0, `git ${argumentos.join(' ')} falló: ${resultado.stderr}`);
}

function crearFixture(t, { artefactos = true, moduloPlaywright = true } = {}) {
  const raiz = mkdtempSync(join(tmpdir(), 'atenea preflight '));
  t.after(() => rmSync(raiz, { recursive: true, force: true }));
  const piezas = {};

  for (const nombre of PIEZAS) {
    const dir = join(raiz, 'piezas', nombre);
    mkdirSync(dir, { recursive: true });
    for (const archivo of ARCHIVOS[nombre]) escribir(dir, archivo);
    for (const archivo of artefactos ? ARTEFACTOS[nombre] ?? [] : []) escribir(dir, archivo);
    if (nombre === 'puerta') {
      escribir(dir, 'package.json', '{"name":"atenea","private":true}\n');
    }
    git(dir, ['init', '--quiet', '-b', 'main']);
    git(dir, ['config', 'user.email', 'pruebas@ejemplo.com']);
    git(dir, ['config', 'user.name', 'Pruebas']);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '--quiet', '-m', 'Pieza de prueba']);
    piezas[nombre] = dir;
  }

  if (moduloPlaywright) {
    escribir(
      piezas.archivos,
      'web/node_modules/playwright/index.js',
      `module.exports = { chromium: { executablePath: () => ${JSON.stringify(process.execPath)} } };\n`,
    );
  }

  const cache = join(raiz, 'cache-playwright');
  mkdirSync(join(cache, 'chromium-1234'), { recursive: true });
  return { raiz, piezas, cache };
}

function argumentosDePiezas(piezas) {
  return PIEZAS.flatMap((nombre) => [`--${nombre}=${piezas[nombre]}`]);
}

function ejecutarIntegracion(argumentos, { env = {} } = {}) {
  return spawnSync(process.execPath, [integracion, ...argumentos], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

test('la versión de Node se compara con el mínimo 22.18 y acepta posteriores', () => {
  assert.equal(cumpleVersionNode('22.18.0'), true);
  assert.equal(cumpleVersionNode('22.18.1'), true);
  assert.equal(cumpleVersionNode('23.0.0'), true);
  assert.equal(cumpleVersionNode('22.17.9'), false);
  assert.equal(cumpleVersionNode('20.19.0'), false);
  assert.equal(cumpleVersionNode('no-es-una-version'), false);
});

test('el preflight solo pide Playwright si se piden los puntos 2 o 9', () => {
  assert.equal(necesitaNavegador(null), true);
  assert.equal(necesitaNavegador(new Set(['1', '3'])), false);
  assert.equal(necesitaNavegador(new Set(['2'])), true);
  assert.equal(necesitaNavegador(new Set(['9'])), true);
});

test('pasa con rutas personalizadas con espacios, artefactos pendientes y caché de Chromium', async (t) => {
  const { piezas, cache } = crearFixture(t, { artefactos: false, moduloPlaywright: false });
  const sistema = crearSistema({ env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cache } });
  const resultado = await comprobarPreflight({
    fuentes: piezas,
    opciones: {},
    sistema,
  });

  assert.deepEqual(resultado.errores, []);
  assert.deepEqual(resultado.pendientes, ['puerta', 'correo', 'archivos', 'memoria']);
  assert.ok(resultado.comprobaciones.includes('npm'));
  assert.ok(resultado.comprobaciones.includes('Playwright'));
  assert.ok(resultado.comprobaciones.includes('rutas de las 5 piezas'));
  assert.match(formatearErroresPreflight(['fallo de prueba']), /1 problema:[\s\S]*fallo de prueba[\s\S]*Corrige lo indicado/);
});

test('la orden de integración con --solo-comprobar=1 sale con 0 si todo está listo', (t) => {
  const { piezas, raiz } = crearFixture(t);
  const salida = ejecutarIntegracion(
    [...argumentosDePiezas(piezas), '--solo-comprobar=1', '--json=' + join(raiz, 'resultado.json')],
    { env: { PLAYWRIGHT_BROWSERS_PATH: join(raiz, 'sin-cache') } },
  );

  assert.equal(salida.status, 0, salida.stderr);
  assert.match(salida.stdout, /^preflight: todo listo \(/);
  assert.match(salida.stdout, /rutas de las 5 piezas/);
  assert.match(salida.stdout, /Playwright/);
  assert.equal(salida.stderr, '');
});

test('una ruta personalizada que no existe sale con código no cero y dice cuál es y cómo arreglarla', (t) => {
  const { piezas } = crearFixture(t);
  const inexistente = join(piezas.correo, 'no-existe');
  const salida = ejecutarIntegracion(
    [...argumentosDePiezas({ ...piezas, correo: inexistente }), '--solo-comprobar=1'],
  );

  assert.equal(salida.status, 1);
  assert.match(salida.stderr, /preflight/);
  assert.ok(salida.stderr.includes(inexistente));
  assert.ok(salida.stderr.includes(`--correo=${inexistente}`));
  assert.match(salida.stderr, /Revisa la ruta/);
  assert.match(salida.stderr, /Corrige lo indicado/);
});

test('con --sin-construir=1 faltan artefactos: avisa de cada pieza y no intenta construir', (t) => {
  const { piezas } = crearFixture(t, { artefactos: false, moduloPlaywright: false });
  const salida = ejecutarIntegracion(
    [...argumentosDePiezas(piezas), '--sin-construir=1', '--puntos=1', '--solo-comprobar=1'],
  );

  assert.equal(salida.status, 1);
  for (const nombre of ['puerta', 'correo', 'archivos', 'memoria']) {
    assert.ok(salida.stderr.includes(`${nombre}: falta`), `falta el aviso de ${nombre}:\n${salida.stderr}`);
  }
  assert.match(salida.stderr, /quita --sin-construir=1/);
  assert.ok(!salida.stderr.includes('npm: no está en PATH'));
});

test('sin Playwright no pasa si se piden los puntos 2 o 9, pero sí si solo se pide el 1', (t) => {
  const { piezas, raiz } = crearFixture(t, { moduloPlaywright: false });
  const sinCache = join(raiz, 'sin-cache');

  const conNavegador = ejecutarIntegracion([...argumentosDePiezas(piezas), '--solo-comprobar=1'], {
    env: { PLAYWRIGHT_BROWSERS_PATH: sinCache },
  });
  assert.equal(conNavegador.status, 1);
  assert.match(conNavegador.stderr, /Playwright:/);
  assert.match(conNavegador.stderr, /npm install/);

  const soloPunto1 = ejecutarIntegracion([...argumentosDePiezas(piezas), '--puntos=1', '--solo-comprobar=1'], {
    env: { PLAYWRIGHT_BROWSERS_PATH: sinCache },
  });
  assert.equal(soloPunto1.status, 0, soloPunto1.stderr);
  assert.match(soloPunto1.stdout, /Playwright no necesario para los puntos pedidos/);
});

test('el preflight junta varios problemas: versión de Node, npm ausente y certificado sin clave', async (t) => {
  const { piezas, cache, raiz } = crearFixture(t, { artefactos: false, moduloPlaywright: false });
  const base = crearSistema({ env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cache } });
  const sistema = {
    ...base,
    versionNode: '22.17.9',
    disponible: (programa) => (programa === 'npm' ? false : base.disponible(programa)),
  };
  const resultado = await comprobarPreflight({
    fuentes: piezas,
    opciones: { certificado: join(raiz, 'certificado-que-falta.pem') },
    sistema,
  });

  assert.equal(resultado.errores.length, 3, resultado.errores.join('\n'));
  assert.ok(resultado.errores.some((error) => /Node: se necesita 22\.18\.0/.test(error)));
  assert.ok(resultado.errores.some((error) => /npm: no está en PATH y hay que construir/.test(error)));
  assert.ok(resultado.errores.some((error) => /--clave=<ruta>/.test(error)));
});

test('git ausente se diagnostica una vez y no impide señalar las rutas', async (t) => {
  const { piezas, cache } = crearFixture(t, { artefactos: true });
  const base = crearSistema({ env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cache } });
  const sistema = {
    ...base,
    disponible: (programa) => (programa === 'git' ? false : base.disponible(programa)),
  };
  const resultado = await comprobarPreflight({ fuentes: piezas, opciones: {}, sistema });

  assert.deepEqual(resultado.errores, [
    'git: no está en PATH. Instala git (hace falta para registrar los commits de las piezas y sembrar las notas).',
  ]);
});

test('si a Chromium le faltan bibliotecas, lo dice y sugiere --bibliotecas', async (t) => {
  const { piezas, cache } = crearFixture(t);
  const base = crearSistema({ env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cache } });
  const sistema = {
    ...base,
    bibliotecasFaltantes: () => ['libglib-2.0.so.0', 'libnss3.so'],
  };
  const resultado = await comprobarPreflight({ fuentes: piezas, opciones: {}, sistema });

  assert.equal(resultado.errores.length, 1, resultado.errores.join('\n'));
  assert.match(resultado.errores[0], /faltan bibliotecas del sistema: libglib-2\.0\.so\.0, libnss3\.so/);
  assert.match(resultado.errores[0], /--bibliotecas=/);
});

test('con --bibliotecas se comprueban las bibliotecas con esa ruta adicional', async (t) => {
  const { piezas, cache } = crearFixture(t);
  const base = crearSistema({ env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cache } });
  let recibidas = null;
  const sistema = {
    ...base,
    bibliotecasFaltantes: (_ejecutable, rutas) => {
      recibidas = rutas;
      return [];
    },
  };
  const resultado = await comprobarPreflight({
    fuentes: piezas,
    opciones: { bibliotecas: '/opt/lib-uno:/opt/lib-dos' },
    sistema,
  });

  assert.deepEqual(resultado.errores, []);
  assert.equal(recibidas, '/opt/lib-uno:/opt/lib-dos');
});

test('las fuentes url#rama se aceptan sin tocar disco y las mal formadas se rechazan', async (t) => {
  const { piezas, cache } = crearFixture(t, { artefactos: false, moduloPlaywright: false });
  const sistema = crearSistema({ env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: cache } });
  const remota = 'https://ejemplo.invalid/atenea-correo.git#fase-1';

  const valida = await comprobarPreflight({
    fuentes: { ...piezas, correo: remota },
    opciones: {},
    sistema,
  });
  assert.deepEqual(valida.errores, []);
  assert.notEqual(valida.info.correo.ruta, piezas.correo);

  const malFormada = await comprobarPreflight({
    fuentes: { ...piezas, correo: 'https://ejemplo.invalid/atenea-correo.git#' },
    opciones: {},
    sistema,
  });
  assert.ok(malFormada.errores.some((error) => /correo: la fuente git/.test(error)));
  assert.ok(malFormada.errores.some((error) => /<url>#<rama o commit>/.test(error)));
});
