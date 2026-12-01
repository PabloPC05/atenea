import type { EntornoAvisos } from './almacen.js';

/**
 * La interfaz de los avisos al iPhone (contrato §8): la puerta manda, las apps no hablan con Apple.
 *
 * Se separa del transporte para que las pruebas usen un emisor de juguete y nada salga de 127.0.0.1.
 */

export type Aviso = {
  /** El token del aparato. */
  token: string;
  entorno: EntornoAvisos;
  /** El `apns-topic`: el paquete de la app de iPhone. */
  tema: string;
  titulo: string;
  cuerpo?: string;
  /** Datos para la app, cuando toca abrir una pantalla concreta. */
  datos?: Record<string, unknown>;
};

export type ResultadoAviso = {
  entregado: boolean;
  /** El código de APNs o el motivo del fallo, para el registro. */
  detalle?: string;
};

export type EmisorAvisos = {
  enviar(aviso: Aviso): Promise<ResultadoAviso>;
};
