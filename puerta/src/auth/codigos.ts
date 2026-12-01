// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { BaseDeDatos } from '../db.js';
import { bytes, huella, identificador, testigo as testigoAleatorio } from '../util/aleatorio.js';

/**
 * Los códigos de un solo uso que da la instalación (contrato §4.1): el del primer arranque y el enlace de
 * recuperación. Se guardan como sha256 y se consumen una sola vez.
 */

export type TipoCodigo = 'arranque' | 'recuperacion';

export type FilaCodigo = {
  id: string;
  tipo: TipoCodigo;
  hash: string;
  creado_en: number;
  caduca_en: number;
  usado_en: number | null;
  meta: string | null;
};

export type CodigoCreado = {
  id: string;
  /** Lo que se le enseña al dueño: el código legible o el testigo del enlace. */
  valor: string;
  caducaEn: number;
  /** Cuántos códigos vivos del mismo tipo se han quemado para dejar este como el único. */
  quemados: number;
};

/** El alfabeto del código de arranque: sin letras ni números que se confundan al copiarlo a mano. */
const ALFABETO_CODIGO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function codigoLegible(longitud = 12): string {
  const azar = bytes(longitud);
  let salida = '';
  for (let i = 0; i < longitud; i += 1) {
    salida += ALFABETO_CODIGO[(azar[i] as number) % ALFABETO_CODIGO.length];
  }
  return salida;
}

/** Deja el código en mayúsculas y sin guiones ni espacios: así se compara siempre igual. */
export function normalizarCodigo(valor: string): string {
  return valor.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Crea un código de arranque (12 caracteres legibles) o de recuperación (un testigo largo, que va en el
 * enlace). Se guarda el sha256; el valor en claro solo sale de aquí una vez.
 *
 * Un código nuevo quema los vivos del mismo tipo, venga del arranque o de la orden de la instalación: como
 * mucho hay uno válido a la vez, que es lo que ya hacía el arranque.
 */
export function crearCodigo(
  base: BaseDeDatos,
  opciones: { tipo: TipoCodigo; ahoraMs: number; minutos: number; meta?: Record<string, unknown> },
): CodigoCreado {
  const quemados = invalidarCodigos(base, opciones.tipo, opciones.ahoraMs);
  const id = identificador(16);
  const valor = opciones.tipo === 'arranque' ? codigoLegible(12) : testigoAleatorio(32);
  const normalizado = opciones.tipo === 'arranque' ? normalizarCodigo(valor) : valor;
  const caducaEn = opciones.ahoraMs + opciones.minutos * 60_000;
  base.ejecutar(
    'INSERT INTO codigos (id, tipo, hash, creado_en, caduca_en, meta) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    opciones.tipo,
    huella(normalizado),
    opciones.ahoraMs,
    caducaEn,
    opciones.meta ? JSON.stringify(opciones.meta) : null,
  );
  return { id, valor, caducaEn, quemados };
}

/** Busca un código válido (sin consumirlo). */
export function buscarCodigo(
  base: BaseDeDatos,
  tipo: TipoCodigo,
  valor: string,
  ahoraMs: number,
): FilaCodigo | undefined {
  const normalizado = tipo === 'arranque' ? normalizarCodigo(valor) : valor.trim();
  if (normalizado.length === 0) return undefined;
  const fila = base.consultarUno<FilaCodigo>('SELECT * FROM codigos WHERE hash = ? AND tipo = ?', huella(normalizado), tipo);
  if (!fila) return undefined;
  if (fila.tipo !== tipo) return undefined;
  if (fila.usado_en !== null) return undefined;
  if (fila.caduca_en <= ahoraMs) return undefined;
  return fila;
}

/**
 * Quema los códigos vivos de un tipo. Se usa al arrancar: como mucho hay un código de arranque válido a la
 * vez, en vez de acumular uno por arranque mientras no haya passkey.
 */
export function invalidarCodigos(base: BaseDeDatos, tipo: TipoCodigo, ahoraMs: number): number {
  const vivos = base.consultarUno<{ total: number }>(
    'SELECT COUNT(*) AS total FROM codigos WHERE tipo = ? AND usado_en IS NULL AND caduca_en > ?',
    tipo,
    ahoraMs,
  );
  base.ejecutar(
    'UPDATE codigos SET usado_en = ? WHERE tipo = ? AND usado_en IS NULL AND caduca_en > ?',
    ahoraMs,
    tipo,
    ahoraMs,
  );
  return vivos?.total ?? 0;
}

/** Marca un código como usado. Se llama solo cuando el registro de la passkey ya salió bien. */
export function consumirCodigo(base: BaseDeDatos, id: string, ahoraMs: number): void {
  base.ejecutar('UPDATE codigos SET usado_en = ? WHERE id = ? AND usado_en IS NULL', ahoraMs, id);
}
