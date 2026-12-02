// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import test from 'node:test';

import { levantarJuguete } from '@atenea/contrato/servidor-juguete';

import type { BaseDeDatos } from '../db.js';
import {
  ALFABETO,
  crearEmparejamiento,
  normalizarCodigoEmparejamiento,
} from '../dispositivos/emparejamiento.js';
import { qrComoDataUrl } from '../qr/svg.js';
import { huella } from '../util/aleatorio.js';
import {
  CLAVE_CORREO,
  appConfig,
  codigoDeError,
  crearAgente,
  crearPuertaDePrueba,
  pedir,
  registrarDueno,
} from './ayuda.js';

/**
 * Los dispositivos y agentes emparejados (contrato §4.2 y §4.3): el código de un solo uso, la clave que se
 * enseña una vez, los permisos y la revocación que vale en la petición siguiente.
 */

type Contexto = { url: string; base: BaseDeDatos; reloj: { ahora: number } };

async function conLaPuerta(
  hacer: (contexto: Contexto) => Promise<void>,
  opciones: { minutos?: number } = {},
): Promise<void> {
  const correo = await levantarJuguete({ clave: CLAVE_CORREO, nombre: 'correo' });
  const reloj = { ahora: Date.now() };
  const puerta = await crearPuertaDePrueba({
    apps: [appConfig('correo', correo.url, CLAVE_CORREO)],
    config: opciones.minutos !== undefined ? { emparejamientoMinutos: opciones.minutos } : {},
    reloj: () => reloj.ahora,
  });
  try {
    await hacer({ url: puerta.url, base: puerta.base, reloj });
  } finally {
    await puerta.cerrar();
    await correo.cerrar();
  }
}

async function crearPareja(
  url: string,
  cookie: string,
  datos: { tipo?: string; permisos?: string[] } = {},
): Promise<{ id: string; codigo: string; caduca: string; qr: string; enlace: string; permisos: string }> {
  const respuesta = await pedir(`${url}/api/v1/dispositivos/parejas`, {
    metodo: 'POST',
    json: { tipo: datos.tipo ?? 'dispositivo', permisos: datos.permisos ?? ['leer'] },
    cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
  });
  assert.equal(respuesta.estado, 201, respuesta.texto);
  return respuesta.json() as { id: string; codigo: string; caduca: string; qr: string; enlace: string; permisos: string };
}

test('el código de emparejamiento es de ocho caracteres, cinco minutos y con su QR', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const pareja = await crearPareja(url, cookie, { permisos: ['leer', 'enviar'] });

    // Base32 de Crockford (contrato §4.2, v0.4): sin I, L, O ni U.
    assert.match(pareja.codigo, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    const caduca = new Date(pareja.caduca).getTime();
    assert.ok(caduca > Date.now() + 4 * 60_000, 'cinco minutos, no menos');
    assert.ok(caduca <= Date.now() + 5 * 60_000 + 5_000);

    assert.match(pareja.enlace, /^atenea:\/\/emparejar\?/);
    assert.match(pareja.enlace, /servidor=https%3A%2F%2Fatenea\.ejemplo\.com/);
    // El QR lleva el código y nada más (v0.4): ni la dirección del servidor ni el enlace propio.
    assert.equal(pareja.qr, qrComoDataUrl(pareja.codigo), 'el QR tiene que ser el del código, no el del enlace');
    assert.notEqual(pareja.qr, qrComoDataUrl(pareja.enlace));
    assert.match(pareja.qr, /^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from((pareja.qr.split(',')[1] ?? ''), 'base64').toString('utf8');
    assert.match(svg, /^<svg /);
    assert.match(svg, /<path fill="#000000" d="M/);
    assert.equal(pareja.permisos, 'leer,enviar');
  });
});

test('el alfabeto del código es el base32 de Crockford: 32 símbolos, sin I, L, O ni U', async () => {
  // 32 es potencia de dos, así que un byte por carácter con `& 31` da los 32 por igual; con los 31 de
  // antes, ocho símbolos salían de más y una app que implemente la v0.4 no entendía el código.
  assert.equal(ALFABETO, '0123456789ABCDEFGHJKMNPQRSTVWXYZ');
  assert.equal(ALFABETO.length, 32);
  assert.equal(new Set(ALFABETO).size, 32);
  for (const letra of ['I', 'L', 'O', 'U']) {
    assert.equal(ALFABETO.includes(letra), false, `el alfabeto no puede llevar «${letra}»`);
  }

  const vistos = new Set<string>();
  await conLaPuerta(async ({ base }) => {
    for (let creados = 0; creados < 100; creados += 1) {
      const pareja = crearEmparejamiento(base, {
        tipo: 'dispositivo',
        permisos: 'leer',
        ahoraMs: Date.now(),
        minutos: 5,
      });
      assert.match(pareja.codigoPlano, /^[0-9A-HJKMNP-TV-Z]{8}$/);
      for (const simbolo of pareja.codigoPlano) vistos.add(simbolo);
    }
  });
  assert.equal(vistos.size, 32, `en 800 símbolos solo han salido ${vistos.size} de los 32`);
});

test('el código se lee como base32 de Crockford: mayúsculas, sin guiones y con I, L y O por sus números', () => {
  assert.equal(normalizarCodigoEmparejamiento('ab0l-i234'), 'AB011234');
  assert.equal(normalizarCodigoEmparejamiento('  AB0I 2345 '), 'AB012345');
  assert.equal(normalizarCodigoEmparejamiento('AB0O2345'), 'AB002345');
});

test('un código escrito con O, I o l en vez de 0 y 1 también vale para emparejar', async () => {
  await conLaPuerta(async ({ url, base }) => {
    // El código guardado es siempre Crockford; lo que cambia es cómo lo teclea quien lo lee.
    const plano = 'AB012345';
    base.ejecutar(
      'INSERT INTO emparejamientos (id, hash, tipo, permisos, creado_en, caduca_en) VALUES (?, ?, ?, ?, ?, ?)',
      'emparejamiento-de-prueba',
      huella(plano),
      'dispositivo',
      'leer',
      Date.now(),
      Date.now() + 5 * 60_000,
    );

    const respuesta = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: 'ABOl-2345', nombre: 'iPhone de ejemplo' },
    });
    assert.equal(respuesta.estado, 201, `${respuesta.texto} (se ha leído como ${normalizarCodigoEmparejamiento('ABOl-2345')})`);
  });
});

test('canjear el código da una clave de 32 bytes, que se enseña una sola vez', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const pareja = await crearPareja(url, cookie, { permisos: ['enviar'] });

    const emparejado = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo, nombre: 'iPhone de ejemplo' },
    });
    assert.equal(emparejado.estado, 201, emparejado.texto);
    const cuerpo = emparejado.json() as {
      id: string;
      tipo: string;
      nombre: string;
      sujeto: string;
      permisos: string;
      clave: string;
    };
    assert.equal(cuerpo.tipo, 'dispositivo');
    assert.equal(cuerpo.nombre, 'iPhone de ejemplo');
    assert.equal(cuerpo.permisos, 'leer,enviar', 'enviar incluye leer');
    assert.equal(cuerpo.sujeto, `dispositivo:${cuerpo.id}`);
    assert.equal(Buffer.from(cuerpo.clave, 'base64url').length, 32);

    const lista = await pedir(`${url}/api/v1/dispositivos`, { cabeceras: { cookie } });
    const datos = lista.json() as { total: number; dispositivos: Array<Record<string, unknown>> };
    assert.equal(datos.total, 1);
    assert.equal(datos.dispositivos[0]?.['nombre'], 'iPhone de ejemplo');
    assert.equal(datos.dispositivos[0]?.['clave'], undefined);
    assert.doesNotMatch(lista.texto, /clave_sha256/);
    assert.equal((datos.dispositivos[0]?.['revocado'] ?? null), null);
  });
});

test('el código no vale dos veces y tampoco si se pasa del tiempo', async () => {
  await conLaPuerta(async ({ url, base, reloj }) => {
    const { cookie } = await registrarDueno(url, base);
    const pareja = await crearPareja(url, cookie);

    const primero = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo, nombre: 'Uno' },
    });
    assert.equal(primero.estado, 201);

    const repetido = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo, nombre: 'Dos' },
    });
    assert.equal(repetido.estado, 401);
    assert.equal(codigoDeError(repetido.json()), 'codigo_usado');

    const otra = await crearPareja(url, cookie);
    reloj.ahora += 5 * 60_000 + 1;
    const caducado = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: otra.codigo, nombre: 'Tarde' },
    });
    assert.equal(caducado.estado, 401);
    assert.equal(codigoDeError(caducado.json()), 'codigo_caducado');
  });
});

test('un código mal escrito no vale, y se admite sin guiones ni mayúsculas', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const pareja = await crearPareja(url, cookie);

    const malo = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: 'AAAA-AAAA', nombre: 'Nadie' },
    });
    assert.equal(malo.estado, 401);
    assert.equal(codigoDeError(malo.json()), 'codigo_invalido');

    const corto = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: 'ABC', nombre: 'Nadie' },
    });
    assert.equal(corto.estado, 400);

    const sinNombre = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo },
    });
    assert.equal(sinNombre.estado, 400);

    const bueno = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo.toLowerCase().replace('-', ' '), nombre: 'Con espacios' },
    });
    assert.equal(bueno.estado, 201, bueno.texto);
  });
});

test('«/quien» dice quién llama con su sujeto y su id, y coincide con «/yo»', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const agente = crearAgente(base, { nombre: 'El comando atenea', permisos: ['leer', 'enviar'] });
    const cabeceras = { authorization: `Bearer ${agente.clave}` };

    const quien = await pedir(`${url}/api/v1/dispositivos/quien`, { cabeceras });
    assert.equal(quien.estado, 200, quien.texto);
    const delContrato = quien.json() as {
      id: string;
      sujeto: string;
      tipo: string;
      nombre: string;
      permisos: string;
    };
    // El `sujeto` lo pide el contrato (§4.3) y el `id` va con él, sin el prefijo, para no partirlo.
    assert.deepEqual(delContrato, {
      id: agente.id,
      sujeto: `agente:${agente.id}`,
      tipo: 'agente',
      nombre: 'El comando atenea',
      permisos: 'leer,enviar',
    });

    const yo = await pedir(`${url}/api/v1/dispositivos/yo`, { cabeceras });
    assert.equal(yo.estado, 200, yo.texto);
    assert.equal((yo.json() as { id: string }).id, delContrato.id, '/quien y /yo tienen que dar el mismo id');
  });
});

test('«/api/v1/dispositivos/yo» dice quién llama con su id a secas, para el comando atenea', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const agente = crearAgente(base, { nombre: 'El comando atenea', permisos: ['leer', 'enviar'] });
    const respuesta = await pedir(`${url}/api/v1/dispositivos/yo`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(respuesta.estado, 200, respuesta.texto);
    assert.deepEqual(respuesta.json(), {
      id: agente.id,
      tipo: 'agente',
      nombre: 'El comando atenea',
      permisos: 'leer,enviar',
    });

    // Con la sesión del dueño también dice quién es.
    const { cookie } = await registrarDueno(url, base);
    const sesion = await pedir(`${url}/api/v1/dispositivos/yo`, { cabeceras: { cookie } });
    assert.equal(sesion.estado, 200);
    const datos = sesion.json() as { id: string; tipo: string; nombre: string };
    assert.equal(datos.tipo, 'sesion');
    assert.ok(datos.id.length > 0);
    assert.match(datos.nombre, /Dueño/);

    // Y sin credencial no se entra.
    const sinNada = await pedir(`${url}/api/v1/dispositivos/yo`);
    assert.equal(sinNada.estado, 401);
    assert.equal(codigoDeError(sinNada.json()), 'sin_sesion');
  });
});

test('la clave vale para llamar a las apps con su sujeto y sus permisos', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const pareja = await crearPareja(url, cookie, { permisos: ['gestionar'] });
    const emparejado = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo, nombre: 'Mac' },
    });
    const { clave, sujeto } = emparejado.json() as { clave: string; sujeto: string };

    const quien = await pedir(`${url}/api/v1/dispositivos/quien`, {
      cabeceras: { authorization: `Bearer ${clave}` },
    });
    assert.equal(quien.estado, 200);
    const datos = quien.json() as { sujeto: string; permisos: string };
    assert.equal(datos.sujeto, sujeto);
    assert.equal(datos.permisos, 'leer,enviar,gestionar');

    const buscar = await pedir(`${url}/api/v1/buscar?q=factura`, {
      cabeceras: { authorization: `Bearer ${clave}` },
    });
    assert.equal(buscar.estado, 200);
  });
});

test('un agente se empareja igual, con su tipo y sus permisos', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const pareja = await crearPareja(url, cookie, { tipo: 'agente', permisos: ['leer'] });
    assert.equal(pareja.permisos, 'leer');

    const emparejado = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo, nombre: 'Comando atenea' },
    });
    const cuerpo = emparejado.json() as { tipo: string; sujeto: string };
    assert.equal(cuerpo.tipo, 'agente');
    assert.match(cuerpo.sujeto, /^agente:/);
  });
});

test('revocar vale desde la petición siguiente', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const pareja = await crearPareja(url, cookie);
    const emparejado = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo, nombre: 'Portátil' },
    });
    const { id, clave } = emparejado.json() as { id: string; clave: string };

    const antes = await pedir(`${url}/api/v1/dispositivos/quien`, {
      cabeceras: { authorization: `Bearer ${clave}` },
    });
    assert.equal(antes.estado, 200);

    const revocado = await pedir(`${url}/api/v1/dispositivos/${id}`, {
      metodo: 'DELETE',
      cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(revocado.estado, 204);

    const despues = await pedir(`${url}/api/v1/dispositivos/quien`, {
      cabeceras: { authorization: `Bearer ${clave}` },
    });
    assert.equal(despues.estado, 401);

    const lista = await pedir(`${url}/api/v1/dispositivos`, { cabeceras: { cookie } });
    const datos = lista.json() as { dispositivos: Array<{ revocado: string | null }> };
    assert.ok(datos.dispositivos[0]?.revocado, 'la fecha de revocación queda apuntada');
  });
});

test('crear códigos de emparejamiento es solo del dueño con su sesión', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const soloLectura = crearAgente(base, { permisos: ['leer'] });
    const sinPermiso = await pedir(`${url}/api/v1/dispositivos/parejas`, {
      metodo: 'POST',
      json: { permisos: ['leer'] },
      cabeceras: { authorization: `Bearer ${soloLectura.clave}` },
    });
    assert.equal(sinPermiso.estado, 403);
    assert.equal(codigoDeError(sinPermiso.json()), 'solo_el_dueno');

    // Un agente con «gestionar» trabajaba con lo que hay, pero no se fabrica identidades nuevas: era una
    // escalada de privilegios con su propia clave.
    const gestor = crearAgente(base, { permisos: ['gestionar'] });
    const escalada = await pedir(`${url}/api/v1/dispositivos/parejas`, {
      metodo: 'POST',
      json: { permisos: ['leer', 'enviar', 'gestionar'], tipo: 'agente' },
      cabeceras: { authorization: `Bearer ${gestor.clave}` },
    });
    assert.equal(escalada.estado, 403);
    assert.equal(codigoDeError(escalada.json()), 'solo_el_dueno');

    // Lo que sí puede: mirar la lista de dispositivos.
    const lista = await pedir(`${url}/api/v1/dispositivos`, {
      cabeceras: { authorization: `Bearer ${gestor.clave}` },
    });
    assert.equal(lista.estado, 200);

    const sinNada = await pedir(`${url}/api/v1/dispositivos`, {});
    assert.equal(sinNada.estado, 401);

    const { cookie } = await registrarDueno(url, base);
    const delDueno = await pedir(`${url}/api/v1/dispositivos/parejas`, {
      metodo: 'POST',
      json: { permisos: ['leer'] },
      cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(delDueno.estado, 201, delDueno.texto);
  });
});

test('un tipo o unos permisos que no son del contrato dan 400', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const cabeceras = { cookie, 'sec-fetch-site': 'same-origin' };

    const tipo = await pedir(`${url}/api/v1/dispositivos/parejas`, {
      metodo: 'POST',
      json: { tipo: 'impresora', permisos: ['leer'] },
      cabeceras,
    });
    assert.equal(tipo.estado, 400);
    assert.equal(codigoDeError(tipo.json()), 'tipo_invalido');

    const permiso = await pedir(`${url}/api/v1/dispositivos/parejas`, {
      metodo: 'POST',
      json: { permisos: ['borrar'] },
      cabeceras,
    });
    assert.equal(permiso.estado, 400);
    assert.equal(codigoDeError(permiso.json()), 'permisos_invalidos');
  });
});

test('demasiados intentos de emparejamiento desde el mismo sitio se cortan', async () => {
  await conLaPuerta(async ({ url }) => {
    let ultima = 0;
    for (let intento = 0; intento < 25; intento += 1) {
      const respuesta = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
        metodo: 'POST',
        json: { codigo: 'AAAA-AAAA', nombre: 'A la fuerza' },
      });
      ultima = respuesta.estado;
      if (ultima === 429) break;
    }
    assert.equal(ultima, 429);
  });
});

test('revocar es solo del dueño: un agente con «gestionar» tampoco revoca, ni a sí mismo', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const agente = crearAgente(base, { permisos: ['gestionar'] });
    const intento = await pedir(`${url}/api/v1/dispositivos/${agente.id}`, {
      metodo: 'DELETE',
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(intento.estado, 403);
    assert.equal(codigoDeError(intento.json()), 'solo_el_dueno');

    const sigue = await pedir(`${url}/api/v1/dispositivos/quien`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(sigue.estado, 200, 'la clave sigue valiendo: no se revocó nada');

    // El dueño, desde la web, sí revoca.
    const { cookie } = await registrarDueno(url, base);
    const delDueno = await pedir(`${url}/api/v1/dispositivos/${agente.id}`, {
      metodo: 'DELETE',
      cabeceras: { cookie, 'sec-fetch-site': 'same-origin' },
    });
    assert.equal(delDueno.estado, 204);

    const despues = await pedir(`${url}/api/v1/dispositivos/quien`, {
      cabeceras: { authorization: `Bearer ${agente.clave}` },
    });
    assert.equal(despues.estado, 401);
  });
});

test('revocar algo que no existe da 404, y revocar dos veces no se queja', async () => {
  await conLaPuerta(async ({ url, base }) => {
    const { cookie } = await registrarDueno(url, base);
    const cabeceras = { cookie, 'sec-fetch-site': 'same-origin' };
    const pareja = await crearPareja(url, cookie);
    const emparejado = await pedir(`${url}/api/v1/dispositivos/emparejar`, {
      metodo: 'POST',
      json: { codigo: pareja.codigo, nombre: 'Repetido' },
    });
    const { id } = emparejado.json() as { id: string };

    const uno = await pedir(`${url}/api/v1/dispositivos/${id}`, { metodo: 'DELETE', cabeceras });
    assert.equal(uno.estado, 204);
    const dos = await pedir(`${url}/api/v1/dispositivos/${id}`, { metodo: 'DELETE', cabeceras });
    assert.equal(dos.estado, 204);

    const ninguno = await pedir(`${url}/api/v1/dispositivos/no-existe`, { metodo: 'DELETE', cabeceras });
    assert.equal(ninguno.estado, 404);
  });
});
