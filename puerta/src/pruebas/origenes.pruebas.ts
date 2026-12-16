// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createServer, request as peticionHttp, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';

import { crearCodigo } from '../auth/codigos.js';
import { cargarConfig, type Config } from '../config.js';
import type { BaseDeDatos } from '../db.js';
import { crearAutenticador } from './autenticador.js';
import {
  CLAVE_ARCHIVOS,
  CLAVE_CORREO,
  appConfig,
  carpetaTemporal,
  codigoDeError,
  crearAgente,
  crearPuertaDePrueba,
  escribirClave,
  type PuertaDePrueba,
} from './ayuda.js';

/**
 * La web en un origen y la API en otro (contrato §3 y §4, v0.7): la cookie y las passkeys solo en el de la
 * web, las claves solo en el de la API, la página de la puerta en su ruta, y cada ruta pública en el suyo. Y
 * que con un solo origen no cambie nada. Se cruzan los orígenes a propósito: cookie en la API, clave en la
 * web, `Host` falso, la portada en `/`.
 */

const WEB = 'https://panel.ejemplo.com';
const API = 'https://nube.ejemplo.com';
const HOST_WEB = 'panel.ejemplo.com';
const HOST_API = 'nube.ejemplo.com';

// --- Un cliente que manda el `Host` que se le diga (fetch no deja) ------------------------------------------

type Respuesta = {
  estado: number;
  cabeceras: IncomingHttpHeaders;
  texto: string;
  json: () => Record<string, unknown>;
  cookies: string[];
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
          const puestas = respuesta.headers['set-cookie'];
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
            cookies: Array.isArray(puestas) ? puestas : puestas ? [puestas] : [],
          });
        });
      },
    );
    peticion.on('error', rechazar);
    if (cuerpo !== undefined) peticion.write(cuerpo);
    peticion.end();
  });
}

// --- Una app de juguete que cuenta lo que le llega ----------------------------------------------------------

type Vista = { ruta: string; sujeto: string; portada: string | undefined; original: string | undefined };

async function appQueMira(): Promise<{ url: string; vistas: Vista[]; cerrar(): Promise<void> }> {
  const vistas: Vista[] = [];
  const servidor: Server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const portada = req.headers['x-atenea-portada'];
      const original = req.headers['x-atenea-ruta-original'];
      vistas.push({
        ruta: req.url ?? '',
        sujeto: String(req.headers['x-atenea-sujeto'] ?? ''),
        portada: typeof portada === 'string' ? portada : undefined,
        original: typeof original === 'string' ? original : undefined,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
  const { port } = servidor.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    vistas,
    async cerrar() {
      await new Promise<void>((listo) => servidor.close(() => listo()));
    },
  };
}

// --- La puerta con dos orígenes -----------------------------------------------------------------------------

const DOS_ORIGENES: Partial<Config> = {
  origen: WEB,
  origenApi: API,
  dosOrigenes: true,
  origenes: [WEB],
  dominio: HOST_WEB,
  rpId: HOST_WEB,
  rutaPuerta: '/atenea/',
};

type Montaje = {
  puerta: PuertaDePrueba;
  url: string;
  base: BaseDeDatos;
  correo: Awaited<ReturnType<typeof appQueMira>>;
  archivos: Awaited<ReturnType<typeof appQueMira>>;
};

async function conPuerta(config: Partial<Config>, hacer: (montaje: Montaje) => Promise<void>): Promise<void> {
  const correo = await appQueMira();
  const archivos = await appQueMira();
  const puerta = await crearPuertaDePrueba({
    apps: [
      appConfig('correo', correo.url, CLAVE_CORREO, {
        rutasPublicas: [{ ruta: '/api/v1/correo/oauth/volver', origen: 'web' }],
      }),
      appConfig('archivos', archivos.url, CLAVE_ARCHIVOS, {
        rutasPublicas: [
          { ruta: '/api/v1/archivos/compartido/*', metodos: ['GET', 'HEAD', 'PUT'] },
          '/archivos/compartido/*',
        ],
      }),
    ],
    config,
  });
  try {
    await hacer({ puerta, url: puerta.url, base: puerta.base, correo, archivos });
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
    await archivos.cerrar();
  }
}

/** El dueño registra su passkey por la página de la puerta, en el origen y la ruta que se digan. */
async function registrarEn(
  url: string,
  base: BaseDeDatos,
  datos: { host?: string; ruta: string; origen: string; rpId: string },
): Promise<{ estado: number; cookies: string[]; cookie: string; texto: string }> {
  const codigo = crearCodigo(base, { tipo: 'arranque', ahoraMs: Date.now(), minutos: 30 });
  const opciones = await pedirA(url, `${datos.ruta}auth/registro/opciones`, {
    ...(datos.host ? { host: datos.host } : {}),
    metodo: 'POST',
    json: { codigo: codigo.valor },
  });
  assert.equal(opciones.estado, 200, opciones.texto);
  const cuerpo = opciones.json() as { opciones: Record<string, unknown>; desafio: string };
  const autenticador = crearAutenticador({ rpId: datos.rpId, origen: datos.origen });
  const credencial = autenticador.registrar(cuerpo.opciones);
  const verificacion = await pedirA(url, `${datos.ruta}auth/registro/verificar`, {
    ...(datos.host ? { host: datos.host } : {}),
    metodo: 'POST',
    json: { desafio: cuerpo.desafio, codigo: codigo.valor, credencial },
  });
  const primera = verificacion.cookies[0] ?? '';
  return {
    estado: verificacion.estado,
    cookies: verificacion.cookies,
    cookie: primera.split(';')[0] ?? '',
    texto: verificacion.texto,
  };
}

// --- La configuración -----------------------------------------------------------------------------------------

function cargarCon(json: Record<string, unknown>, entorno: Record<string, string> = {}): Config {
  const carpeta = carpetaTemporal();
  try {
    const clave = escribirClave(carpeta.ruta, 'correo', CLAVE_CORREO);
    const archivo = join(carpeta.ruta, 'puerta.json');
    const apps = Array.isArray(json['apps'])
      ? (json['apps'] as Array<Record<string, unknown>>).map((app) => ({ claveArchivo: clave, ...app }))
      : [{ nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave }];
    writeFileSync(archivo, JSON.stringify({ datos: carpeta.ruta, ...json, apps }));
    return cargarConfig({ ATENEA_CONFIG: archivo, ...entorno });
  } finally {
    carpeta.borrar();
  }
}

function errorAlCargar(json: Record<string, unknown>, entorno: Record<string, string> = {}): string {
  try {
    cargarCon(json, entorno);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

test('con un solo origen, la configuración es la de siempre', () => {
  const config = cargarCon({ origen: 'https://atenea.ejemplo.com' });
  assert.equal(config.origen, 'https://atenea.ejemplo.com');
  assert.equal(config.origenApi, 'https://atenea.ejemplo.com');
  assert.equal(config.dosOrigenes, false);
  assert.equal(config.rutaPuerta, '/');
  assert.equal(config.cookieNombre, 'atenea_sesion');
  assert.equal(config.rpId, 'atenea.ejemplo.com');

  // Dar el mismo origen por las tres vías también es «uno solo».
  const igual = cargarCon({ origen: WEB, origenWeb: WEB, origenApi: WEB });
  assert.equal(igual.dosOrigenes, false);
});

test('la web y la API se configuran aparte, y lo que falta sale del otro', () => {
  const config = cargarCon({ origenWeb: WEB, origenApi: API, rutaPuerta: 'atenea' });
  assert.equal(config.origen, WEB);
  assert.equal(config.origenApi, API);
  assert.equal(config.dosOrigenes, true);
  assert.equal(config.dominio, HOST_WEB);
  assert.equal(config.rpId, HOST_WEB, 'las passkeys, en el dominio de la web');
  assert.deepEqual(config.origenes, [WEB]);
  assert.equal(config.rutaPuerta, '/atenea/');

  // `origen` es la base; `origenApi` la cambia solo para la API.
  const mezcla = cargarCon({ origen: WEB, origenApi: API });
  assert.equal(mezcla.origen, WEB);
  assert.equal(mezcla.origenApi, API);

  // Las variables mandan sobre el archivo.
  const entorno = cargarCon(
    { origen: 'https://atenea.ejemplo.com' },
    { ATENEA_ORIGEN_WEB: WEB, ATENEA_ORIGEN_API: API, ATENEA_RUTA_PUERTA: '/atenea/', ATENEA_COOKIE_NOMBRE: 'atenea_s' },
  );
  assert.equal(entorno.origen, WEB);
  assert.equal(entorno.origenApi, API);
  assert.equal(entorno.cookieNombre, 'atenea_s');
});

test('dos orígenes que solo cambian en el esquema no se pueden distinguir, y no valen', () => {
  assert.match(errorAlCargar({ origenWeb: WEB, origenApi: 'http://panel.ejemplo.com' }), /dominios distintos/);
  assert.match(errorAlCargar({ origenWeb: WEB, origenApi: `${API}/api` }), /no lleva ruta/);
  assert.match(errorAlCargar({ origenWeb: WEB, origenApi: 'ftp://nube.ejemplo.com' }), /https/);
  assert.match(
    errorAlCargar({ origenWeb: WEB, origenApi: API }, { ATENEA_ORIGENES_EXTRA: API }),
    /no puede estar el de la API/,
  );
});

test('el RP ID se fija aparte con las reglas de WebAuthn', () => {
  // Un sufijo registrable del dominio de la web vale.
  assert.equal(cargarCon({ origenWeb: WEB, origenApi: API, rpId: 'ejemplo.com' }).rpId, 'ejemplo.com');
  // El de la API no es sufijo del de la web.
  assert.match(errorAlCargar({ origenWeb: WEB, origenApi: API, rpId: HOST_API }), /sufijo/);
  // Ni otro dominio, ni un dominio de primer nivel, ni con esquema o puerto.
  assert.match(errorAlCargar({ origenWeb: WEB, origenApi: API, rpId: 'otro.com' }), /sufijo/);
  assert.match(errorAlCargar({ origenWeb: WEB, origenApi: API, rpId: 'com' }), /primer nivel/);
  assert.match(errorAlCargar({ origenWeb: WEB, origenApi: API, rpId: 'https://ejemplo.com' }), /a secas/);
  assert.match(errorAlCargar({ origenWeb: WEB, origenApi: API, rpId: 'ejemplo.com:443' }), /a secas/);
});

test('la ruta de la puerta y la cookie no pueden pisar nada', () => {
  assert.match(errorAlCargar({ origen: WEB, rutaPuerta: '/api/' }), /ya es de la puerta/);
  assert.match(errorAlCargar({ origen: WEB, rutaPuerta: '/a/../b/' }), /sin «\.\.»/);
  assert.match(errorAlCargar({ origen: WEB, rutaPuerta: '/a//b/' }), /segmentos vacíos/);
  assert.match(errorAlCargar({ origen: WEB, rutaPuerta: '/correo/' }), /misma ruta/);
  assert.match(errorAlCargar({ origen: WEB, cookieNombre: 'mi cookie' }), /letras, números/);
  assert.match(errorAlCargar({ origen: WEB, rutaPuerta: '/atenea/', cookieNombre: '__Host-atenea' }), /Path=\//);
  assert.equal(cargarCon({ origen: WEB, cookieNombre: '__Host-atenea' }).cookieNombre, '__Host-atenea');
  assert.match(
    errorAlCargar({
      origen: WEB,
      apps: [{ nombre: 'correo', url: 'http://127.0.0.1:1', rutasPublicas: [{ ruta: '/correo/x', origen: 'otro' }] }],
    }),
    /«web» o «api»/,
  );
});

// --- Con un solo origen no cambia nada ---------------------------------------------------------------------

test('con un solo origen, el Host no se mira, la cookie va en Path=/ y las claves y la cookie valen juntas', async () => {
  await conPuerta({}, async ({ url, base, correo, archivos }) => {
    // Un `Host` cualquiera: como antes, la puerta no lo mira.
    const portada = await pedirA(url, '/', { host: 'lo-que-sea.invalid' });
    assert.equal(portada.estado, 200);
    assert.match(portada.texto, /<title>Atenea<\/title>/);
    assert.equal((await pedirA(url, '/app.js')).estado, 200);

    const dueno = await registrarEn(url, base, { ruta: '/', origen: 'https://atenea.ejemplo.com', rpId: 'atenea.ejemplo.com' });
    assert.equal(dueno.estado, 200, dueno.texto);
    assert.equal(dueno.cookies.length, 1, 'una sola cookie');
    assert.match(dueno.cookies[0] ?? '', /^atenea_sesion=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);

    const conCookie = await pedirA(url, '/api/v1/dispositivos/quien', { cabeceras: { cookie: dueno.cookie } });
    assert.equal(conCookie.estado, 200);
    assert.equal(conCookie.json()['tipo'], 'sesion');

    const agente = crearAgente(base, { permisos: ['leer'] });
    const conClave = await pedirA(url, '/api/v1/dispositivos/quien', { cabeceras: { authorization: `Bearer ${agente.clave}` } });
    assert.equal(conClave.estado, 200);
    assert.equal(conClave.json()['tipo'], 'agente');

    // Emparejar: la dirección que se da es la única que hay.
    const pareja = await pedirA(url, '/api/v1/dispositivos/parejas', {
      metodo: 'POST',
      cabeceras: { cookie: dueno.cookie, 'sec-fetch-site': 'same-origin' },
      json: { tipo: 'agente', permisos: ['leer'] },
    });
    assert.equal(pareja.estado, 201, pareja.texto);
    assert.equal(pareja.json()['servidor'], 'https://atenea.ejemplo.com');

    // Las rutas públicas valen todas, se declaren como se declaren, y a la app no le llega `X-Atenea-Portada`.
    assert.equal((await pedirA(url, '/api/v1/correo/oauth/volver?code=x')).estado, 200);
    assert.equal((await pedirA(url, '/api/v1/archivos/compartido/t1')).estado, 200);
    assert.equal(correo.vistas.at(-1)?.portada, undefined);
    assert.equal(archivos.vistas.at(-1)?.sujeto, 'anonimo');

    // La web de una app sin sesión, a la portada de siempre.
    const sinSesion = await pedirA(url, '/correo/');
    assert.equal(sinSesion.estado, 302);
    assert.equal(sinSesion.cabeceras['location'], '/');

    // Y la recuperación, a `/` como antes.
    const recuperacion = await pedirA(url, '/auth/recuperacion?testigo=abc');
    assert.equal(recuperacion.cabeceras['location'], '/?recuperacion=abc');
  });
});

// --- Con dos orígenes ---------------------------------------------------------------------------------------

test('un Host que no es ni la web ni la API se rechaza; /salud contesta igual', async () => {
  await conPuerta(DOS_ORIGENES, async ({ url }) => {
    for (const host of ['otro.ejemplo.com', '127.0.0.1', 'panel.ejemplo.com.otro.com', 'ejemplo.com']) {
      const respuesta = await pedirA(url, '/api/v1/dispositivos/quien', { host });
      assert.equal(respuesta.estado, 421, host);
      assert.equal(codigoDeError(respuesta.json()), 'host_desconocido');
    }
    // El puerto por defecto, las mayúsculas y el punto final son el mismo nombre.
    for (const host of ['PANEL.ejemplo.com', 'panel.ejemplo.com:443', 'panel.ejemplo.com.']) {
      assert.equal((await pedirA(url, '/atenea/', { host })).estado, 200, host);
    }
    // Otro puerto ya es otro origen.
    assert.equal((await pedirA(url, '/atenea/', { host: 'panel.ejemplo.com:8443' })).estado, 421);
    // `/salud` es para el que vigila desde la máquina: contesta sea cual sea el nombre.
    assert.equal((await pedirA(url, '/salud', { host: '127.0.0.1:8790' })).estado, 200);
  });
});

test('la portada no vive en /: en la web está en su ruta, y en la API manda a ella', async () => {
  await conPuerta(DOS_ORIGENES, async ({ url }) => {
    // `/` y lo de la raíz son de la otra web: la puerta no contesta ahí aunque le llegue.
    for (const ruta of ['/', '/app.js', '/app.css', '/auth/sesion']) {
      assert.equal((await pedirA(url, ruta, { host: HOST_WEB })).estado, 404, ruta);
    }
    const sinBarra = await pedirA(url, '/atenea?recuperacion=x', { host: HOST_WEB });
    assert.equal(sinBarra.estado, 302);
    assert.equal(sinBarra.cabeceras['location'], '/atenea/?recuperacion=x');

    const pagina = await pedirA(url, '/atenea/', { host: HOST_WEB });
    assert.equal(pagina.estado, 200);
    assert.match(pagina.texto, /<script src="app\.js"/, 'los recursos, relativos a su ruta');
    assert.equal((await pedirA(url, '/atenea/app.js', { host: HOST_WEB })).estado, 200);
    assert.equal((await pedirA(url, '/atenea/app.css', { host: HOST_WEB })).estado, 200);
    const sesion = await pedirA(url, '/atenea/auth/sesion', { host: HOST_WEB });
    assert.equal(sesion.estado, 200);
    assert.equal(sesion.json()['servidor'], undefined, 'sin sesión no se dice nada más');

    // Lo que no es de la página no se cuela por su ruta.
    assert.equal((await pedirA(url, '/atenea/api/v1/dispositivos/quien', { host: HOST_WEB })).estado, 404);

    // La recuperación, a la portada de verdad.
    const recuperacion = await pedirA(url, '/atenea/auth/recuperacion?testigo=abc', { host: HOST_WEB });
    assert.equal(recuperacion.cabeceras['location'], '/atenea/?recuperacion=abc');

    // En la API no hay página: el navegador va a la de la web; un POST, a ninguna parte.
    const raizApi = await pedirA(url, '/', { host: HOST_API });
    assert.equal(raizApi.estado, 302);
    assert.equal(raizApi.cabeceras['location'], `${WEB}/atenea/`);
    const paginaEnApi = await pedirA(url, '/atenea/', { host: HOST_API });
    assert.equal(paginaEnApi.cabeceras['location'], `${WEB}/atenea/`);
    const postEnApi = await pedirA(url, '/atenea/auth/sesion/opciones', { host: HOST_API, metodo: 'POST', json: {} });
    assert.equal(postEnApi.estado, 421);
    assert.equal(codigoDeError(postEnApi.json()), 'otro_origen');
  });
});

test('las passkeys y la cookie, solo en la web; la cookie, solo por las rutas de Atenea', async () => {
  await conPuerta(DOS_ORIGENES, async ({ url, base }) => {
    // Una passkey hecha para el origen de la API no vale: WebAuthn mira el origen.
    const enApi = await registrarEn(url, base, { host: HOST_WEB, ruta: '/atenea/', origen: API, rpId: HOST_WEB });
    assert.notEqual(enApi.estado, 200);

    const dueno = await registrarEn(url, base, { host: HOST_WEB, ruta: '/atenea/', origen: WEB, rpId: HOST_WEB });
    assert.equal(dueno.estado, 200, dueno.texto);
    const rutas = dueno.cookies.map((cookie) => /Path=([^;]+)/.exec(cookie)?.[1]).sort();
    assert.deepEqual(rutas, ['/api/v1', '/archivos', '/atenea', '/correo']);
    assert.ok(dueno.cookies.every((cookie) => /HttpOnly; Secure; SameSite=Strict/.test(cookie)));

    // En la web, la cookie vale…
    const web = await pedirA(url, '/api/v1/dispositivos/quien', { host: HOST_WEB, cabeceras: { cookie: dueno.cookie } });
    assert.equal(web.estado, 200);
    assert.equal(web.json()['tipo'], 'sesion');
    const estado = await pedirA(url, '/atenea/auth/sesion', { host: HOST_WEB, cabeceras: { cookie: dueno.cookie } });
    assert.equal(estado.json()['servidor'], API, 'con sesión, la página dice la dirección de la API');

    // …y en la API, la misma cookie es como no traer nada.
    for (const ruta of ['/api/v1/dispositivos/quien', '/api/v1/dispositivos', '/api/v1/buscar?q=x', '/api/v1/correo/cosas', '/api/v1/passkeys']) {
      const api = await pedirA(url, ruta, { host: HOST_API, cabeceras: { cookie: dueno.cookie } });
      assert.equal(api.estado, 401, ruta);
    }

    // Salir borra la cookie en todas sus rutas.
    const salir = await pedirA(url, '/atenea/auth/salir', {
      host: HOST_WEB,
      metodo: 'POST',
      cabeceras: { cookie: dueno.cookie, 'sec-fetch-site': 'same-origin' },
      json: {},
    });
    assert.equal(salir.estado, 204);
    assert.equal(salir.cookies.length, 4);
    assert.ok(salir.cookies.every((cookie) => /Max-Age=0/.test(cookie)));
  });
});

test('las claves de apps y agentes, solo en la API', async () => {
  await conPuerta(DOS_ORIGENES, async ({ url, base, correo }) => {
    const agente = crearAgente(base, { permisos: ['leer'] });
    const autorizacion = { authorization: `Bearer ${agente.clave}` };

    const api = await pedirA(url, '/api/v1/dispositivos/quien', { host: HOST_API, cabeceras: autorizacion });
    assert.equal(api.estado, 200);
    assert.equal(api.json()['sujeto'], agente.sujeto);
    assert.equal((await pedirA(url, '/api/v1/correo/cosas', { host: HOST_API, cabeceras: autorizacion })).estado, 200);
    assert.equal(correo.vistas.at(-1)?.sujeto, agente.sujeto);

    // En la web, se rechaza y se dice por dónde va.
    const web = await pedirA(url, '/api/v1/dispositivos/quien', { host: HOST_WEB, cabeceras: autorizacion });
    assert.equal(web.estado, 401);
    assert.equal(codigoDeError(web.json()), 'clave_fuera_de_la_api');
    assert.match(web.texto, /nube\.ejemplo\.com/);
  });
});

test('emparejar: la web dice la dirección de la API, el QR lleva solo el código y se canjea en la API', async () => {
  await conPuerta(DOS_ORIGENES, async ({ url, base }) => {
    const dueno = await registrarEn(url, base, { host: HOST_WEB, ruta: '/atenea/', origen: WEB, rpId: HOST_WEB });
    const pareja = await pedirA(url, '/api/v1/dispositivos/parejas', {
      host: HOST_WEB,
      metodo: 'POST',
      cabeceras: { cookie: dueno.cookie, 'sec-fetch-site': 'same-origin', origin: WEB },
      json: { tipo: 'dispositivo', permisos: ['leer'] },
    });
    assert.equal(pareja.estado, 201, pareja.texto);
    const datos = pareja.json() as { servidor: string; enlace: string; codigo: string; qr: string };
    assert.equal(datos.servidor, API);
    assert.equal(new URL(datos.enlace).searchParams.get('servidor'), API);
    // El QR lleva el código y nada más (v0.4): ni la dirección de la web ni la de la API.
    const svg = Buffer.from(datos.qr.split(',')[1] ?? '', 'base64').toString('utf8');
    assert.doesNotMatch(svg, /ejemplo\.com/);

    // Canjear el código es de la API; en la web, no.
    const enWeb = await pedirA(url, '/api/v1/dispositivos/emparejar', {
      host: HOST_WEB,
      metodo: 'POST',
      json: { codigo: datos.codigo, nombre: 'iPhone' },
    });
    assert.equal(enWeb.estado, 421);
    assert.match(enWeb.texto, /nube\.ejemplo\.com/);
    const enApi = await pedirA(url, '/api/v1/dispositivos/emparejar', {
      host: HOST_API,
      metodo: 'POST',
      json: { codigo: datos.codigo, nombre: 'iPhone' },
    });
    assert.equal(enApi.estado, 201, enApi.texto);
    const clave = enApi.json()['clave'] as string;
    const quien = await pedirA(url, '/api/v1/dispositivos/quien', { host: HOST_API, cabeceras: { authorization: `Bearer ${clave}` } });
    assert.equal(quien.json()['tipo'], 'dispositivo');

    // Los tokens de APNs, igual: los apunta el aparato, por la API.
    const avisosWeb = await pedirA(url, '/api/v1/dispositivos/avisos', { host: HOST_WEB, metodo: 'POST', json: {} });
    assert.equal(avisosWeb.estado, 421);

    // Crear un código desde la API, con la cookie, no se puede: allí no hay sesión.
    const parejaApi = await pedirA(url, '/api/v1/dispositivos/parejas', {
      host: HOST_API,
      metodo: 'POST',
      cabeceras: { cookie: dueno.cookie, 'sec-fetch-site': 'same-origin' },
      json: {},
    });
    assert.equal(parejaApi.estado, 401);
  });
});

test('con dos orígenes, una escritura con cookie desde otro Origin se rechaza', async () => {
  await conPuerta(DOS_ORIGENES, async ({ url, base }) => {
    const dueno = await registrarEn(url, base, { host: HOST_WEB, ruta: '/atenea/', origen: WEB, rpId: HOST_WEB });
    const ajeno = await pedirA(url, '/api/v1/dispositivos/parejas', {
      host: HOST_WEB,
      metodo: 'POST',
      // Sin cuerpo: la puerta rechaza antes de leerlo y corta la conexión (lo de siempre con los 403).
      cabeceras: { cookie: dueno.cookie, 'sec-fetch-site': 'same-origin', origin: API },
    });
    assert.equal(ajeno.estado, 403);
    assert.equal(codigoDeError(ajeno.json()), 'origen_ajeno');
    const sinSitio = await pedirA(url, '/api/v1/dispositivos/parejas', {
      host: HOST_WEB,
      metodo: 'POST',
      cabeceras: { cookie: dueno.cookie, origin: WEB },
    });
    assert.equal(sinSitio.estado, 403);
    assert.equal(codigoDeError(sinSitio.json()), 'sec_fetch_site');
  });
});

test('las webs de las apps, en la web; sin sesión, a la portada en su ruta', async () => {
  await conPuerta(DOS_ORIGENES, async ({ url, base, correo }) => {
    const sinSesion = await pedirA(url, '/correo/bandeja', { host: HOST_WEB });
    assert.equal(sinSesion.estado, 302);
    assert.equal(sinSesion.cabeceras['location'], '/atenea/');

    const enApi = await pedirA(url, '/correo/bandeja?x=1', { host: HOST_API });
    assert.equal(enApi.estado, 302);
    assert.equal(enApi.cabeceras['location'], `${WEB}/correo/bandeja?x=1`);

    const dueno = await registrarEn(url, base, { host: HOST_WEB, ruta: '/atenea/', origen: WEB, rpId: HOST_WEB });
    const conSesion = await pedirA(url, '/correo/bandeja', { host: HOST_WEB, cabeceras: { cookie: dueno.cookie } });
    assert.equal(conSesion.estado, 200);
    const vista = correo.vistas.at(-1);
    assert.equal(vista?.ruta, '/bandeja');
    assert.match(vista?.sujeto ?? '', /^sesion:/);
    // La app sabe a dónde mandar a quien no tiene sesión.
    assert.equal(vista?.portada, '/atenea/');
  });
});

test('cada ruta pública en su origen: los enlaces compartidos en la API, la vuelta del OAuth en la web', async () => {
  await conPuerta(DOS_ORIGENES, async ({ url, correo, archivos }) => {
    // El enlace compartido, en la API, sin sesión y con sus métodos.
    const enlace = await pedirA(url, '/api/v1/archivos/compartido/t1', { host: HOST_API });
    assert.equal(enlace.estado, 200);
    assert.equal(archivos.vistas.at(-1)?.sujeto, 'anonimo');
    assert.equal(archivos.vistas.at(-1)?.ruta, '/compartido/t1');
    const subida = await pedirA(url, '/api/v1/archivos/compartido/t1', { host: HOST_API, metodo: 'PUT', json: {} });
    assert.equal(subida.estado, 200);
    assert.equal((await pedirA(url, '/archivos/compartido/t1', { host: HOST_API })).estado, 200);

    // En la web, el navegador va a la API; una subida, no (421, sin reenviar el cuerpo).
    const enWeb = await pedirA(url, '/api/v1/archivos/compartido/t1?descargar=1', { host: HOST_WEB });
    assert.equal(enWeb.estado, 302);
    assert.equal(enWeb.cabeceras['location'], `${API}/api/v1/archivos/compartido/t1?descargar=1`);
    const vistasAntes = archivos.vistas.length;
    const subidaWeb = await pedirA(url, '/api/v1/archivos/compartido/t1', { host: HOST_WEB, metodo: 'PUT', json: {} });
    assert.equal(subidaWeb.estado, 421);
    assert.equal(archivos.vistas.length, vistasAntes, 'a la app no le llega nada');

    // La vuelta del OAuth, en la web (la abre el navegador del dueño, que viene de allí).
    const vuelta = await pedirA(url, '/api/v1/correo/oauth/volver?code=c&state=e', { host: HOST_WEB });
    assert.equal(vuelta.estado, 200);
    assert.equal(correo.vistas.at(-1)?.sujeto, 'anonimo');
    const vueltaApi = await pedirA(url, '/api/v1/correo/oauth/volver?code=c&state=e', { host: HOST_API });
    assert.equal(vueltaApi.estado, 302);
    assert.equal(vueltaApi.cabeceras['location'], `${WEB}/api/v1/correo/oauth/volver?code=c&state=e`);
  });
});

test('un origen de más de la web (ATENEA_ORIGENES_EXTRA) es web, no API', async () => {
  const extra = 'https://www.panel.ejemplo.com';
  await conPuerta({ ...DOS_ORIGENES, origenes: [WEB, extra] }, async ({ url, base }) => {
    assert.equal((await pedirA(url, '/atenea/', { host: 'www.panel.ejemplo.com' })).estado, 200);
    const agente = crearAgente(base, { permisos: ['leer'] });
    const clave = await pedirA(url, '/api/v1/dispositivos/quien', {
      host: 'www.panel.ejemplo.com',
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(clave.estado, 401);
  });
});

test('con un solo origen y la página en otra ruta, la cookie va por las rutas de Atenea', async () => {
  await conPuerta({ rutaPuerta: '/atenea/', cookieNombre: 'atenea_panel' }, async ({ url, base }) => {
    assert.equal((await pedirA(url, '/')).estado, 404);
    const dueno = await registrarEn(url, base, {
      ruta: '/atenea/',
      origen: 'https://atenea.ejemplo.com',
      rpId: 'atenea.ejemplo.com',
    });
    assert.equal(dueno.estado, 200, dueno.texto);
    assert.ok(dueno.cookies.every((cookie) => cookie.startsWith('atenea_panel=')));
    assert.ok(dueno.cookies.every((cookie) => !/Path=\/;/.test(cookie)), 'ninguna con Path=/');
    // Sin `Host` que mirar, la clave y la cookie siguen valiendo juntas, como con un origen.
    const quien = await pedirA(url, '/api/v1/dispositivos/quien', { cabeceras: { cookie: dueno.cookie } });
    assert.equal(quien.json()['tipo'], 'sesion');
    // La cookie de otro nombre no es la de la puerta.
    const otra = await pedirA(url, '/api/v1/dispositivos/quien', {
      cabeceras: { cookie: dueno.cookie.replace('atenea_panel=', 'atenea_sesion=') },
    });
    assert.equal(otra.estado, 401);
  });
});
