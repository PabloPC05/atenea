// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { cabecerasFirmadas } from '@atenea/contrato';

import type { AppConfig } from '../config.js';
import { horaDeFirma } from '../util/tiempo.js';

/** Hablar con una app desde la puerta, siempre firmando (§4.4). */
export type PeticionApp = {
  app: AppConfig;
  metodo?: string;
  /** Ruta de la app, con su consulta. Empieza por `/`. */
  ruta: string;
  sujeto: string;
  permisos: string;
  cuerpo?: Buffer | string;
  plazoMs?: number;
  cabeceras?: Record<string, string>;
  /** Para los flujos que duran (los eventos): se pueden cortar desde fuera. */
  senal?: AbortSignal;
};

export async function pedirAApp(peticion: PeticionApp): Promise<Response> {
  const metodo = (peticion.metodo ?? 'GET').toUpperCase();
  const cuerpo = peticion.cuerpo ?? '';
  const firmadas = cabecerasFirmadas(
    {
      metodo,
      ruta: peticion.ruta,
      sujeto: peticion.sujeto,
      permisos: peticion.permisos,
      hora: horaDeFirma(),
      cuerpo,
    },
    peticion.app.clave,
  );
  const plazoMs = peticion.plazoMs ?? peticion.app.plazoMs;
  const cabeceras: Record<string, string> = { ...firmadas, ...(peticion.cabeceras ?? {}) };
  const llevaCuerpo = metodo !== 'GET' && metodo !== 'HEAD' && cuerpo.length > 0;
  if (llevaCuerpo) cabeceras['content-type'] = 'application/json; charset=utf-8';

  // Un plazo de 0 es «sin plazo»: lo usan los flujos que duran, como los eventos.
  const senales: AbortSignal[] = [];
  if (plazoMs > 0) senales.push(AbortSignal.timeout(plazoMs));
  if (peticion.senal) senales.push(peticion.senal);

  return fetch(`${peticion.app.url}${peticion.ruta}`, {
    method: metodo,
    headers: cabeceras,
    body: llevaCuerpo ? cuerpo : undefined,
    signal: senales.length === 0 ? undefined : senales.length === 1 ? (senales[0] as AbortSignal) : AbortSignal.any(senales),
  });
}
