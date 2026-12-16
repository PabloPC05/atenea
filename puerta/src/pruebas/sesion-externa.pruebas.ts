// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { request as peticionHttp, type IncomingHttpHeaders } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';

import { cargarConfig } from '../config.js';
import {
  CLAVE_CORREO,
  appConfig,
  carpetaTemporal,
  codigoDeError,
  crearPuertaDePrueba,
  escribirClave,
} from './ayuda.js';

/**
 * La sesión delegada en un proxy de confianza (`sesionExterna`): la cabecera que fija el proxy vale como la sesión
 * del dueño en el origen de la web, nunca en la API cuando hay dos orígenes, y las escrituras siguen pidiendo
 * `Sec-Fetch-Site: same-origin`.
 */

type Respuesta = {
  estado: number;
  cabeceras: IncomingHttpHeaders;
  texto: string;
  json: () => Record<string, unknown>;
};

function pedirA(
  url: string,
  camino: string,
  opciones: { host?: string; metodo?: string; cabeceras?: Record<string, string>; json?: unknown } = {},
): Promise<Respuesta> {
  const destino = new URL(url);
  const cuerpo = opciones.json === undefined ? undefined : JSON.stringify(opciones.json);
  const cabeceras: Record<string, string> = { ...(opciones.cabeceras ?? {}) };
  if (opciones.host !== undefined) cabeceras['host'] = opciones.host;
  if (cuerpo !== undefined) {
    cabeceras['content-type'] = 'application/json';
    cabeceras['content-length'] = String(Buffer.byteLength(cuerpo));
  }
  return new Promise((resolver, rechazar) => {
    const peticion = peticionHttp(
      { hostname: destino.hostname, port: destino.port, path: camino, method: opciones.metodo ?? 'GET', headers: cabeceras },
      (respuesta) => {
        let texto = '';
        respuesta.on('data', (trozo: Buffer) => {
          texto += trozo.toString('utf8');
        });
        respuesta.on('end', () => {
          resolver({
            estado: respuesta.statusCode ?? 0,
            cabeceras: respuesta.headers,
            texto,
            json: () => {
              try {
                return JSON.parse(texto) as Record<string, unknown>;
              } catch {
                return {};
              }
            },
          });
        });
      },
    );
    peticion.on('error', rechazar);
    if (cuerpo !== undefined) peticion.write(cuerpo);
    peticion.end();
  });
}

function cargarCon(json: Record<string, unknown>, entorno: Record<string, string> = {}) {
  const carpeta = carpetaTemporal();
  try {
    const clave = escribirClave(carpeta.ruta, 'correo', CLAVE_CORREO);
    const archivo = join(carpeta.ruta, 'puerta.json');
    writeFileSync(
      archivo,
      JSON.stringify({
        origen: 'https://atenea.ejemplo.com',
        datos: carpeta.ruta,
        apps: [{ nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave }],
        ...json,
      }),
    );
    return cargarConfig({ ATENEA_CONFIG: archivo, ...entorno });
  } finally {
    carpeta.borrar();
  }
}

test('la configuración de sesionExterna: apagada por defecto, normaliza la cabecera y admite valor', () => {
  assert.equal(cargarCon({}).sesionExterna, null);
  assert.deepEqual(cargarCon({}, { ATENEA_SESION_EXTERNA_CABECERA: 'X-Usuario-Autenticado' }).sesionExterna, {
    cabecera: 'x-usuario-autenticado',
  });
  assert.deepEqual(
    cargarCon({}, { ATENEA_SESION_EXTERNA_CABECERA: 'X-Usuario-Autenticado', ATENEA_SESION_EXTERNA_VALOR: 'si' }).sesionExterna,
    { cabecera: 'x-usuario-autenticado', valor: 'si' },
  );
  assert.deepEqual(cargarCon({ sesionExterna: { cabecera: 'X-Usuario', valor: '1' } }).sesionExterna, {
    cabecera: 'x-usuario',
    valor: '1',
  });
});

const WEB = 'https://panel.ejemplo.com';
const API = 'https://nube.ejemplo.com';
const HOST_WEB = 'panel.ejemplo.com';
const HOST_API = 'nube.ejemplo.com';
const EXTERNA = { cabecera: 'x-usuario-autenticado' };

test('con dos orígenes, la cabecera vale en la web y nunca en la API', async () => {
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', 'http://127.0.0.1:1', CLAVE_CORREO)],
    config: {
      origen: WEB,
      origenApi: API,
      dosOrigenes: true,
      origenes: [WEB],
      dominio: HOST_WEB,
      rpId: HOST_WEB,
      rutaPuerta: '/atenea/',
      sesionExterna: EXTERNA,
    },
  });
  try {
    const cabeceras = { 'x-usuario-autenticado': 'ana' };

    // En la web: sesión del dueño con el sujeto reservado.
    const web = await pedirA(puerta.url, '/api/v1/dispositivos/quien', {
      host: HOST_WEB,
      cabeceras,
    });
    assert.equal(web.estado, 200, web.texto);
    assert.equal(web.json()['tipo'], 'sesion');
    assert.equal(web.json()['id'], 'externa');
    assert.equal(web.json()['sujeto'], 'sesion:externa');

    // En la API: la misma cabecera no autentica.
    const api = await pedirA(puerta.url, '/api/v1/dispositivos/quien', {
      host: HOST_API,
      cabeceras,
    });
    assert.equal(api.estado, 401);
    assert.equal(codigoDeError(api.json()), 'sin_sesion');

    // Sin cabecera o vacía, tampoco hay sesión.
    for (const valor of [undefined, '']) {
      const vacia = await pedirA(puerta.url, '/api/v1/dispositivos/quien', {
        host: HOST_WEB,
        ...(valor === undefined ? {} : { cabeceras: { 'x-usuario-autenticado': valor } }),
      });
      assert.equal(vacia.estado, 401);
    }
  } finally {
    await puerta.cerrar();
  }
});

test('si se fija un valor, la cabecera tiene que coincidir exactamente', async () => {
  const puerta = await crearPuertaDePrueba({
    apps: [],
    config: { sesionExterna: { cabecera: 'x-usuario-autenticado', valor: 'dueño' } },
  });
  try {
    const bueno = await pedirA(puerta.url, '/api/v1/dispositivos/quien', {
      cabeceras: { 'x-usuario-autenticado': 'dueño' },
    });
    assert.equal(bueno.estado, 200);
    assert.equal(bueno.json()['sujeto'], 'sesion:externa');

    for (const valor of ['otro', 'Dueño', 'dueño!', '']) {
      const malo = await pedirA(puerta.url, '/api/v1/dispositivos/quien', {
        cabeceras: { 'x-usuario-autenticado': valor },
      });
      assert.equal(malo.estado, 401, valor);
    }
  } finally {
    await puerta.cerrar();
  }
});

test('con sesión externa, las escrituras siguen exigiendo Sec-Fetch-Site: same-origin', async () => {
  const puerta = await crearPuertaDePrueba({
    apps: [],
    config: { sesionExterna: EXTERNA },
  });
  try {
    const cabeceras = { 'x-usuario-autenticado': 'ana' };
    const sinSitio = await pedirA(puerta.url, '/api/v1/dispositivos/parejas', {
      metodo: 'POST',
      cabeceras,
    });
    assert.equal(sinSitio.estado, 403);
    assert.equal(codigoDeError(sinSitio.json()), 'sec_fetch_site');

    const ajeno = await pedirA(puerta.url, '/api/v1/dispositivos/parejas', {
      metodo: 'POST',
      cabeceras: { ...cabeceras, 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(ajeno.estado, 403);

    const bueno = await pedirA(puerta.url, '/api/v1/dispositivos/parejas', {
      metodo: 'POST',
      cabeceras: { ...cabeceras, 'sec-fetch-site': 'same-origin' },
      json: { tipo: 'agente', permisos: ['leer'] },
    });
    assert.equal(bueno.estado, 201, bueno.texto);
  } finally {
    await puerta.cerrar();
  }
});

test('/auth/sesion con sesión externa contesta externa: true aunque no haya passkeys ni código de arranque', async () => {
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', 'http://127.0.0.1:1', CLAVE_CORREO)],
    config: {
      origen: WEB,
      origenApi: API,
      dosOrigenes: true,
      origenes: [WEB],
      dominio: HOST_WEB,
      rpId: HOST_WEB,
      rutaPuerta: '/atenea/',
      sesionExterna: EXTERNA,
    },
  });
  try {
    const sesion = await pedirA(puerta.url, '/atenea/auth/sesion', {
      host: HOST_WEB,
      cabeceras: { 'x-usuario-autenticado': 'ana' },
    });
    assert.equal(sesion.estado, 200, sesion.texto);
    const datos = sesion.json();
    assert.equal(datos['necesitaConfigurar'], false);
    assert.equal(datos['externa'], true);
    assert.deepEqual(
      { id: (datos['sesion'] as Record<string, unknown>)['id'] },
      { id: 'externa' },
    );
    assert.equal(typeof (datos['sesion'] as Record<string, unknown>)['creada'], 'string');
    assert.equal(typeof (datos['sesion'] as Record<string, unknown>)['caduca'], 'string');
    assert.equal(datos['servidor'], API);
    assert.deepEqual(
      (datos['apps'] as Array<{ ruta: string }>).map((app) => app.ruta),
      ['/correo/'],
    );

    // En la API no hay página ni sesión externa: manda al origen de la web.
    const enApi = await pedirA(puerta.url, '/atenea/auth/sesion', {
      host: HOST_API,
      cabeceras: { 'x-usuario-autenticado': 'ana' },
    });
    assert.equal(enApi.estado, 302);
    assert.equal(enApi.cabeceras['location'], `${WEB}/atenea/auth/sesion`);

    // Sin cabecera vuelve a decir que falta configurar, como una instalación normal.
    const sin = await pedirA(puerta.url, '/atenea/auth/sesion', { host: HOST_WEB });
    assert.equal(sin.json()['necesitaConfigurar'], true);
    assert.equal(sin.json()['sesion'], null);
    assert.equal(Object.hasOwn(sin.json(), 'externa'), false);
  } finally {
    await puerta.cerrar();
  }
});
