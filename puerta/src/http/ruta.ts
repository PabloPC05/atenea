// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { ErrorHttp } from './errores.js';

/**
 * Lo que la puerta no reenvía nunca a una app (contrato §3, desde la v0.2): rutas con separadores
 * codificados (`%2f`, `%5c`), un byte nulo (`%00`), segmentos vacíos (`//`) o `..`.
 *
 * Se miran la ruta tal y como llega (antes de que el parser de URLs la normalice) y la normalizada, y sus dos
 * decodificaciones: ni lo que la app ve ni lo que vería una app que decodifique dos veces puede ser un `..`, y
 * un `..` codificado que el parser se ha comido por el camino (`%2e%2e`) también se caza en la ruta cruda.
 */

const CODIFICADO = /%(?:2f|5c|00)/i;

/** El motivo por el que una ruta no vale, o `undefined` si es una ruta normal. */
export function motivoDeRutaRara(ruta: string): string | undefined {
  if (CODIFICADO.test(ruta)) return 'un separador o un byte nulo codificado';
  if (ruta.includes('\\')) return 'una barra invertida';
  if (ruta.includes('//')) return 'un segmento vacío';
  const segmentos = ruta.split('/');
  if (segmentos.includes('..')) return 'un segmento «..»';
  // `..;` es un `..` para quien se come los parámetros `;` de un segmento (los servlets de siempre).
  if (segmentos.some((segmento) => segmento.split(';')[0] === '..')) return 'un segmento «..;»';
  return undefined;
}

/** ¿Esta ruta se puede reenviar? Devuelve el motivo si no. */
export function motivoDeRutaProhibida(cruda: string, normalizada: string): string | undefined {
  const directo = motivoDeRutaRara(cruda) ?? motivoDeRutaRara(normalizada);
  if (directo) return directo;
  for (const ruta of [cruda, normalizada]) {
    let decodificada = ruta;
    // Dos vueltas: la app puede decodificar otra vez, y `%252e%252e` es un `..` para ella.
    for (let vuelta = 0; vuelta < 2; vuelta += 1) {
      try {
        decodificada = decodeURIComponent(decodificada);
      } catch {
        return 'una codificación que no se puede leer';
      }
      const motivo = motivoDeRutaRara(decodificada);
      if (motivo) return motivo;
    }
  }
  return undefined;
}

/** El error del contrato para una ruta rara: 400, y se dice por qué. */
export function rutaInvalida(motivo: string): ErrorHttp {
  return new ErrorHttp(400, 'ruta_invalida', `Esa ruta trae ${motivo}: la puerta no la reenvía a ninguna app.`);
}
