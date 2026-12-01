// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/**
 * Un limitador sencillo en memoria, para que nadie pueda probar códigos de emparejamiento a lo bruto.
 *
 * No pretende ser perfecto: la puerta escucha en una sola dirección y detrás de un proxy, así que la clave
 * es la IP de quien llama más el nombre de la ruta. Se limpia solo.
 */
export type OpcionesLimitador = {
  /** Intentos permitidos dentro de la ventana. */
  maximo: number;
  ventanaMs: number;
};

type Estado = { cuenta: number; desde: number };

export class Limitador {
  private readonly estados = new Map<string, Estado>();
  private ultimaLimpieza = 0;

  constructor(private readonly opciones: OpcionesLimitador) {}

  /** Apunta un intento. Devuelve `false` si ya se pasó de la cuenta. */
  permitir(clave: string, momento: number = Date.now()): boolean {
    this.limpiar(momento);
    const estado = this.estados.get(clave);
    if (!estado || momento - estado.desde > this.opciones.ventanaMs) {
      this.estados.set(clave, { cuenta: 1, desde: momento });
      return true;
    }
    estado.cuenta += 1;
    return estado.cuenta <= this.opciones.maximo;
  }

  /** Los intentos que quedan en la ventana, para las pruebas y los mensajes. */
  restantes(clave: string, momento: number = Date.now()): number {
    const estado = this.estados.get(clave);
    if (!estado || momento - estado.desde > this.opciones.ventanaMs) return this.opciones.maximo;
    return Math.max(0, this.opciones.maximo - estado.cuenta);
  }

  olvidar(clave: string): void {
    this.estados.delete(clave);
  }

  private limpiar(momento: number): void {
    if (momento - this.ultimaLimpieza < this.opciones.ventanaMs) return;
    this.ultimaLimpieza = momento;
    for (const [clave, estado] of this.estados) {
      if (momento - estado.desde > this.opciones.ventanaMs) this.estados.delete(clave);
    }
  }
}
