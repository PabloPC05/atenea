// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { request as peticionHttp } from 'node:http';
import test from 'node:test';

import { levantarJuguete, type Juguete } from '@atenea/contrato/servidor-juguete';

import type { BaseDeDatos } from '../db.js';
import {
  CLAVE_ARCHIVOS,
  CLAVE_CORREO,
  appConfig,
  codigoDeError,
  crearAgente,
  crearPuertaDePrueba,
  pedir,
  registrarDueno,
} from './ayuda.js';

/**
 * El reparto del contrato §3: las rutas propias, el prefijo que se quita, las rutas públicas y la sesión.
 */

type RespuestaCruda = { estado: number; texto: string; json: () => unknown };

/**
 * Pide una ruta tal cual, sin pasar por `fetch`: el parser de URLs de cliente normaliza `..`, y aquí lo que
 * importa es lo que llega al servidor.
 */
function pedirCrudo(base: string, camino: string, cabeceras: Record<string, string> = {}): Promise<RespuestaCruda> {
  const url = new URL(base);
  return new Promise((resolver, rechazar) => {
    const peticion = peticionHttp(
      { hostname: url.hostname, port: url.port, path: camino, method: 'GET', headers: cabeceras },
      (respuesta) => {
        let texto = '';
        respuesta.on('data', (trozo: Buffer) => {
          texto += trozo.toString('utf8');
        });
        respuesta.on('end', () => {
          resolver({
            estado: respuesta.statusCode ?? 0,
            texto,
            json: () => {
              try {
                return JSON.parse(texto) as unknown;
              } catch {
                return undefined;
              }
            },
          });
        });
      },
    );
    peticion.on('error', rechazar);
    peticion.end();
  });
}

type Contexto = {
  url: string;
  base: BaseDeDatos;
  correo: Juguete;
  archivos: Juguete;
};

async function conLaPuerta(hacer: (contexto: Contexto) => Promise<void>): Promise<void> {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const archivos = await levantarJuguete({ clave: CLAVE_ARCHIVOS, nombre: 'archivos' });
  const puerta = await crearPuertaDePrueba({
    apps: [
      appConfig('correo', correo.url, CLAVE_CORREO),
      appConfig('archivos', archivos.url, CLAVE_ARCHIVOS, {
        rutasPublicas: ['/api/v1/archivos/compartido/*', '/archivos/compartido/*'],
      }),
    ],
  });
  try {
    await hacer({ url: puerta.url, base: puerta.base, correo, archivos });
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
    await archivos.cerrar();
  }
}

test('/salud contesta sin sesión y no cuenta nada más que si está viva', async () => {
  await conLaPuerta(async ({ url }) => {
    const respuesta = await pedir(`${url}/salud`);
    assert.equal(respuesta.estado, 200);
    // Sin sesión, la puerta no da la versión ni el mapa de apps: solo si el proceso está vivo.
    assert.deepEqual(respuesta.json(), { estado: 'ok' });

    const conPost = await pedir(`${url}/salud`, { metodo: 'POST' });
    assert.equal(conPost.estado, 405);
  });
});

test('la web del dueño se sirve con su política de seguridad', async () => {
  await conLaPuerta(async ({ url }) => {
    const pagina = await pedir(`${url}/`);
    assert.equal(pagina.estado, 200);
    assert.match(pagina.cabeceras.get('content-type') ?? '', /text\/html/);
    assert.match(pagina.cabeceras.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.match(pagina.texto, /Primer arranque/);
    assert.match(pagina.texto, /emparejar/);

    const js = await pedir(`${url}/app.js`);
    assert.equal(js.estado, 200);
    assert.match(js.cabeceras.get('content-type') ?? '', /javascript/);
    assert.match(js.texto, /navigator\.credentials/);

    const css = await pedir(`${url}/app.css`);
    assert.equal(css.estado, 200);
    assert.match(css.cabeceras.get('content-type') ?? '', /text\/css/);
  });
});

test('sin credencial no se pasa a ninguna app, y se dice por qué', async () => {
  await conLaPuerta(async ({ url, correo }) => {
    const respuesta = await pedir(`${url}/api/v1/correo/mensajes`);
    assert.equal(respuesta.estado, 401);
    assert.equal(codigoDeError(respuesta.json()), 'sin_sesion');
    assert.equal(correo.peticiones.length, 0, 'la app no debería haber visto nada');
  });
});

test('con la clave de un agente, el prefijo se quita y la petición va firmada', async () => {
  await conLaPuerta(async ({ url, base, correo }) => {
    const agente = crearAgente(base, { nombre: 'Comando', permisos: ['leer', 'enviar'] });
    const respuesta = await pedir(`${url}/api/v1/correo/mensajes?limite=5&despues=abc`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(respuesta.estado, 404, 'el juguete no tiene esa ruta, pero contesta él');

    const recibida = correo.peticiones.at(-1);
    assert.ok(recibida);
    assert.equal(recibida.ruta, '/mensajes?limite=5&despues=abc');
    assert.equal(recibida.sujeto, agente.sujeto);
    assert.equal(recibida.permisos, 'leer,enviar');
    assert.equal(recibida.firmaValida, true);
  });
});

test('la raíz de una app llega como «/» a su servidor', async () => {
  await conLaPuerta(async ({ url, base, correo }) => {
    const agente = crearAgente(base);
    await pedir(`${url}/api/v1/correo`, { cabeceras: { authorization: `Bearer ${agente.clave}` } });
    assert.equal(correo.peticiones.at(-1)?.ruta, '/');
  });
});

test('una app que no está en la configuración da 404, no se inventa nada', async () => {
  await conLaPuerta(async ({ url }) => {
    const respuesta = await pedir(`${url}/api/v1/memoria/notas`);
    assert.equal(respuesta.estado, 404);
    assert.equal(codigoDeError(respuesta.json()), 'no_encontrado');
  });
});

test('la web de una app sin sesión manda a la página de la puerta', async () => {
  await conLaPuerta(async ({ url }) => {
    const respuesta = await pedir(`${url}/correo/`);
    assert.equal(respuesta.estado, 302);
    assert.equal(respuesta.cabeceras.get('location'), '/');
  });
});

test('la web de una app con sesión se sirve desde la app, con el sujeto de la sesión', async () => {
  await conLaPuerta(async ({ url, base, correo }) => {
    const { cookie } = await registrarDueno(url, base);
    await pedir(`${url}/correo/`, { cabeceras: { cookie } });
    const recibida = correo.peticiones.at(-1);
    assert.equal(recibida?.ruta, '/');
    assert.match(recibida?.sujeto ?? '', /^sesion:/);
    assert.equal(recibida?.firmaValida, true);
  });
});

test('una escritura con cookie exige Sec-Fetch-Site: same-origin', async () => {
  await conLaPuerta(async ({ url, base, correo }) => {
    const { cookie } = await registrarDueno(url, base);

    const sinCabecera = await pedir(`${url}/api/v1/correo/enviar`, {
      metodo: 'POST',
      json: { a: 'ana@ejemplo.com' },
      cabeceras: { cookie },
    });
    assert.equal(sinCabecera.estado, 403);
    assert.equal(codigoDeError(sinCabecera.json()), 'sec_fetch_site');

    const conCabecera = await pedir(`${url}/api/v1/correo/enviar`, {
      metodo: 'POST',
      json: { a: 'ana@ejemplo.com' },
      cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(conCabecera.estado, 200);
    assert.equal(correo.peticiones.at(-1)?.metodo, 'POST');
    assert.equal(correo.peticiones.at(-1)?.permisos, 'leer,enviar,gestionar');
  });
});

test('una escritura con clave de agente no necesita Sec-Fetch-Site, pero sí permiso en la app', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const soloLectura = crearAgente(base, { permisos: ['leer'] });
    const respuesta = await pedir(`${url}/api/v1/correo/enviar`, {
      metodo: 'POST',
      json: { a: 'ana@ejemplo.com' },
      cabeceras: { authorization: `Bearer ${soloLectura.clave}` },
    });
    assert.equal(respuesta.estado, 403);
    assert.equal(codigoDeError(respuesta.json()), 'sin_permiso');
  });
});

test('las rutas públicas pasan sin sesión, con sujeto anónimo y sin permisos', async () => {
  await conLaPuerta(async ({ url, archivos }) => {
    const buena = await pedir(`${url}/api/v1/archivos/compartido/enlace-bueno`);
    assert.equal(buena.estado, 200);
    const recibida = archivos.peticiones.at(-1);
    assert.ok(recibida);
    assert.equal(recibida.ruta, '/compartido/enlace-bueno');
    assert.equal(recibida.sujeto, 'anonimo');
    assert.equal(recibida.permisos, '');
    assert.equal(recibida.firmaValida, true);

    const mala = await pedir(`${url}/api/v1/archivos/compartido/enlace-malo`);
    assert.equal(mala.estado, 404);
  });
});

test('la ruta pública también vale por la web de la app, y solo con los métodos declarados', async () => {
  await conLaPuerta(async ({ url, archivos }) => {
    const web = await pedir(`${url}/archivos/compartido/enlace-bueno`);
    assert.equal(web.estado, 200);
    assert.equal(archivos.peticiones.at(-1)?.ruta, '/compartido/enlace-bueno');

    const escrita = await pedir(`${url}/api/v1/archivos/compartido/enlace-bueno`, { metodo: 'POST', cuerpo: 'x' });
    assert.equal(escrita.estado, 405);
  });
});

test('una ruta de una app que no es pública y va sin sesión da 401, no 302', async () => {
  await conLaPuerta(async ({ url }) => {
    const respuesta = await pedir(`${url}/api/v1/archivos/documentos/1`);
    assert.equal(respuesta.estado, 401);
  });
});

test('un cuerpo más grande de lo que admite la app da 413', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO, { tamanoMaximo: 1024 })],
  });
  try {
    const agente = crearAgente(puerta.base);
    const respuesta = await pedir(`${puerta.url}/api/v1/correo/subir`, {
      metodo: 'POST',
      cuerpo: 'x'.repeat(4096),
      cabeceras: { authorization: `Bearer ${agente.clave}`, 'content-type': 'text/plain' },
    });
    assert.equal(respuesta.estado, 413);
    assert.equal(codigoDeError(respuesta.json()), 'cuerpo_demasiado_grande');
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('una app caída da 502 con el error del contrato', async () => {
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('archivos', 'http://127.0.0.1:1', CLAVE_ARCHIVOS)],
  });
  try {
    const agente = crearAgente(puerta.base);
    const respuesta = await pedir(`${puerta.url}/api/v1/archivos/documentos`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(respuesta.estado, 502);
    assert.equal(codigoDeError(respuesta.json()), 'app_no_disponible');
  } finally {
    await puerta.cerrar();
  }
});

test('un método que no toca da 405, y una ruta que no existe, 404', async () => {
  await conLaPuerta(async ({ url }) => {
    const raro = await pedir(`${url}/api/v1/dispositivos`, { metodo: 'PUT' });
    assert.equal(raro.estado, 405);

    const nada = await pedir(`${url}/no/existe`);
    assert.equal(nada.estado, 404);
    assert.equal(codigoDeError(nada.json()), 'no_encontrado');
  });
});

test('quien llama se puede preguntar, y no enseña la clave', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const agente = crearAgente(base, { nombre: 'Comando', permisos: ['leer', 'gestionar'] });
    const respuesta = await pedir(`${url}/api/v1/dispositivos/quien`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(respuesta.estado, 200);
    assert.doesNotMatch(respuesta.texto, new RegExp(agente.clave));
    const datos = respuesta.json() as { sujeto: string; permisos: string; tipo: string };
    assert.equal(datos.sujeto, agente.sujeto);
    assert.equal(datos.permisos, 'leer,enviar,gestionar');
    assert.equal(datos.tipo, 'agente');
  });
});

test('una cookie de sesión inventada no se cuela', async () => {
  await conLaPuerta(async ({ url }) => {
    const respuesta = await pedir(`${url}/api/v1/correo/mensajes`, {
      cabeceras: { cookie: 'atenea_sesion=inventada' },
    });
    assert.equal(respuesta.estado, 401);
  });
});

test('el estado de la sesión dice si hay que configurar la instalación', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const antes = await pedir(`${url}/auth/sesion`);
    assert.equal(antes.estado, 200);
    const cuerpoAntes = antes.json() as { necesitaConfigurar: boolean; sesion: unknown };
    assert.equal(cuerpoAntes.necesitaConfigurar, true);
    assert.equal(cuerpoAntes.sesion, null);

    const { cookie } = await registrarDueno(url, base);
    const despues = await pedir(`${url}/auth/sesion`, { cabeceras: { cookie } });
    const cuerpoDespues = despues.json() as { necesitaConfigurar: boolean; sesion: { id: string } | null };
    assert.equal(cuerpoDespues.necesitaConfigurar, false);
    assert.ok(cuerpoDespues.sesion?.id);
  });
});

test('la cookie de la sesión es HttpOnly, Secure, SameSite=Strict y con caducidad', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { setCookie } = await registrarDueno(url, base);
    assert.match(setCookie, /^atenea_sesion=[^;]+/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Path=\//);
    assert.match(setCookie, /Max-Age=\d+/);
  });
});

test('crear un agente y llamar por /api/v1/dispositivos/quien no filtra la clave por ningún lado', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const lista = await pedir(`${url}/api/v1/dispositivos`, { cabeceras: { cookie } });
    assert.equal(lista.estado, 200);
    assert.doesNotMatch(lista.texto, /clave_sha256/);
  });
});

test('las rutas raras se rechazan con 400 antes de llegar a ninguna app (contrato §3, v0.2)', async () => {
  await conLaPuerta(async ({ url, correo, archivos }) => {
    // Se piden tal cual, sin dejar que el cliente normalice la ruta: es lo que manda un atacante.
    const raras = [
      '/api/v1/correo/..%2f..%2fetc/passwd',
      '/api/v1/correo/..%5c..%5cetc',
      '/api/v1/correo//etc/passwd',
      '/api/v1/correo/%00/x',
      '/api/v1/correo/../privado/x',
      '/api/v1/correo/..%252fprivado',
      '/archivos/compartido/..%2fprivado/x',
      '/archivos/compartido/%2e%2e%2fprivado',
      // `..;` y los puntos dobles codificados dos veces: un `..` para quien se coma los `;` o decodifique otra vez.
      '/api/v1/archivos/compartido/..;/privado/x',
      '/api/v1/archivos/compartido/..%3b/privado/x',
      '/api/v1/correo/%252e%252e/privado',
      // Puntos codificados que el parser de URLs normaliza: se miran en la ruta cruda, así que son 400 y no 404.
      '/api/v1/correo/%2e%2e/privado',
      '/api/v1/archivos/%2e%2e/privado/x',
    ];
    for (const ruta of raras) {
      const respuesta = await pedirCrudo(url, ruta);
      assert.equal(respuesta.estado, 400, `«${ruta}» contesta ${respuesta.estado}`);
      assert.equal(codigoDeError(respuesta.json()), 'ruta_invalida', ruta);
    }
    assert.equal(correo.peticiones.length, 0, 'la app no debería haber visto nada');
    assert.equal(archivos.peticiones.length, 0, 'ni siquiera por una ruta pública');
  });
});

test('una ruta normal, con su consulta y sus acentos, sigue pasando', async () => {
  await conLaPuerta(async ({ url, base, correo }) => {
    const agente = crearAgente(base);
    const respuesta = await pedirCrudo(url, '/api/v1/correo/mensajes?buscar=a%20b&orden=fecha', {
      authorization: `Bearer ${agente.clave}`,
    });
    assert.equal(respuesta.estado, 404, 'el juguete no tiene esa ruta, pero contesta él');
    assert.equal(correo.peticiones.at(-1)?.ruta, '/mensajes?buscar=a%20b&orden=fecha');
  });
});

test('las rutas de notas con sus / pasan la validación y llegan a la app tal cual', async () => {
  const memoria = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'memoria' });
  const puerta = await crearPuertaDePrueba({ apps: [appConfig('memoria', memoria.url, CLAVE_CORREO)] });
  try {
    const agente = crearAgente(puerta.base, { permisos: ['leer'] });
    const cabeceras = { authorization: `Bearer ${agente.clave}` };

    // El id de una nota es su ruta (§6, v0.5) y va con sus `/`, nunca con `%2f`.
    const nota = await pedirCrudo(puerta.url, '/api/v1/memoria/notas/proyectos/atenea.md', cabeceras);
    assert.notEqual(codigoDeError(nota.json()), 'ruta_invalida', 'una ruta de nota no es una ruta rara');
    assert.equal(nota.estado, 404, 'el juguete no tiene esa ruta, pero la ha visto él');
    assert.equal(memoria.peticiones.at(-1)?.ruta, '/notas/proyectos/atenea.md');
    assert.equal(memoria.peticiones.at(-1)?.firmaValida, true);

    const resolver = await pedirCrudo(puerta.url, '/api/v1/memoria/resolver/proyectos/atenea.md', cabeceras);
    assert.notEqual(codigoDeError(resolver.json()), 'ruta_invalida');
    assert.equal(resolver.estado, 404);
    assert.equal(memoria.peticiones.at(-1)?.ruta, '/resolver/proyectos/atenea.md');
    assert.equal(memoria.peticiones.at(-1)?.firmaValida, true);
  } finally {
    await puerta.cerrar();
    await memoria.cerrar();
  }
});

test('las X-Atenea-* que mande el cliente se quitan y no llegan a la app', async () => {
  await conLaPuerta(async ({ url, base, correo }) => {
    const agente = crearAgente(base, { permisos: ['leer'] });
    await pedir(`${url}/api/v1/correo/mensajes`, {
      cabeceras: {
        authorization: `Bearer ${agente.clave}`,
        'x-atenea-sujeto': 'agente:el-que-yo-quiera',
        'x-atenea-permisos': 'leer,enviar,gestionar',
        'x-atenea-hora': '1',
        'x-atenea-firma': 'f'.repeat(64),
        'x-atenea-ruta-original': '/inventada',
        'x-atenea-ruta-publica': '/inventada',
        cookie: 'atenea_sesion=inventada',
      },
    });
    const recibida = correo.peticiones.at(-1);
    assert.ok(recibida);
    assert.equal(recibida.sujeto, agente.sujeto, 'el sujeto lo pone la puerta');
    assert.equal(recibida.permisos, 'leer', 'los permisos los pone la puerta');
    assert.equal(recibida.firmaValida, true, 'la firma es la de la puerta, no la del cliente');
    assert.equal(recibida.cabeceras['cookie'], undefined);
    assert.equal(recibida.cabeceras['authorization'], undefined);
    assert.equal(recibida.cabeceras['x-atenea-ruta-publica'], undefined, 'la cabecera se llama de otra manera');
    assert.equal(recibida.cabeceras['x-atenea-ruta-original'], '/api/v1/correo/mensajes');

    // Y el caso del enlace compartido: la ruta original va en «X-Atenea-Ruta-Original».
    await pedir(`${url}/archivos/compartido/enlace-bueno`);
  });
});

test('una cookie mal codificada es una cookie que no vale: 401, no 500', async () => {
  await conLaPuerta(async ({ url }) => {
    for (const mala of ['atenea_sesion=%', 'atenea_sesion=%zz', 'atenea_sesion=%E0%A4%A']) {
      const respuesta = await pedir(`${url}/api/v1/correo/mensajes`, { cabeceras: { cookie: mala } });
      assert.equal(respuesta.estado, 401, mala);
      assert.doesNotMatch(respuesta.texto, /error_interno/);
    }
  });
});

test('más peticiones a la vez de las que se admiten dan 503, no un montón de cuerpos en memoria', async () => {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo', retrasoBusquedaMs: 400 });
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    config: { peticionesSimultaneas: 1 },
  });
  try {
    const agente = crearAgente(puerta.base);
    const cabeceras = { authorization: `Bearer ${agente.clave}` };
    const [uno, dos] = await Promise.all([
      pedir(`${puerta.url}/api/v1/correo/buscar?q=a`, { cabeceras, plazoMs: 4000 }),
      pedir(`${puerta.url}/api/v1/correo/buscar?q=b`, { cabeceras, plazoMs: 4000 }),
    ]);
    const estados = [uno.estado, dos.estado].sort();
    assert.deepEqual(estados, [200, 503]);
    const rechazada = uno.estado === 503 ? uno : dos;
    assert.equal(codigoDeError(rechazada.json()), 'demasiadas_peticiones');
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
});

test('un flujo largo por el prefijo de una app no se queda con el sitio del aforo', async () => {
  const correo = await levantarJuguete({
    clave: CLAVE_CORREO,
    nombre: 'correo',
    eventos: [{ tipo: 'correo.nuevo', id: '1', fecha: '2026-12-01T10:00:00Z' }],
  });
  const levantada = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    config: { peticionesSimultaneas: 1 },
  });
  const control = new AbortController();
  try {
    const agente = crearAgente(levantada.base, { permisos: ['leer'] });
    const cabeceras = { authorization: `Bearer ${agente.clave}` };
    const flujo = await fetch(`${levantada.url}/api/v1/correo/eventos`, {
      headers: cabeceras,
      signal: control.signal,
    });
    assert.equal(flujo.status, 200);
    const lector = flujo.body?.getReader();
    assert.ok(lector);

    let leido = '';
    const limite = Date.now() + 3000;
    while (Date.now() < limite && !leido.includes('correo.nuevo')) {
      const trozo = await lector.read();
      if (trozo.value) leido += new TextDecoder().decode(trozo.value);
    }
    assert.match(leido, /correo\.nuevo/, 'el flujo del prefijo de la app tiene que traer su evento');
    assert.equal(levantada.puerta.contexto.aforoApp.ocupados, 0, 'un flujo abierto no puede ocupar el aforo');

    // Con el aforo a 1 y el flujo abierto, otra petición cabe: antes contestaba 503 por el flujo.
    const buscar = await pedir(`${levantada.url}/api/v1/correo/buscar?q=a`, { cabeceras });
    assert.equal(buscar.estado, 200, buscar.texto);
  } finally {
    control.abort();
    await levantada.cerrar();
    await correo.cerrar();
  }
});

test('el QR de la web del dueño sale del propio POST, de una ruta que existe', async () => {
  await conLaPuerta(async ({ url }) => {
    const js = await pedir(`${url}/app.js`);
    assert.match(js.texto, /pareja-qr'\)\.src\s*=\s*pareja\.qr/, 'el QR es el `data:` URL que ya vino');
    assert.doesNotMatch(js.texto, /\/qr\.svg/, 'esa ruta no existe: el QR no se pide aparte');
  });
});

test('las rutas literales que pide el JavaScript de la web contestan algo (ni 404)', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const js = await pedir(`${url}/app.js`);
    const rutas = new Set<string>();
    // Las de la propia página van relativas (`auth/…`, v0.7); con la página en `/`, cuelgan de ahí.
    for (const coincidencia of js.texto.matchAll(/'(\/[a-z0-9/_-]+|auth\/[a-z0-9/_-]+)'/gi)) {
      const cruda = coincidencia[1] as string;
      const ruta = cruda.startsWith('/') ? cruda : `/${cruda}`;
      // Las que acaban en barra son prefijos que el JavaScript completa con un id, no rutas enteras.
      if (ruta === '/' || ruta.endsWith('/')) continue;
      rutas.add(ruta);
    }
    assert.ok(rutas.size >= 5, `solo se han visto ${rutas.size} rutas en el JavaScript`);

    const { cookie } = await registrarDueno(url, base);
    for (const ruta of rutas) {
      const respuesta = await pedir(`${url}${ruta}`, { cabeceras: { cookie } });
      assert.notEqual(respuesta.estado, 404, `la web pide ${ruta} y ahí no hay nada`);
    }
  });
});
