// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage } from 'node:http';

import type { Config } from './config.js';
import { rutaBaseDeDatos } from './config.js';
import { abrirBaseDeDatos, type BaseDeDatos } from './db.js';
import type { EmisorAvisos } from './avisos/emisor.js';
import { origenDeLlamada } from './http/cuerpo.js';
import { ahora as ahoraDelReloj } from './util/tiempo.js';
import { crearRegistro, type Registro } from './util/registro.js';
import { Limitador } from './util/limitador.js';
import { Aforo } from './util/aforo.js';

/** Cuántos flujos de eventos puede tener abiertos un mismo sujeto a la vez. */
const MAXIMO_FLUJOS_POR_SUJETO = 5;

/** Lo que comparten todas las rutas: configuración, almacén, registro y límites de intentos. */
export type Contexto = {
  config: Config;
  base: BaseDeDatos;
  registro: Registro;
  /** El emisor de avisos; `null` si la instalación no los tiene configurados. */
  emisorAvisos: EmisorAvisos | null;
  /** El reloj, que las pruebas pueden mover. */
  reloj(): number;
  /** De dónde viene la petición, para los límites. */
  origenDe(req: IncomingMessage): string;
  /** Códigos de emparejamiento: pocos intentos por IP. */
  limitadorEmparejar: Limitador;
  /** Entradas con passkey: pocos intentos por IP. */
  limitadorInicio: Limitador;
  /** Cuántas peticiones pueden estar en vuelo a la vez hacia las apps (cada cuerpo, en memoria). */
  aforoApp: Aforo;
  /** Coge sitio para un flujo de eventos de ese sujeto; `false` si ya tiene demasiados abiertos. */
  abrirFlujo(sujeto: string): boolean;
  /** Suelta el sitio de un flujo de eventos. */
  cerrarFlujo(sujeto: string): void;
  /** Flujos abiertos (los eventos), para cerrarlos al apagar. */
  flujos: Set<{ cerrar(): void }>;
  cerrar(): Promise<void>;
};

export type OpcionesContexto = {
  config: Config;
  /** Para las pruebas: una base en memoria o una ya abierta. */
  base?: BaseDeDatos;
  registro?: Registro;
  emisorAvisos?: EmisorAvisos | null;
  reloj?: () => number;
};

export function crearContexto(opciones: OpcionesContexto): Contexto {
  const { config } = opciones;
  const propia = opciones.base === undefined;
  const base = opciones.base ?? abrirBaseDeDatos(rutaBaseDeDatos(config));
  const reloj = opciones.reloj ?? ahoraDelReloj;
  const flujosPorSujeto = new Map<string, number>();

  const contexto: Contexto = {
    config,
    base,
    registro: opciones.registro ?? crearRegistro(),
    emisorAvisos: opciones.emisorAvisos ?? null,
    reloj,
    origenDe: (req) => origenDeLlamada(req, config.confiarProxy),
    limitadorEmparejar: new Limitador({ maximo: 20, ventanaMs: 5 * 60_000 }),
    limitadorInicio: new Limitador({ maximo: 20, ventanaMs: 5 * 60_000 }),
    aforoApp: new Aforo(config.peticionesSimultaneas),
    abrirFlujo(sujeto: string): boolean {
      const abiertos = flujosPorSujeto.get(sujeto) ?? 0;
      if (abiertos >= MAXIMO_FLUJOS_POR_SUJETO) return false;
      flujosPorSujeto.set(sujeto, abiertos + 1);
      return true;
    },
    cerrarFlujo(sujeto: string): void {
      const abiertos = flujosPorSujeto.get(sujeto) ?? 0;
      if (abiertos <= 1) flujosPorSujeto.delete(sujeto);
      else flujosPorSujeto.set(sujeto, abiertos - 1);
    },
    flujos: new Set(),
    async cerrar() {
      for (const flujo of contexto.flujos) flujo.cerrar();
      contexto.flujos.clear();
      if (propia) base.cerrar();
    },
  };
  return contexto;
}
