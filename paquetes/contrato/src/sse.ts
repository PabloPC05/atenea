// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/**
 * Los eventos del contrato (§8): `{ tipo, id, fecha, datos }` en Server-Sent Events, con `Last-Event-ID`.
 * Este módulo solo se ocupa del formato de la conexión; el sobre lo pone cada app.
 */

export type EventoSSE = {
  /** El `id:` del evento, para que el cliente lo mande como `Last-Event-ID` al reconectar. */
  id?: string;
  /** El `event:` del evento, si lo lleva. */
  tipo?: string;
  /** El `data:` ya desenvuelto. */
  datos: string;
};

export type EventoAEnviar = {
  id?: string;
  tipo?: string;
  datos: unknown;
};

/** Convierte un evento en un bloque SSE listo para escribir. */
export function formatearEvento(evento: EventoAEnviar): string {
  const lineas: string[] = [];
  if (evento.id !== undefined) lineas.push(`id: ${evento.id}`);
  if (evento.tipo !== undefined) lineas.push(`event: ${evento.tipo}`);
  const datos = typeof evento.datos === 'string' ? evento.datos : JSON.stringify(evento.datos);
  for (const linea of datos.split('\n')) lineas.push(`data: ${linea}`);
  return `${lineas.join('\n')}\n\n`;
}

/** Un comentario SSE, para mantener viva la conexión sin mandar un evento. */
export function formatearLatido(texto = 'latido'): string {
  return `: ${texto}\n\n`;
}

/**
 * Lee eventos SSE de un flujo de bytes o de texto y va dando cada evento completo.
 *
 * Es tolerante a que los trozos corten por donde sea y a `\r\n`, que es lo que acaban mandando casi todos.
 */
export async function* leerEventos(fuente: AsyncIterable<Uint8Array | string>): AsyncGenerator<EventoSSE> {
  const decodificador = new TextDecoder();
  let pendiente = '';
  let id: string | undefined;
  let tipo: string | undefined;
  let datos: string[] = [];

  function anotar(linea: string): void {
    if (linea.startsWith(':')) return; // comentario o latido
    const separador = linea.indexOf(':');
    const campo = separador === -1 ? linea : linea.slice(0, separador);
    let valor = separador === -1 ? '' : linea.slice(separador + 1);
    if (valor.startsWith(' ')) valor = valor.slice(1);
    if (campo === 'id' && !valor.includes('\u0000')) id = valor;
    else if (campo === 'event') tipo = valor;
    else if (campo === 'data') datos.push(valor);
  }

  function eventoCompleto(): EventoSSE | undefined {
    if (datos.length === 0) return undefined;
    const evento: EventoSSE = { datos: datos.join('\n') };
    if (id !== undefined) evento.id = id;
    if (tipo !== undefined) evento.tipo = tipo;
    return evento;
  }

  for await (const trozo of fuente) {
    pendiente += typeof trozo === 'string' ? trozo : decodificador.decode(trozo, { stream: true });
    pendiente = pendiente.replace(/\r\n/g, '\n');
    let corte = pendiente.indexOf('\n');
    while (corte !== -1) {
      const linea = pendiente.slice(0, corte).replace(/\r$/, '');
      pendiente = pendiente.slice(corte + 1);
      if (linea === '') {
        const evento = eventoCompleto();
        if (evento) yield evento;
        datos = [];
        tipo = undefined;
      } else {
        anotar(linea);
      }
      corte = pendiente.indexOf('\n');
    }
  }
}

/** Lee eventos SSE de una respuesta `fetch`, para no repetir el manejo del flujo en cada sitio. */
export async function* leerEventosDeRespuesta(respuesta: Response): AsyncGenerator<EventoSSE> {
  if (!respuesta.body) return;
  yield* leerEventos(respuesta.body as unknown as AsyncIterable<Uint8Array>);
}
