// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// Lo que se imita de fuera para la prueba de integración: el APNs de Apple, el proxy con HTTPS de delante
// y los proveedores de correo (que se toman del propio repo de Correo, los de sus pruebas).
//
// Nada de aquí sale de `127.0.0.1` (contrato §11: ni Apple, ni Gmail, ni nada de verdad).

import { createServer as crearServidorHttp, request as peticionHttp } from 'node:http';
import { createServer as crearServidorHttps, request as peticionHttps } from 'node:https';
import { createServer as crearServidorH2 } from 'node:http2';
import { connect as conectarTcp, createServer as crearServidorTcp } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/* ---------------------------------------------------------------------------------------------------------- */
/* Peticiones                                                                                                  */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * Una petición HTTP sencilla, con el cuerpo tal cual (texto, Buffer o nada) y sin seguir redirecciones.
 * Devuelve el estado, las cabeceras, el texto y, si es JSON, el objeto.
 */
export async function pedir(url, { metodo = 'GET', cuerpo = null, cabeceras = {}, plazoMs = 30_000 } = {}) {
  const senal = AbortSignal.timeout(plazoMs);
  const opciones = { method: metodo, headers: { ...cabeceras }, signal: senal, redirect: 'manual' };
  if (cuerpo !== null) {
    opciones.body = cuerpo;
    if (!Object.keys(cabeceras).some((c) => c.toLowerCase() === 'content-type') && typeof cuerpo === 'string') {
      opciones.headers['content-type'] = 'application/json';
    }
  }
  const respuesta = await fetch(url, opciones);
  const texto = await respuesta.text();
  let json = null;
  try {
    json = texto.length > 0 ? JSON.parse(texto) : null;
  } catch {
    json = null;
  }
  return { estado: respuesta.status, cabeceras: respuesta.headers, texto, json };
}

/** Espera a que una función devuelva algo que valga, o se rinde. */
export async function esperarA(fn, { plazoMs = 15_000, cadaMs = 250, que = 'la condición' } = {}) {
  const fin = Date.now() + plazoMs;
  let ultimo = null;
  while (Date.now() < fin) {
    ultimo = await fn();
    if (ultimo) return ultimo;
    await esperar(cadaMs);
  }
  throw new Error(`Se agotó el plazo esperando ${que}.`);
}

export const esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

/**
 * Una petición con la **ruta tal cual** en la línea de petición: `fetch` y `http.request` normalizan el camino
 * (`/a/../b` sale como `/b`), así que para probar que la puerta corta un `..` hay que escribirlo a mano.
 */
export function pedirCrudo(ruta, { puerto, host = '127.0.0.1', metodo = 'GET', cabeceras = {}, plazoMs = 5000 } = {}) {
  return new Promise((resolver, rechazar) => {
    const socket = conectarTcp(puerto, host);
    const lineas = [`${metodo} ${ruta} HTTP/1.1`, 'Host: atenea.ejemplo.com', 'Connection: close'];
    for (const [nombre, valor] of Object.entries(cabeceras)) lineas.push(`${nombre}: ${valor}`);
    let datos = '';
    socket.setTimeout(plazoMs, () => socket.destroy());
    socket.on('connect', () => socket.write(`${lineas.join('\r\n')}\r\n\r\n`));
    socket.on('data', (trozo) => (datos += trozo));
    socket.on('error', rechazar);
    socket.on('close', () => {
      const estado = Number(/^HTTP\/1\.[01] (\d{3})/.exec(datos)?.[1] ?? 0);
      resolver({ estado, texto: datos.slice(0, 600) });
    });
  });
}

/**
 * `cuantos` puertos libres de verdad, preguntándole al sistema. Se piden todos a la vez y se sueltan juntos, para no
 * recibir el mismo dos veces.
 */
export async function puertosLibres(cuantos = 1) {
  const servidores = [];
  try {
    for (let i = 0; i < cuantos; i += 1) {
      const servidor = crearServidorTcp();
      await new Promise((resolver, rechazar) => {
        servidor.once('error', rechazar);
        servidor.listen(0, '127.0.0.1', resolver);
      });
      servidores.push(servidor);
    }
    return servidores.map((servidor) => servidor.address().port);
  } finally {
    await Promise.all(servidores.map((servidor) => new Promise((resolver) => servidor.close(resolver))));
  }
}

/** Una petición HTTP con los bytes tal cual en la respuesta (para comparar un sha256 o ver una página). */
export async function pedirBytes(url, { metodo = 'GET', cuerpo = null, cabeceras = {}, plazoMs = 30_000 } = {}) {
  const opciones = { method: metodo, headers: { ...cabeceras }, signal: AbortSignal.timeout(plazoMs), redirect: 'manual' };
  if (cuerpo !== null) opciones.body = cuerpo;
  const respuesta = await fetch(url, opciones);
  const bytes = Buffer.from(await respuesta.arrayBuffer());
  const texto = bytes.length < 2_000_000 ? bytes.toString('utf8') : '';
  let json = null;
  try {
    json = texto.length > 0 ? JSON.parse(texto) : null;
  } catch {
    json = null;
  }
  return { estado: respuesta.status, cabeceras: respuesta.headers, bytes, texto, json };
}

/**
 * Una petición **por el proxy con HTTPS** (el certificado es de juguete, así que no se comprueba), con el nombre de la
 * instalación en `Host` y en el SNI: lo que hace un navegador cuando abre un enlace compartido.
 */
export function pedirPorElProxy(ruta, { puerto, metodo = 'GET', cabeceras = {}, cuerpo = null, plazoMs = 15_000 } = {}) {
  return new Promise((resolver, rechazar) => {
    const peticion = peticionHttps(
      {
        host: '127.0.0.1',
        port: puerto,
        servername: 'atenea.ejemplo.com',
        rejectUnauthorized: false,
        method: metodo,
        path: ruta,
        headers: { host: `atenea.ejemplo.com:${puerto}`, ...cabeceras },
        timeout: plazoMs,
      },
      (respuesta) => {
        const trozos = [];
        respuesta.on('data', (trozo) => trozos.push(trozo));
        respuesta.on('end', () => {
          const bytes = Buffer.concat(trozos);
          resolver({ estado: respuesta.statusCode ?? 0, cabeceras: respuesta.headers, bytes, texto: bytes.toString('utf8') });
        });
      },
    );
    peticion.on('timeout', () => peticion.destroy(new Error('plazo agotado')));
    peticion.on('error', rechazar);
    peticion.end(cuerpo);
  });
}

/* ---------------------------------------------------------------------------------------------------------- */
/* El APNs de juguete                                                                                          */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * Un APNs de juguete: HTTP/2 sin TLS en `127.0.0.1`, que apunta cada `POST /3/device/<token>` y contesta 200.
 * La puerta habla HTTP/2 de verdad (`node:http2`), así que lo que se prueba es su transporte, no una imitación.
 */
export async function levantarApnsJuguete() {
  const recibidos = [];
  const servidor = crearServidorH2();
  servidor.on('stream', (flujo, cabeceras) => {
    const trozos = [];
    flujo.on('data', (trozo) => trozos.push(trozo));
    flujo.on('error', () => {});
    flujo.on('end', () => {
      const cuerpo = Buffer.concat(trozos).toString('utf8');
      let json = null;
      try {
        json = JSON.parse(cuerpo);
      } catch {
        json = null;
      }
      recibidos.push({
        ruta: String(cabeceras[':path'] ?? ''),
        token: String(cabeceras[':path'] ?? '').replace('/3/device/', ''),
        tema: cabeceras['apns-topic'],
        tipo: cabeceras['apns-push-type'],
        autorizacion: cabeceras['authorization'],
        cuerpo,
        json,
        hora: new Date().toISOString(),
      });
      flujo.respond({ ':status': 200, 'content-type': 'application/json' });
      flujo.end('{}');
    });
  });
  await new Promise((resolver, rechazar) => {
    servidor.once('error', rechazar);
    servidor.listen(0, '127.0.0.1', resolver);
  });
  const { port } = servidor.address();
  return {
    urlBase: `http://127.0.0.1:${port}`,
    puerto: port,
    recibidos,
    /** El siguiente aviso que llegue a ese token, o `null` si no llega a tiempo. */
    esperarAviso: (token, plazoMs = 20_000) =>
      esperarA(() => recibidos.findLast((r) => r.token === token) ?? null, { plazoMs, que: `el aviso de ${token}` }).catch(() => null),
    cerrar: () => new Promise((resolver) => servidor.close(resolver)),
  };
}

/* ---------------------------------------------------------------------------------------------------------- */
/* El proxy con HTTPS                                                                                          */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * El proxy de delante (§3): termina TLS y pasa a la puerta en HTTP plano por `127.0.0.1`, con `X-Forwarded-For`
 * y `X-Forwarded-Proto: https`. Se conserva el flujo (los eventos SSE y las subidas grandes lo necesitan).
 */
export async function levantarProxyHttps({ puerto, destino, certificado, clave, ipCliente = '203.0.113.10' }) {
  const servidor = crearServidorHttps({ key: clave, cert: certificado }, (req, res) => {
    const cabeceras = { ...req.headers };
    if (!cabeceras.host) cabeceras.host = req.headers[':authority'] ?? 'atenea.ejemplo.com';
    // El proxy de casa añade su salto al final: lo de la izquierda lo pone quien llama.
    const previas = String(req.headers['x-forwarded-for'] ?? '').trim();
    cabeceras['x-forwarded-for'] = previas.length > 0 ? `${previas}, ${ipCliente}` : ipCliente;
    cabeceras['x-forwarded-proto'] = 'https';
    delete cabeceras.connection;

    const peticion = peticionHttp(
      { host: '127.0.0.1', port: destino, method: req.method, path: req.url, headers: cabeceras },
      (respuesta) => {
        const devueltas = { ...respuesta.headers };
        delete devueltas.connection;
        delete devueltas['transfer-encoding'];
        res.writeHead(respuesta.statusCode ?? 502, devueltas);
        respuesta.pipe(res);
      },
    );
    peticion.on('error', (error) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { codigo: 'proxy', mensaje: `El proxy no pudo: ${error.message}` } }));
    });
    req.pipe(peticion);
  });
  // Los eventos en vivo (SSE) no se cortan por el plazo por defecto de Node.
  servidor.requestTimeout = 0;
  servidor.headersTimeout = 0;
  await new Promise((resolver, rechazar) => {
    servidor.once('error', rechazar);
    servidor.listen(puerto, '127.0.0.1', resolver);
  });
  return {
    url: `https://atenea.ejemplo.com:${puerto}`,
    puerto,
    cerrar: () =>
      new Promise((resolver) => {
        servidor.close(resolver);
        servidor.closeAllConnections?.();
      }),
  };
}

/** Un servidor HTTP de juguete que solo dice si está vivo (para comprobar que el proxy no es él quien contesta). */
export async function levantarSenoDeVida() {
  const servidor = crearServidorHttp((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('vivo');
  });
  await new Promise((resolver) => servidor.listen(0, '127.0.0.1', resolver));
  return { puerto: servidor.address().port, cerrar: () => new Promise((r) => servidor.close(r)) };
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Los proveedores de correo                                                                                   */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * Los juguetes de IMAP y SMTP **del repo de Correo**, los mismos de sus pruebas: lo de fuera es el proveedor, y
 * aquí se imita con lo que ya existe en vez de con una copia.
 */
export async function cargarJuguetesDeCorreo(dirCorreo) {
  const imap = await import(pathToFileURL(join(dirCorreo, 'servidor', 'prueba', 'imap-juguete.mjs')).href);
  const smtp = await import(pathToFileURL(join(dirCorreo, 'servidor', 'prueba', 'smtp-juguete.mjs')).href);
  return {
    levantarImap: imap.levantarImapJuguete ?? imap.default,
    levantarSmtp: smtp.levantarSmtpJuguete ?? smtp.default,
  };
}

/** Un mensaje de correo de juguete, con lo que hace falta para que se pueda leer y buscar dentro. */
export function mensajeDeJuguete({ de = 'Ana <ana@ejemplo.com>', para = 'yo@ejemplo.com', asunto, cuerpo, id, fecha, html = false }) {
  const cabeceras = [
    'MIME-Version: 1.0',
    `Content-Type: ${html ? 'text/html' : 'text/plain'}; charset="utf-8"`,
    `From: ${de}`,
    `To: ${para}`,
    `Subject: ${asunto}`,
    `Date: ${fecha ?? new Date().toUTCString()}`,
    `Message-ID: <${id ?? `${Date.now()}-${Math.random().toString(16).slice(2)}@ejemplo.com`}>`,
  ];
  return `${cabeceras.join('\r\n')}\r\n\r\n${cuerpo}\r\n`;
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Los eventos (SSE)                                                                                           */
/* ---------------------------------------------------------------------------------------------------------- */

/**
 * Escucha un flujo de eventos y va apuntando lo que llega, con la cabecera `Last-Event-ID` si se le dice.
 * Devuelve `{ eventos, cerrar, esperar }`.
 */
export async function escucharEventos(url, { cabeceras = {}, lastEventId = null, plazoMs = 30_000 } = {}) {
  const enviadas = { ...cabeceras };
  if (lastEventId !== null) enviadas['last-event-id'] = lastEventId;
  const control = new AbortController();
  const temporizador = setTimeout(() => control.abort(), plazoMs);
  temporizador.unref?.();

  const respuesta = await fetch(url, { headers: enviadas, signal: control.signal });
  const eventos = [];
  const oyentes = [];

  const leer = (async () => {
    const lector = respuesta.body.getReader();
    const decodificador = new TextDecoder();
    let pendiente = '';
    try {
      for (;;) {
        const { value, done } = await lector.read();
        if (done) break;
        pendiente += decodificador.decode(value, { stream: true });
        let corte = pendiente.indexOf('\n\n');
        while (corte !== -1) {
          const bloque = pendiente.slice(0, corte);
          pendiente = pendiente.slice(corte + 2);
          const evento = interpretarBloque(bloque);
          if (evento) {
            eventos.push(evento);
            for (const oyente of oyentes) oyente(evento);
          }
          corte = pendiente.indexOf('\n\n');
        }
      }
    } catch {
      // cerrado a mano o plazo agotado: lo que llegó, llegó
    }
  })();

  return {
    estado: respuesta.status,
    cabecerasDeRespuesta: respuesta.headers,
    eventos,
    /** Espera a que llegue un evento que cumpla la condición (o se rinde). */
    esperar: (condicion, plazo = 25_000) =>
      esperarA(() => eventos.find(condicion) ?? null, { plazoMs: plazo, que: 'un evento que cumpla la condición' }),
    cerrar: async () => {
      clearTimeout(temporizador);
      control.abort();
      await leer.catch(() => {});
    },
  };
}

function interpretarBloque(bloque) {
  const lineas = bloque.split('\n');
  let id = null;
  let tipoEvento = null;
  const datos = [];
  let comentario = false;
  for (const linea of lineas) {
    if (linea.startsWith(':')) {
      comentario = true;
      continue;
    }
    const dosPuntos = linea.indexOf(':');
    if (dosPuntos === -1) continue;
    const campo = linea.slice(0, dosPuntos);
    const valor = linea.slice(dosPuntos + 1).replace(/^ /, '');
    if (campo === 'id') id = valor;
    else if (campo === 'event') tipoEvento = valor;
    else if (campo === 'data') datos.push(valor);
  }
  if (datos.length === 0) return comentario ? { latido: true, id } : null;
  const crudo = datos.join('\n');
  let json = null;
  try {
    json = JSON.parse(crudo);
  } catch {
    json = null;
  }
  return { id, tipoEvento, crudo, json, latido: false };
}
