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
