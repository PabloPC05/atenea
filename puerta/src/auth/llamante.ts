// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage } from 'node:http';

import { permisosCanonicos } from '@atenea/contrato';

import type { Config } from '../config.js';
import type { BaseDeDatos } from '../db.js';
import { autenticarClave, sujetoDe } from '../dispositivos/dispositivos.js';
import { buscarSesion } from './sesiones.js';
import { cabecera, leerCookie } from '../http/cuerpo.js';
import { ErrorHttp } from '../http/errores.js';
import { admiteClave, admiteCookie } from '../http/origen.js';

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

/** Lo que hace falta para saber quién llama: la base y la configuración (los orígenes y la cookie). */
export type FuenteLlamante = { base: BaseDeDatos; config: Config };

/**
 * Resuelve quién llama. Devuelve `undefined` si no hay nada válido o si la credencial ya no vale (una
 * clave revocada, una sesión caducada).
 *
 * Con la web y la API en orígenes distintos (v0.7), la cookie solo cuenta en el de la web y las claves solo
 * en el de la API: una cookie que llega a la API es como no traer nada (la puerta no la pone nunca ahí).
 * Una clave en el origen de la web ni llega aquí: la puerta la rechaza antes, diciendo por dónde va.
 */
export function resolverLlamante(
  fuente: FuenteLlamante,
  req: IncomingMessage,
  ahoraMs: number,
): Llamante | undefined {
  const { base, config } = fuente;
  const clave = admiteClave(config, req) ? claveDeCabecera(req) : undefined;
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

  if (coincideSesionExterna(config, req)) {
    return {
      tipo: 'sesion',
      id: 'externa',
      sujeto: 'sesion:externa',
      permisos: PERMISOS_DE_SESION,
      sesionId: 'externa',
    };
  }

  const testigo = admiteCookie(config, req) ? leerCookie(req.headers, config.cookieNombre) : undefined;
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


/**
 * ¿La petición trae la cabecera de sesión externa del proxy de confianza? Solo cuenta en el origen de la web:
 * con dos orígenes, en la API una cabecera de proxy no puede convertirse en sesión del dueño.
 */
function coincideSesionExterna(config: Config, req: IncomingMessage): boolean {
  const externa = config.sesionExterna;
  if (!externa || !admiteCookie(config, req)) return false;
  const valor = cabecera(req.headers, externa.cabecera);
  if (valor === undefined || valor.trim().length === 0) return false;
  if (externa.valor !== undefined) return valor === externa.valor;
  return true;
}

/** ¿La petición es de las que escriben? */
export function esEscritura(metodo: string): boolean {
  return !['GET', 'HEAD', 'OPTIONS'].includes(metodo.toUpperCase());
}

/**
 * Con una cookie de sesión, toda escritura tiene que venir del propio sitio (contrato §4.1): si no,
 * cualquiera podría mandar un formulario desde fuera con la cookie puesta.
 *
 * Con la web y la API separadas (v0.7) se mira además el `Origin`, si viene: tiene que ser el de la web. La
 * cookie ya solo cuenta en ese origen; esto lo dice en voz alta por si un proxy mezcla los dos.
 */
export function exigirMismoSitio(req: IncomingMessage, llamante: Llamante, config?: Config): void {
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
  const origen = cabecera(req.headers, 'origin');
  if (config?.dosOrigenes === true && origen !== undefined && !config.origenes.includes(origen)) {
    throw new ErrorHttp(
      403,
      'origen_ajeno',
      `Con la cookie de la web, las escrituras vienen de ${config.origen}; esta trae «Origin: ${origen}».`,
    );
  }
}
