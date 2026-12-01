import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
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
