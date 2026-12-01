// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/**
 * Un registro de lo que pasa, en una línea JSON por suceso.
 *
 * Nunca escribe secretos: ni claves de dispositivo, ni testigos, ni códigos. Lo que no debe salir no se le
 * pasa.
 */
export type Registro = {
  info(mensaje: string, datos?: Record<string, unknown>): void;
  aviso(mensaje: string, datos?: Record<string, unknown>): void;
  error(mensaje: string, datos?: Record<string, unknown>): void;
};

export function crearRegistro(salida: { write(texto: string): unknown } = process.stdout): Registro {
  const escribir = (nivel: string, mensaje: string, datos?: Record<string, unknown>): void => {
    const linea = JSON.stringify({
      hora: new Date().toISOString(),
      nivel,
      mensaje,
      ...(datos ?? {}),
    });
    salida.write(`${linea}\n`);
  };
  return {
    info: (mensaje, datos) => escribir('info', mensaje, datos),
    aviso: (mensaje, datos) => escribir('aviso', mensaje, datos),
    error: (mensaje, datos) => escribir('error', mensaje, datos),
  };
}

/** Un registro que no escribe nada, para las pruebas. */
export const REGISTRO_MUDO: Registro = {
  info: () => undefined,
  aviso: () => undefined,
  error: () => undefined,
};
