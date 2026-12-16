// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { BaseDeDatos } from '../db.js';

/** Los tokens de APNs de cada dispositivo (contrato §8), que la puerta guarda y rota cuando se revoca. */

export type FilaTokenAvisos = {
  token: string;
  dispositivo_id: string;
  entorno: string;
  creado_en: number;
  revocado_en: number | null;
};

export type EntornoAvisos = 'produccion' | 'desarrollo';

/** Los tokens de APNs son hexadecimales de 64 bytes; se admite también base64url por si acaso. */
export function tokenValido(token: string): boolean {
  const limpio = token.trim();
  if (limpio.length < 32 || limpio.length > 512) return false;
  return /^[A-Za-z0-9_-]+$/.test(limpio) || /^[0-9a-fA-F]+$/.test(limpio);
}

/**
 * Apunta (o refresca) el token de un dispositivo. El mismo token no se guarda dos veces.
 *
 * Un token que ya es de otro dispositivo **no se le quita**: el token viaja y se reenvía, y quedárselo dejaría
 * al primero sin avisos sin enterarse. Solo se puede reasignar si estaba revocado (un aparato reinstalado).
 */
export type ResultadoToken = 'guardado' | 'ajeno';

export function guardarTokenAvisos(
  base: BaseDeDatos,
  datos: { token: string; dispositivoId: string; entorno: EntornoAvisos; ahoraMs: number },
): ResultadoToken {
  const existente = base.consultarUno<FilaTokenAvisos>(
    'SELECT * FROM tokens_avisos WHERE token = ?',
    datos.token,
  );
  if (existente) {
    if (existente.dispositivo_id !== datos.dispositivoId && existente.revocado_en === null) return 'ajeno';
    base.ejecutar(
      'UPDATE tokens_avisos SET dispositivo_id = ?, entorno = ?, revocado_en = NULL WHERE token = ?',
      datos.dispositivoId,
      datos.entorno,
      datos.token,
    );
    return 'guardado';
  }
  base.ejecutar(
    `INSERT INTO tokens_avisos (token, dispositivo_id, entorno, creado_en)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (token) DO UPDATE SET
       dispositivo_id = excluded.dispositivo_id,
       entorno = excluded.entorno,
       revocado_en = NULL`,
    datos.token,
    datos.dispositivoId,
    datos.entorno,
    datos.ahoraMs,
  );
  return 'guardado';
}

/** Los tokens que se pueden usar ahora mismo. */
export function tokensActivos(base: BaseDeDatos): FilaTokenAvisos[] {
  return base.consultar<FilaTokenAvisos>(
    `SELECT t.* FROM tokens_avisos t
     JOIN dispositivos d ON d.id = t.dispositivo_id
     WHERE t.revocado_en IS NULL AND d.revocado_en IS NULL`,
  );
}

/** Revoca un token. Solo lo puede hacer el dispositivo que lo registró. */
export function revocarTokenAvisos(
  base: BaseDeDatos,
  datos: { token: string; dispositivoId: string; ahoraMs: number },
): boolean {
  const fila = base.consultarUno<FilaTokenAvisos>(
    'SELECT * FROM tokens_avisos WHERE token = ? AND dispositivo_id = ?',
    datos.token,
    datos.dispositivoId,
  );
  if (!fila) return false;
  if (fila.revocado_en !== null) return true;
  base.ejecutar('UPDATE tokens_avisos SET revocado_en = ? WHERE token = ?', datos.ahoraMs, datos.token);
  return true;
}
