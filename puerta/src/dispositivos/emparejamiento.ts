// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { BaseDeDatos } from '../db.js';

import { crearDispositivo, type Emparejado, type TipoDispositivo } from './dispositivos.js';
import { bytes, huella, identificador } from '../util/aleatorio.js';
import { ErrorHttp } from '../http/errores.js';

/**
 * Los códigos de emparejamiento (contrato §4.2): uno de un solo uso, cinco minutos, ocho caracteres
 * legibles y un QR con el mismo código dentro.
 */

/**
 * Base32 de Crockford (contrato §4.2, v0.4): 32 símbolos, sin `I`, `L`, `O` ni `U`, que son los que se
 * confunden al leerlos de una pantalla o dictarlos. Son 32, potencia de dos, así que un byte por carácter
 * y `& 31` no sesga nada; con los 31 de antes, ocho símbolos salían un poco más veces y no encajaban con
 * las apps que ya implementaban la v0.4.
 */
export const ALFABETO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LONGITUD = 8;

export type FilaEmparejamiento = {
  id: string;
  hash: string;
  tipo: TipoDispositivo;
  permisos: string;
  creado_en: number;
  caduca_en: number;
  usado_en: number | null;
};

export type EmparejamientoCreado = {
  id: string;
  /** El código tal y como se enseña: `ABCD-2345`. */
  codigo: string;
  /** El código sin guiones, para compararlo. */
  codigoPlano: string;
  caducaEn: number;
  tipo: TipoDispositivo;
  permisos: string;
};

function codigoNuevo(): string {
  // 32 símbolos y `& 31`: los ocho bits del byte caen a plomo en el alfabeto, sin sesgo.
  const azar = bytes(LONGITUD);
  let salida = '';
  for (let i = 0; i < LONGITUD; i += 1) {
    salida += ALFABETO[(azar[i] as number) & 31];
  }
  return salida;
}

/**
 * Deja el código como se compara siempre (contrato §4.2, v0.4): en mayúsculas, sin guiones ni espacios y
 * con las letras que se confunden cambiadas por su número —`I` y `L` por `1`, `O` por `0`—, para que quien
 * lo lea de una pantalla y lo dicte no se equivoque.
 */
export function normalizarCodigoEmparejamiento(valor: string): string {
  return valor
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
}

/** El código partido en dos mitades, como se enseña en la web. */
export function codigoLegible(plano: string): string {
  return `${plano.slice(0, 4)}-${plano.slice(4)}`;
}

/** Crea un código de emparejamiento con los permisos que elige el dueño. */
export function crearEmparejamiento(
  base: BaseDeDatos,
  datos: { tipo: TipoDispositivo; permisos: string; ahoraMs: number; minutos: number },
): EmparejamientoCreado {
  const id = identificador(16);
  const plano = codigoNuevo();
  const caducaEn = datos.ahoraMs + datos.minutos * 60_000;
  base.ejecutar(
    `INSERT INTO emparejamientos (id, hash, tipo, permisos, creado_en, caduca_en)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    huella(plano),
    datos.tipo,
    datos.permisos,
    datos.ahoraMs,
    caducaEn,
  );
  return {
    id,
    codigo: codigoLegible(plano),
    codigoPlano: plano,
    caducaEn,
    tipo: datos.tipo,
    permisos: datos.permisos,
  };
}

/** El código del QR: una dirección propia, para que la app del iPhone sepa a quién y con qué hablar. */
export function enlaceDeEmparejamiento(origen: string, codigoPlano: string): string {
  const url = new URL('atenea://emparejar');
  url.searchParams.set('codigo', codigoPlano);
  url.searchParams.set('servidor', origen);
  return url.toString();
}

/**
 * Canjea un código por una clave. El código es de un solo uso y caduca en cinco minutos.
 *
 * Lo que frena el probar a ciegas no es quemar el código (un código que no existe no se puede quemar: no hay
 * fila que apuntar), sino el límite de intentos por origen de `/api/v1/dispositivos/emparejar` y el tamaño del
 * espacio —32⁸ ≈ 1,1·10¹² combinaciones, cinco minutos de vida—.
 */
export function emparejar(
  base: BaseDeDatos,
  entrada: { codigo: string; nombre: string; ahoraMs: number },
): Emparejado & { emparejamientoId: string } {
  const plano = normalizarCodigoEmparejamiento(entrada.codigo);
  if (plano.length !== LONGITUD) {
    throw new ErrorHttp(400, 'codigo_invalido', 'El código de emparejamiento tiene ocho caracteres.');
  }
  const fila = base.consultarUno<FilaEmparejamiento>(
    'SELECT * FROM emparejamientos WHERE hash = ?',
    huella(plano),
  );
  if (!fila) {
    throw new ErrorHttp(401, 'codigo_invalido', 'Ese código no vale: pide otro en la web de la puerta.');
  }
  if (fila.usado_en !== null) {
    throw new ErrorHttp(401, 'codigo_usado', 'Ese código ya se usó una vez: pide otro en la web de la puerta.');
  }
  if (fila.caduca_en <= entrada.ahoraMs) {
    throw new ErrorHttp(401, 'codigo_caducado', 'Ese código ha caducado: pide otro en la web de la puerta.');
  }

  const nombre = entrada.nombre.trim().slice(0, 100) || 'Sin nombre';
  const resultado = base.transaccion(() => {
    base.ejecutar(
      'UPDATE emparejamientos SET usado_en = ? WHERE id = ? AND usado_en IS NULL',
      entrada.ahoraMs,
      fila.id,
    );
    return crearDispositivo(base, {
      tipo: fila.tipo,
      nombre,
      permisos: fila.permisos,
      ahoraMs: entrada.ahoraMs,
      emparejamientoId: fila.id,
    });
  });
  return { ...resultado, emparejamientoId: fila.id };
}
