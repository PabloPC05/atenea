// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { Aviso, EmisorAvisos, ResultadoAviso } from '../avisos/emisor.js';

/**
 * El emisor de avisos de las pruebas: se queda con lo que se le manda y no sale de aquí.
 *
 * Vive en las pruebas y no en el código de la puerta, para que la imagen no lleve un emisor de mentira.
 */
export class EmisorDeJuguete implements EmisorAvisos {
  readonly avisos: Aviso[] = [];
  /** Los tokens que el juguete debe rechazar, para probar los fallos. */
  readonly rechazados = new Set<string>();

  async enviar(aviso: Aviso): Promise<ResultadoAviso> {
    this.avisos.push(aviso);
    if (this.rechazados.has(aviso.token)) return { entregado: false, detalle: 'BadDeviceToken' };
    return { entregado: true };
  }
}
