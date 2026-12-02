// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { cargarConfig, ErrorConfiguracion, resumenConfig, rutaBaseDeDatos } from '../config.js';
import { carpetaTemporal, escribirClave } from './ayuda.js';

/** La configuración (contrato §9): archivo, `ATENEA_*` por encima y los secretos en archivos. */

const CLAVE = Buffer.from('clave-de-la-app-para-la-configuracion-0123456789');

function conCarpeta(
  hacer: (carpeta: string, escribir: (nombre: string, contenido: unknown) => string) => void,
): void {
  const temporal = carpetaTemporal();
  try {
    hacer(temporal.ruta, (nombre, contenido) => {
      const ruta = join(temporal.ruta, nombre);
      writeFileSync(ruta, `${JSON.stringify(contenido, null, 2)}\n`);
      return ruta;
    });
  } finally {
    temporal.borrar();
  }
}

function errorDe(bloque: () => unknown): string {
  try {
    bloque();
  } catch (error) {
    if (error instanceof ErrorConfiguracion) return error.message;
    throw error;
  }
  throw new Error('Se esperaba un error de configuración y no hubo ninguno.');
}

test('una configuración mínima se lee, con sus valores por defecto', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'correo', CLAVE);
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [{ nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave }],
    });

    const config = cargarConfig({ ATENEA_CONFIG: archivo });
    assert.equal(config.origen, 'https://atenea.ejemplo.com');
    assert.equal(config.dominio, 'atenea.ejemplo.com');
    assert.equal(config.rpId, 'atenea.ejemplo.com');
    assert.equal(config.puerto, 8790);
    assert.equal(config.escucha, '127.0.0.1');
    assert.equal(config.sesionDias, 30);
    assert.equal(config.emparejamientoMinutos, 5);
    assert.equal(config.plazoAppMs, 2000);
    assert.equal(config.tamanoMaximo, 25 * 1024 * 1024);
    assert.equal(config.avisos, null);
    assert.equal(config.apps.length, 1);
    assert.deepEqual(config.apps[0]?.clave, CLAVE);
    assert.equal(config.apps[0]?.url, 'http://127.0.0.1:8791');
    assert.deepEqual(config.apps[0]?.rutasPublicas, []);
    assert.equal(rutaBaseDeDatos(config), join(carpeta, 'puerta.sqlite'));
  });
});

test('cada app tiene web salvo la memoria, y la configuración puede decir otra cosa (también null = no lo digo)', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'correo', CLAVE);
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [
        { nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave },
        { nombre: 'archivos', url: 'http://127.0.0.1:8792', claveArchivo: clave, web: null },
        { nombre: 'memoria', url: 'http://127.0.0.1:8781', claveArchivo: clave },
        { nombre: 'panel', url: 'http://127.0.0.1:8793', claveArchivo: clave, web: false },
        { nombre: 'notas', url: 'http://127.0.0.1:8794', claveArchivo: clave, web: true },
      ],
    });
    const config = cargarConfig({ ATENEA_CONFIG: archivo });
    assert.deepEqual(
      config.apps.map((app) => [app.nombre, app.web]),
      [['correo', true], ['archivos', true], ['memoria', false], ['panel', false], ['notas', true]],
    );
  });
});

test('el dominio vale por el origen, y las variables mandan sobre el archivo', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'correo', CLAVE);
    const archivo = escribir('puerta.json', {
      dominio: 'atenea.ejemplo.com',
      datos: carpeta,
      puerto: 8790,
      sesionDias: 30,
      apps: [{ nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave }],
    });

    const config = cargarConfig({
      ATENEA_CONFIG: archivo,
      ATENEA_ORIGEN: 'https://otro.ejemplo.com',
      ATENEA_PUERTO: '9000',
      ATENEA_SESION_DIAS: '7',
      ATENEA_RP_NOMBRE: 'Mi Atenea',
    });
    assert.equal(config.origen, 'https://otro.ejemplo.com');
    assert.equal(config.dominio, 'otro.ejemplo.com');
    assert.equal(config.puerto, 9000);
    assert.equal(config.sesionDias, 7);
    assert.equal(config.rpNombre, 'Mi Atenea');
  });
});

test('sin las apps en el archivo, se pueden dar con ATENEA_APPS', () => {
  conCarpeta((carpeta) => {
    const clave = escribirClave(carpeta, 'archivos', CLAVE);
    const apps = [{ nombre: 'archivos', url: 'http://127.0.0.1:8792', claveArchivo: clave }];
    const config = cargarConfig({
      ATENEA_DATOS: carpeta,
      ATENEA_DOMINIO: 'atenea.ejemplo.com',
      ATENEA_APPS: JSON.stringify(apps),
    });
    assert.equal(config.apps.length, 1);
    assert.equal(config.apps[0]?.nombre, 'archivos');
    assert.equal(config.origen, 'https://atenea.ejemplo.com');
  });
});

test('si no se dice dónde está la clave, se busca en datos/claves/<app>.clave', () => {
  conCarpeta((carpeta, escribir) => {
    const carpetaClaves = join(carpeta, 'claves');
    mkdirSync(carpetaClaves, { recursive: true });
    writeFileSync(join(carpetaClaves, 'correo.clave'), `${CLAVE.toString('utf8')}\n`);
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [{ nombre: 'correo', url: 'http://127.0.0.1:8791' }],
    });
    const config = cargarConfig({ ATENEA_CONFIG: archivo });
    assert.deepEqual(config.apps[0]?.clave, CLAVE);
    assert.equal(config.apps[0]?.claveArchivo, join(carpetaClaves, 'correo.clave'));
  });
});

test('sin origen no se arranca, y se dice cómo darlo', () => {
  const mensaje = errorDe(() => cargarConfig({ ATENEA_DATOS: '/tmp', ATENEA_CONFIG: '/no/existe.json' }));
  assert.match(mensaje, /origen público/);
  assert.match(mensaje, /ATENEA_ORIGEN/);
});

test('un origen con ruta no vale, y un rpId que no es del dominio tampoco', () => {
  conCarpeta((_carpeta, escribir) => {
    const conBarra = escribir('puerta.json', { origen: 'https://atenea.ejemplo.com/', datos: '/tmp' });
    assert.equal(cargarConfig({ ATENEA_CONFIG: conBarra }).origen, 'https://atenea.ejemplo.com');

    const conRuta = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com/atenea',
      datos: '/tmp',
    });
    assert.match(errorDe(() => cargarConfig({ ATENEA_CONFIG: conRuta })), /no lleva ruta/);

    const otro = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      rpId: 'otro-sitio.com',
      datos: '/tmp',
    });
    assert.match(errorDe(() => cargarConfig({ ATENEA_CONFIG: otro })), /RP ID/);
  });
});

test('un nombre de app reservado o repetido no cuela', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'x', CLAVE);
    for (const nombre of ['api', 'auth', 'salud', 'con mayúsculas', 'a']) {
      const archivo = escribir('puerta.json', {
        origen: 'https://atenea.ejemplo.com',
        datos: carpeta,
        apps: [{ nombre, url: 'http://127.0.0.1:8791', claveArchivo: clave }],
      });
      assert.match(errorDe(() => cargarConfig({ ATENEA_CONFIG: archivo })), /nombre|carpeta/, `«${nombre}»`);
    }

    const repetida = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [
        { nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave },
        { nombre: 'correo', url: 'http://127.0.0.1:8792', claveArchivo: clave },
      ],
    });
    assert.match(errorDe(() => cargarConfig({ ATENEA_CONFIG: repetida })), /repetida/);
  });
});

test('una app sin clave buena no arranca, y se dice qué archivo mirar', () => {
  conCarpeta((_carpeta, escribir) => {
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: '/tmp',
      apps: [{ nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: '/no/existe.clave' }],
    });
    const mensaje = errorDe(() => cargarConfig({ ATENEA_CONFIG: archivo }));
    assert.match(mensaje, /no tiene su clave/);
    assert.match(mensaje, /no\/existe\.clave/);
  });
});

test('una ruta pública tiene que entrar por el prefijo de su app', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'archivos', CLAVE);
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [
        {
          nombre: 'archivos',
          url: 'http://127.0.0.1:8792',
          claveArchivo: clave,
          rutasPublicas: ['/otra-cosa/compartido/*'],
        },
      ],
    });
    assert.match(errorDe(() => cargarConfig({ ATENEA_CONFIG: archivo })), /tiene que empezar por/);

    const buena = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [
        {
          nombre: 'archivos',
          url: 'http://127.0.0.1:8792',
          claveArchivo: clave,
          rutasPublicas: [
            '/api/v1/archivos/compartido/*',
            { ruta: '/archivos/compartido/*', metodos: ['get', 'post'] },
            { ruta: '/archivos/vuelta', origen: 'web' },
          ],
        },
      ],
    });
    const config = cargarConfig({ ATENEA_CONFIG: buena });
    // Sin decir el origen, el de la API (v0.7): lo que abre cualquiera con un enlace no va donde está la sesión.
    assert.deepEqual(config.apps[0]?.rutasPublicas, [
      { ruta: '/api/v1/archivos/compartido/*', metodos: ['GET', 'HEAD'], origen: 'api' },
      { ruta: '/archivos/compartido/*', metodos: ['GET', 'POST'], origen: 'api' },
      { ruta: '/archivos/vuelta', metodos: ['GET', 'HEAD'], origen: 'web' },
    ]);
  });
});

test('los avisos de APNs se configuran con su .p8 y no arrancan sin él', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'correo', CLAVE);
    const sinClave = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [],
      avisos: { equipo: 'EQUIPO1234', keyId: 'CLAVE12345', tema: 'com.ejemplo.atenea' },
    });
    assert.match(errorDe(() => cargarConfig({ ATENEA_CONFIG: sinClave })), /claveArchivo/);

    const p8 = join(carpeta, 'apns.p8');
    writeFileSync(p8, '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n');
    const conClave = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [{ nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave }],
      avisos: {
        claveArchivo: p8,
        equipo: 'EQUIPO1234',
        keyId: 'CLAVE12345',
        tema: 'com.ejemplo.atenea',
        entorno: 'desarrollo',
      },
    });
    const config = cargarConfig({ ATENEA_CONFIG: conClave });
    assert.equal(config.avisos?.entorno, 'desarrollo');
    assert.equal(config.avisos?.tema, 'com.ejemplo.atenea');
    assert.equal(config.avisos?.urlBase, 'https://api.push.apple.com');
  });
});

test('el resumen de la configuración no suelta ninguna clave', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'correo', CLAVE);
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [{ nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave }],
    });
    const config = cargarConfig({ ATENEA_CONFIG: archivo });
    const resumen = JSON.stringify(resumenConfig(config));
    assert.doesNotMatch(resumen, new RegExp(CLAVE.toString('utf8')));
    assert.match(resumen, /correo/);
  });
});

test('un número fuera de rango se rechaza con el campo en el mensaje', () => {
  conCarpeta((_carpeta, escribir) => {
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: '/tmp',
      puerto: 70000,
      apps: [],
    });
    assert.match(errorDe(() => cargarConfig({ ATENEA_CONFIG: archivo })), /«puerto»/);
  });
});

test('un null de un JSON generado no se traga el plazo ni el tamaño de cuerpo (módulo de NixOS)', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'correo', CLAVE);
    // Así escribe sus valores por defecto el módulo de NixOS: las claves siempre están, y valen null.
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      plazoAppMs: null,
      tamanoMaximo: null,
      apps: [
        {
          nombre: 'correo',
          url: 'http://127.0.0.1:8791',
          claveArchivo: clave,
          plazoMs: null,
          tamanoMaximo: null,
        },
      ],
    });

    const config = cargarConfig({ ATENEA_CONFIG: archivo });
    assert.equal(config.plazoAppMs, 2000, 'un null no puede quedarse en 0 ms de plazo');
    assert.equal(config.tamanoMaximo, 25 * 1024 * 1024);
    assert.equal(config.apps[0]?.plazoMs, 2000);
    assert.equal(config.apps[0]?.tamanoMaximo, 25 * 1024 * 1024);

    // Y si la app sí dice un número, manda el suyo.
    const conNumero = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [
        {
          nombre: 'correo',
          url: 'http://127.0.0.1:8791',
          claveArchivo: clave,
          plazoMs: 500,
          tamanoMaximo: 2048,
        },
      ],
    });
    const otra = cargarConfig({ ATENEA_CONFIG: conNumero });
    assert.equal(otra.apps[0]?.plazoMs, 500);
    assert.equal(otra.apps[0]?.tamanoMaximo, 2048);
  });
});

test('el ejemplo del repo carga, con la memoria y las rutas públicas que piden las apps', () => {
  const ejemplo = JSON.parse(
    readFileSync(new URL('../../puerta.ejemplo.json', import.meta.url), 'utf8'),
  ) as { apps: Array<Record<string, unknown> & { nombre: string }>; datos: string };

  conCarpeta((carpeta, escribir) => {
    const claves: Record<string, string> = {
      correo: escribirClave(carpeta, 'correo', CLAVE),
      archivos: escribirClave(carpeta, 'archivos', CLAVE),
      memoria: escribirClave(carpeta, 'memoria', CLAVE),
    };
    // El ejemplo trae las rutas de las credenciales de systemd; aquí se ponen las de la carpeta temporal.
    const archivo = escribir('puerta.json', {
      ...ejemplo,
      datos: carpeta,
      apps: ejemplo.apps.map((app) => ({ ...app, claveArchivo: claves[app.nombre] })),
    });

    const config = cargarConfig({ ATENEA_CONFIG: archivo });
    assert.deepEqual(
      config.apps.map((app) => app.nombre),
      ['correo', 'archivos', 'memoria'],
      'el ejemplo tiene que traer las tres apps, memoria incluida',
    );
    assert.equal(config.apps.find((app) => app.nombre === 'memoria')?.url, 'http://127.0.0.1:8781');

    const correo = config.apps.find((app) => app.nombre === 'correo');
    assert.ok(
      correo?.rutasPublicas.some((ruta) => ruta.ruta === '/api/v1/correo/oauth/volver' && ruta.metodos.includes('GET')),
      'la vuelta del OAuth del correo pasa sin sesión',
    );

    const archivos = config.apps.find((app) => app.nombre === 'archivos');
    const compartido = archivos?.rutasPublicas.find((ruta) => ruta.ruta === '/api/v1/archivos/compartido/*');
    assert.deepEqual(compartido?.metodos.slice().sort(), ['GET', 'HEAD', 'PUT'], 'los enlaces de subida van con PUT');
  });
});

test('un booleano en el JSON no se convierte en 1 ms de plazo ni en 1 KiB de cuerpo', () => {
  conCarpeta((carpeta, escribir) => {
    const clave = escribirClave(carpeta, 'correo', CLAVE);
    // `Number(true)` es 1: si se cuela, la app queda con 1 ms y 1 KiB y nadie se entera.
    const archivo = escribir('puerta.json', {
      origen: 'https://atenea.ejemplo.com',
      datos: carpeta,
      apps: [
        {
          nombre: 'correo',
          url: 'http://127.0.0.1:8791',
          claveArchivo: clave,
          plazoMs: true,
          tamanoMaximo: true,
        },
      ],
    });

    const config = cargarConfig({ ATENEA_CONFIG: archivo });
    assert.equal(config.apps[0]?.plazoMs, 2000, 'un «true» no es un plazo de 1 ms');
    assert.equal(config.apps[0]?.tamanoMaximo, 25 * 1024 * 1024, 'un «true» no es un tope de 1 KiB');
  });
});

test('el archivo de configuración tiene que ser JSON', () => {
  conCarpeta((carpeta) => {
    const ruta = join(carpeta, 'roto.json');
    writeFileSync(ruta, '{ esto no es json');
    assert.match(errorDe(() => cargarConfig({ ATENEA_CONFIG: ruta })), /no es JSON válido/);
  });
});

test('sin archivo de configuración y con las variables justas, se puede arrancar sin apps', () => {
  const config = cargarConfig({
    ATENEA_CONFIG: '/no/existe.json',
    ATENEA_ORIGEN: 'https://atenea.ejemplo.com',
    ATENEA_DATOS: '/tmp/atenea',
  });
  assert.deepEqual(config.apps, []);
  assert.equal(config.origen, 'https://atenea.ejemplo.com');
});
