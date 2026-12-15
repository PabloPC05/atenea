// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// La prueba del certificado que se genera al vuelo: `node --test pruebas/integracion/certificado-juguete.pruebas.mjs`.

import assert from 'node:assert/strict';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { request } from 'node:https';
import { test } from 'node:test';

import { generarCertificado } from './certificado-juguete.mjs';

test('el certificado es válido, autofirmado, con el nombre y la clave que le toca', () => {
  const { certificado, clave } = generarCertificado();
  const x509 = new X509Certificate(certificado);
  assert.equal(x509.subject, 'CN=atenea.ejemplo.com');
  assert.equal(x509.issuer, x509.subject);
  assert.equal(x509.ca, false);
  assert.match(x509.subjectAltName, /DNS:atenea\.ejemplo\.com/);
  assert.ok(x509.verify(x509.publicKey), 'la firma tiene que ser la de su propia clave');
  assert.ok(x509.checkPrivateKey(createPrivateKey(clave)));
  assert.ok(new Date(x509.validFrom) < new Date() && new Date() < new Date(x509.validTo));
  assert.ok(x509.checkHost('atenea.ejemplo.com'));
  assert.ok(!x509.checkHost('otro.ejemplo.com'));
  assert.ok(!certificado.includes('PRIVATE'), 'el certificado no lleva la clave');
});

test('cada vez sale uno distinto, no hay clave fija', () => {
  const a = generarCertificado();
  const b = generarCertificado();
  assert.notEqual(a.clave, b.clave);
  assert.notEqual(a.certificado, b.certificado);
});

test('un servidor HTTPS lo sirve de verdad', async () => {
  const { createServer } = await import('node:https');
  const { certificado, clave } = generarCertificado();
  const servidor = createServer({ key: clave, cert: certificado }, (_req, res) => res.end('hola'));
  await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
  try {
    const { port } = servidor.address();
    const texto = await new Promise((resolver, rechazar) => {
      const req = request(
        { host: '127.0.0.1', port, ca: certificado, servername: 'atenea.ejemplo.com' },
        (res) => {
          let cuerpo = '';
          res.on('data', (t) => (cuerpo += t));
          res.on('end', () => resolver(cuerpo));
        },
      );
      req.on('error', rechazar);
      req.end();
    });
    assert.equal(texto, 'hola');
  } finally {
    servidor.close();
  }
});

