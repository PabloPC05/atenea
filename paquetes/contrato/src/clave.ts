// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { readFileSync } from 'node:fs';

/**
 * La clave compartida puerta↔app, leída de su archivo (contrato §9: los secretos, en archivos).
 *
 * Se leen los espacios y saltos de línea de los extremos, que es lo que deja un `echo` de más, y se exige
 * un mínimo de 16 bytes para que nadie arranque con una clave de juguete sin darse cuenta.
 */
export function leerClaveDeArchivo(ruta: string): Buffer {
  let contenido: string;
  try {
    contenido = readFileSync(ruta, 'utf8');
  } catch (error) {
    throw new Error(
      `No se puede leer la clave de ${ruta}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const clave = contenido.trim();
  if (Buffer.byteLength(clave, 'utf8') < 16) {
    throw new Error(`La clave de ${ruta} es demasiado corta: hacen falta al menos 16 bytes.`);
  }
  return Buffer.from(clave, 'utf8');
}
