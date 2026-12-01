// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  FirmasVistas,
  RETENCION_FIRMAS_MS,
  cabecerasFirmadas,
  cadenaCanonica,
  firmarPeticion,
  huellaCuerpo,
  permisosCanonicos,
  peticionDesdeCabeceras,
  tienePermiso,
  verificarFirma,
  type PeticionFirmable,
} from '../firma.js';
import { leerClaveDeArchivo } from '../clave.js';

const CLAVE = Buffer.from('clave-de-pruebas-suficientemente-larga-0123456789');
const OTRA_CLAVE = Buffer.from('otra-clave-de-pruebas-que-no-es-la-misma-9876');

function peticion(extra: Partial<PeticionFirmable> = {}): PeticionFirmable {
  return {
    metodo: 'GET',
    ruta: '/api/v1/correo/mensajes?limite=10&despues=abc',
    sujeto: 'dispositivo:abc123',
    permisos: ['leer', 'enviar'],
    hora: 1_800_000_000_000,
    cuerpo: '',
    ...extra,
  };
}

test('la cadena canónica es la del contrato, línea a línea', () => {
  assert.equal(
    cadenaCanonica(peticion()),
    [
      'GET',
      '/api/v1/correo/mensajes?limite=10&despues=abc',
      'dispositivo:abc123',
      'leer,enviar',
      '1800000000000',
      huellaCuerpo(''),
    ].join('\n'),
  );
});

test('el método se firma en mayúsculas y el cuerpo se firma por su sha256', () => {
  const uno = cadenaCanonica(peticion({ metodo: 'post', cuerpo: '{"a":1}' }));
  const otro = cadenaCanonica(peticion({ metodo: 'POST', cuerpo: Buffer.from('{"a":1}') }));
  assert.equal(uno, otro);
  assert.match(uno, /[0-9a-f]{64}$/);
  assert.notEqual(
    cadenaCanonica(peticion({ cuerpo: '{"a":1}' })),
    cadenaCanonica(peticion({ cuerpo: '{"a":2}' })),
  );
});

test('una firma buena se acepta justo en el borde de los 30 s', () => {
  const p = peticion();
  const firma = firmarPeticion(p, CLAVE);
  assert.deepEqual(verificarFirma({ ...p, firma }, CLAVE, { ahora: p.hora + 29_999 }), { ok: true });
  assert.equal(verificarFirma({ ...p, firma }, CLAVE, { ahora: p.hora - 29_999 }).ok, true);
});

test('una firma de otra clave no vale', () => {
  const p = peticion();
  const resultado = verificarFirma({ ...p, firma: firmarPeticion(p, OTRA_CLAVE) }, CLAVE, { ahora: p.hora });
  assert.equal(resultado.ok, false);
  assert.equal(resultado.ok === false && resultado.codigo, 'firma_invalida');
});

test('si cambia el cuerpo, la firma deja de valer', () => {
  const p = peticion({ metodo: 'POST', cuerpo: '{"importe":10}' });
  const firma = firmarPeticion(p, CLAVE);
  const resultado = verificarFirma({ ...p, cuerpo: '{"importe":1000}', firma }, CLAVE, { ahora: p.hora });
  assert.equal(resultado.ok === false && resultado.codigo, 'firma_invalida');
});

test('si cambia la ruta, los permisos o el sujeto, la firma deja de valer', () => {
  const p = peticion();
  const firma = firmarPeticion(p, CLAVE);
  for (const cambiada of [
    { ...p, ruta: '/api/v1/correo/mensajes?limite=100&despues=abc', firma },
    { ...p, permisos: 'leer', firma },
    { ...p, sujeto: 'agente:otro', firma },
    { ...p, metodo: 'DELETE', firma },
  ]) {
    assert.equal(verificarFirma(cambiada, CLAVE, { ahora: p.hora }).ok, false);
  }
});

test('una firma de hace más de 30 s se rechaza, aunque el HMAC sea correcto', () => {
  const p = peticion();
  const firma = firmarPeticion(p, CLAVE);
  const resultado = verificarFirma({ ...p, firma }, CLAVE, { ahora: p.hora + 30_001 });
  assert.equal(resultado.ok === false && resultado.codigo, 'fuera_de_plazo');
});

test('sin firma, o con una firma con mala forma, se dice por qué', () => {
  const p = peticion();
  const sinFirma = verificarFirma({ ...p, firma: undefined }, CLAVE, { ahora: p.hora });
  assert.equal(sinFirma.ok === false && sinFirma.codigo, 'sin_firma');
  const corta = verificarFirma({ ...p, firma: 'abc123' }, CLAVE, { ahora: p.hora });
  assert.equal(corta.ok === false && corta.codigo, 'firma_invalida');
  const noHex = verificarFirma({ ...p, firma: 'z'.repeat(64) }, CLAVE, { ahora: p.hora });
  assert.equal(noHex.ok === false && noHex.codigo, 'firma_invalida');
});

test('una firma que ya se aceptó no vale dos veces dentro de la ventana (contrato v0.2)', () => {
  const p = peticion();
  const firma = firmarPeticion(p, CLAVE);
  const memoria = new FirmasVistas();

  assert.deepEqual(verificarFirma({ ...p, firma }, CLAVE, { ahora: p.hora, repetidas: memoria }), { ok: true });

  // La misma petición, reenviada tal cual 25 s después: la firma sigue dentro de los 30 s, pero ya se vio.
  const repetida = verificarFirma({ ...p, firma }, CLAVE, { ahora: p.hora + 25_000, repetidas: memoria });
  assert.equal(repetida.ok, false);
  assert.equal(repetida.ok === false && repetida.codigo, 'firma_repetida');

  // Una petición distinta (otra ruta) sigue entrando: la memoria es de firmas, no de sujetos.
  const otra = peticion({ ruta: '/api/v1/correo/mensajes/1' });
  const firmaOtra = firmarPeticion(otra, CLAVE);
  assert.deepEqual(
    verificarFirma({ ...otra, firma: firmaOtra }, CLAVE, { ahora: p.hora, repetidas: memoria }),
    { ok: true },
  );
});

test('la memoria de firmas guarda 60 s, se limpia sola y no crece sin freno', () => {
  assert.equal(RETENCION_FIRMAS_MS, 60_000);
  const memoria = new FirmasVistas({ maximo: 3 });

  memoria.apuntar('a'.repeat(64), 1_000);
  assert.equal(memoria.repetida('a'.repeat(64), 1_000 + RETENCION_FIRMAS_MS), true, 'justo en el borde');
  assert.equal(memoria.repetida('a'.repeat(64), 1_000 + RETENCION_FIRMAS_MS + 1), false, 'pasada la retención');

  // Con más firmas que el tope, las más viejas se van: no se puede llenar la memoria desde fuera.
  for (let i = 0; i < 10; i += 1) memoria.apuntar(`${i}`.padStart(64, 'b'), 5_000 + i);
  assert.ok(memoria.tamano <= 3, `guarda ${memoria.tamano} firmas y el tope es 3`);
  assert.equal(memoria.repetida(`${9}`.padStart(64, 'b'), 5_010), true, 'la última sí se recuerda');
  assert.equal(memoria.repetida(`${0}`.padStart(64, 'b'), 5_000), false, 'la primera se fue');
});

test('una firma repetida no se recuerda si no se verificó bien', () => {
  const p = peticion();
  const memoria = new FirmasVistas();
  const falsa = firmarPeticion(p, OTRA_CLAVE);
  assert.equal(verificarFirma({ ...p, firma: falsa }, CLAVE, { ahora: p.hora, repetidas: memoria }).ok, false);
  assert.equal(memoria.tamano, 0, 'una firma inválida no se apunta');
});

test('los permisos se expanden como dice el contrato', () => {
  assert.equal(permisosCanonicos(['gestionar']), 'leer,enviar,gestionar');
  assert.equal(permisosCanonicos(['enviar']), 'leer,enviar');
  assert.equal(permisosCanonicos(['leer']), 'leer');
  assert.equal(permisosCanonicos([]), '');
  assert.equal(permisosCanonicos([' LEER ', 'leer']), 'leer');
  assert.equal(tienePermiso('leer,enviar', 'leer'), true);
  assert.equal(tienePermiso('gestionar', 'enviar'), true);
  assert.equal(tienePermiso('leer', 'enviar'), false);
  assert.equal(tienePermiso('', 'leer'), false);
});

test('las cabeceras firmadas y la lectura de cabeceras de una app que se entienden', () => {
  const hora = 1_800_000_000_000;
  const cabeceras = cabecerasFirmadas(
    { metodo: 'POST', ruta: '/enviar?ya=1', sujeto: 'agente:uno', permisos: ['gestionar'], cuerpo: 'hola', hora },
    CLAVE,
  );
  assert.equal(cabeceras['X-Atenea-Permisos'], 'leer,enviar,gestionar');
  assert.equal(cabeceras['X-Atenea-Hora'], String(hora));

  const leida = peticionDesdeCabeceras(
    'POST',
    '/enviar?ya=1',
    {
      'x-atenea-sujeto': 'agente:uno',
      'X-Atenea-Permisos': 'leer,enviar,gestionar',
      'x-atenea-hora': String(hora),
      'x-atenea-firma': cabeceras['X-Atenea-Firma'] as string,
    },
    'hola',
  );
  assert.deepEqual(verificarFirma(leida, CLAVE, { ahora: hora }), { ok: true });
});

test('la clave se lee de un archivo, sin espacios ni saltos de más, y se exige larga', () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'atenea-clave-'));
  const ruta = join(carpeta, 'correo.clave');
  writeFileSync(ruta, `${CLAVE.toString('utf8')}\n\n`);
  assert.deepEqual(leerClaveDeArchivo(ruta), CLAVE);

  const corta = join(carpeta, 'corta.clave');
  writeFileSync(corta, 'corta\n');
  assert.throws(() => leerClaveDeArchivo(corta), /demasiado corta/);

  assert.throws(() => leerClaveDeArchivo(join(carpeta, 'no-existe')), /No se puede leer la clave/);
});
