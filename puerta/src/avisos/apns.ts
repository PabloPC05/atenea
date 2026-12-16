// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { connect as conectarHttp2 } from 'node:http2';

import type { ConfigAvisos } from '../config.js';
import type { Aviso, EmisorAvisos, ResultadoAviso } from './emisor.js';

/**
 * El emisor de verdad, el de APNs (contrato §8).
 *
 * La clave `.p8` de la instalación firma un JWT ES256 que se reutiliza unos 45 minutos; cada aviso es una
 * petición HTTP/2 a `/3/device/<token>`. En las pruebas no se usa: se cambia por `EmisorDeJuguete`, porque
 * aquí no se habla con Apple.
 */

const VIDA_DEL_JWT_MS = 45 * 60_000;
const PLAZO_MS = 10_000;

function base64url(datos: Buffer | string): string {
  return Buffer.from(datos).toString('base64url');
}

export type TransporteAvisos = (peticion: {
  urlBase: string;
  ruta: string;
  cabeceras: Record<string, string>;
  cuerpo: string;
}) => Promise<{ estado: number; cuerpo: string }>;

/** El transporte de verdad: HTTP/2 contra `api.push.apple.com` (o el que se le diga). */
const transporteHttp2: TransporteAvisos = (peticion) =>
  new Promise((resolver, rechazar) => {
    const cliente = conectarHttp2(peticion.urlBase);
    const temporizador = setTimeout(() => {
      cliente.destroy(new Error('APNs no contestó a tiempo'));
    }, PLAZO_MS);

    cliente.on('error', (error) => {
      clearTimeout(temporizador);
      rechazar(error);
    });

    const flujo = cliente.request({
      ':method': 'POST',
      ':path': peticion.ruta,
      ...peticion.cabeceras,
      'content-length': String(Buffer.byteLength(peticion.cuerpo)),
    });

    let estado = 0;
    let cuerpo = '';
    const trozos: Buffer[] = [];

    flujo.on('response', (cabeceras) => {
      estado = Number(cabeceras[':status'] ?? 0);
    });
    flujo.on('data', (trozo: Buffer) => trozos.push(trozo));
    flujo.on('error', (error) => {
      clearTimeout(temporizador);
      cliente.destroy();
      rechazar(error);
    });
    flujo.on('end', () => {
      clearTimeout(temporizador);
      cuerpo = Buffer.concat(trozos).toString('utf8');
      cliente.close();
      resolver({ estado, cuerpo });
    });

    flujo.end(peticion.cuerpo);
  });

export type EmisorApns = EmisorAvisos & { firmarJwt(ahoraMs?: number): string };

export function crearEmisorApns(
  config: ConfigAvisos,
  transporte: TransporteAvisos = transporteHttp2,
): EmisorApns {
  let clavePrivada: KeyObject | undefined;
  let jwt: string | undefined;
  let jwtCaduca = 0;

  function clave(): KeyObject {
    if (!clavePrivada) {
      clavePrivada = createPrivateKey({
        key: config.clave,
        format: 'pem',
      });
    }
    return clavePrivada;
  }

  function firmarJwt(ahoraMs: number = Date.now()): string {
    if (jwt && ahoraMs < jwtCaduca) return jwt;
    const cabecera = base64url(JSON.stringify({ alg: 'ES256', kid: config.keyId }));
    const cuerpo = base64url(JSON.stringify({ iss: config.equipo, iat: Math.floor(ahoraMs / 1000) }));
    const firma = sign('sha256', Buffer.from(`${cabecera}.${cuerpo}`), {
      key: clave(),
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    jwt = `${cabecera}.${cuerpo}.${firma}`;
    jwtCaduca = ahoraMs + VIDA_DEL_JWT_MS;
    return jwt;
  }

  return {
    firmarJwt,
    async enviar(aviso: Aviso): Promise<ResultadoAviso> {
      const carga: Record<string, unknown> = {
        aps: {
          alert: { title: aviso.titulo, ...(aviso.cuerpo ? { body: aviso.cuerpo } : {}) },
          sound: 'default',
        },
      };
      if (aviso.datos) carga['datos'] = aviso.datos;

      try {
        const respuesta = await transporte({
          urlBase: config.urlBase,
          ruta: `/3/device/${encodeURIComponent(aviso.token)}`,
          cabeceras: {
            authorization: `bearer ${firmarJwt()}`,
            'apns-topic': aviso.tema,
            'apns-push-type': 'alert',
            'content-type': 'application/json',
          },
          cuerpo: JSON.stringify(carga),
        });
        if (respuesta.estado === 200) return { entregado: true };
        const motivo = (() => {
          try {
            const datos = JSON.parse(respuesta.cuerpo) as { reason?: string };
            return datos.reason ?? `HTTP ${respuesta.estado}`;
          } catch {
            return `HTTP ${respuesta.estado}`;
          }
        })();
        return { entregado: false, detalle: motivo };
      } catch (error) {
        return { entregado: false, detalle: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
