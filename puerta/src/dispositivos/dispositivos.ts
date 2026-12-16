// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { BaseDeDatos } from '../db.js';
import { huella, identificador, testigo } from '../util/aleatorio.js';

/**
 * Los dispositivos y agentes emparejados (contrato §4.2 y §4.3).
 *
 * La clave de cada uno se genera aquí, se enseña una sola vez y se guarda solo su sha256. Revocar es marcar
 * una fecha: a partir de la petición siguiente, la clave ya no vale.
 */

export type TipoDispositivo = 'dispositivo' | 'agente';

export type FilaDispositivo = {
  id: string;
  tipo: TipoDispositivo;
  nombre: string;
  clave_sha256: string;
  permisos: string;
  creado_en: number;
  ultimo_uso_en: number | null;
  revocado_en: number | null;
  emparejamiento_id: string | null;
};

export type DispositivoPublico = {
  id: string;
  tipo: TipoDispositivo;
  nombre: string;
  permisos: string;
  creado: string;
  ultimoUso: string | null;
  revocado: string | null;
};

/** La clave de un dispositivo recién emparejado, con su sujeto y sus permisos. */
export type Emparejado = {
  dispositivo: DispositivoPublico;
  /** La clave en claro: solo se ve en esta respuesta. */
  clave: string;
  sujeto: string;
};

export function dispositivoPublico(fila: FilaDispositivo): DispositivoPublico {
  return {
    id: fila.id,
    tipo: fila.tipo,
    nombre: fila.nombre,
    permisos: fila.permisos,
    creado: new Date(fila.creado_en).toISOString(),
    ultimoUso: fila.ultimo_uso_en === null ? null : new Date(fila.ultimo_uso_en).toISOString(),
    revocado: fila.revocado_en === null ? null : new Date(fila.revocado_en).toISOString(),
  };
}

/** El sujeto con el que la puerta firma: `dispositivo:<id>` o `agente:<id>`. */
export function sujetoDe(fila: Pick<FilaDispositivo, 'tipo' | 'id'>): string {
  return `${fila.tipo}:${fila.id}`;
}

/** Crea un dispositivo con una clave nueva. Devuelve la clave en claro, para enseñarla una vez. */
export function crearDispositivo(
  base: BaseDeDatos,
  datos: {
    tipo: TipoDispositivo;
    nombre: string;
    permisos: string;
    ahoraMs: number;
    emparejamientoId?: string | null;
  },
): Emparejado {
  const id = identificador(16);
  const clave = testigo(32);
  base.ejecutar(
    `INSERT INTO dispositivos (id, tipo, nombre, clave_sha256, permisos, creado_en, emparejamiento_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    datos.tipo,
    datos.nombre,
    huella(clave),
    datos.permisos,
    datos.ahoraMs,
    datos.emparejamientoId ?? null,
  );
  const fila = base.consultarUno<FilaDispositivo>('SELECT * FROM dispositivos WHERE id = ?', id);
  if (!fila) throw new Error('El dispositivo no se ha guardado.');
  return { dispositivo: dispositivoPublico(fila), clave, sujeto: sujetoDe(fila) };
}

/** El que llama, si su clave vale. Actualiza el último uso como mucho una vez por minuto. */
export function autenticarClave(base: BaseDeDatos, clave: string, ahoraMs: number): FilaDispositivo | undefined {
  if (clave.length < 16 || clave.length > 512) return undefined;
  const fila = base.consultarUno<FilaDispositivo>(
    'SELECT * FROM dispositivos WHERE clave_sha256 = ?',
    huella(clave),
  );
  if (!fila) return undefined;
  if (fila.revocado_en !== null) return undefined;
  if (fila.ultimo_uso_en === null || ahoraMs - fila.ultimo_uso_en > 60_000) {
    base.ejecutar('UPDATE dispositivos SET ultimo_uso_en = ? WHERE id = ?', ahoraMs, fila.id);
  }
  return fila;
}

export function listarDispositivos(base: BaseDeDatos): DispositivoPublico[] {
  return base
    .consultar<FilaDispositivo>('SELECT * FROM dispositivos ORDER BY creado_en')
    .map(dispositivoPublico);
}

export function buscarDispositivo(base: BaseDeDatos, id: string): FilaDispositivo | undefined {
  return base.consultarUno<FilaDispositivo>('SELECT * FROM dispositivos WHERE id = ?', id);
}

/**
 * El nombre del agente con el que la puerta escucha los eventos para los avisos. Es una fila de verdad, para
 * que las apps vean un sujeto que existe y el dueño lo pueda revocar como a cualquier otro.
 */
export const NOMBRE_AGENTE_AVISOS = 'Avisos de la puerta';

/** El agente de los avisos: se crea la primera vez y luego se reutiliza (y si se revocó, se vuelve a crear). */
export function agenteDeAvisos(base: BaseDeDatos, ahoraMs: number): { id: string; sujeto: string } {
  const fila = base.consultarUno<FilaDispositivo>(
    'SELECT * FROM dispositivos WHERE tipo = ? AND nombre = ? AND revocado_en IS NULL ORDER BY creado_en LIMIT 1',
    'agente',
    NOMBRE_AGENTE_AVISOS,
  );
  if (fila) return { id: fila.id, sujeto: sujetoDe(fila) };
  const creado = crearDispositivo(base, {
    tipo: 'agente',
    nombre: NOMBRE_AGENTE_AVISOS,
    permisos: 'leer',
    ahoraMs,
  });
  return { id: creado.dispositivo.id, sujeto: creado.sujeto };
}

/** Revoca un dispositivo. Vale desde la petición siguiente, porque cada petición vuelve a mirar la fecha. */
export function revocarDispositivo(base: BaseDeDatos, id: string, ahoraMs: number): boolean {
  const fila = buscarDispositivo(base, id);
  if (!fila) return false;
  if (fila.revocado_en !== null) return true;
  base.transaccion(() => {
    base.ejecutar('UPDATE dispositivos SET revocado_en = ? WHERE id = ? AND revocado_en IS NULL', ahoraMs, id);
    base.ejecutar('UPDATE tokens_avisos SET revocado_en = ? WHERE dispositivo_id = ? AND revocado_en IS NULL', ahoraMs, id);
  });
  return true;
}

