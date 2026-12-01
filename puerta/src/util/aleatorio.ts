// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { createHash, randomBytes } from 'node:crypto';

import { base32Crockford } from '@atenea/contrato';

/** Bytes aleatorios del sistema. */
export function bytes(n: number): Buffer {
  return randomBytes(n);
}

/** Un identificador corto, en base32 de Crockford (sin letras que se confundan al dictarlo). */
export function identificador(longitud = 16): string {
  return base32Crockford(bytes(Math.ceil(longitud * 5 / 8) + 1), longitud);
}

/** Un testigo aleatorio en base64url, para cookies y enlaces. */
export function testigo(n = 32): string {
  return bytes(n).toString('base64url');
}

/** sha256 en hex minúscula. Es lo único que se guarda de las claves y de los testigos. */
export function huella(valor: string): string {
  return createHash('sha256').update(valor, 'utf8').digest('hex');
}
