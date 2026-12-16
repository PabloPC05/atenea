// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { createHash, randomBytes } from 'node:crypto';

/**
 * Los IDs del contrato (§6).
 *
 * El contrato dice «base32 en minúscula» y sus ejemplos (`f_7k2m9xqa`, `c_3hq8z0v2k1ma`) llevan `0` y `1`,
 * que no están en el alfabeto base32 de la RFC 4648. Se usa el alfabeto de Crockford en minúscula, que sí
 * encaja con los ejemplos y no confunde letras con números al leerlo en voz alta.
 */
export const ALFABETO_BASE32 = '0123456789abcdefghjkmnpqrstvwxyz';

/** Convierte bytes a base32 de Crockford, recortando a `longitud` caracteres. */
export function base32Crockford(bytes: Uint8Array, longitud?: number): string {
  let bits = 0;
  let valor = 0;
  let salida = '';
  for (const byte of bytes) {
    valor = (valor << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      salida += ALFABETO_BASE32[(valor >>> bits) & 0b11111];
      if (longitud !== undefined && salida.length >= longitud) return salida;
    }
  }
  if (bits > 0 && (longitud === undefined || salida.length < longitud)) {
    salida += ALFABETO_BASE32[(valor << (5 - bits)) & 0b11111];
  }
  return longitud === undefined ? salida : salida.slice(0, longitud);
}

const PATRON_DOCUMENTO = new RegExp(`^f_[${ALFABETO_BASE32}]{8}$`);
const PATRON_CORREO = new RegExp(`^c_[${ALFABETO_BASE32}]{12}$`);

/** Un ID de documento nuevo: `f_` y 8 caracteres. */
export function generarIdDocumento(azar: (n: number) => Uint8Array = randomBytes): string {
  return `f_${base32Crockford(azar(8), 8)}`;
}

/** ¿Tiene la forma de un ID de documento del contrato? */
export function esIdDocumento(valor: string): boolean {
  return PATRON_DOCUMENTO.test(valor);
}

/** ¿Tiene la forma de un ID de correo del contrato? */
export function esIdCorreo(valor: string): boolean {
  return PATRON_CORREO.test(valor);
}

/** ¿Es un ID del contrato, de documento o de correo? */
export function esId(valor: string): boolean {
  return esIdDocumento(valor) || esIdCorreo(valor);
}

/**
 * ¿Tiene la forma del id de una nota (contrato §6, v0.5)? El id de una nota es **su ruta en la memoria**,
 * como `proyectos/atenea.md` o `atenea.md`: segmentos separados por `/`, sin `..` ni `.`, sin `\` ni `%` (en
 * una URL van con sus `/` tal cual, nunca con `%2f`) y con extensión en el último segmento.
 */
export function esIdDeNota(valor: string): boolean {
  if (valor.length === 0 || valor.length > 1024) return false;
  if (valor.startsWith('/') || valor.includes('\\') || valor.includes('%')) return false;
  const segmentos = valor.split('/');
  for (const segmento of segmentos) {
    if (segmento.length === 0 || segmento === '.' || segmento === '..') return false;
  }
  const ultimo = segmentos[segmentos.length - 1] as string;
  return /^[^.\/]+\.[a-z0-9]{1,8}$/i.test(ultimo);
}

/**
 * Normaliza un `Message-ID` para derivar el ID del correo: sin espacios, sin los ángulos de fuera y en
 * minúsculas, para que el mismo mensaje dé siempre el mismo ID aunque cambie de carpeta o de cabecera.
 */
export function normalizarMessageId(messageId: string): string {
  return messageId
    .trim()
    .replace(/\s+/g, '')
    .replace(/^<+/, '')
    .replace(/>+$/, '')
    .toLowerCase();
}

export type SemillaCorreo = {
  /** El `Message-ID` de la cabecera, si lo tiene. */
  messageId?: string | undefined;
  cuenta: string;
  fecha: string;
  remitente: string;
  /** Solo para pruebas: permite fijar el azar. */
  azar?: (n: number) => Uint8Array;
};

/**
 * El ID de un correo: `c_` y 12 caracteres derivados del `Message-ID` normalizado. Si el mensaje no trae
 * `Message-ID`, se deriva de cuenta + fecha + remitente, como dice el contrato.
 */
export function generarIdCorreo(semilla: SemillaCorreo): string {
  const normalizado = normalizarMessageId(semilla.messageId ?? '');
  const material =
    normalizado.length > 0
      ? `message-id:${normalizado}`
      : `sin-message-id:${semilla.cuenta.trim().toLowerCase()}|${semilla.fecha.trim()}|${semilla.remitente.trim().toLowerCase()}`;
  const digest = createHash('sha256').update(material, 'utf8').digest();
  return `c_${base32Crockford(digest, 12)}`;
}

/** La fecha del contrato: ISO 8601 con zona. */
export function fechaIso(fecha: Date | string | number = new Date()): string {
  const valor = fecha instanceof Date ? fecha : new Date(fecha);
  return valor.toISOString();
}
