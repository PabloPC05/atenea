// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, request as peticionHttp, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { levantarJuguete, type Juguete } from '@atenea/contrato/servidor-juguete';

import { crearCodigo } from '../auth/codigos.js';
import type { BaseDeDatos } from '../db.js';
import { crearAutenticador } from './autenticador.js';
import { quierePagina, rutaDeVuelta } from '../http/navegador.js';
import { CSS_APP } from '../web/estilo.js';
import { CSP_ERROR, htmlDeError } from '../web/errores.js';
import { HTML_PAGINA } from '../web/pagina.js';
import { JS_APP } from '../web/javascript.js';
import {
  CLAVE_ARCHIVOS,
  CLAVE_CORREO,
  appConfig,
  codigoDeError,
  configDePrueba,
  crearPuertaDePrueba,
  pedir,
  registrarDueno,
} from './ayuda.js';

/**
 * Páginas en vez de JSON crudo para quien abre algo en un navegador, enlaces a las apps tras entrar, la vuelta
 * a donde se iba (sin abrir un *open redirect*) y el contraste de la hoja de estilo.
 */

const NAVEGADOR = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'sec-fetch-dest': 'document' };

function peticionFalsa(metodo: string, cabeceras: Record<string, string>): IncomingMessage {
  return { method: metodo, headers: cabeceras } as unknown as IncomingMessage;
}

test('quien pide una página es un navegador que navega, no un fetch ni un cliente de la API', () => {
  assert.equal(quierePagina(peticionFalsa('GET', NAVEGADOR)), true);
  assert.equal(quierePagina(peticionFalsa('HEAD', NAVEGADOR)), true);
  // Sin `Sec-Fetch-Dest`, manda el `Accept`.
  assert.equal(quierePagina(peticionFalsa('GET', { accept: 'text/html' })), true);
  // Un cliente de la API, el comando, un agente: JSON o cualquier cosa.
  assert.equal(quierePagina(peticionFalsa('GET', {})), false);
  assert.equal(quierePagina(peticionFalsa('GET', { accept: '*/*' })), false);
  assert.equal(quierePagina(peticionFalsa('GET', { accept: 'application/json' })), false);
  assert.equal(quierePagina(peticionFalsa('GET', { accept: 'text/event-stream' })), false);
  // El `fetch` de la propia web, una imagen o un iframe, aunque el navegador mande `text/html` en el Accept.
  assert.equal(quierePagina(peticionFalsa('GET', { accept: 'text/html', 'sec-fetch-dest': 'empty' })), false);
  assert.equal(quierePagina(peticionFalsa('GET', { accept: 'text/html', 'sec-fetch-dest': 'iframe' })), false);
  // Lo que escribe no es una página.
  assert.equal(quierePagina(peticionFalsa('POST', NAVEGADOR)), false);
  assert.equal(quierePagina(peticionFalsa('DELETE', NAVEGADOR)), false);
});

test('la vuelta tras entrar solo vale para rutas de la web de una app de este origen', () => {
  const config = configDePrueba([
    appConfig('correo', 'http://127.0.0.1:1', CLAVE_CORREO),
    appConfig('archivos', 'http://127.0.0.1:2', CLAVE_ARCHIVOS),
    appConfig('memoria', 'http://127.0.0.1:3', CLAVE_ARCHIVOS),
  ]);

  // Lo que se acepta: la web de una app con web, con su ruta y su consulta.
  assert.equal(rutaDeVuelta(config, '/correo/'), '/correo/');
  assert.equal(rutaDeVuelta(config, '/correo'), '/correo');
  assert.equal(rutaDeVuelta(config, '/archivos/carpeta/Fotos?orden=fecha'), '/archivos/carpeta/Fotos?orden=fecha');
  assert.equal(rutaDeVuelta(config, '/correo/Ni%C3%B1a%20y%20coche'), '/correo/Ni%C3%B1a%20y%20coche');

  // Lo que no: todo lo que un atacante pone en `?volver=` para sacar a la víctima de aquí.
  const malas = [
    undefined,
    null,
    42,
    '',
    'correo/',
    'https://malo.example/',
    'http://malo.example/correo/',
    '//malo.example/correo/',
    '///malo.example',
    '/\\malo.example',
    '/correo/\\malo.example',
    '\\\\malo.example',
    '/\t/malo.example',
    '/\n/malo.example',
    '/ /malo.example',
    '/%2f/malo.example',
    '/%2F%2Fmalo.example',
    '/correo/%2f..%2fmalo',
    '/correo/../malo',
    '/correo/%2e%2e/malo',
    '/correo//malo.example',
    'javascript:alert(1)',
    '/javascript:alert(1)',
    'data:text/html,hola',
    '/correo/#//malo.example',
    // De este origen, pero no de la web de una app.
    '/',
    '/auth/salir',
    '/api/v1/dispositivos',
    '/api/v1/correo/mensajes',
    '/app.js',
    // Una app que no existe, una sin web, y el prefijo de otra con más letras.
    '/otra/',
    '/memoria/notas',
    '/correos/',
    '/CORREO/',
    `/correo/${'a'.repeat(3000)}`,
  ];
  for (const mala of malas) {
    assert.equal(rutaDeVuelta(config, mala), undefined, `no debería valer ${JSON.stringify(mala)?.slice(0, 60)}`);
  }
});

type Entorno = {
  url: string;
  correo: Juguete;
};

async function conLaPuerta(
  hacer: (entorno: Entorno & { puerta: Awaited<ReturnType<typeof crearPuertaDePrueba>> }) => Promise<void>,
): Promise<void> {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const archivos = await levantarJuguete({ clave: CLAVE_ARCHIVOS, nombre: 'archivos' });
  const puerta = await crearPuertaDePrueba({
    apps: [
      appConfig('correo', correo.url, CLAVE_CORREO),
      appConfig('archivos', archivos.url, CLAVE_ARCHIVOS, {
        rutasPublicas: ['/api/v1/archivos/compartido/*', '/archivos/compartido/*'],
      }),
      appConfig('memoria', 'http://127.0.0.1:9', CLAVE_ARCHIVOS),
    ],
  });
  try {
    await hacer({ url: puerta.url, correo, puerta });
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
    await archivos.cerrar();
  }
}

test('un 404 en el navegador es una página; para la API sigue siendo el JSON de siempre', async () => {
  await conLaPuerta(async ({ url }) => {
    const pagina = await pedir(`${url}/no-hay-nada-aqui`, { cabeceras: NAVEGADOR });
    assert.equal(pagina.estado, 404);
    assert.match(pagina.cabeceras.get('content-type') ?? '', /^text\/html/);
    assert.match(pagina.texto, /<h1>No encontramos esa página<\/h1>/);
    assert.match(pagina.texto, /href="\/"/);
    assert.equal(pagina.cabeceras.get('content-security-policy'), CSP_ERROR);
    // No enseña lo que hay por detrás: ni la ruta pedida, ni nombres de apps, ni el JSON.
    const cuerpo = pagina.texto.replace(/<style>[\s\S]*<\/style>/, '');
    assert.doesNotMatch(cuerpo, /no-hay-nada-aqui|correo|archivos|no_encontrado|codigo/i);

    const deLaApi: Array<Record<string, string>> = [{}, { accept: 'application/json' }, { accept: 'text/html', 'sec-fetch-dest': 'empty' }];
    for (const cabeceras of deLaApi) {
      const json = await pedir(`${url}/no-hay-nada-aqui`, { cabeceras });
      assert.equal(json.estado, 404);
      assert.match(json.cabeceras.get('content-type') ?? '', /^application\/json/);
      assert.equal(codigoDeError(json.json()), 'no_encontrado');
    }

    // La API, aunque quien pregunte la abra en una pestaña, sigue siendo la API para quien la usa de verdad.
    const api = await pedir(`${url}/api/v1/correo/x`, { cabeceras: { accept: 'application/json' } });
    assert.equal(api.estado, 401);
    assert.equal(codigoDeError(api.json()), 'sin_sesion');
  });
});

test('la página de error se defiende sola: hoja con su hash, ningún script, nada de fuera', async () => {
  const hash = createHash('sha256').update(CSS_APP).digest('base64');
  assert.match(CSP_ERROR, new RegExp(`style-src 'sha256-${hash.replace(/[+/=]/g, '\\$&')}'`));
  assert.match(CSP_ERROR, /script-src 'none'/);
  assert.match(CSP_ERROR, /default-src 'none'/);
  assert.match(CSP_ERROR, /frame-ancestors 'none'/);

  for (const estado of [400, 401, 403, 404, 405, 413, 421, 429, 500, 502, 503, 504, 418]) {
    const html = htmlDeError({ estado, inicio: '/', app: 'Correo' });
    assert.match(html, /^<!DOCTYPE html>/);
    assert.doesNotMatch(html, /<script|onclick=|javascript:/i, `la ${estado} no puede llevar scripts`);
    assert.ok(html.includes(`<style>${CSS_APP}</style>`), 'la hoja va dentro, la misma que la política da por buena');
    // Español llano, nada de lo que el informe pide quitar de pantalla.
    assert.doesNotMatch(html, /contrato|\bPR\b|\bAPI\b|JSON|HTTP/);
  }

  // Lo que pone la app va escapado: una frase con HTML es un texto.
  const hostil = htmlDeError({ estado: 404, inicio: '/', detalleDeLaApp: '<img src=x onerror=alert(1)> & "comillas"' });
  assert.doesNotMatch(hostil, /<img/);
  assert.match(hostil, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;comillas&quot;/);
  // También el destino del botón.
  assert.doesNotMatch(htmlDeError({ estado: 404, inicio: '"><script>alert(1)</script>' }), /<script>/);
});

test('sin sesión, el navegador va a entrar y sabe a dónde volver; los demás, a la puerta de siempre', async () => {
  await conLaPuerta(async ({ url }) => {
    const navegador = await pedir(`${url}/correo/bandeja?carpeta=viajes&q=ni%C3%B1a`, { cabeceras: NAVEGADOR });
    assert.equal(navegador.estado, 302);
    assert.equal(
      navegador.cabeceras.get('location'),
      `/?volver=${encodeURIComponent('/correo/bandeja?carpeta=viajes&q=ni%C3%B1a')}`,
    );

    // Un cliente que no es un navegador sigue como antes.
    const otro = await pedir(`${url}/correo/bandeja`);
    assert.equal(otro.estado, 302);
    assert.equal(otro.cabeceras.get('location'), '/');

    // Una ruta que no pasa el filtro no se vuelve a pedir: ni el origen de otro, ni lo que no es de una app.
    const raro = await pedir(`${url}/correo/a%2fb`, { cabeceras: NAVEGADOR });
    assert.equal(raro.estado, 400);
    assert.match(raro.texto, /<h1>Esa dirección no es válida<\/h1>/);

    // Sin sesión en lo que es de la API: página que lleva a entrar, no una redirección ni el JSON.
    const api = await pedir(`${url}/api/v1/correo/mensajes`, { cabeceras: NAVEGADOR });
    assert.equal(api.estado, 401);
    assert.match(api.texto, /<h1>Entra para seguir<\/h1>/);
    assert.match(api.texto, /<a class="boton" href="\/">Entrar<\/a>/);
    // La API sin navegador, la de siempre.
    const json = await pedir(`${url}/api/v1/correo/mensajes`);
    assert.equal(codigoDeError(json.json()), 'sin_sesion');
  });
});

test('el estado de la sesión da la vuelta ya comprobada, y nunca una dirección de fuera', async () => {
  await conLaPuerta(async ({ url }) => {
    // Sin la pregunta, el estado es el de siempre.
    const sin = await pedir(`${url}/auth/sesion`);
    assert.equal(Object.hasOwn(sin.json() as object, 'volver'), false);

    const pregunta = async (valor: string): Promise<unknown> => {
      const respuesta = await pedir(`${url}/auth/sesion?volver=${encodeURIComponent(valor)}`);
      assert.equal(respuesta.estado, 200);
      return (respuesta.json() as { volver: unknown }).volver;
    };
    assert.equal(await pregunta('/correo/bandeja?x=1'), '/correo/bandeja?x=1');
    for (const mala of ['https://malo.example', '//malo.example', '/\\malo.example', '/auth/salir', '/api/v1/dispositivos', '', '/memoria/x']) {
      assert.equal(await pregunta(mala), null, `«${mala}» no puede ser una vuelta`);
    }

    // Sin sesión, tampoco se enseñan las apps.
    assert.equal(Object.hasOwn(sin.json() as object, 'apps'), false);
  });
});

test('tras entrar, la página sabe qué apps enlazar: las de la configuración que tienen web, por su ruta', async () => {
  await conLaPuerta(async ({ url, puerta }) => {
    const { cookie } = await registrarDueno(url, puerta.base);
    const respuesta = await pedir(`${url}/auth/sesion?volver=${encodeURIComponent('/archivos/Fotos')}`, {
      cabeceras: { cookie },
    });
    const datos = respuesta.json() as { apps: Array<{ nombre: string; titulo: string; ruta: string }>; volver: string };
    assert.deepEqual(datos.apps, [
      { nombre: 'correo', titulo: 'Correo', ruta: '/correo/' },
      { nombre: 'archivos', titulo: 'Archivos', ruta: '/archivos/' },
    ]);
    assert.equal(datos.volver, '/archivos/Fotos');
  });
});

const WEB = 'https://panel.ejemplo.com';
const API = 'https://nube.ejemplo.com';

type RespuestaConHost = { estado: number; cabeceras: Record<string, string | string[] | undefined>; texto: string; cookies: string[] };

/** Pide con el `Host` que se diga: con dos orígenes la puerta mira ese nombre, y `fetch` no deja ponerlo. */
function pedirConHost(
  url: string,
  camino: string,
  host: string,
  opciones: { metodo?: string; cabeceras?: Record<string, string>; json?: unknown } = {},
): Promise<RespuestaConHost> {
  const destino = new URL(url);
  const cuerpo = opciones.json === undefined ? undefined : JSON.stringify(opciones.json);
  const cabeceras: Record<string, string> = { ...(opciones.cabeceras ?? {}), host };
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

async function registrarEnLaWeb(url: string, base: BaseDeDatos): Promise<string> {
  const codigo = crearCodigo(base, { tipo: 'arranque', ahoraMs: Date.now(), minutos: 30 });
  const opciones = await pedirConHost(url, '/atenea/auth/registro/opciones', 'panel.ejemplo.com', {
    metodo: 'POST',
    json: { codigo: codigo.valor },
  });
  assert.equal(opciones.estado, 200, opciones.texto);
  const datos = JSON.parse(opciones.texto) as { opciones: Record<string, unknown>; desafio: string };
  const credencial = crearAutenticador({ rpId: 'panel.ejemplo.com', origen: WEB }).registrar(datos.opciones);
  const verificacion = await pedirConHost(url, '/atenea/auth/registro/verificar', 'panel.ejemplo.com', {
    metodo: 'POST',
    json: { desafio: datos.desafio, codigo: codigo.valor, credencial },
  });
  assert.equal(verificacion.estado, 200, verificacion.texto);
  return verificacion.cookies[0]?.split(';')[0] ?? '';
}

test('con dos orígenes, las apps se enlazan por rutas de la web, nunca por el origen de la API', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    config: {
      origen: WEB,
      origenApi: API,
      dosOrigenes: true,
      origenes: [WEB],
      dominio: 'panel.ejemplo.com',
      rpId: 'panel.ejemplo.com',
      rutaPuerta: '/atenea/',
    },
  });
  try {
    const cookie = await registrarEnLaWeb(puerta.url, puerta.base);
    const sesion = await pedirConHost(puerta.url, '/atenea/auth/sesion', 'panel.ejemplo.com', { cabeceras: { cookie } });
    const datos = JSON.parse(sesion.texto) as { apps: Array<{ ruta: string }>; servidor: string };
    assert.deepEqual(datos.apps.map((app) => app.ruta), ['/correo/']);
    // Lo que se escribe en la app es la API; lo que se pulsa en la web, la web: no se mezclan.
    assert.equal(datos.servidor, API);
    assert.ok(!sesion.texto.includes(API.replace('https://', '')) || sesion.texto.includes(`"servidor":"${API}"`));
    assert.ok(!/"ruta":"https?:/.test(sesion.texto), 'las rutas de las apps no llevan origen');

    // En la API no hay página: quien abre la web de una app allí va a la web.
    const enLaApi = await pedirConHost(puerta.url, '/correo/', 'nube.ejemplo.com', { cabeceras: NAVEGADOR });
    assert.equal(enLaApi.estado, 302);
    assert.equal(enLaApi.cabeceras['location'], `${WEB}/correo/`);

    // Sin sesión en la web, el navegador va a entrar (a la página de la puerta, donde esté) con su vuelta.
    const sinSesion = await pedirConHost(puerta.url, '/correo/lista', 'panel.ejemplo.com', { cabeceras: NAVEGADOR });
    assert.equal(sinSesion.estado, 302);
    assert.equal(sinSesion.cabeceras['location'], `/atenea/?volver=${encodeURIComponent('/correo/lista')}`);

    // Un error en el origen de la API es una página, con el enlace a la web con su origen entero.
    const noHay = await pedirConHost(puerta.url, '/api/v1/nada/mas', 'nube.ejemplo.com', { cabeceras: NAVEGADOR });
    assert.equal(noHay.estado, 404);
    assert.ok(noHay.texto.includes(`href="${WEB}/atenea/"`), noHay.texto);
    const noHayJson = await pedirConHost(puerta.url, '/api/v1/nada/mas', 'nube.ejemplo.com');
    assert.equal(codigoDeError(JSON.parse(noHayJson.texto)), 'no_encontrado');

    // Y un nombre que no es de la instalación, 421 con página y sin dar ningún dato.
    const ajeno = await pedirConHost(puerta.url, '/atenea/', 'otro.example', { cabeceras: NAVEGADOR });
    assert.equal(ajeno.estado, 421);
    assert.match(ajeno.texto, /<h1>Esa no es la dirección de Atenea<\/h1>/);
    assert.doesNotMatch(ajeno.texto, /host_desconocido|nube\.ejemplo\.com<|panel\.ejemplo\.com</);
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('una app caída o que da un error, a quien abre una página, le llega como página con el nombre de la app', async () => {
  const archivos = await levantarJuguete({ clave: CLAVE_ARCHIVOS, nombre: 'archivos' });
  // Una app que contesta con una frase de HTML en su error, y otra que no contesta.
  const hostil = createServer((_req, res) => {
    const cuerpo = JSON.stringify({ error: { codigo: 'no_encontrado', mensaje: '<b>Ese enlace</b> ya no está' } });
    res.writeHead(410, { 'content-type': 'application/json' });
    res.end(cuerpo);
  });
  await new Promise<void>((listo) => hostil.listen(0, '127.0.0.1', listo));
  const puertoHostil = (hostil.address() as AddressInfo).port;
  const muerta = createServer();
  await new Promise<void>((listo) => muerta.listen(0, '127.0.0.1', listo));
  const puertoMuerto = (muerta.address() as AddressInfo).port;
  await new Promise<void>((listo) => muerta.close(() => listo()));

  const puerta = await crearPuertaDePrueba({
    apps: [
      appConfig('archivos', archivos.url, CLAVE_ARCHIVOS, {
        rutasPublicas: ['/api/v1/archivos/compartido/*', '/archivos/compartido/*'],
      }),
      appConfig('hostil', `http://127.0.0.1:${puertoHostil}`, CLAVE_CORREO, { rutasPublicas: ['/hostil/abierta'] }),
      appConfig('caida', `http://127.0.0.1:${puertoMuerto}`, CLAVE_CORREO, { rutasPublicas: ['/caida/abierta'] }),
    ],
  });
  try {
    // El error de una app, con su frase (la de Archivos con un enlace que no existe).
    const compartido = await pedir(`${puerta.url}/archivos/compartido/no-existe`, { cabeceras: NAVEGADOR });
    assert.equal(compartido.estado, 404);
    assert.match(compartido.cabeceras.get('content-type') ?? '', /^text\/html/);
    assert.match(compartido.texto, /Ese enlace compartido no existe o ha caducado\./);
    assert.doesNotMatch(compartido.texto, /no_encontrado/);
    // Quien no es un navegador recibe lo que dio la app, igual que siempre.
    const json = await pedir(`${puerta.url}/archivos/compartido/no-existe`);
    assert.equal(json.estado, 404);
    assert.equal(codigoDeError(json.json()), 'no_encontrado');

    // La frase de la app va como texto: su HTML no se ejecuta.
    const escapada = await pedir(`${puerta.url}/hostil/abierta`, { cabeceras: NAVEGADOR });
    assert.equal(escapada.estado, 410);
    assert.match(escapada.texto, /&lt;b&gt;Ese enlace&lt;\/b&gt; ya no está/);
    assert.doesNotMatch(escapada.texto, /<b>/);

    // La app no está: 502 con su nombre, y la opción de probar otra vez.
    const caida = await pedir(`${puerta.url}/caida/abierta`, { cabeceras: NAVEGADOR });
    assert.equal(caida.estado, 502);
    assert.match(caida.texto, /<h1>Caida no está disponible<\/h1>/);
    assert.match(caida.texto, /<a class="boton" href="">Probar otra vez<\/a>/);
    assert.doesNotMatch(caida.texto, /127\.0\.0\.1|ECONNREFUSED|app_no_disponible/);
    const jsonCaida = await pedir(`${puerta.url}/caida/abierta`);
    assert.equal(jsonCaida.estado, 502);
    assert.equal(codigoDeError(jsonCaida.json()), 'app_no_disponible');
  } finally {
    await puerta.cerrar();
    await archivos.cerrar();
    await new Promise<void>((listo) => hostil.close(() => listo()));
  }
});

test('la página del dueño enlaza las apps, recoge los revocados, explica qué hacer sin passkey y no abre nada', () => {
  // Los trozos de pantalla que se pidieron están.
  for (const id of ['apps', 'lista-apps', 'revocados', 'lista-revocados', 'ayuda-entrar', 'pareja-enlace', 'entrar-volver']) {
    assert.match(HTML_PAGINA, new RegExp(`id="${id}"`), `falta #${id}`);
  }
  assert.match(HTML_PAGINA, /<details id="revocados" hidden>/);
  assert.match(HTML_PAGINA, /¿No tienes una passkey en este aparato\?/);

  // Lo que se enseña no es lo que llega crudo.
  assert.doesNotMatch(JS_APP, /singleDevice' ?\+|' creada ' \+ p\.creada|d\.permisos \+/);
  assert.match(JS_APP, /Ya estás dentro/);

  // La vuelta se valida otra vez en el navegador antes de moverse, y solo se va a una ruta de este origen.
  assert.match(JS_APP, /location\.replace\(destino \+ location\.hash\)/);
  assert.match(JS_APP, /new URL\(ruta, location\.href\)\.origin === location\.origin/);
  // La página nunca usa el parámetro que llega en la dirección sin pasar por la puerta.
  assert.doesNotMatch(JS_APP, /location\.(assign|replace|href)\s*=?\s*\(?\s*volverPedido/);
  assert.doesNotMatch(JS_APP, /innerHTML|document\.write|eval\(/);
});

/** El contraste (WCAG) entre dos colores `#rrggbb`. */
function contraste(a: string, b: string): number {
  const luz = (hex: string): number => {
    const canales = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, bl] = canales.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [claro, oscuro] = [luz(a), luz(b)].sort((x, y) => y - x) as [number, number];
  return (claro + 0.05) / (oscuro + 0.05);
}

function variables(bloque: string): Record<string, string> {
  return Object.fromEntries([...bloque.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1] as string, m[2] as string]));
}

test('la hoja de estilo pasa el contraste AA (4,5:1) en claro y en oscuro, también en los botones', () => {
  const claro = variables(/:root\s*\{([^}]*)\}/.exec(CSS_APP)?.[1] ?? '');
  const oscuro = { ...claro, ...variables(/prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(CSS_APP)?.[1] ?? '') };
  for (const [nombre, tema] of [['claro', claro], ['oscuro', oscuro]] as const) {
    const pares: Array<[string, string, string]> = [
      ['texto sobre el fondo', 'texto', 'fondo'],
      ['texto suave sobre el fondo', 'suave', 'fondo'],
      ['enlaces y botones secundarios', 'acento', 'fondo'],
      ['botón primario («Crear código», «Entrar con passkey»)', 'sobre-acento', 'acento'],
      ['avisos y botones de revocar', 'aviso', 'fondo'],
    ];
    for (const [que, primero, segundo] of pares) {
      const razon = contraste(tema[primero] as string, tema[segundo] as string);
      assert.ok(razon >= 4.5, `${que}, en ${nombre}: ${razon.toFixed(2)}:1 (hacen falta 4,5:1)`);
    }
  }
  // Y ningún botón vuelve al blanco fijo sobre el verde que en oscuro es claro.
  assert.doesNotMatch(CSS_APP, /background: var\(--acento\);\s*color: #fff/);
});

/** Un trozo de página de mentira: lo justo para correr el JavaScript de la web sin navegador. */
class Elemento {
  hidden = false;
  textContent = '';
  className = '';
  value = '';
  disabled = false;
  open = false;
  href = '';
  children: Elemento[] = [];
  manejadores: Record<string, (evento?: unknown) => unknown> = {};
  addEventListener(tipo: string, manejador: (evento?: unknown) => unknown): void {
    this.manejadores[tipo] = manejador;
  }
  appendChild(hijo: Elemento): Elemento {
    this.children.push(hijo);
    return hijo;
  }
  setAttribute(): void {}
  removeAttribute(): void {}
}

async function reposo(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((listo) => setTimeout(listo, 10));
}

test('el testigo de recuperación sale de la dirección en cuanto se usa, y al salir se ve «Entrar», no «Recuperación»', async () => {
  const elementos = new Map<string, Elemento>();
  const el = (id: string): Elemento => {
    let e = elementos.get(id);
    if (!e) {
      e = new Elemento();
      elementos.set(id, e);
    }
    return e;
  };
  const direcciones: string[] = [];
  const llamadas: string[] = [];
  let dentro = false;
  const respuesta = (estado: number, cuerpo: unknown) => ({
    ok: estado < 400,
    status: estado,
    text: async () => (cuerpo === undefined ? '' : JSON.stringify(cuerpo)),
  });
  const peticion = async (ruta: string): Promise<ReturnType<typeof respuesta>> => {
    llamadas.push(ruta);
    if (ruta.startsWith('auth/sesion?') || ruta === 'auth/sesion') {
      return respuesta(200, {
        necesitaConfigurar: false,
        sesion: dentro ? { id: 's' } : null,
        passkeys: 1,
        ...(dentro ? { apps: [], servidor: 'https://atenea.ejemplo.com' } : {}),
      });
    }
    if (ruta === 'auth/registro/opciones') {
      return respuesta(200, {
        desafio: 'd',
        opciones: { challenge: 'AAAA', rp: { id: 'atenea.ejemplo.com', name: 'Atenea' }, user: { id: 'AAAA', name: 'a', displayName: 'a' }, pubKeyCredParams: [] },
      });
    }
    if (ruta === 'auth/registro/verificar') {
      dentro = true;
      return respuesta(200, { passkey: 'p', sesion: { id: 's' } });
    }
    if (ruta === 'auth/salir') {
      dentro = false;
      return respuesta(204, undefined);
    }
    if (ruta === '/api/v1/dispositivos') return respuesta(200, { total: 0, dispositivos: [] });
    if (ruta === '/api/v1/passkeys') return respuesta(200, { passkeys: [] });
    return respuesta(404, { error: { mensaje: `sin ruta ${ruta}` } });
  };
  const credencial = {
    id: 'i',
    rawId: new ArrayBuffer(4),
    type: 'public-key',
    response: { clientDataJSON: new ArrayBuffer(2), attestationObject: new ArrayBuffer(2), getTransports: () => [] },
    getClientExtensionResults: () => ({}),
  };
  const ubicacion = { search: '?recuperacion=TESTIGO-SECRETO', pathname: '/atenea/', hash: '', origin: 'https://atenea.ejemplo.com', href: 'https://atenea.ejemplo.com/atenea/?recuperacion=TESTIGO-SECRETO', replace: () => {} };
  const historial = {
    replaceState: (_estado: unknown, _titulo: string, direccion: string): void => {
      direcciones.push(direccion);
      ubicacion.search = '';
      ubicacion.href = `https://atenea.ejemplo.com${direccion}`;
    },
  };
  const documento = {
    getElementById: el,
    createElement: () => new Elemento(),
    querySelectorAll: () => [],
  };

  new Function('document', 'location', 'history', 'fetch', 'navigator', 'window', JS_APP)(
    documento,
    ubicacion,
    historial,
    peticion,
    { credentials: { create: async () => credencial } },
    { PublicKeyCredential: class {} },
  );
  await reposo();
  // Con el enlace en la dirección, se ofrece recuperar.
  assert.equal(el('recuperacion').hidden, false);
  assert.equal(el('entrar').hidden, true);

  await el('boton-recuperar').manejadores['click']?.();
  await reposo();
  assert.equal(el('dentro').hidden, false, 'tras recuperar se está dentro');
  // El testigo ya no está en la dirección (ni en el historial: se sustituye la entrada, no se añade otra).
  assert.deepEqual(direcciones, ['/atenea/']);
  assert.ok(!ubicacion.href.includes('TESTIGO'), ubicacion.href);

  await el('boton-salir').manejadores['click']?.();
  await reposo();
  assert.equal(el('entrar').hidden, false, 'al salir se ofrece entrar');
  assert.equal(el('recuperacion').hidden, true, 'y no se vuelve a ofrecer un enlace gastado');
  assert.equal(el('dentro').hidden, true);
});
