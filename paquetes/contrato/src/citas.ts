// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/**
 * Las citas del contrato (§6): lo que las apps escriben en la memoria para nombrar un documento, un correo o
 * una nota. Se formatean en un solo sitio para que la memoria las pueda buscar sin sorpresas.
 */

const PATRON_DIA = /^\d{4}-\d{2}-\d{2}/;

/** El día (YYYY-MM-DD) de una fecha ISO; si ya viene así, se devuelve tal cual. */
export function diaDeFecha(fecha: string): string {
  const recortada = fecha.trim();
  const coincidencia = PATRON_DIA.exec(recortada);
  if (coincidencia) return coincidencia[0];
  const valor = new Date(recortada);
  if (Number.isNaN(valor.getTime())) {
    throw new Error(`Fecha no válida para una cita: ${fecha}`);
  }
  return valor.toISOString().slice(0, 10);
}

/**
 * `[doc: f_7k2m9xqa · Carpeta/archivo.pdf]`
 *
 * `ruta` es la ruta del documento dentro de la app (sin la barra inicial), la que el dueño reconoce.
 */
export function citarDocumento(documento: { id: string; ruta: string }): string {
  return `[doc: ${documento.id} · ${documento.ruta.replace(/^\/+/, '')}]`;
}

/**
 * `[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Asunto»]`
 */
export function citarCorreo(correo: { id: string; fecha: string; asunto: string }): string {
  const asunto = correo.asunto.trim().replace(/\s+/g, ' ');
  return `[correo: ${correo.id} · ${diaDeFecha(correo.fecha)} · «${asunto}»]`;
}

/** `[[nombre-de-la-nota]]`: el nombre del archivo, sin carpetas ni `.md`. */
export function citarNota(ruta: string): string {
  const nombre = ruta
    .trim()
    .replace(/^\/+/, '')
    .split('/')
    .pop() as string;
  return `[[${nombre.replace(/\.md$/i, '')}]]`;
}
