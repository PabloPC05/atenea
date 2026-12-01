// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { formatearEvento, formatearLatido } from './sse.js';
import {
  FirmasVistas,
  peticionDesdeCabeceras,
  tienePermiso,
  verificarFirma,
  type ClaveFirma,
  type Permiso,
} from './firma.js';

/**
 * Una app de juguete que cumple el contrato.
 *
 * Sirve para tres cosas: que la puerta tenga contra qué probarse, que la batería de conformidad tenga una
 * app que la pasa, y que las apps de verdad (y las de Apple) tengan un servidor de juguete al que pedir.
 * Todo en `127.0.0.1`, nada contra servicios reales.
 *
 * Las rutas son las de la app, sin el prefijo `/api/v1/<app>`: la puerta lo quita antes de reenviar.
 */

export type DocumentoJuguete = {
  id: string;
  tipo: string;
  titulo: string;
  resumen: string;
  fecha: string;
  /** La ruta en la web de la app, o `null` si no tiene web, como la memoria (contrato §7, v0.5). */
  ruta_web: string | null;
};

export type EventoJuguete = {
  tipo: string;
  id: string;
  fecha: string;
  datos?: unknown;
};

export type PeticionRegistrada = {
  metodo: string;
  /** Ruta con consulta, tal y como llegó a la app. */
  ruta: string;
  sujeto: string;
  permisos: string;
  firmaValida: boolean;
  /** Cuerpo en texto, recortado a 4 KiB. */
  cuerpo: string;
  cabeceras: Record<string, string>;
};

export type OpcionesJuguete = {
  /** Nombre de la app, solo para los mensajes. */
  nombre?: string;
  /** La clave compartida puerta↔app. */
  clave: ClaveFirma;
  documentos?: DocumentoJuguete[];
  /** Eventos que manda nada más conectar, como si acabaran de pasar. */
  eventos?: EventoJuguete[];
  /** Para probar el plazo por app: la búsqueda tarda esto. */
  retrasoBusquedaMs?: number;
  /** Milisegundos antes de mandar los eventos iniciales. */
  retrasoEventosInicialMs?: number;
  /** Latido del SSE; 0 (por defecto) es sin latido, para no ensuciar las pruebas. */
  latidoMs?: number;
  puerto?: number;
  ventanaFirmaMs?: number;
  /**
   * Solo para comprobar que la batería de conformidad detecta una app que no cumple. Nunca en producción.
   */
  soloParaProbarLaBateria?: { noVerificarFirma?: boolean };
};

export type Juguete = {
  url: string;
  puerto: number;
  nombre: string;
  /** Todas las peticiones recibidas, en orden. */
  peticiones: PeticionRegistrada[];
  /** Manda un evento a quien esté escuchando. */
  emitir(evento: EventoJuguete): void;
  cerrar(): Promise<void>;
};

const DOCUMENTOS_POR_DEFECTO: DocumentoJuguete[] = [
  {
    id: 'f_2m9xqa7k',
    tipo: 'documento',
    titulo: 'Factura de ejemplo',
    resumen: 'Una factura inventada para las pruebas',
    fecha: '2026-11-26T10:00:00Z',
    ruta_web: '/archivos/compartido/f_2m9xqa7k',
  },
  {
    id: 'f_9qa7k2m9',
    tipo: 'documento',
    titulo: 'Notas del taller',
    resumen: 'Apuntes de ejemplo',
    fecha: '2026-11-20T18:30:00Z',
    ruta_web: '/archivos/compartido/f_9qa7k2m9',
  },
];

const LIMITE_CUERPO = 1024 * 1024;

function responderJson(res: ServerResponse, estado: number, cuerpo: unknown): void {
  const texto = JSON.stringify(cuerpo);
  res.writeHead(estado, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(texto),
    'cache-control': 'no-store',
  });
  res.end(texto);
}

function responderError(res: ServerResponse, estado: number, codigo: string, mensaje: string): void {
  responderJson(res, estado, { error: { codigo, mensaje } });
}

function leerCuerpo(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const trozos: Buffer[] = [];
    let tamano = 0;
    req.on('data', (trozo: Buffer) => {
      tamano += trozo.length;
      if (tamano > LIMITE_CUERPO) {
        reject(new Error('cuerpo demasiado grande'));
        req.destroy();
        return;
      }
      trozos.push(trozo);
    });
    req.on('end', () => resolve(Buffer.concat(trozos)));
    req.on('error', reject);
  });
}

function aCabecerasPlanas(req: IncomingMessage): Record<string, string> {
  const salida: Record<string, string> = {};
  for (const [nombre, valor] of Object.entries(req.headers)) {
    if (Array.isArray(valor)) salida[nombre] = valor.join(', ');
    else if (valor !== undefined) salida[nombre] = valor;
  }
  return salida;
}

/**
 * Levanta la app de juguete en `127.0.0.1` (puerto 0: el que dé el sistema) y devuelve su dirección.
 */
export async function levantarJuguete(opciones: OpcionesJuguete): Promise<Juguete> {
  const nombre = opciones.nombre ?? 'juguete';
  const documentos = opciones.documentos ?? DOCUMENTOS_POR_DEFECTO;
  const peticiones: PeticionRegistrada[] = [];
  const eventos: EventoJuguete[] = [...(opciones.eventos ?? [])];
  const suscriptores = new Set<(evento: EventoJuguete) => void>();
  const conexionesAbiertas = new Set<ServerResponse>();
  // Las firmas que ya se aceptaron (contrato §4.4): una petición capturada no vale dos veces.
  const firmasVistas = new FirmasVistas();

  let serie = 0;
  function nuevoIdEvento(): string {
    serie += 1;
    return String(serie);
  }

  const servidor: Server = createServer((req, res) => {
    void (async () => {
      const metodo = (req.method ?? 'GET').toUpperCase();
      const url = req.url ?? '/';
      const cuerpo = await leerCuerpo(req);
      const ruta = url;

      const peticion = peticionDesdeCabeceras(metodo, ruta, req.headers, cuerpo);
      const resultado =
        opciones.soloParaProbarLaBateria?.noVerificarFirma === true
          ? ({ ok: true } as const)
          : verificarFirma(peticion, opciones.clave, {
              ...(opciones.ventanaFirmaMs !== undefined ? { ventanaMs: opciones.ventanaFirmaMs } : {}),
              repetidas: firmasVistas,
            });

      const registro: PeticionRegistrada = {
        metodo,
        ruta: url,
        sujeto: peticion.sujeto,
        permisos: typeof peticion.permisos === 'string' ? peticion.permisos : '',
        firmaValida: resultado.ok,
        cuerpo: cuerpo.toString('utf8').slice(0, 4096),
        cabeceras: aCabecerasPlanas(req),
      };
      peticiones.push(registro);

      const rutaSinConsulta = url.split('?')[0] ?? '/';

      // La salud no se firma: es para saber si el proceso está vivo, no para leer nada.
      if (rutaSinConsulta === '/salud') {
        responderJson(res, 200, { estado: 'ok', app: nombre });
        return;
      }

      if (!resultado.ok) {
        responderError(
          res,
          401,
          resultado.codigo,
          `La puerta no ha firmado esta petición: ${resultado.mensaje}`,
        );
        return;
      }

      const exigir = (permiso: Permiso): boolean => {
        if (tienePermiso(peticion.permisos, permiso)) return true;
        responderError(res, 403, 'sin_permiso', `Esta acción pide el permiso «${permiso}».`);
        return false;
      };

      const parametros = new URL(url, 'http://127.0.0.1').searchParams;

      if (metodo === 'GET' && rutaSinConsulta === '/buscar') {
        if (!exigir('leer')) return;
        if (opciones.retrasoBusquedaMs) {
          await new Promise((listo) => setTimeout(listo, opciones.retrasoBusquedaMs));
        }
        const q = (parametros.get('q') ?? '').trim().toLowerCase();
        const limite = Math.min(Math.max(Number.parseInt(parametros.get('limite') ?? '50', 10) || 50, 1), 200);
        // Paginación del §5: el cursor es el número de resultados que se dejan atrás.
        const desde = Math.max(Number.parseInt(parametros.get('despues') ?? '0', 10) || 0, 0);
        const todos = documentos.filter((d) => q.length === 0 || `${d.titulo} ${d.resumen}`.toLowerCase().includes(q));
        const encontrados = todos.slice(desde, desde + limite);
        const siguiente = desde + encontrados.length < todos.length ? String(desde + encontrados.length) : undefined;
        responderJson(res, 200, {
          total: todos.length,
          resultados: encontrados,
          ...(siguiente !== undefined ? { siguiente } : {}),
        });
        return;
      }

      const resolver = /^\/resolver\/([^/]+)$/.exec(rutaSinConsulta);
      if (metodo === 'GET' && resolver) {
        if (!exigir('leer')) return;
        const id = decodeURIComponent(resolver[1] ?? '');
        const documento = documentos.find((d) => d.id === id);
        if (!documento) {
          responderError(res, 404, 'no_encontrado', `No hay ningún documento con el ID ${id}.`);
          return;
        }
        responderJson(res, 200, documento);
        return;
      }

      const usos = /^\/usos\/([^/]+)$/.exec(rutaSinConsulta);
      if (metodo === 'GET' && usos) {
        if (!exigir('leer')) return;
        responderJson(res, 200, { total: 0, notas: [] });
        return;
      }

      if (metodo === 'GET' && rutaSinConsulta === '/eventos') {
        if (!exigir('leer')) return;
        const ultimoCrudo = req.headers['last-event-id'];
        const ultimo = Number.parseInt(Array.isArray(ultimoCrudo) ? (ultimoCrudo[0] ?? '') : (ultimoCrudo ?? ''), 10) || 0;
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
        });
        res.flushHeaders();
        conexionesAbiertas.add(res);
        const enviar = (evento: EventoJuguete): void => {
          res.write(formatearEvento({ id: evento.id, datos: evento }));
        };
        res.on('close', () => {
          suscriptores.delete(enviar);
          conexionesAbiertas.delete(res);
        });
        suscriptores.add(enviar);
        if (opciones.retrasoEventosInicialMs) {
          await new Promise((listo) => setTimeout(listo, opciones.retrasoEventosInicialMs));
        }
        for (const evento of eventos) {
          if (Number.parseInt(evento.id, 10) > ultimo) enviar(evento);
        }
        if (opciones.latidoMs) {
          const latido = setInterval(() => res.write(formatearLatido()), opciones.latidoMs);
          res.on('close', () => clearInterval(latido));
        }
        return;
      }

      if (metodo === 'POST' && rutaSinConsulta === '/enviar') {
        if (!exigir('enviar')) return;
        responderJson(res, 200, { enviado: true, cuerpo: cuerpo.toString('utf8') });
        return;
      }

      if (metodo === 'POST' && rutaSinConsulta === '/subir') {
        if (!exigir('gestionar')) return;
        responderJson(res, 200, { subido: true });
        return;
      }

      // Ruta pública de ejemplo (un enlace compartido de Archivos): llega firmada, pero con sujeto `anonimo`
      // y sin permisos, así que no se exige ninguno; el token es lo que decide.
      const compartido = /^\/compartido\/([^/]+)$/.exec(rutaSinConsulta);
      if (metodo === 'GET' && compartido) {
        const token = decodeURIComponent(compartido[1] ?? '');
        if (token !== 'enlace-bueno') {
          responderError(res, 404, 'no_encontrado', 'Ese enlace compartido no existe o ha caducado.');
          return;
        }
        responderJson(res, 200, { id: documentos[0]?.id ?? 'f_2m9xqa7k', token });
        return;
      }

      responderError(res, 404, 'no_encontrado', `La app «${nombre}» no tiene la ruta ${rutaSinConsulta}.`);
    })().catch((error: unknown) => {
      if (!res.headersSent) {
        responderError(res, 500, 'error_interno', error instanceof Error ? error.message : String(error));
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((listo) => servidor.listen(opciones.puerto ?? 0, '127.0.0.1', listo));
  const direccion = servidor.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${direccion.port}`,
    puerto: direccion.port,
    nombre,
    peticiones,
    emitir(evento: EventoJuguete): void {
      const completo: EventoJuguete = { ...evento, id: evento.id ?? nuevoIdEvento() };
      eventos.push(completo);
      for (const enviar of suscriptores) enviar(completo);
    },
    async cerrar(): Promise<void> {
      suscriptores.clear();
      for (const conexion of conexionesAbiertas) conexion.end();
      conexionesAbiertas.clear();
      const cerrado = new Promise<void>((listo) => servidor.close(() => listo()));
      servidor.closeAllConnections();
      await cerrado;
    },
  };
}

/** Un puerto de `127.0.0.1` donde no hay nada escuchando, para probar una app caída. */
export async function puertoCerrado(): Promise<number> {
  const servidor = createServer();
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
  const direccion = servidor.address() as AddressInfo;
  await new Promise<void>((listo) => servidor.close(() => listo()));
  return direccion.port;
}
