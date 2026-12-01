import assert from 'node:assert/strict';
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

test('/salud contesta sin sesión y dice qué apps hay', async () => {
  await conLaPuerta(async ({ url }) => {
    const respuesta = await pedir(`${url}/salud`);
    assert.equal(respuesta.estado, 200);
    const cuerpo = respuesta.json() as { estado: string; apps: string[]; version: string };
    assert.equal(cuerpo.estado, 'ok');
    assert.deepEqual(cuerpo.apps, ['correo', 'archivos']);
    assert.ok(cuerpo.version.length > 0);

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
