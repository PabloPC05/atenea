// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';

import { cabecerasFirmadas } from '@atenea/contrato';

import type { AppConfig } from './config.js';
import { responderErrorCrudo } from './http/respuesta.js';
import { frasePropia } from './web/errores.js';
import { horaDeFirma } from './util/tiempo.js';

/**
 * El reparto por prefijo (contrato §3): la puerta quita el prefijo, firma la petición (§4.4) y la reenvía al
 * servidor de la app, que solo escucha en 127.0.0.1.
 *
 * La firma cubre la ruta tal y como la recibe la app, para que la app pueda comprobarla con lo que tiene
 * delante. Se manda además `X-Atenea-Ruta-Original` con la ruta pública por la que se entró, que es lo que la
 * app usa para armar enlaces compartidos; no forma parte de la firma y no sirve para autorizar nada.
 *
 * Ninguna cabecera `X-Atenea-*` que mande el cliente llega a la app (contrato §3, v0.2): la lista blanca de
 * abajo no las incluye y la puerta pone las suyas.
 */

export type DestinoProxy = {
  app: AppConfig;
  /** La ruta que ve la app, con su consulta. Empieza por `/`. */
  rutaApp: string;
  /** La ruta pública original, para `X-Atenea-Ruta-Original`. */
  rutaPublica: string;
  /**
   * La ruta de la página de la puerta, para `X-Atenea-Portada`, si no es `/` (v0.7): a dónde manda la web de
   * una app a quien no tiene sesión. Como la ruta original, es informativa y no va firmada.
   */
  portada?: string;
  metodo: string;
  cuerpo: Buffer;
  sujeto: string;
  permisos: string;
  cabecerasOriginales: IncomingHttpHeaders;
  /**
   * Si quien pide es un navegador que abre una página: cómo se contesta un fallo (de la puerta al hablar con la
   * app, o de la propia app con su JSON de error) con una página en vez de con JSON. Sin esto, JSON como siempre.
   */
  paginaDeError?: (res: ServerResponse, estado: number, detalleDeLaApp?: string) => void;
};

/** Lo máximo que se lee de un error de la app para sacarle la frase: son unas líneas de JSON. */
const LIMITE_DE_ERROR_DE_APP = 16 * 1024;

/** Cabeceras de la petición que se le pasan a la app tal cual (nada de cookies ni de autorización). */
const CABECERAS_QUE_PASAN = new Set([
  'accept',
  'accept-language',
  'accept-encoding',
  'content-type',
  'user-agent',
  'idempotency-key',
  'if-none-match',
  'if-modified-since',
  'range',
  'if-range',
]);

/** Cabeceras de la respuesta que no se devuelven tal cual. */
const CABECERAS_QUE_NO_VUELVEN = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'set-cookie',
]);

function cabecerasParaLaApp(destino: DestinoProxy): Record<string, string> {
  const salida: Record<string, string> = {
    ...cabecerasFirmadas(
      {
        metodo: destino.metodo,
        ruta: destino.rutaApp,
        sujeto: destino.sujeto,
        permisos: destino.permisos,
        hora: horaDeFirma(),
        cuerpo: destino.cuerpo,
      },
      destino.app.clave,
    ),
    'x-atenea-ruta-original': destino.rutaPublica,
    ...(destino.portada !== undefined && destino.portada !== '/' ? { 'x-atenea-portada': destino.portada } : {}),
    'content-length': String(destino.cuerpo.length),
  };

  for (const [nombre, valor] of Object.entries(destino.cabecerasOriginales)) {
    if (!CABECERAS_QUE_PASAN.has(nombre)) continue;
    if (valor === undefined) continue;
    salida[nombre] = Array.isArray(valor) ? valor.join(', ') : valor;
  }
  return salida;
}

/**
 * Reenvía la petición a la app y devuelve su respuesta tal cual. Si la app no está, contesta 502 con el
 * error del contrato.
 *
 * La promesa se cumple en cuanto la app contesta, no cuando termina su cuerpo: el cuerpo se va copiando a
 * quien llamó y una respuesta que no termina (los flujos de eventos de una app) es la app la que la sostiene,
 * no la puerta. Así el aforo cuenta las peticiones en vuelo y no las respuestas largas.
 */
export function reenviarConFirma(res: ServerResponse, destino: DestinoProxy): Promise<void> {
  return new Promise((resolver) => {
    const url = new URL(destino.app.url);
    const esHttps = url.protocol === 'https:';
    const hacerPeticion = esHttps ? httpsRequest : httpRequest;

    const peticion = hacerPeticion({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port.length > 0 ? Number(url.port) : esHttps ? 443 : 80,
      method: destino.metodo,
      path: destino.rutaApp,
      headers: cabecerasParaLaApp(destino),
      timeout: 60_000,
    });

    let terminado = false;
    const acabar = (): void => {
      if (terminado) return;
      terminado = true;
      resolver();
    };

    peticion.on('timeout', () => {
      peticion.destroy();
      if (!res.headersSent) {
        if (destino.paginaDeError) destino.paginaDeError(res, 504);
        else {
          responderErrorCrudo(
            res,
            504,
            'app_lenta',
            `La app «${destino.app.nombre}» ha tardado demasiado en contestar.`,
          );
        }
      } else {
        res.end();
      }
      acabar();
    });

    peticion.on('error', (error: NodeJS.ErrnoException) => {
      if (res.headersSent) {
        res.end();
        acabar();
        return;
      }
      const codigo = error.code ?? '';
      if (destino.paginaDeError) {
        destino.paginaDeError(res, 502);
      } else if (['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'EAI_AGAIN'].includes(codigo)) {
        responderErrorCrudo(
          res,
          502,
          'app_no_disponible',
          `La app «${destino.app.nombre}» no está escuchando: revisa que su servidor esté levantado.`,
        );
      } else {
        responderErrorCrudo(
          res,
          502,
          'app_no_disponible',
          `No se ha podido hablar con la app «${destino.app.nombre}»: ${error.message}`,
        );
      }
      acabar();
    });

    peticion.on('response', (respuestaApp) => {
      // Un error de la app con su JSON, a quien abre una página: se cambia por una página con la misma frase.
      const estadoApp = respuestaApp.statusCode ?? 502;
      const tipoApp = String(respuestaApp.headers['content-type'] ?? '').toLowerCase();
      if (destino.paginaDeError && estadoApp >= 400 && tipoApp.includes('json')) {
        leerErrorDeLaApp(respuestaApp, (detalle) => {
          if (!res.headersSent) destino.paginaDeError?.(res, estadoApp, detalle);
          else if (!res.writableEnded) res.end();
          acabar();
        });
        return;
      }

      const cabeceras: Record<string, string | string[]> = {};
      for (const [nombre, valor] of Object.entries(respuestaApp.headers)) {
        if (valor === undefined) continue;
        if (CABECERAS_QUE_NO_VUELVEN.has(nombre)) continue;
        cabeceras[nombre] = valor;
      }

      res.writeHead(respuestaApp.statusCode ?? 502, cabeceras);
      respuestaApp.pipe(res);
      // La app ya ha contestado: la petición deja de estar en vuelo y el sitio del aforo se suelta aquí.
      acabar();
      respuestaApp.on('end', () => acabar());
      respuestaApp.on('error', () => {
        res.end();
        acabar();
      });
      res.on('close', () => {
        if (!respuestaApp.complete) respuestaApp.destroy();
        acabar();
      });
    });

    // El cliente se fue mientras se reenviaba: no se sigue hablando con la app.
    res.on('close', () => {
      if (!res.writableEnded) peticion.destroy();
    });

    if (destino.cuerpo.length > 0) peticion.write(destino.cuerpo);
    peticion.end();
  });
}

/** Lee el JSON de error de una app (`{ error: { mensaje } }`) y entrega su frase, o nada si no se entiende. */
function leerErrorDeLaApp(respuesta: IncomingMessage, entregar: (detalle: string | undefined) => void): void {
  const trozos: Buffer[] = [];
  let tamano = 0;
  let entregado = false;
  const acabar = (): void => {
    if (entregado) return;
    entregado = true;
    let detalle: string | undefined;
    try {
      const datos = JSON.parse(Buffer.concat(trozos).toString('utf8')) as { error?: { mensaje?: unknown } };
      detalle = frasePropia(datos?.error?.mensaje);
    } catch {
      detalle = undefined;
    }
    entregar(detalle);
  };
  respuesta.on('data', (trozo: Buffer) => {
    tamano += trozo.length;
    if (tamano > LIMITE_DE_ERROR_DE_APP) {
      respuesta.destroy();
      trozos.length = 0;
      acabar();
      return;
    }
    trozos.push(trozo);
  });
  respuesta.on('end', acabar);
  respuesta.on('error', acabar);
  respuesta.on('close', acabar);
}
