import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';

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

/** Una cookie del `Cookie`, o `undefined` si no está. */
export function leerCookie(cabeceras: IncomingHttpHeaders, nombre: string): string | undefined {
  const crudo = cabecera(cabeceras, 'cookie');
  if (!crudo) return undefined;
  for (const trozo of crudo.split(';')) {
    const igual = trozo.indexOf('=');
    if (igual === -1) continue;
    if (trozo.slice(0, igual).trim() !== nombre) continue;
    return decodeURIComponent(trozo.slice(igual + 1).trim());
  }
  return undefined;
}

/** De dónde viene la petición, para los límites de intentos. */
export function origenDeLlamada(req: IncomingMessage, confiarProxy: boolean): string {
  if (confiarProxy) {
    const reenviado = cabecera(req.headers, 'x-forwarded-for');
    if (reenviado) return reenviado.split(',')[0]?.trim() ?? 'desconocido';
  }
  return req.socket.remoteAddress ?? 'desconocido';
}
