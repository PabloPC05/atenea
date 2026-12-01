// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import { leerEventosDeRespuesta, type EventoSSE } from '@atenea/contrato';
import { levantarJuguete } from '@atenea/contrato/servidor-juguete';

import {
  CLAVE_ARCHIVOS,
  CLAVE_CORREO,
  appConfig,
  codigoDeError,
  crearAgente,
  crearPuertaDePrueba,
  esperar,
  pedir,
} from './ayuda.js';

/** Los eventos de todas las apps (contrato §8): juntos, con Last-Event-ID y con latido. */

const FECHA = '2026-11-26T10:00:00Z';

async function leerEventos(
  url: string,
  cabeceras: Record<string, string>,
  cuantos: number,
  plazoMs = 3000,
): Promise<EventoSSE[]> {
  const control = new AbortController();
  const respuesta = await fetch(url, {
    headers: cabeceras,
    signal: AbortSignal.any([control.signal, AbortSignal.timeout(plazoMs)]),
  });
  assert.equal(respuesta.status, 200);
  assert.match(respuesta.headers.get('content-type') ?? '', /text\/event-stream/);

  const eventos: EventoSSE[] = [];
  try {
    for await (const evento of leerEventosDeRespuesta(respuesta)) {
      eventos.push(evento);
      if (eventos.length >= cuantos) break;
    }
  } finally {
    control.abort();
  }
  return eventos;
}

test('los eventos de todas las apps salen juntos, con el nombre de la app dentro', async () => {
  const correo = await levantarJuguete({
    clave: CLAVE_CORREO,
    nombre: 'correo',
    eventos: [{ tipo: 'correo.nuevo', id: '1', fecha: FECHA, datos: { de: 'ana@ejemplo.com' } }],
  });
  const archivos = await levantarJuguete({
    clave: CLAVE_ARCHIVOS,
    nombre: 'archivos',
    eventos: [{ tipo: 'archivos.subido', id: '1', fecha: FECHA, datos: { ruta: 'Carpeta/a.pdf' } }],
  });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO), appConfig('archivos', archivos.url, CLAVE_ARCHIVOS)],
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const eventos = await leerEventos(
      `${puerta.url}/api/v1/eventos`,
      { authorization: `Bearer ${agente.clave}` },
      2,
    );
    assert.equal(eventos.length, 2);
    const ids = eventos.map((evento) => evento.id).sort();
    assert.deepEqual(ids, ['archivos:1', 'correo:1']);

    const deCorreo = eventos.find((evento) => evento.id === 'correo:1');
    const sobre = JSON.parse(deCorreo?.datos ?? '{}') as {
      app: string;
      tipo: string;
      id: string;
      fecha: string;
      datos: { de: string };
    };
    assert.equal(sobre.app, 'correo');
    assert.equal(sobre.tipo, 'correo.nuevo');
    assert.equal(sobre.id, '1');
    assert.equal(sobre.fecha, FECHA);
    assert.equal(sobre.datos.de, 'ana@ejemplo.com');
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
    await archivos.cerrar();
  }
});

test('el Last-Event-ID de la puerta se traduce al de cada app', async () => {
  const correo = await levantarJuguete({
    clave: CLAVE_CORREO,
    nombre: 'correo',
    eventos: [
      { tipo: 'correo.nuevo', id: '1', fecha: FECHA },
      { tipo: 'correo.nuevo', id: '2', fecha: FECHA },
    ],
  });
  const archivos = await levantarJuguete({
    clave: CLAVE_ARCHIVOS,
    nombre: 'archivos',
    eventos: [{ tipo: 'archivos.subido', id: '1', fecha: FECHA }],
  });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO), appConfig('archivos', archivos.url, CLAVE_ARCHIVOS)],
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const eventos = await leerEventos(
      `${puerta.url}/api/v1/eventos`,
      { authorization: `Bearer ${agente.clave}`, 'last-event-id': 'correo:1' },
      2,
    );

    // Al correo se le pide después del 1; a archivos no se le pide nada.
    assert.equal(correo.peticiones.at(-1)?.cabeceras['last-event-id'], '1');
    assert.equal(archivos.peticiones.at(-1)?.cabeceras['last-event-id'], undefined);

    const ids = eventos.map((evento) => evento.id).sort();
    assert.deepEqual(ids, ['archivos:1', 'correo:2']);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
    await archivos.cerrar();
  }
});

test('los eventos que pasan mientras se escucha llegan sin reconectar', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('correo', correo.url, CLAVE_CORREO)] });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const control = new AbortController();
    const respuesta = await fetch(`${puerta.url}/api/v1/eventos`, {
      headers: { authorization: `Bearer ${agente.clave}` },
      signal: control.signal,
    });
    const lector = respuesta.body?.getReader();
    assert.ok(lector);

    await esperar(100);
    correo.emitir({ tipo: 'correo.nuevo', id: '7', fecha: FECHA, datos: { asunto: 'Hola' } });

    let texto = '';
    const limite = Date.now() + 3000;
    while (Date.now() < limite && !texto.includes('correo:7')) {
      const trozo = await lector.read();
      if (trozo.value) texto += new TextDecoder().decode(trozo.value);
    }
    control.abort();
    assert.match(texto, /id: correo:7/);
    assert.match(texto, /"asunto":"Hola"/);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('el flujo manda latidos para que nadie lo corte por estar callado', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    latidoEventosMs: 60,
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const control = new AbortController();
    const respuesta = await fetch(`${puerta.url}/api/v1/eventos`, {
      headers: { authorization: `Bearer ${agente.clave}` },
      signal: control.signal,
    });
    const lector = respuesta.body?.getReader();
    assert.ok(lector);
    let texto = '';
    const limite = Date.now() + 2000;
    while (Date.now() < limite && !texto.includes(': latido')) {
      const trozo = await lector.read();
      if (trozo.value) texto += new TextDecoder().decode(trozo.value);
    }
    control.abort();
    assert.match(texto, /: latido/);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('al reconectar con el último id no se pierde lo que llegó', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('correo', correo.url, CLAVE_CORREO)] });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const control = new AbortController();
    const respuesta = await fetch(`${puerta.url}/api/v1/eventos`, {
      headers: { authorization: `Bearer ${agente.clave}` },
      signal: control.signal,
    });
    const lector = respuesta.body?.getReader();
    assert.ok(lector);
    await lector.read(); // la primera lectura trae las cabeceras ya resueltas
    control.abort();

    correo.emitir({ tipo: 'correo.nuevo', id: '5', fecha: FECHA, datos: { asunto: 'Mientras no estabas' } });

    const eventos = await leerEventos(
      `${puerta.url}/api/v1/eventos`,
      { authorization: `Bearer ${agente.clave}`, 'last-event-id': 'correo:0' },
      1,
    );
    assert.equal(eventos[0]?.id, 'correo:5');
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('los eventos piden sesión o «leer»', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('correo', correo.url, CLAVE_CORREO)] });
  try {
    const sinNada = await pedir(`${puerta.url}/api/v1/eventos`);
    assert.equal(sinNada.estado, 401);

    const sinPermiso = crearAgente(puerta.base, { permisos: [] });
    const respuesta = await pedir(`${puerta.url}/api/v1/eventos`, {
      cabeceras: { authorization: `Bearer ${sinPermiso.clave}` },
    });
    assert.equal(respuesta.estado, 403);
    assert.equal(codigoDeError(respuesta.json()), 'sin_permiso');
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('una app caída no rompe el flujo: la otra sigue mandando', async () => {
  const archivos = await levantarJuguete({
    clave: CLAVE_ARCHIVOS,
    nombre: 'archivos',
    eventos: [{ tipo: 'archivos.subido', id: '1', fecha: FECHA }],
  });
  const puerta = await crearPuertaDePrueba({
    apps: [
      appConfig('correo', 'http://127.0.0.1:1', CLAVE_CORREO),
      appConfig('archivos', archivos.url, CLAVE_ARCHIVOS),
    ],
  });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const eventos = await leerEventos(
      `${puerta.url}/api/v1/eventos`,
      { authorization: `Bearer ${agente.clave}` },
      1,
    );
    assert.equal(eventos[0]?.id, 'archivos:1');
  } finally {
    await puerta.cerrar();
    await archivos.cerrar();
  }
});

test('cada sujeto tiene un tope de flujos abiertos, y al cerrar uno se libera', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('correo', correo.url, CLAVE_CORREO)] });
  const controles: AbortController[] = [];
  const abrir = async (): Promise<Response> => {
    const control = new AbortController();
    controles.push(control);
    return fetch(`${puerta.url}/api/v1/eventos`, {
      headers: { authorization: `Bearer ${agente.clave}` },
      signal: control.signal,
    });
  };
  const agente = crearAgente(puerta.base, { permisos: ['leer'] });
  try {
    for (let abierto = 0; abierto < 5; abierto += 1) {
      assert.equal((await abrir()).status, 200, `el flujo ${abierto + 1} debería abrirse`);
    }

    // El sexto no: cada flujo abre una conexión por app y se queda abierta.
    const sexto = await pedir(`${puerta.url}/api/v1/eventos`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(sexto.estado, 429);
    assert.equal(codigoDeError(sexto.json()), 'demasiados_flujos');

    // Se cierra uno y vuelve a haber sitio.
    controles[0]?.abort();
    await esperar(150);
    const otro = await abrir();
    assert.equal(otro.status, 200, 'al cerrar un flujo, el sujeto recupera su sitio');
  } finally {
    for (const control of controles) control.abort();
    await puerta.cerrar();
    await correo.cerrar();
  }
});
