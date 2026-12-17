// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

// Listado de una carpeta a partir del manifiesto de un espacio (la Bóveda usa `/archivos`).

import type { ElementoArchivo, ElementoManifiesto } from './tipos';

function esCarpeta(elemento: ElementoManifiesto): boolean {
  return (
    elemento.tipo === 'carpeta' ||
    elemento.tipo === 'directorio' ||
    elemento.ruta.endsWith('/')
  );
}

/**
 * Devuelve los hijos directos de `carpeta` dentro de un manifiesto: carpetas derivadas de las
 * rutas (aunque el servidor no las mande explícitas) y archivos. Todo ordenado: carpetas primero,
 * luego por nombre.
 */
export function entradasDeManifiesto(
  elementos: ElementoManifiesto[],
  carpeta: string,
): ElementoArchivo[] {
  const base = carpeta.replace(/^\/+|\/+$/g, '');
  const prefijo = base ? `${base}/` : '';
  const carpetas = new Map<string, ElementoArchivo>();
  const archivos: ElementoArchivo[] = [];

  for (const elemento of elementos) {
    const ruta = elemento.ruta.replace(/^\/+|\/+$/g, '');
    if (!ruta) continue;
    if (prefijo && !ruta.startsWith(prefijo)) continue;
    const resto = prefijo ? ruta.slice(prefijo.length) : ruta;
    if (!resto) continue;
    const pos = resto.indexOf('/');
    if (pos >= 0) {
      const nombre = resto.slice(0, pos);
      const rutaCarpeta = `${prefijo}${nombre}`;
      if (!carpetas.has(rutaCarpeta)) {
        carpetas.set(rutaCarpeta, {
          id: null,
          tipo: 'carpeta',
          titulo: nombre,
          ruta: rutaCarpeta,
          tamano: null,
          fecha: null,
        });
      }
      continue;
    }
    if (esCarpeta(elemento)) {
      if (!carpetas.has(ruta)) {
        carpetas.set(ruta, {
          id: null,
          tipo: 'carpeta',
          titulo: resto,
          ruta,
          tamano: null,
          fecha: elemento.fecha ?? null,
        });
      }
      continue;
    }
    archivos.push({
      id: elemento.id ?? null,
      tipo: 'archivo',
      titulo: resto,
      ruta,
      tamano: elemento.tamano ?? null,
      fecha: elemento.fecha ?? null,
      ruta_web: `/archivos/${ruta}`,
    });
  }

  const ordenadas = [...carpetas.values()].sort((a, b) =>
    a.titulo.localeCompare(b.titulo, 'es', { numeric: true }),
  );
  archivos.sort((a, b) => a.titulo.localeCompare(b.titulo, 'es', { numeric: true }));
  return [...ordenadas, ...archivos];
}

/** Todas las carpetas del manifiesto (incluidas las derivadas de rutas), para navegar. */
export function carpetasDeManifiesto(elementos: ElementoManifiesto[]): string[] {
  const carpetas = new Set<string>();
  for (const elemento of elementos) {
    const ruta = elemento.ruta.replace(/^\/+|\/+$/g, '');
    if (!ruta) continue;
    const segmentos = ruta.split('/');
    const limite = esCarpeta(elemento) ? segmentos.length : segmentos.length - 1;
    for (let i = 1; i <= limite; i += 1) {
      carpetas.add(segmentos.slice(0, i).join('/'));
    }
  }
  return [...carpetas].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
}
