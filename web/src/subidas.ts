// Las subidas por trozos, que se pueden reanudar: lo que pide el servidor (docs/API.md §5.2).
//
//   POST /subidas {carpeta, nombre, bytes}   → una subida con su id
//   PUT  /subidas/<id>/trozos?desde=N        → un trozo, en su sitio
//   POST /subidas/<id>/cerrar                → ya está entera
//   DELETE /subidas/<id>                     → se deja estar
//
// Un corte de red no obliga a empezar de cero: se reintenta el mismo trozo desde el mismo sitio (el servidor acepta
// que se repita uno que ya tenía, si los bytes coinciden), y si el servidor dice por dónde va («va por N bytes»), se
// sigue desde ahí. La cancelación corta la petición y borra la subida a medias.

import { FalloApi } from './api';

/** Lo que hay que mandar a la API: lo mismo que `pedir`, pero inyectable para poder probarlo sin servidor. */
export type Cliente = <T>(
  ruta: string,
  opciones?: { metodo?: string; cuerpo?: unknown; crudo?: Blob | Uint8Array; senal?: AbortSignal; clave?: string },
) => Promise<T>;

export type SubidaEnElServidor = {
  id: string;
  carpeta: string;
  nombre: string;
  bytes: number | null;
  recibidos: number;
  caduca: string;
};

export type TrozoAceptado = { id: string; recibidos: number; bytes: number | null; completo: boolean };

export type Resultado = { id: string; ruta: string; tamano: number };

/**
 * El trozo que se manda de una vez: los 8 MiB del contrato (§5), por debajo del tope del servidor (16 MB por defecto,
 * `ATENEA_ARCHIVOS_MAX_TROZO_MB`) y del de cuerpo de la puerta (25 MiB), que es quien lee el cuerpo entero para firmarlo.
 */
export const TROZO_POR_DEFECTO = 8 * 1024 * 1024;

/** La subida se ha cancelado (por quien la pedía, no por un fallo). */
export class Cancelada extends Error {
  constructor() {
    super('La subida se ha cancelado.');
    this.name = 'Cancelada';
  }
}

/** El `desde` que pide el servidor cuando el trozo no empieza donde toca, si lo dice. */
export function desdeQuePideElServidor(mensaje: string): number | null {
  const conParametro = /desde=(\d+)/.exec(mensaje);
  if (conParametro) return Number(conParametro[1]);
  const conFrase = /va por (\d+) bytes/.exec(mensaje);
  if (conFrase) return Number(conFrase[1]);
  return null;
}

/** ¿Este fallo puede irse solo con reintentarlo? (la red, el servidor caído, un 5xx) */
function pasajero(error: unknown): boolean {
  return error instanceof FalloApi && (error.estado === 0 || error.estado >= 500);
}

export type OpcionesDeSubida = {
  /** El archivo tal cual lo da el navegador (o cualquier cosa con bytes y un nombre). */
  archivo: Blob;
  /** La carpeta de destino dentro de la raíz ("" es la raíz). */
  carpeta: string;
  /** El nombre con el que se queda. */
  nombre: string;
  cliente: Cliente;
  /** Cuántos bytes por trozo. */
  trozo?: number;
  /** Avisa del progreso: cuántos bytes han llegado al servidor. */
  avisar?: (recibidos: number) => void;
  /** Para cancelarla. */
  senal?: AbortSignal;
  /** Cuántas veces se reintenta un trozo que falla por la red (4 por defecto). */
  reintentos?: number;
  /** Cómo se espera entre reintentos (en las pruebas, sin esperar de verdad). */
  esperar?: (ms: number) => Promise<void>;
};

const esperarDeVerdad = (ms: number): Promise<void> => new Promise((listo) => setTimeout(listo, ms));

/** Manda un trozo y devuelve desde dónde hay que seguir (reintentando lo que se puede reintentar). */
async function mandarTrozo(
  cliente: Cliente,
  subidaId: string,
  opciones: { desde: number; parte: Blob; senal?: AbortSignal; reintentos: number; esperar: (ms: number) => Promise<void> },
): Promise<number> {
  const { desde, parte, senal, reintentos, esperar } = opciones;
  for (let intento = 0; ; intento += 1) {
    try {
      const respuesta = await cliente<TrozoAceptado>(`/subidas/${encodeURIComponent(subidaId)}/trozos?desde=${desde}`, {
        metodo: 'PUT',
        crudo: parte,
        senal,
      });
      // Lo normal: el servidor dice que ha llegado hasta donde acababa el trozo (o más, si se adelantó un reintento).
      return Math.max(desde + parte.size, respuesta.recibidos);
    } catch (error) {
      if (senal?.aborted) throw new Cancelada();
      // El servidor dice por dónde va: se sigue desde ahí (un trozo se perdió por el camino o se reenvió).
      if (error instanceof FalloApi && error.estado === 409) {
        const donde = desdeQuePideElServidor(error.message);
        if (donde !== null && donde > desde) return donde;
      }
      if (!pasajero(error) || intento >= reintentos) throw error;
      await esperar(Math.min(2000, 250 * 2 ** intento));
    }
  }
}

/**
 * Sube un archivo por trozos. Devuelve lo que dice el servidor al cerrarla (`{id, ruta, tamano}`), que es el ID del
 * documento en el índice. Si falla, deja la subida a medias borrada en el servidor y lanza el fallo.
 */
export async function subirArchivo(opciones: OpcionesDeSubida): Promise<Resultado> {
  const { archivo, carpeta, nombre, cliente } = opciones;
  const trozo = Math.max(1, opciones.trozo ?? TROZO_POR_DEFECTO);
  const reintentos = Math.max(0, opciones.reintentos ?? 4);
  const esperar = opciones.esperar ?? esperarDeVerdad;
  const total = archivo.size;

  if (opciones.senal?.aborted) throw new Cancelada();

  const subida = await cliente<SubidaEnElServidor>('/subidas', {
    metodo: 'POST',
    cuerpo: { carpeta, nombre, bytes: total },
  });

  try {
    let enviado = 0;
    opciones.avisar?.(0);
    while (enviado < total) {
      if (opciones.senal?.aborted) throw new Cancelada();
      const parte = archivo.slice(enviado, Math.min(enviado + trozo, total));
      enviado = await mandarTrozo(cliente, subida.id, { desde: enviado, parte, senal: opciones.senal, reintentos, esperar });
      opciones.avisar?.(Math.min(enviado, total));
    }
    return await cliente<Resultado>(`/subidas/${encodeURIComponent(subida.id)}/cerrar`, { metodo: 'POST' });
  } catch (error) {
    // Lo que no se termina no se queda ocupando sitio en el servidor.
    await cliente<unknown>(`/subidas/${encodeURIComponent(subida.id)}`, { metodo: 'DELETE' }).catch(() => {});
    if (opciones.senal?.aborted && !(error instanceof Cancelada)) throw new Cancelada();
    throw error;
  }
}

/** Los archivos de una carpeta nueva: se crean las carpetas que falten, sin pisar nada y sin quejarse si ya están. */
export async function asegurarCarpetas(cliente: Cliente, carpeta: string): Promise<void> {
  if (carpeta === '') return;
  const partes = carpeta.split('/').filter((parte) => parte.length > 0);
  let camino = '';
  for (const parte of partes) {
    const nueva = camino === '' ? parte : `${camino}/${parte}`;
    try {
      await cliente('/carpetas', { metodo: 'POST', cuerpo: { carpeta: camino, nombre: parte } });
    } catch (error) {
      // Si ya existía, el servidor contesta 409: no es un problema, se sigue.
      if (!(error instanceof FalloApi && (error.estado === 409 || error.codigo === 'conflicto'))) throw error;
    }
    camino = nueva;
  }
}
