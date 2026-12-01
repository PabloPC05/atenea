// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/**
 * Un aforo: cuántas cosas pueden estar a la vez. Se usa para no acumular cuerpos en memoria ni abrir más
 * flujos de los que la máquina puede sostener.
 */
export class Aforo {
  private dentro = 0;

  constructor(private readonly maximo: number) {}

  /** Coge sitio. Devuelve `false` si ya están todos dentro. */
  entrar(): boolean {
    if (this.dentro >= this.maximo) return false;
    this.dentro += 1;
    return true;
  }

  salir(): void {
    if (this.dentro > 0) this.dentro -= 1;
  }

  /** Cuántos están dentro ahora mismo. */
  get ocupados(): number {
    return this.dentro;
  }

  /** El tope. */
  get tope(): number {
    return this.maximo;
  }
}
