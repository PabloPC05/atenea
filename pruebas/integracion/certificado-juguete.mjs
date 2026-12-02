// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// El certificado del proxy de juguete de la prueba de integración.
//
// Ya no va escrito en el repo: cada ejecución **genera el suyo** (una clave EC P-256 nueva y un certificado
// autofirmado para `atenea.ejemplo.com`, de un día), así que no hay ninguna clave privada versionada. Se
// construye a mano en DER con `node:crypto`, para no necesitar `openssl` ni una autoridad de certificados en la
// máquina. El navegador de la prueba lo acepta con `ignoreHTTPSErrors`; un nombre hace falta porque las
// passkeys no se pueden registrar en una dirección IP (docs/DOMINIO.md).
//
// Se puede cambiar por otro con `--certificado` y `--clave` en la prueba.

import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

/** Una longitud en DER: corta si cabe en un byte, larga si no. */
function longitud(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let resto = n; resto > 0; resto = Math.floor(resto / 256)) bytes.unshift(resto % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** Un elemento DER: etiqueta, longitud y contenido. */
function der(etiqueta, ...contenido) {
  const cuerpo = Buffer.concat(contenido);
  return Buffer.concat([Buffer.from([etiqueta]), longitud(cuerpo.length), cuerpo]);
}

const SECUENCIA = 0x30;
const CONJUNTO = 0x31;

/** Un identificador de objeto (OID) a partir de su forma con puntos. */
function oid(texto) {
  const [a, b, ...resto] = texto.split('.').map(Number);
  const bytes = [40 * a + b];
  for (const n of resto) {
    const trozo = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) trozo.unshift((v & 0x7f) | 0x80);
    bytes.push(...trozo);
  }
  return der(0x06, Buffer.from(bytes));
}

/** El tiempo como GeneralizedTime (`AAAAMMDDHHMMSSZ`). */
function tiempo(fecha) {
  return der(0x18, Buffer.from(fecha.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z', 'ascii'));
}

/**
 * Genera una clave y un certificado autofirmado para `nombre`. Devuelve los dos en PEM, listos para un servidor
 * HTTPS de Node: `{ certificado, clave }`.
 */
export function generarCertificado({ nombre = 'atenea.ejemplo.com', horas = 24 } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

  const ecdsaConSha256 = der(SECUENCIA, oid('1.2.840.10045.4.3.2'));
  const nombreDer = der(
    SECUENCIA,
    der(CONJUNTO, der(SECUENCIA, oid('2.5.4.3'), der(0x0c, Buffer.from(nombre, 'utf8')))),
  );
  const ahora = Date.now();
  const validez = der(SECUENCIA, tiempo(new Date(ahora - 3600_000)), tiempo(new Date(ahora + horas * 3600_000)));
  // Serie positiva (el primer byte, sin el bit alto) y aleatoria.
  const serie = randomBytes(16);
  serie[0] &= 0x7f;
  if (serie[0] === 0) serie[0] = 1;

  const extensiones = der(
    0xa3,
    der(
      SECUENCIA,
      // subjectAltName: el nombre como DNS.
      der(SECUENCIA, oid('2.5.29.17'), der(0x04, der(SECUENCIA, der(0x82, Buffer.from(nombre, 'ascii'))))),
      // basicConstraints: no es una autoridad.
      der(SECUENCIA, oid('2.5.29.19'), der(0x01, Buffer.from([0xff])), der(0x04, der(SECUENCIA))),
    ),
  );

  const infoClave = publicKey.export({ type: 'spki', format: 'der' });
  const porFirmar = der(
    SECUENCIA,
    der(0xa0, der(0x02, Buffer.from([2]))), // versión 3
    der(0x02, serie),
    ecdsaConSha256,
    nombreDer,
    validez,
    nombreDer,
    infoClave,
    extensiones,
  );
  const firma = sign('sha256', porFirmar, privateKey); // ECDSA en DER, que es lo que pide el certificado
  const certificado = der(SECUENCIA, porFirmar, ecdsaConSha256, der(0x03, Buffer.from([0]), firma));

  const trozos = certificado.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    certificado: `-----BEGIN CERTIFICATE-----\n${trozos}\n-----END CERTIFICATE-----\n`,
    clave: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}
