// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';

import { cargarConfig } from '../config.js';
import { crearPuerta } from '../servidor.js';
import { REGISTRO_MUDO } from '../util/registro.js';
import { carpetaTemporal, escribirClave, pedir } from './ayuda.js';

/**
 * La orden de la instalación (contrato §4.1): el código del primer arranque y el enlace de recuperación, que
 * solo se pueden dar desde la máquina, y el arranque de verdad del proceso.
 */

const PRINCIPAL = new URL('../main.js', import.meta.url).pathname;
const CLAVE = Buffer.from('clave-de-la-app-para-main-0123456789');

type Ejecucion = { codigo: number; salida: string; errores: string };

function ejecutar(argumentos: string[], entorno: Record<string, string>): Promise<Ejecucion> {
  return new Promise((resolver, rechazar) => {
    const hijo = spawn(process.execPath, [PRINCIPAL, ...argumentos], {
      env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ...entorno },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let salida = '';
    let errores = '';
    hijo.stdout.on('data', (trozo: Buffer) => {
      salida += trozo.toString('utf8');
    });
    hijo.stderr.on('data', (trozo: Buffer) => {
      errores += trozo.toString('utf8');
    });
    hijo.on('error', rechazar);
    hijo.on('close', (codigo) => resolver({ codigo: codigo ?? -1, salida, errores }));
  });
}

function configurar(): { carpeta: string; entorno: Record<string, string>; borrar(): void } {
  const temporal = carpetaTemporal();
  const clave = escribirClave(temporal.ruta, 'correo', CLAVE);
  const config = {
    origen: 'https://atenea.ejemplo.com',
    datos: temporal.ruta,
    escucha: '127.0.0.1',
    apps: [{ nombre: 'correo', url: 'http://127.0.0.1:8791', claveArchivo: clave }],
  };
  const archivo = join(temporal.ruta, 'puerta.json');
  writeFileSync(archivo, `${JSON.stringify(config, null, 2)}\n`);
  return {
    carpeta: temporal.ruta,
    entorno: { ATENEA_CONFIG: archivo },
    borrar: () => temporal.borrar(),
  };
}

test('--ayuda dice lo que hace la puerta y sus órdenes', async () => {
  const { entorno } = configurar();
  const ejecucion = await ejecutar(['--ayuda'], { ...entorno, ATENEA_CONFIG: '/no/existe.json' });
  assert.equal(ejecucion.codigo, 0);
  assert.match(ejecucion.salida, /orden codigo-arranque/);
  assert.match(ejecucion.salida, /orden enlace-recuperacion/);
});

test('la orden del código de arranque da un código que la puerta acepta', async () => {
  const { entorno, borrar } = configurar();
  try {
    const ejecucion = await ejecutar(['orden', 'codigo-arranque'], entorno);
    assert.equal(ejecucion.codigo, 0, ejecucion.errores);
    const coincidencia = /([2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4})/.exec(ejecucion.salida);
    assert.ok(coincidencia, `no hay código en la salida: ${ejecucion.salida}`);
    const codigo = coincidencia[1] as string;

    // La puerta arranca con la misma carpeta de datos y ese código sirve para registrar.
    const config = cargarConfig({ ...entorno });
    const puerta = await crearPuerta({ config, registro: REGISTRO_MUDO, sinCentinela: true });
    try {
      const opciones = await pedir(`${puerta.urlLocal}/auth/registro/opciones`, {
        metodo: 'POST',
        json: { codigo },
      });
      assert.equal(opciones.estado, 200, opciones.texto);
    } finally {
      await puerta.cerrar();
    }
  } finally {
    borrar();
  }
});

test('la orden del código de arranque quema el que había: solo uno vale a la vez', async () => {
  const { entorno, borrar } = configurar();
  try {
    const primero = await ejecutar(['orden', 'codigo-arranque'], entorno);
    assert.equal(primero.codigo, 0, primero.errores);
    const viejo = /([2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4})/.exec(primero.salida)?.[1];
    assert.ok(viejo, `no hay código en la salida: ${primero.salida}`);

    const segundo = await ejecutar(['orden', 'codigo-arranque'], entorno);
    assert.equal(segundo.codigo, 0, segundo.errores);
    const nuevo = /([2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4})/.exec(segundo.salida)?.[1];
    assert.ok(nuevo, `no hay código en la salida: ${segundo.salida}`);
    assert.notEqual(nuevo, viejo);

    const config = cargarConfig({ ...entorno });
    const puerta = await crearPuerta({ config, registro: REGISTRO_MUDO, sinCentinela: true });
    try {
      const conElViejo = await pedir(`${puerta.urlLocal}/auth/registro/opciones`, {
        metodo: 'POST',
        json: { codigo: viejo },
      });
      assert.equal(conElViejo.estado, 401, 'el código de antes deja de valer');
      const conElNuevo = await pedir(`${puerta.urlLocal}/auth/registro/opciones`, {
        metodo: 'POST',
        json: { codigo: nuevo },
      });
      assert.equal(conElNuevo.estado, 200, conElNuevo.texto);
    } finally {
      await puerta.cerrar();
    }
  } finally {
    borrar();
  }
});

test('la orden del enlace de recuperación da una dirección con su testigo', async () => {
  const { entorno, borrar } = configurar();
  try {
    const ejecucion = await ejecutar(['orden', 'enlace-recuperacion'], entorno);
    assert.equal(ejecucion.codigo, 0, ejecucion.errores);
    assert.match(ejecucion.salida, /https:\/\/atenea\.ejemplo\.com\/auth\/recuperacion\?testigo=/);
  } finally {
    borrar();
  }
});

test('con la web en otro origen y otra ruta, el enlace de recuperación va a la página de la web', async () => {
  const { entorno, borrar } = configurar();
  try {
    const ejecucion = await ejecutar(['orden', 'enlace-recuperacion'], {
      ...entorno,
      ATENEA_ORIGEN_WEB: 'https://panel.ejemplo.com',
      ATENEA_ORIGEN_API: 'https://nube.ejemplo.com',
      ATENEA_RUTA_PUERTA: '/atenea/',
    });
    assert.equal(ejecucion.codigo, 0, ejecucion.errores);
    assert.match(ejecucion.salida, /https:\/\/panel\.ejemplo\.com\/atenea\/auth\/recuperacion\?testigo=/);
    assert.doesNotMatch(ejecucion.salida, /nube\.ejemplo\.com/);
  } finally {
    borrar();
  }
});

test('una orden que no existe se dice y sale con 2', async () => {
  const { entorno, borrar } = configurar();
  try {
    const ejecucion = await ejecutar(['orden', 'bailar'], entorno);
    assert.equal(ejecucion.codigo, 2);
    assert.match(ejecucion.errores, /no conozco la orden/i);
  } finally {
    borrar();
  }
});

test('una configuración que no vale se dice al arrancar, sin traza de más', async () => {
  const ejecucion = await ejecutar([], {
    ATENEA_CONFIG: '/no/existe.json',
    ATENEA_DATOS: '/tmp/atenea-sin-origen',
  });
  assert.equal(ejecucion.codigo, 1);
  assert.match(ejecucion.errores, /origen público/);
  assert.doesNotMatch(ejecucion.errores, /at Object/);
});

test('al arrancar por primera vez, el proceso da el código en su registro', async () => {
  const temporal = carpetaTemporal();
  try {
    const puerto = await puertoLibre();
    const config = {
      origen: 'https://atenea.ejemplo.com',
      datos: temporal.ruta,
      puerto,
      escucha: '127.0.0.1',
      apps: [],
    };
    const archivo = join(temporal.ruta, 'puerta.json');
    writeFileSync(archivo, `${JSON.stringify(config, null, 2)}\n`);

    const hijo = spawn(process.execPath, [PRINCIPAL], {
      env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ATENEA_CONFIG: archivo },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let errores = '';
    hijo.stderr.on('data', (trozo: Buffer) => {
      errores += trozo.toString('utf8');
    });

    try {
      const limite = Date.now() + 5000;
      let vivo = false;
      while (Date.now() < limite && !vivo) {
        try {
          const salud = await pedir(`http://127.0.0.1:${puerto}/salud`, { plazoMs: 500 });
          vivo = salud.estado === 200;
        } catch {
          await new Promise((listo) => setTimeout(listo, 50));
        }
      }
      assert.equal(vivo, true, `la puerta no arrancó. ${errores}`);
      assert.match(errores, /Primer arranque/);
      assert.match(errores, /[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}/);
    } finally {
      hijo.kill('SIGTERM');
      await new Promise<void>((listo) => hijo.on('close', () => listo()));
    }
  } finally {
    temporal.borrar();
  }
});

async function puertoLibre(): Promise<number> {
  const servidor = createServer();
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
  const puerto = (servidor.address() as AddressInfo).port;
  await new Promise<void>((listo) => servidor.close(() => listo()));
  return puerto;
}

test('el código de arranque sale una sola vez y solo el último que se da vale', async () => {
  const temporal = carpetaTemporal();
  try {
    const puerto = await puertoLibre();
    const archivo = join(temporal.ruta, 'puerta.json');
    writeFileSync(
      archivo,
      `${JSON.stringify(
        { origen: 'https://atenea.ejemplo.com', datos: temporal.ruta, puerto, escucha: '127.0.0.1', apps: [] },
        null,
        2,
      )}\n`,
    );
    const entorno = { ATENEA_CONFIG: archivo };

    const arrancar = async (): Promise<{ salida: string; errores: string }> => {
      const hijo = spawn(process.execPath, [PRINCIPAL], {
        env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', ...entorno },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let salida = '';
      let errores = '';
      hijo.stdout.on('data', (trozo: Buffer) => {
        salida += trozo.toString('utf8');
      });
      hijo.stderr.on('data', (trozo: Buffer) => {
        errores += trozo.toString('utf8');
      });
      try {
        const limite = Date.now() + 5000;
        let vivo = false;
        while (Date.now() < limite && !vivo) {
          try {
            const salud = await pedir(`http://127.0.0.1:${puerto}/salud`, { plazoMs: 500 });
            vivo = salud.estado === 200;
          } catch {
            await new Promise((listo) => setTimeout(listo, 50));
          }
        }
        assert.equal(vivo, true, `la puerta no arrancó. ${errores}`);
      } finally {
        hijo.kill('SIGTERM');
        await new Promise<void>((listo) => hijo.on('close', () => listo()));
      }
      return { salida, errores };
    };

    const primera = await arrancar();
    const codigoUno = /([2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4})/.exec(primera.errores)?.[1];
    assert.ok(codigoUno, `no hay código en la salida: ${primera.errores}`);
    const veces = `${primera.salida}${primera.errores}`.split(codigoUno).length - 1;
    assert.equal(veces, 1, 'el código se dice una vez, no en el registro y además por la salida de error');

    const segunda = await arrancar();
    const codigoDos = /([2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4})/.exec(segunda.errores)?.[1];
    assert.ok(codigoDos);
    assert.notEqual(codigoDos, codigoUno, 'cada arranque da un código nuevo');

    // El primero ya no vale: solo hay uno vivo.
    const config = cargarConfig({ ...entorno });
    const puerta = await crearPuerta({ config, registro: REGISTRO_MUDO, sinCentinela: true });
    try {
      const viejo = await pedir(`${puerta.urlLocal}/auth/registro/opciones`, {
        metodo: 'POST',
        json: { codigo: codigoUno },
      });
      assert.equal(viejo.estado, 401, 'el código del arranque anterior quedó quemado');
      assert.match(viejo.texto, /codigo_invalido|codigo_usado/);

      const nuevo = await pedir(`${puerta.urlLocal}/auth/registro/opciones`, {
        metodo: 'POST',
        json: { codigo: codigoDos },
      });
      assert.equal(nuevo.estado, 200, nuevo.texto);
    } finally {
      await puerta.cerrar();
    }
  } finally {
    temporal.borrar();
  }
});
