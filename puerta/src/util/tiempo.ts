// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/** La hora, en un solo sitio, para que las pruebas puedan mover el reloj si hace falta. */
export function ahora(): number {
  return Date.now();
}

/** ISO 8601 con zona, como pide el contrato. */
export function iso(momento: number = ahora()): string {
  return new Date(momento).toISOString();
}

/** Minutos a milisegundos, sin cuentas a mano por el código. */
export function minutos(cantidad: number): number {
  return cantidad * 60_000;
}

export function dias(cantidad: number): number {
  return cantidad * 24 * 60 * 60_000;
}
