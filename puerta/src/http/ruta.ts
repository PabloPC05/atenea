// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { ErrorHttp } from './errores.js';

/**
 * Lo que la puerta no reenvía nunca a una app (contrato §3, desde la v0.2): rutas con separadores
 * codificados (`%2f`, `%5c`), un byte nulo (`%00`), segmentos vacíos (`//`) o `..`.
 *
 * Se mira la ruta tal y como llega (antes de que el parser de URLs la normalice), la normalizada y la
 * decodificada una vez: lo que la app vea no puede ser un `..` aunque el cliente haya codificado las barras.
 */

const CODIFICADO = /%(?:2f|5c|00)/i;

/** El motivo por el que una ruta no vale, o `undefined` si es una ruta normal. */
export function motivoDeRutaRara(ruta: string): string | undefined {
  if (CODIFICADO.test(ruta)) return 'un separador o un byte nulo codificado';
  if (ruta.includes('\\')) return 'una barra invertida';
  if (ruta.includes('//')) return 'un segmento vacío';
  if (ruta.split('/').includes('..')) return 'un segmento «..»';
  return undefined;
}

/** ¿Esta ruta se puede reenviar? Devuelve el motivo si no. */
export function motivoDeRutaProhibida(cruda: string, normalizada: string): string | undefined {
  const directo = motivoDeRutaRara(cruda) ?? motivoDeRutaRara(normalizada);
  if (directo) return directo;
  let decodificada: string;
  try {
    decodificada = decodeURIComponent(normalizada);
  } catch {
    return 'una codificación que no se puede leer';
  }
  return motivoDeRutaRara(decodificada);
}

/** El error del contrato para una ruta rara: 400, y se dice por qué. */
export function rutaInvalida(motivo: string): ErrorHttp {
  return new ErrorHttp(400, 'ruta_invalida', `Esa ruta trae ${motivo}: la puerta no la reenvía a ninguna app.`);
}
