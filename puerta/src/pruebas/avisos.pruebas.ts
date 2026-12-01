// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { createServer as crearServidorHttp2 } from 'node:http2';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { levantarJuguete } from '@atenea/contrato/servidor-juguete';

import { crearEmisorApns, type TransporteAvisos } from '../avisos/apns.js';
import { EmisorDeJuguete } from './emisor-juguete.js';
import { avisoDelEvento } from '../avisos/centinela.js';
import type { ConfigAvisos } from '../config.js';
import { crearDispositivo } from '../dispositivos/dispositivos.js';
import {
  CLAVE_CORREO,
  appConfig,
  codigoDeError,
  crearPuertaDePrueba,
  esperar,
  pedir,
} from './ayuda.js';

/** Los avisos al iPhone (contrato §8): los tokens por dispositivo, el centinela y el emisor de APNs. */

const TOKEN_APNS = 'a'.repeat(64);

function configAvisos(clave: Buffer, extra: Partial<ConfigAvisos> = {}): ConfigAvisos {
  return {
    clave,
    claveArchivo: '/tmp/apns.p8',
    equipo: 'EQUIPO1234',
    keyId: 'CLAVE12345',
    tema: 'com.ejemplo.atenea',
    entorno: 'desarrollo',
    urlBase: 'https://api.push.apple.com',
    ...extra,
  };
}

function claveP8(): { pem: Buffer; publica: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  return { pem: Buffer.from(pem, 'utf8'), publica: publicKey };
}

async function conLaPuerta(
  hacer: (contexto: { url: string; base: Parameters<typeof crearDispositivo>[0] }) => Promise<void>,
): Promise<void> {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('correo', correo.url, CLAVE_CORREO)] });
  try {
    await hacer({ url: puerta.url, base: puerta.base });
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
}

test('un dispositivo apunta su token de APNs y puede quitarlo', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const dispositivo = crearDispositivo(base, {
      tipo: 'dispositivo',
      nombre: 'iPhone',
      permisos: 'leer',
      ahoraMs: Date.now(),
    });

    const apuntado = await pedir(`${url}/api/v1/dispositivos/avisos`, {
      metodo: 'POST',
      json: { token: TOKEN_APNS, entorno: 'desarrollo' },
      cabeceras: { authorization: `Bearer ${dispositivo.clave}` },
    });
    assert.equal(apuntado.estado, 201);
    assert.doesNotMatch(apuntado.texto, /clave_sha256/);

    const malo = await pedir(`${url}/api/v1/dispositivos/avisos`, {
      metodo: 'POST',
      json: { token: 'no vale' },
      cabeceras: { authorization: `Bearer ${dispositivo.clave}` },
    });
    assert.equal(malo.estado, 400);
    assert.equal(codigoDeError(malo.json()), 'token_invalido');

    const quitado = await pedir(`${url}/api/v1/dispositivos/avisos/${TOKEN_APNS}`, {
      metodo: 'DELETE',
      cabeceras: { authorization: `Bearer ${dispositivo.clave}` },
    });
    assert.equal(quitado.estado, 204);

    const otraVez = await pedir(`${url}/api/v1/dispositivos/avisos/${TOKEN_APNS}`, {
      metodo: 'DELETE',
      cabeceras: { authorization: `Bearer ${dispositivo.clave}` },
    });
    assert.equal(otraVez.estado, 204, 'quitar dos veces no se queja');

    const ajeno = await pedir(`${url}/api/v1/dispositivos/avisos/${'b'.repeat(64)}`, {
      metodo: 'DELETE',
      cabeceras: { authorization: `Bearer ${dispositivo.clave}` },
    });
    assert.equal(ajeno.estado, 404);
  });
});

test('el token lo apunta el dispositivo, no la sesión de la web', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await (async () => {
      const { registrarDueno } = await import('./ayuda.js');
      return registrarDueno(url, base);
    })();
    const respuesta = await pedir(`${url}/api/v1/dispositivos/avisos`, {
      metodo: 'POST',
      json: { token: TOKEN_APNS },
      cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(respuesta.estado, 401);
  });
});

test('el centinela manda el aviso cuando un evento lo pide', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const emisor = new EmisorDeJuguete();
  const { pem } = claveP8();
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    emisorAvisos: emisor,
    sinCentinela: false,
    config: { avisos: configAvisos(pem) },
  });
  try {
    const dispositivo = crearDispositivo(puerta.base, {
      tipo: 'dispositivo',
      nombre: 'iPhone',
      permisos: 'leer',
      ahoraMs: Date.now(),
    });
    const apuntado = await pedir(`${puerta.url}/api/v1/dispositivos/avisos`, {
      metodo: 'POST',
      json: { token: TOKEN_APNS, entorno: 'desarrollo' },
      cabeceras: { authorization: `Bearer ${dispositivo.clave}` },
    });
    assert.equal(apuntado.estado, 201);

    // El centinela se conecta por su cuenta: se espera a que lo haya hecho.
    const limite = Date.now() + 3000;
    while (Date.now() < limite && !correo.peticiones.some((peticion) => peticion.ruta.startsWith('/eventos'))) {
      await esperar(20);
    }
    assert.ok(
      correo.peticiones.some((peticion) => peticion.ruta.startsWith('/eventos')),
      'el centinela debería estar escuchando',
    );

    correo.emitir({
      tipo: 'correo.nuevo',
      id: '1',
      fecha: new Date().toISOString(),
      datos: {
        asunto: 'Una factura',
        aviso: { titulo: 'Correo de ana@ejemplo.com', cuerpo: 'Una factura' },
      },
    });

    const esperando = Date.now() + 3000;
    while (Date.now() < esperando && emisor.avisos.length === 0) await esperar(20);
    assert.equal(emisor.avisos.length, 1);
    const enviado = emisor.avisos[0];
    assert.equal(enviado?.token, TOKEN_APNS);
    assert.equal(enviado?.titulo, 'Correo de ana@ejemplo.com');
    assert.equal(enviado?.cuerpo, 'Una factura');
    assert.equal(enviado?.tema, 'com.ejemplo.atenea');
    assert.equal(enviado?.entorno, 'desarrollo');
    assert.deepEqual(enviado?.datos, { app: 'correo', tipo: 'correo.nuevo', id: '1' });
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('un evento que no pide aviso no despierta a nadie, y un token revocado tampoco', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const emisor = new EmisorDeJuguete();
  const { pem } = claveP8();
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    emisorAvisos: emisor,
    sinCentinela: false,
    config: { avisos: configAvisos(pem) },
  });
  try {
    const conToken = crearDispositivo(puerta.base, {
      tipo: 'dispositivo',
      nombre: 'iPhone',
      permisos: 'leer',
      ahoraMs: Date.now(),
    });
    await pedir(`${puerta.url}/api/v1/dispositivos/avisos`, {
      metodo: 'POST',
      json: { token: TOKEN_APNS },
      cabeceras: { authorization: `Bearer ${conToken.clave}` },
    });

    const limite = Date.now() + 3000;
    while (Date.now() < limite && !correo.peticiones.some((peticion) => peticion.ruta.startsWith('/eventos'))) {
      await esperar(20);
    }

    correo.emitir({ tipo: 'correo.leido', id: '1', fecha: new Date().toISOString(), datos: { asunto: 'Sin aviso' } });
    await esperar(300);
    assert.equal(emisor.avisos.length, 0, 'sin «aviso» no se manda nada');

    // Se revoca el token y el aviso siguiente ya no sale.
    await pedir(`${puerta.url}/api/v1/dispositivos/avisos/${TOKEN_APNS}`, {
      metodo: 'DELETE',
      cabeceras: { authorization: `Bearer ${conToken.clave}` },
    });
    correo.emitir({
      tipo: 'correo.nuevo',
      id: '2',
      fecha: new Date().toISOString(),
      datos: { aviso: { titulo: 'Ya no debería salir' } },
    });
    await esperar(400);
    assert.equal(emisor.avisos.length, 0);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('el aviso de un evento se lee de sus datos, y sin título no hay aviso', () => {
  assert.deepEqual(avisoDelEvento({ aviso: { titulo: 'Hola', cuerpo: 'Mundo' } }), {
    titulo: 'Hola',
    cuerpo: 'Mundo',
  });
  assert.deepEqual(avisoDelEvento({ aviso: { titulo: 'Hola' } }), { titulo: 'Hola' });
  assert.equal(avisoDelEvento({ aviso: { cuerpo: 'sin título' } }), undefined);
  assert.equal(avisoDelEvento({ aviso: 'no es un objeto' }), undefined);
  assert.equal(avisoDelEvento({}), undefined);
  assert.equal(avisoDelEvento(null), undefined);
});

test('el emisor de APNs firma el JWT como Apple pide y manda el aviso al camino del token', async () => {
  const { pem, publica } = claveP8();
  const llamadas: Array<{ urlBase: string; ruta: string; cabeceras: Record<string, string>; cuerpo: string }> = [];
  const transporte: TransporteAvisos = async (peticion) => {
    llamadas.push(peticion);
    return { estado: 200, cuerpo: '' };
  };
  const emisor = crearEmisorApns(configAvisos(pem), transporte);

  const resultado = await emisor.enviar({
    token: TOKEN_APNS,
    entorno: 'desarrollo',
    tema: 'com.ejemplo.atenea',
    titulo: 'Correo nuevo',
    cuerpo: 'De ana@ejemplo.com',
    datos: { app: 'correo', tipo: 'correo.nuevo', id: '1' },
  });
  assert.deepEqual(resultado, { entregado: true });

  const llamada = llamadas[0];
  assert.ok(llamada);
  assert.equal(llamada.ruta, `/3/device/${TOKEN_APNS}`);
  assert.equal(llamada.cabeceras['apns-topic'], 'com.ejemplo.atenea');
  assert.equal(llamada.cabeceras['apns-push-type'], 'alert');
  assert.equal(llamada.cabeceras['content-type'], 'application/json');

  const carga = JSON.parse(llamada.cuerpo) as {
    aps: { alert: { title: string; body: string }; sound: string };
    datos: Record<string, string>;
  };
  assert.equal(carga.aps.alert.title, 'Correo nuevo');
  assert.equal(carga.aps.alert.body, 'De ana@ejemplo.com');
  assert.equal(carga.aps.sound, 'default');
  assert.deepEqual(carga.datos, { app: 'correo', tipo: 'correo.nuevo', id: '1' });

  const [cabecera, reclamos, firma] = (llamada.cabeceras['authorization'] ?? '').replace(/^bearer /, '').split('.');
  assert.ok(cabecera && reclamos && firma);
  assert.deepEqual(JSON.parse(Buffer.from(cabecera, 'base64url').toString('utf8')), {
    alg: 'ES256',
    kid: 'CLAVE12345',
  });
  const contenido = JSON.parse(Buffer.from(reclamos, 'base64url').toString('utf8')) as { iss: string; iat: number };
  assert.equal(contenido.iss, 'EQUIPO1234');
  assert.ok(contenido.iat > 1_700_000_000);
  const valida = verify(
    'sha256',
    Buffer.from(`${cabecera}.${reclamos}`),
    { key: publica, dsaEncoding: 'ieee-p1363' },
    Buffer.from(firma, 'base64url'),
  );
  assert.equal(valida, true, 'la firma ES256 del JWT no valida');

  // El JWT se reutiliza mientras no caduque.
  const primero = emisor.firmarJwt();
  const segundo = emisor.firmarJwt();
  assert.equal(primero, segundo);
});

test('un aviso rechazado por APNs queda dicho, sin romper nada', async () => {
  const { pem } = claveP8();
  const transporte: TransporteAvisos = async () => ({
    estado: 400,
    cuerpo: JSON.stringify({ reason: 'BadDeviceToken' }),
  });
  const emisor = crearEmisorApns(configAvisos(pem), transporte);
  const resultado = await emisor.enviar({ token: TOKEN_APNS, entorno: 'produccion', tema: 'x', titulo: 'Hola' });
  assert.deepEqual(resultado, { entregado: false, detalle: 'BadDeviceToken' });
});

test('el emisor habla HTTP/2 de verdad: se le puede poner un APNs de juguete', async () => {
  const { pem } = claveP8();
  const recibidas: Array<{ camino: string; cabeceras: Record<string, unknown>; cuerpo: string }> = [];
  const servidor = crearServidorHttp2();
  servidor.on('stream', (flujo, cabeceras) => {
    let cuerpo = '';
    flujo.on('data', (trozo: Buffer) => {
      cuerpo += trozo.toString('utf8');
    });
    flujo.on('end', () => {
      recibidas.push({ camino: String(cabeceras[':path']), cabeceras, cuerpo });
      flujo.respond({ ':status': 200 });
      flujo.end();
    });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
  const puerto = (servidor.address() as AddressInfo).port;

  try {
    const emisor = crearEmisorApns(
      configAvisos(pem, { urlBase: `http://127.0.0.1:${puerto}` }),
    );
    const resultado = await emisor.enviar({
      token: TOKEN_APNS,
      entorno: 'desarrollo',
      tema: 'com.ejemplo.atenea',
      titulo: 'Hola',
      cuerpo: 'Desde el juguete',
    });
    assert.equal(resultado.entregado, true, JSON.stringify(resultado));
    assert.equal(recibidas.length, 1);
    assert.equal(recibidas[0]?.camino, `/3/device/${TOKEN_APNS}`);
    assert.equal(recibidas[0]?.cabeceras['apns-topic'], 'com.ejemplo.atenea');
    assert.match(String(recibidas[0]?.cabeceras['authorization']), /^bearer /);
    assert.equal(
      (JSON.parse(recibidas[0]?.cuerpo ?? '{}') as { aps: { alert: { title: string } } }).aps.alert.title,
      'Hola',
    );
  } finally {
    await new Promise<void>((listo) => servidor.close(() => listo()));
  }
});

test('un token de APNs que ya es de otro dispositivo no se le quita: 409', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const primero = crearDispositivo(base, {
      tipo: 'dispositivo',
      nombre: 'iPhone uno',
      permisos: 'leer',
      ahoraMs: Date.now(),
    });
    const segundo = crearDispositivo(base, {
      tipo: 'dispositivo',
      nombre: 'iPhone dos',
      permisos: 'leer',
      ahoraMs: Date.now(),
    });

    const uno = await pedir(`${url}/api/v1/dispositivos/avisos`, {
      metodo: 'POST',
      json: { token: TOKEN_APNS },
      cabeceras: { authorization: `Bearer ${primero.clave}` },
    });
    assert.equal(uno.estado, 201);

    const dos = await pedir(`${url}/api/v1/dispositivos/avisos`, {
      metodo: 'POST',
      json: { token: TOKEN_APNS },
      cabeceras: { authorization: `Bearer ${segundo.clave}` },
    });
    assert.equal(dos.estado, 409);
    assert.equal(codigoDeError(dos.json()), 'token_de_otro_dispositivo');

    // El primero sigue siendo el dueño del token: puede quitarlo.
    const suyo = await pedir(`${url}/api/v1/dispositivos/avisos/${TOKEN_APNS}`, {
      metodo: 'DELETE',
      cabeceras: { authorization: `Bearer ${primero.clave}` },
    });
    assert.equal(suyo.estado, 204);

    // Y su propio dispositivo puede repetirlo sin quejarse.
    const otraVez = await pedir(`${url}/api/v1/dispositivos/avisos`, {
      metodo: 'POST',
      json: { token: TOKEN_APNS },
      cabeceras: { authorization: `Bearer ${primero.clave}` },
    });
    assert.equal(otraVez.estado, 201);
  });
});

test('el centinela se firma con un agente que existe de verdad, no con un sujeto inventado', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const emisor = new EmisorDeJuguete();
  const { pem } = claveP8();
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    emisorAvisos: emisor,
    sinCentinela: false,
    config: { avisos: configAvisos(pem) },
  });
  try {
    const limite = Date.now() + 3000;
    while (Date.now() < limite && !correo.peticiones.some((peticion) => peticion.ruta.startsWith('/eventos'))) {
      await esperar(20);
    }
    const escucha = correo.peticiones.find((peticion) => peticion.ruta.startsWith('/eventos'));
    assert.ok(escucha, 'el centinela debería estar escuchando');

    const sujeto = escucha.sujeto;
    assert.match(sujeto, /^agente:/);
    const id = sujeto.slice('agente:'.length);
    const fila = puerta.base.consultarUno<{ id: string; nombre: string; permisos: string; tipo: string }>(
      'SELECT id, nombre, permisos, tipo FROM dispositivos WHERE id = ?',
      id,
    );
    assert.ok(fila, `el sujeto ${sujeto} debería estar en la tabla de dispositivos`);
    assert.equal(fila?.tipo, 'agente');
    assert.equal(fila?.nombre, 'Avisos de la puerta');
    assert.equal(fila?.permisos, 'leer');
    assert.equal(escucha.permisos, 'leer', 'y solo con permiso de lectura');

    // La lista del dueño lo enseña, así que se puede revocar como cualquier otro.
    const { cookie } = await (async () => {
      const { registrarDueno } = await import('./ayuda.js');
      return registrarDueno(puerta.url, puerta.base);
    })();
    const lista = await pedir(`${puerta.url}/api/v1/dispositivos`, { cabeceras: { cookie } });
    assert.match(lista.texto, /Avisos de la puerta/);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});
