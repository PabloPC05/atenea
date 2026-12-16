// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

import { ErrorHttp, demasiadoGrande, peticionInvalida } from './errores.js';

/** Lee el cuerpo de una petición, con un límite que no se puede pasar (413 si se pasa). */
export function leerCuerpo(req: IncomingMessage, limite: number): Promise<Buffer> {
  return new Promise((resolver, rechazar) => {
    const trozos: Buffer[] = [];
    let tamano = 0;
    let terminado = false;
    const acabar = (error?: ErrorHttp): void => {
      if (terminado) return;
      terminado = true;
      if (error) rechazar(error);
      else resolver(Buffer.concat(trozos));
    };

    req.on('data', (trozo: Buffer) => {
      if (terminado) return;
      tamano += trozo.length;
      if (tamano > limite) {
        // No se acumula más: se contesta 413 y el servidor cierra la petición cuando acabe la respuesta.
        req.pause();
        acabar(demasiadoGrande(limite));
        return;
      }
      trozos.push(trozo);
    });
    req.on('end', () => acabar());
    req.on('error', (error) => acabar(peticionInvalida(`No se pudo leer el cuerpo: ${error.message}`)));
  });
}

/** Lee el cuerpo y lo interpreta como JSON. Un cuerpo vacío es un objeto vacío. */
export async function leerJson(req: IncomingMessage, limite: number): Promise<Record<string, unknown>> {
  const cuerpo = await leerCuerpo(req, limite);
  if (cuerpo.length === 0) return {};
  const tipo = String(req.headers['content-type'] ?? '');
  if (tipo.length > 0 && !tipo.toLowerCase().includes('json')) {
    throw peticionInvalida('Esta ruta espera JSON.', 'tipo_no_soportado');
  }
  try {
    const datos = JSON.parse(cuerpo.toString('utf8')) as unknown;
    if (typeof datos !== 'object' || datos === null || Array.isArray(datos)) {
      throw new Error('el JSON tiene que ser un objeto');
    }
    return datos as Record<string, unknown>;
  } catch (error) {
    throw peticionInvalida(
      `El cuerpo no es JSON válido: ${error instanceof Error ? error.message : String(error)}`,
      'json_invalido',
    );
  }
}

/** Una cabecera, como texto y en minúsculas. Si viene repetida, la primera. */
export function cabecera(cabeceras: IncomingHttpHeaders, nombre: string): string | undefined {
  const valor = cabeceras[nombre.toLowerCase()];
  if (Array.isArray(valor)) return valor[0];
  return valor;
}

/** Una cookie del `Cookie`, o `undefined` si no está. Una cookie que no se puede decodificar no vale. */
export function leerCookie(cabeceras: IncomingHttpHeaders, nombre: string): string | undefined {
  const crudo = cabecera(cabeceras, 'cookie');
  if (!crudo) return undefined;
  for (const trozo of crudo.split(';')) {
    const igual = trozo.indexOf('=');
    if (igual === -1) continue;
    if (trozo.slice(0, igual).trim() !== nombre) continue;
    const valor = trozo.slice(igual + 1).trim();
    try {
      return decodeURIComponent(valor);
    } catch {
      // `%`, `%zz` o una secuencia truncada: es una cookie inventada, no un fallo de la puerta.
      return undefined;
    }
  }
  return undefined;
}

/**
 * Deja una dirección como se compara: sin corchetes, sin puerto y sin zona.
 *
 * `[2001:db8::1]:443` → `2001:db8::1`; `1.2.3.4:5678` → `1.2.3.4`; `fe80::1%eth0` → `fe80::1`.
 */
function normalizarDireccion(valor: string): string {
  let limpio = valor.trim();
  if (limpio.startsWith('[')) {
    const cierre = limpio.indexOf(']');
    if (cierre !== -1) limpio = limpio.slice(1, cierre);
  } else {
    const zona = limpio.indexOf('%');
    if (zona !== -1) limpio = limpio.slice(0, zona);
    // Un puerto solo puede ir detrás de una IPv4; las IPv6 sin corchetes no llevan puerto aquí.
    const dosPuntos = limpio.split(':').length - 1;
    if (dosPuntos === 1) {
      const corte = limpio.indexOf(':');
      if (/^\d+$/.test(limpio.slice(corte + 1))) limpio = limpio.slice(0, corte);
    }
  }
  const zona = limpio.indexOf('%');
  if (zona !== -1) limpio = limpio.slice(0, zona);
  return limpio.toLowerCase();
}

/** ¿La dirección es de casa? Loopback o red privada: ahí vive el proxy de la instalación. */
export function esDireccionDeCasa(direccion: string): boolean {
  const familia = isIP(direccion);
  if (familia === 6) {
    return (
      direccion === '::1' ||
      direccion.startsWith('fc') ||
      direccion.startsWith('fd') ||
      direccion.startsWith('fe80')
    );
  }
  if (familia !== 4) return false;
  const [a, b] = direccion.split('.').map((parte) => Number.parseInt(parte, 10));
  if (a === 127 || a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/**
 * De dónde viene la petición, para los límites de intentos.
 *
 * `X-Forwarded-For` es una lista a la que cada proxy añade a la derecha, así que el salto bueno es el
 * **último**: el que añadió el proxy de casa. Los de la izquierda los pone el cliente y no valen para nada.
 * Además solo se cree la cabecera si quien llama es de casa (loopback o red privada): si la puerta está
 * expuesta directamente, la IP es la de la conexión.
 */
export function origenDeLlamada(req: IncomingMessage, confiarProxy: boolean): string {
  const directa = normalizarDireccion(req.socket.remoteAddress ?? '');
  if (!confiarProxy || !esDireccionDeCasa(directa)) return directa.length > 0 ? directa : 'desconocido';
  const reenviada = cabecera(req.headers, 'x-forwarded-for');
  if (!reenviada) return directa;
  const saltos = reenviada
    .split(',')
    .map((salto) => normalizarDireccion(salto))
    .filter((salto) => salto.length > 0);
  const ultimo = saltos[saltos.length - 1];
  if (!ultimo || isIP(ultimo) === 0) return directa.length > 0 ? directa : 'desconocido';
  return ultimo;
}
