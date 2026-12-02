// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { BaseDeDatos } from '../db.js';
import { dias } from '../util/tiempo.js';
import { huella, identificador, testigo } from '../util/aleatorio.js';

/**
 * Las sesiones del dueño en la web (contrato §4.1): una cookie `HttpOnly`, `Secure` y `SameSite=Strict` con
 * caducidad, y en la base de datos solo el sha256 del testigo.
 */

export const COOKIE_SESION = 'atenea_sesion';

export type FilaSesion = {
  id: string;
  propietario_id: string;
  creada_en: number;
  caduca_en: number;
  revocada_en: number | null;
};

export type SesionCreada = {
  id: string;
  testigo: string;
  creadaEn: number;
  caducaEn: number;
};

/** Abre una sesión nueva y devuelve el testigo, que solo se ve esta vez. */
export function crearSesion(base: BaseDeDatos, propietarioId: string, ahoraMs: number, duracionDias: number): SesionCreada {
  const id = identificador(16);
  const valor = testigo(32);
  const caducaEn = ahoraMs + dias(duracionDias);
  base.ejecutar(
    `INSERT INTO sesiones (id, propietario_id, testigo_sha256, creada_en, caduca_en)
     VALUES (?, ?, ?, ?, ?)`,
    id,
    propietarioId,
    huella(valor),
    ahoraMs,
    caducaEn,
  );
  return { id, testigo: valor, creadaEn: ahoraMs, caducaEn };
}

/** Busca la sesión de un testigo. Devuelve `undefined` si no vale (nunca lanza). */
export function buscarSesion(base: BaseDeDatos, valor: string, ahoraMs: number): FilaSesion | undefined {
  if (valor.length === 0) return undefined;
  const fila = base.consultarUno<FilaSesion>(
    'SELECT * FROM sesiones WHERE testigo_sha256 = ?',
    huella(valor),
  );
  if (!fila) return undefined;
  if (fila.revocada_en !== null) return undefined;
  if (fila.caduca_en <= ahoraMs) return undefined;
  return fila;
}

export function revocarSesion(base: BaseDeDatos, id: string, ahoraMs: number): void {
  base.ejecutar('UPDATE sesiones SET revocada_en = ? WHERE id = ? AND revocada_en IS NULL', ahoraMs, id);
}

/** Cómo se llama la cookie y por qué rutas va (una cabecera `Set-Cookie` por ruta). */
export type FormaCookie = { nombre: string; rutas: string[] };

/** La de siempre: `atenea_sesion` con `Path=/`, para cuando la puerta tiene el dominio para ella. */
export const FORMA_POR_DEFECTO: FormaCookie = { nombre: COOKIE_SESION, rutas: ['/'] };

/** Las cabeceras `Set-Cookie` de una sesión abierta: una por cada ruta de la forma. */
export function cookieDeSesion(
  valor: string,
  caducaEn: number,
  ahoraMs: number,
  seguro = true,
  forma: FormaCookie = FORMA_POR_DEFECTO,
): string[] {
  const segundos = Math.max(0, Math.floor((caducaEn - ahoraMs) / 1000));
  return forma.rutas.map((ruta) =>
    [
      `${forma.nombre}=${encodeURIComponent(valor)}`,
      `Path=${ruta}`,
      'HttpOnly',
      ...(seguro ? ['Secure'] : []),
      'SameSite=Strict',
      `Max-Age=${segundos}`,
    ].join('; '),
  );
}

/** Las cabeceras `Set-Cookie` que la borran, en todas sus rutas. */
export function cookieDeBorrado(seguro = true, forma: FormaCookie = FORMA_POR_DEFECTO): string[] {
  return forma.rutas.map((ruta) =>
    [`${forma.nombre}=`, `Path=${ruta}`, 'HttpOnly', ...(seguro ? ['Secure'] : []), 'SameSite=Strict', 'Max-Age=0'].join('; '),
  );
}
