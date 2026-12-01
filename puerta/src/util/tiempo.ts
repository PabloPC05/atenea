// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/** La hora, en un solo sitio, para que las pruebas puedan mover el reloj si hace falta. */
export function ahora(): number {
  return Date.now();
}

/** La última hora con la que se firmó (contrato §4.4), para no repetirla nunca. */
let ultimaHoraDeFirma = 0;

/**
 * La hora que lleva una firma hacia una app: estrictamente creciente, aunque lleguen dos peticiones
 * idénticas en el mismo milisegundo.
 *
 * La hora entra en la cadena canónica del §4.4 y la v0.2 manda rechazar una firma repetida, así que dos
 * peticiones iguales firmadas con la misma hora serían la misma petición y la app tiraría la segunda. Se
 * arregla aquí, en un solo sitio, y lo usan el reparto por prefijo y las llamadas de la búsqueda y los
 * eventos. La hora solo se adelanta al reloj de verdad si se firman más de mil peticiones por segundo, y
 * ese desfase se queda muy dentro de la ventana de 30 s.
 */
export function horaDeFirma(): number {
  ultimaHoraDeFirma = Math.max(ahora(), ultimaHoraDeFirma + 1);
  return ultimaHoraDeFirma;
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
