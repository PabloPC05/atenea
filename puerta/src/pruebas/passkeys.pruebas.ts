// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import { levantarJuguete } from '@atenea/contrato/servidor-juguete';

import { crearCodigo } from '../auth/codigos.js';
import { crearAutenticador } from './autenticador.js';
import type { BaseDeDatos } from '../db.js';
import {
  CLAVE_ARCHIVOS,
  CLAVE_CORREO,
  ORIGEN,
  appConfig,
  codigoDeError,
  crearAgente,
  crearPuertaDePrueba,
  pedir,
  registrarDueno,
} from './ayuda.js';

/**
 * Las passkeys del dueño (contrato §4.1): el código del primer arranque, la entrada, la recuperación por
 * enlace de un solo uso y la sesión.
 */

async function conLaPuerta(
  hacer: (contexto: { url: string; base: BaseDeDatos; cerrar(): Promise<void> }) => Promise<void>,
): Promise<void> {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
  });
  try {
    await hacer({ url: puerta.url, base: puerta.base, cerrar: () => puerta.cerrar() });
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
}

test('el primer arranque pide el código de la instalación, y sin él no hay opciones', async () => {
  await conLaPuerta(async ({ url }) => {
    const sinCodigo = await pedir(`${url}/auth/registro/opciones`, { metodo: 'POST', json: {} });
    assert.equal(sinCodigo.estado, 401);
    assert.equal(codigoDeError(sinCodigo.json()), 'codigo_invalido');

    const inventado = await pedir(`${url}/auth/registro/opciones`, {
      metodo: 'POST',
      json: { codigo: 'AAAAAAAAAAAA' },
    });
    assert.equal(inventado.estado, 401);
  });
});

test('con el código, el registro crea la passkey y abre la sesión', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie, setCookie } = await registrarDueno(url, base);
    assert.match(cookie, /^atenea_sesion=/);
    assert.match(setCookie, /Secure/);

    const passkeys = await pedir(`${url}/api/v1/passkeys`, { cabeceras: { cookie } });
    assert.equal(passkeys.estado, 200);
    const cuerpo = passkeys.json() as { passkeys: Array<{ id: string; nombre: string }> };
    assert.equal(cuerpo.passkeys.length, 1);
    assert.doesNotMatch(passkeys.texto, /clave_publica/);
  });
});

test('el código del primer arranque no vale dos veces', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { codigo } = await registrarDueno(url, base);
    const otraVez = await pedir(`${url}/auth/registro/opciones`, {
      metodo: 'POST',
      json: { codigo },
    });
    assert.equal(otraVez.estado, 401);
    assert.equal(codigoDeError(otraVez.json()), 'codigo_invalido');
  });
});

test('con la passkey se entra, y sin ella no', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { autenticador } = await registrarDueno(url, base);

    const opciones = await pedir(`${url}/auth/sesion/opciones`, { metodo: 'POST', json: {} });
    assert.equal(opciones.estado, 200);
    const datos = opciones.json() as { opciones: Record<string, unknown>; desafio: string };
    assert.ok(datos.desafio.length > 0);

    const credencial = autenticador.autenticar(datos.opciones);
    const verificacion = await pedir(`${url}/auth/sesion/verificar`, {
      metodo: 'POST',
      json: { desafio: datos.desafio, credencial },
    });
    assert.equal(verificacion.estado, 200);
    assert.match(verificacion.cabeceras.getSetCookie?.()[0] ?? '', /atenea_sesion=/);
  });
});

test('un desafío no vale dos veces (replay)', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { autenticador } = await registrarDueno(url, base);
    const opciones = await pedir(`${url}/auth/sesion/opciones`, { metodo: 'POST', json: {} });
    const datos = opciones.json() as { opciones: Record<string, unknown>; desafio: string };
    const credencial = autenticador.autenticar(datos.opciones);

    const primera = await pedir(`${url}/auth/sesion/verificar`, {
      metodo: 'POST',
      json: { desafio: datos.desafio, credencial },
    });
    assert.equal(primera.estado, 200);

    const repetida = await pedir(`${url}/auth/sesion/verificar`, {
      metodo: 'POST',
      json: { desafio: datos.desafio, credencial },
    });
    assert.equal(repetida.estado, 400);
    assert.equal(codigoDeError(repetida.json()), 'desafio_invalido');
  });
});

test('una firma mala del aparato no abre sesión', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { autenticador } = await registrarDueno(url, base);
    const opciones = await pedir(`${url}/auth/sesion/opciones`, { metodo: 'POST', json: {} });
    const datos = opciones.json() as { opciones: Record<string, unknown>; desafio: string };
    autenticador.firmarMal = true;
    const credencial = autenticador.autenticar(datos.opciones);
    const verificacion = await pedir(`${url}/auth/sesion/verificar`, {
      metodo: 'POST',
      json: { desafio: datos.desafio, credencial },
    });
    assert.equal(verificacion.estado, 401);
    assert.equal(codigoDeError(verificacion.json()), 'firma_no_valida');
  });
});

test('una passkey que no es de esta instalación no vale', async () => {
  await conLaPuerta(async ({ url, base }) => {
    await registrarDueno(url, base);
    const opciones = await pedir(`${url}/auth/sesion/opciones`, { metodo: 'POST', json: {} });
    const datos = opciones.json() as { opciones: Record<string, unknown>; desafio: string };
    const intruso = crearAutenticador({ rpId: 'atenea.ejemplo.com', origen: ORIGEN });
    const credencial = intruso.autenticar(datos.opciones);
    const verificacion = await pedir(`${url}/auth/sesion/verificar`, {
      metodo: 'POST',
      json: { desafio: datos.desafio, credencial },
    });
    assert.equal(verificacion.estado, 401);
    assert.equal(codigoDeError(verificacion.json()), 'passkey_desconocida');
  });
});

test('el enlace de recuperación sirve una vez para registrar otra passkey', async () => {
  await conLaPuerta(async ({ url, base }) => {
    await registrarDueno(url, base);

    const enlace = crearCodigo(base, { tipo: 'recuperacion', ahoraMs: Date.now(), minutos: 15 });
    const redireccion = await pedir(`${url}/auth/recuperacion?testigo=${encodeURIComponent(enlace.valor)}`);
    assert.equal(redireccion.estado, 302);
    assert.match(redireccion.cabeceras.get('location') ?? '', /^\/\?recuperacion=/);

    const opciones = await pedir(`${url}/auth/registro/opciones`, {
      metodo: 'POST',
      json: { testigo: enlace.valor },
    });
    assert.equal(opciones.estado, 200);
    const datos = opciones.json() as { opciones: Record<string, unknown>; desafio: string };
    const nuevo = crearAutenticador({ rpId: 'atenea.ejemplo.com', origen: ORIGEN });
    const credencial = nuevo.registrar(datos.opciones);
    const verificacion = await pedir(`${url}/auth/registro/verificar`, {
      metodo: 'POST',
      json: { desafio: datos.desafio, testigo: enlace.valor, credencial },
    });
    assert.equal(verificacion.estado, 200);

    // Y el enlace ya no vale.
    const otraVez = await pedir(`${url}/auth/registro/opciones`, {
      metodo: 'POST',
      json: { testigo: enlace.valor },
    });
    assert.equal(otraVez.estado, 401);

    // Ahora hay dos passkeys, y la segunda entra.
    const sesion = await pedir(`${url}/auth/sesion/opciones`, { metodo: 'POST', json: {} });
    const datosSesion = sesion.json() as { opciones: Record<string, unknown>; desafio: string };
    const credencialSesion = nuevo.autenticar(datosSesion.opciones);
    const entrada = await pedir(`${url}/auth/sesion/verificar`, {
      metodo: 'POST',
      json: { desafio: datosSesion.desafio, credencial: credencialSesion },
    });
    assert.equal(entrada.estado, 200);
  });
});

test('una passkey se puede borrar, pero no la última', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const lista = await pedir(`${url}/api/v1/passkeys`, { cabeceras: { cookie } });
    const cuerpo = lista.json() as { passkeys: Array<{ id: string }> };
    const id = cuerpo.passkeys[0]?.id as string;

    const sinCabecera = await pedir(`${url}/api/v1/passkeys/${encodeURIComponent(id)}`, {
      metodo: 'DELETE',
      cabeceras: { cookie },
    });
    assert.equal(sinCabecera.estado, 403);
    assert.equal(codigoDeError(sinCabecera.json()), 'sec_fetch_site');

    const conCabecera = await pedir(`${url}/api/v1/passkeys/${encodeURIComponent(id)}`, {
      metodo: 'DELETE',
      cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(conCabecera.estado, 409);
    assert.equal(codigoDeError(conCabecera.json()), 'ultima_passkey');
  });
});

test('salir revoca la sesión de verdad', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const dentro = await pedir(`${url}/auth/sesion`, { cabeceras: { cookie } });
    assert.notEqual((dentro.json() as { sesion: unknown }).sesion, null);

    const fuera = await pedir(`${url}/auth/salir`, {
      metodo: 'POST',
      json: {},
      cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(fuera.estado, 204);
    assert.match(fuera.cabeceras.getSetCookie?.()[0] ?? '', /Max-Age=0/);

    const despues = await pedir(`${url}/auth/sesion`, { cabeceras: { cookie } });
    assert.equal((despues.json() as { sesion: unknown }).sesion, null);
  });
});

test('las opciones de entrada no se dan si no hay ninguna passkey', async () => {
  await conLaPuerta(async ({ url }) => {
    const respuesta = await pedir(`${url}/auth/sesion/opciones`, { metodo: 'POST', json: {} });
    assert.equal(respuesta.estado, 409);
    assert.equal(codigoDeError(respuesta.json()), 'sin_passkeys');
  });
});

test('la atestación de un origen que no es el de la instalación no vale', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const codigo = crearCodigo(base, { tipo: 'arranque', ahoraMs: Date.now(), minutos: 30 });
    const opciones = await pedir(`${url}/auth/registro/opciones`, {
      metodo: 'POST',
      json: { codigo: codigo.valor },
    });
    const datos = opciones.json() as { opciones: Record<string, unknown>; desafio: string };
    const ajeno = crearAutenticador({ rpId: 'otro.ejemplo.com', origen: 'https://otro.ejemplo.com' });
    const credencial = ajeno.registrar(datos.opciones);
    const verificacion = await pedir(`${url}/auth/registro/verificar`, {
      metodo: 'POST',
      json: { desafio: datos.desafio, codigo: codigo.valor, credencial },
    });
    assert.equal(verificacion.estado, 400);
    assert.equal(codigoDeError(verificacion.json()), 'registro_no_valido');
  });
});

test('la clave de la app de archivos no sirve para la del correo', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_ARCHIVOS)],
  });
  try {
    // La puerta firma con la clave que tiene configurada; el juguete espera otra, así que dice que no.
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const respuesta = await pedir(`${puerta.url}/api/v1/correo/buscar?q=a`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(respuesta.estado, 401, 'la app no acepta una firma hecha con otra clave');
    assert.equal(correo.peticiones.at(-1)?.firmaValida, false);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});
