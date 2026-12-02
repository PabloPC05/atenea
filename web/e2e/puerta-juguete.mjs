// Una puerta de juguete para las pruebas de punta a punta: hace lo mismo que la puerta de verdad con las peticiones
// que van a una app (quitar el prefijo, firmarlas como el §4.4 y firmar también lo público, con sujeto `anonimo` y sin
// permisos), pero en un archivo y sin passkeys: la sesión es la que diga la prueba con su cookie.
//
// La firma es la del contrato (§4.4), la misma que comprueba el servidor de Archivos:
//
//   X-Atenea-Firma = HMAC-SHA256(clave, <método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 cuerpo>)
//
// Y avisa de por dónde entró con `X-Atenea-Ruta-Original`, que es lo que usa la web de la app para saber que la
// petición es suya. Nada de esto sale de 127.0.0.1.
//
// Hay además una **memoria de juguete** en `/api/v1/memoria/usos/<id>`, que contesta que no la cita nadie: es donde la
// web pregunta los usos de un documento (contrato §6) y así se prueba con ella puesta. Con la galleta
// `atenea-pruebas-sin-memoria=1` no está, que es la otra mitad: que la web lo diga sin romperse.

import { createHash, createHmac } from 'node:crypto';
import { createServer, request } from 'node:http';

/** El nombre de la app de este repositorio. */
export const APP = 'archivos';

/** Lo más que se acepta de un cuerpo (una subida de las pruebas no llega ni de lejos). */
const MAX_CUERPO = 64 * 1024 * 1024;

/** La cadena canónica del §4.4. */
export function cadenaCanonica({ metodo, ruta, sujeto, permisos, hora, sha256Cuerpo }) {
  return [metodo.toUpperCase(), ruta, sujeto, permisos, String(hora), sha256Cuerpo].join('\n');
}

/** La firma de la puerta, en hex. */
export function firmar({ clave, metodo, ruta, sujeto, permisos, hora, cuerpo }) {
  const sha256Cuerpo = createHash('sha256').update(cuerpo ?? Buffer.alloc(0)).digest('hex');
  return createHmac('sha256', clave).update(cadenaCanonica({ metodo, ruta, sujeto, permisos, hora, sha256Cuerpo }), 'utf8').digest('hex');
}

/** El cuerpo entero de una petición (la puerta de verdad también lo junta antes de firmarlo). */
function leerCuerpo(req) {
  return new Promise((listo, mal) => {
    const trozos = [];
    let total = 0;
    req.on('data', (trozo) => {
      total += trozo.length;
      if (total > MAX_CUERPO) {
        req.destroy();
        mal(new Error('cuerpo demasiado grande'));
        return;
      }
      trozos.push(trozo);
    });
    req.on('end', () => listo(Buffer.concat(trozos, total)));
    req.on('error', mal);
  });
}

/** Las cookies de la petición, en un mapa (para que la prueba elija sus permisos). */
function galletas(req) {
  const salida = {};
  for (const trozo of String(req.headers.cookie ?? '').split(';')) {
    const corte = trozo.indexOf('=');
    if (corte > 0) salida[trozo.slice(0, corte).trim()] = decodeURIComponent(trozo.slice(corte + 1).trim());
  }
  return salida;
}

/**
 * Arranca la puerta de juguete delante de `destino` (el servidor de Archivos). Devuelve el puerto y cómo pararla.
 *
 * Las pruebas mandan lo que quieren con tres cookies: `atenea-pruebas-permisos` (por defecto, los tres),
 * `atenea-pruebas-sin-firma=1` (nada va firmado: se ve qué hace la web cuando la sesión ya no vale) o
 * `atenea-pruebas-sin-firma=api` (solo la API va sin firma, para ver a la web llevarse a la puerta) y
 * `atenea-pruebas-sin-memoria=1` (la memoria de juguete no está).
 */
export async function crearPuertaJuguete({ host = '127.0.0.1', puertoDestino, clave, puerto = 0 }) {
  const prefijoApi = `/api/v1/${APP}`;
  const prefijoWeb = `/${APP}`;
  const memoria = '/api/v1/memoria';

  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const metodo = (req.method ?? 'GET').toUpperCase();

    if (url.pathname === '/salud-juguete') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ estado: 'bien', puerta: 'de juguete' }));
      return;
    }

    // La memoria de juguete (§6): no hay notas que citen nada, así que contesta con la lista vacía. Se prueba con y sin
    // ella, que la web tiene que decir lo uno y lo otro.
    if (url.pathname === `${memoria}/usos` || url.pathname.startsWith(`${memoria}/usos/`)) {
      if (galletas(req)['atenea-pruebas-sin-memoria'] === '1') {
        res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { codigo: 'no_encontrado', mensaje: `No hay nada en ${url.pathname}.` } }));
        return;
      }
      const id = decodeURIComponent(url.pathname.slice(`${memoria}/usos/`.length));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ id, total: 0, usos: [] }));
      return;
    }

    // Lo que la puerta da por público (su ejemplo declara `/archivos/compartido/*`): el token es la credencial, y sus
    // peticiones las firma con sujeto `anonimo` y sin permisos, como la de verdad. Lo público no es una excepción a la
    // firma: es la firma de un sujeto anónimo (§3).
    const esPublica = (rutaApp) => rutaApp.startsWith('/compartido/') || rutaApp.startsWith('/publico/');

    let rutaApp = null;
    let porLaApi = false;
    let publica = false;
    if (url.pathname === prefijoApi || url.pathname.startsWith(`${prefijoApi}/`)) {
      rutaApp = url.pathname.slice(prefijoApi.length) || '/';
      porLaApi = true;
      publica = esPublica(rutaApp);
    } else if (url.pathname === prefijoWeb || url.pathname.startsWith(`${prefijoWeb}/`)) {
      rutaApp = url.pathname.slice(prefijoWeb.length) || '/';
      publica = esPublica(rutaApp);
    }

    if (rutaApp === null) {
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Atenea</title></head><body><h1>Atenea</h1><p>Esta es la puerta de juguete de las pruebas. La web está en /archivos/.</p></body></html>');
      return;
    }

    let cuerpo;
    try {
      cuerpo = await leerCuerpo(req);
    } catch {
      res.writeHead(413).end();
      return;
    }

    const conConsulta = `${rutaApp}${url.search}`;
    const cabeceras = {
      accept: String(req.headers.accept ?? '*/*'),
      'user-agent': String(req.headers['user-agent'] ?? 'pruebas'),
      'content-length': String(cuerpo.length),
      'x-atenea-ruta-original': `${url.pathname}${url.search}`,
    };
    if (req.headers['content-type']) cabeceras['content-type'] = String(req.headers['content-type']);
    if (req.headers['idempotency-key']) cabeceras['idempotency-key'] = String(req.headers['idempotency-key']);

    const galletasDeLaPrueba = galletas(req);
    const sinFirma = galletasDeLaPrueba['atenea-pruebas-sin-firma'] ?? '';
    const seQuedaSinFirma = sinFirma === '1' || (sinFirma === 'api' && porLaApi);
    if (rutaApp !== '/salud' && !seQuedaSinFirma) {
      const hora = Date.now();
      // Lo público va con el sujeto anónimo y sin permisos, que es lo que manda la puerta de verdad (§3).
      const sujeto = publica ? 'anonimo' : galletasDeLaPrueba['atenea-pruebas-sujeto'] ?? 'sesion:pruebas';
      const permisos = publica ? '' : galletasDeLaPrueba['atenea-pruebas-permisos'] ?? 'leer,enviar,gestionar';
      cabeceras['x-atenea-sujeto'] = sujeto;
      cabeceras['x-atenea-permisos'] = permisos;
      cabeceras['x-atenea-hora'] = String(hora);
      // Lo que se firma es la ruta que ve la app, con su consulta (el §4.4 y docs/API.md §3).
      cabeceras['x-atenea-firma'] = firmar({ clave, metodo, ruta: conConsulta, sujeto, permisos, hora, cuerpo });
    }

    const peticion = request({ host, port: puertoDestino, method: metodo, path: conConsulta, headers: cabeceras }, (respuesta) => {
      // La respuesta se reenvía tal cual, sin esperarla entera: los eventos (SSE) no acabarían nunca.
      const vueltas = {};
      for (const [nombre, valor] of Object.entries(respuesta.headers)) {
        if (valor !== undefined && nombre !== 'connection' && nombre !== 'transfer-encoding' && nombre !== 'keep-alive') vueltas[nombre] = valor;
      }
      res.writeHead(respuesta.statusCode ?? 502, vueltas);
      respuesta.pipe(res);
    });

    peticion.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { codigo: 'app_no_disponible', mensaje: 'La app no está escuchando.' } }));
    });

    if (cuerpo.length > 0) peticion.write(cuerpo);
    peticion.end();

    res.on('close', () => {
      if (!res.writableEnded) peticion.destroy();
    });
  });

  await new Promise((listo, mal) => {
    servidor.once('error', mal);
    servidor.listen(puerto, host, listo);
  });

  const direccion = servidor.address();
  return {
    puerto: direccion.port,
    base: `http://${host}:${direccion.port}`,
    cerrar: () =>
      new Promise((listo) => {
        servidor.close(() => listo());
        servidor.closeAllConnections?.();
      }),
  };
}
