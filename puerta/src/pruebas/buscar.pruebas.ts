// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { levantarJuguete, puertoCerrado } from '@atenea/contrato/servidor-juguete';

import {
  CLAVE_ARCHIVOS,
  CLAVE_CORREO,
  appConfig,
  codigoDeError,
  crearAgente,
  crearPuertaDePrueba,
  pedir,
} from './ayuda.js';

/** La búsqueda en todas las apps (contrato §7): por partes, con plazo por app y sin que una frene a otra. */

const DOCUMENTO = {
  id: 'f_2m9xqa7k',
  tipo: 'documento',
  titulo: 'Factura de ejemplo',
  resumen: 'Una factura inventada',
  fecha: '2026-11-26T10:00:00Z',
  ruta_web: '/archivos/compartido/f_2m9xqa7k',
};

test('la búsqueda junta las respuestas de todas las apps', async () => {
  const correo = await levantarJuguete({
    clave: CLAVE_CORREO,
    nombre: 'correo',
    documentos: [{ ...DOCUMENTO, id: 'f_2m9xqa7k', tipo: 'correo', titulo: 'Correo de ejemplo' }],
  });
  const archivos = await levantarJuguete({
    clave: CLAVE_ARCHIVOS,
    nombre: 'archivos',
    documentos: [DOCUMENTO, { ...DOCUMENTO, id: 'f_9qa7k2m9', titulo: 'Otra factura' }],
  });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO), appConfig('archivos', archivos.url, CLAVE_ARCHIVOS)],
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const respuesta = await pedir(`${puerta.url}/api/v1/buscar?q=factura&limite=5`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(respuesta.estado, 200);
    const cuerpo = respuesta.json() as {
      total: number;
      resultados: Array<{ app: string; id: string; titulo: string }>;
      parciales?: unknown;
    };
    assert.equal(cuerpo.total, 3);
    assert.equal(cuerpo.resultados.length, 3);
    assert.deepEqual(
      cuerpo.resultados.map((resultado) => resultado.app),
      ['correo', 'archivos', 'archivos'],
    );
    assert.equal(cuerpo.parciales, undefined);

    // A cada app le llega su consulta con el límite.
    assert.equal(correo.peticiones.at(-1)?.ruta, '/buscar?q=factura&limite=5');
    assert.equal(archivos.peticiones.at(-1)?.ruta, '/buscar?q=factura&limite=5');
    assert.equal(correo.peticiones.at(-1)?.sujeto, agente.sujeto);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
    await archivos.cerrar();
  }
});

test('el límite se queda en 200 aunque se pida más, y por defecto son 50', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('correo', correo.url, CLAVE_CORREO)] });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    await pedir(`${puerta.url}/api/v1/buscar?q=&limite=9999`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(correo.peticiones.at(-1)?.ruta, '/buscar?q=&limite=200');

    await pedir(`${puerta.url}/api/v1/buscar?q=`, { cabeceras: { authorization: `Bearer ${agente.clave}` } });
    assert.equal(correo.peticiones.at(-1)?.ruta, '/buscar?q=&limite=50');
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('una app lenta no frena a las demás: se queda fuera con su plazo', async () => {
  const lenta = await levantarJuguete({
    clave: CLAVE_CORREO,
    nombre: 'lenta',
    retrasoBusquedaMs: 3000,
  });
  const rapida = await levantarJuguete({ clave: CLAVE_ARCHIVOS, nombre: 'archivos', documentos: [DOCUMENTO] });
  const puerta = await crearPuertaDePrueba({
    apps: [
      appConfig('correo', lenta.url, CLAVE_CORREO, { plazoMs: 150 }),
      appConfig('archivos', rapida.url, CLAVE_ARCHIVOS, { plazoMs: 3000 }),
    ],
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const comienzo = Date.now();
    const respuesta = await pedir(`${puerta.url}/api/v1/buscar?q=factura`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
      plazoMs: 4000,
    });
    const duracion = Date.now() - comienzo;
    assert.equal(respuesta.estado, 200);
    const cuerpo = respuesta.json() as {
      total: number;
      resultados: Array<{ app: string }>;
      parciales?: Array<{ app: string; motivo: string }>;
    };
    assert.ok(duracion < 2000, `tardó ${duracion} ms: la app lenta debería haberse cortado`);
    assert.equal(cuerpo.resultados.length, 1);
    assert.equal(cuerpo.resultados[0]?.app, 'archivos');
    assert.deepEqual(cuerpo.parciales, [
      { app: 'correo', motivo: 'plazo', detalle: 'no contestó en 150 ms' },
    ]);
  } finally {
    await puerta.cerrar();
    await lenta.cerrar();
    await rapida.cerrar();
  }
});

test('una app caída sale en parciales y la búsqueda sigue', async () => {
  const puerto = await puertoCerrado();
  const archivos = await levantarJuguete({ clave: CLAVE_ARCHIVOS, nombre: 'archivos', documentos: [DOCUMENTO] });
  const puerta = await crearPuertaDePrueba({
    apps: [
      appConfig('correo', `http://127.0.0.1:${puerto}`, CLAVE_CORREO),
      appConfig('archivos', archivos.url, CLAVE_ARCHIVOS),
    ],
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const respuesta = await pedir(`${puerta.url}/api/v1/buscar?q=factura`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    const cuerpo = respuesta.json() as {
      total: number;
      parciales?: Array<{ app: string; motivo: string }>;
    };
    assert.equal(cuerpo.total, 1);
    assert.deepEqual(cuerpo.parciales, [
      { app: 'correo', motivo: 'caida', detalle: 'no se pudo hablar con ella' },
    ]);
  } finally {
    await puerta.cerrar();
    await archivos.cerrar();
  }
});

test('una app que contesta con otra forma sale en parciales y no ensucia los resultados', async () => {
  // Una app que cumple la firma pero no la forma de la búsqueda.
  const rara = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ resultados: 'esto no es una lista' }));
  });
  await new Promise<void>((listo) => rara.listen(0, '127.0.0.1', listo));
  const puerto = (rara.address() as AddressInfo).port;
  const buena = await levantarJuguete({ clave: CLAVE_ARCHIVOS, nombre: 'archivos', documentos: [DOCUMENTO] });
  const puerta = await crearPuertaDePrueba({
    apps: [
      appConfig('correo', `http://127.0.0.1:${puerto}`, CLAVE_CORREO),
      appConfig('archivos', buena.url, CLAVE_ARCHIVOS),
    ],
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const respuesta = await pedir(`${puerta.url}/api/v1/buscar?q=factura`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    const cuerpo = respuesta.json() as {
      total: number;
      resultados: Array<{ app: string }>;
      parciales?: Array<{ app: string; motivo: string }>;
    };
    assert.equal(cuerpo.resultados.length, 1);
    assert.deepEqual(cuerpo.parciales, [
      { app: 'correo', motivo: 'respuesta_mala', detalle: 'no tiene la forma del contrato' },
    ]);
  } finally {
    await puerta.cerrar();
    await buena.cerrar();
    await new Promise<void>((listo) => rara.close(() => listo()));
  }
});

test('la búsqueda pide sesión o «leer»', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('correo', correo.url, CLAVE_CORREO)] });
  try {
    const sinNada = await pedir(`${puerta.url}/api/v1/buscar?q=a`);
    assert.equal(sinNada.estado, 401);

    const agente = crearAgente(puerta.base, { permisos: [] });
    const sinPermiso = await pedir(`${puerta.url}/api/v1/buscar?q=a`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(sinPermiso.estado, 403);
    assert.equal(codigoDeError(sinPermiso.json()), 'sin_permiso');
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('sin apps configuradas, la búsqueda contesta vacía, no rompe', async () => {
  const puerta = await crearPuertaDePrueba({ apps: [] });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const respuesta = await pedir(`${puerta.url}/api/v1/buscar?q=a`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(respuesta.estado, 200);
    assert.deepEqual(respuesta.json(), { total: 0, resultados: [] });
  } finally {
    await puerta.cerrar();
  }
});

test('la búsqueda reenvía «despues» y devuelve el «siguiente» de cada app (§5 y §7)', async () => {
  const archivos = await levantarJuguete({
    clave: CLAVE_ARCHIVOS,
    nombre: 'archivos',
    documentos: [
      { ...DOCUMENTO, id: 'f_2m9xqa7k', titulo: 'Factura uno' },
      { ...DOCUMENTO, id: 'f_9qa7k2m9', titulo: 'Factura dos' },
      { ...DOCUMENTO, id: 'f_3k2m9qa7', titulo: 'Factura tres' },
    ],
  });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('archivos', archivos.url, CLAVE_ARCHIVOS)] });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const respuesta = await pedir(`${puerta.url}/api/v1/buscar?q=factura&limite=1&despues=1`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(respuesta.estado, 200);
    assert.equal(archivos.peticiones.at(-1)?.ruta, '/buscar?q=factura&limite=1&despues=1');

    const cuerpo = respuesta.json() as {
      total: number;
      resultados: Array<{ id: string }>;
      siguiente?: Record<string, string>;
    };
    assert.equal(cuerpo.resultados.length, 1);
    assert.equal(cuerpo.resultados[0]?.id, 'f_9qa7k2m9', 'la app devolvió la página que se le pidió');
    assert.deepEqual(cuerpo.siguiente, { archivos: '2' }, 'el cursor de cada app se pasa tal cual');

    // Sin más páginas, no hay «siguiente».
    const ultima = await pedir(`${puerta.url}/api/v1/buscar?q=factura&limite=5&despues=2`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    const final = ultima.json() as { siguiente?: Record<string, string> };
    assert.equal(final.siguiente, undefined);
  } finally {
    await puerta.cerrar();
    await archivos.cerrar();
  }
});
