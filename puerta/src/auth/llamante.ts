// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage } from 'node:http';

import { permisosCanonicos } from '@atenea/contrato';

import type { BaseDeDatos } from '../db.js';
import { autenticarClave, sujetoDe } from '../dispositivos/dispositivos.js';
import { buscarSesion, COOKIE_SESION } from './sesiones.js';
import { cabecera, leerCookie } from '../http/cuerpo.js';
import { ErrorHttp } from '../http/errores.js';

/**
 * Quién llama (contrato §4): una sesión de la web, un dispositivo o agente emparejado, o nadie.
 *
 * Las rutas públicas no pasan por aquí: van con sujeto `anonimo` y sin permisos, y la app decide.
 */

export type TipoLlamante = 'sesion' | 'dispositivo' | 'agente' | 'anonimo';

export type Llamante = {
  tipo: TipoLlamante;
  /** El ID de la sesión o del dispositivo; vacío para `anonimo`. */
  id: string;
  /** Lo que se firma en `X-Atenea-Sujeto`. */
  sujeto: string;
  /** Lo que se firma en `X-Atenea-Permisos`; vacío para `anonimo`. */
  permisos: string;
  /** La sesión de la que viene, si viene de una. */
  sesionId?: string;
};

export const ANONIMO: Llamante = { tipo: 'anonimo', id: '', sujeto: 'anonimo', permisos: '' };

/** El sujeto de una sesión del dueño: la web puede todo. */
const PERMISOS_DE_SESION = permisosCanonicos(['gestionar']);

/** Un `Bearer` de la cabecera `Authorization`, si lo hay. */
export function claveDeCabecera(req: IncomingMessage): string | undefined {
  const valor = cabecera(req.headers, 'authorization');
  if (!valor) return undefined;
  const partes = valor.split(' ');
  if (partes.length !== 2 || partes[0]?.toLowerCase() !== 'bearer') return undefined;
  const clave = partes[1]?.trim() ?? '';
  return clave.length > 0 ? clave : undefined;
}

/**
 * Resuelve quién llama. Devuelve `undefined` si no hay nada válido o si la credencial ya no vale (una
 * clave revocada, una sesión caducada).
 */
export function resolverLlamante(
  base: BaseDeDatos,
  req: IncomingMessage,
  ahoraMs: number,
): Llamante | undefined {
  const clave = claveDeCabecera(req);
  if (clave) {
    const dispositivo = autenticarClave(base, clave, ahoraMs);
    if (!dispositivo) return undefined;
    return {
      tipo: dispositivo.tipo,
      id: dispositivo.id,
      sujeto: sujetoDe(dispositivo),
      permisos: permisosCanonicos(dispositivo.permisos.split(',')),
    };
  }

  const testigo = leerCookie(req.headers, COOKIE_SESION);
  if (testigo) {
    const sesion = buscarSesion(base, testigo, ahoraMs);
    if (!sesion) return undefined;
    return {
      tipo: 'sesion',
      id: sesion.id,
      sujeto: `sesion:${sesion.id}`,
      permisos: PERMISOS_DE_SESION,
      sesionId: sesion.id,
    };
  }

  return undefined;
}

/** ¿La petición es de las que escriben? */
export function esEscritura(metodo: string): boolean {
  return !['GET', 'HEAD', 'OPTIONS'].includes(metodo.toUpperCase());
}

/**
 * Con una cookie de sesión, toda escritura tiene que venir del propio sitio (contrato §4.1): si no,
 * cualquiera podría mandar un formulario desde fuera con la cookie puesta.
 */
export function exigirMismoSitio(req: IncomingMessage, llamante: Llamante): void {
  if (llamante.tipo !== 'sesion') return;
  if (!esEscritura(req.method ?? 'GET')) return;
  const sitio = (cabecera(req.headers, 'sec-fetch-site') ?? '').toLowerCase();
  if (sitio !== 'same-origin') {
    throw new ErrorHttp(
      403,
      'sec_fetch_site',
      'Con la cookie de la web, las escrituras tienen que venir del propio sitio (Sec-Fetch-Site: same-origin).',
    );
  }
}
