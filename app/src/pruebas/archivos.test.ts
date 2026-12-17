// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { carpetasDeManifiesto, entradasDeManifiesto } from '../archivos';
import type { ElementoManifiesto } from '../tipos';

const manifiesto: ElementoManifiesto[] = [
  { ruta: 'proyecto', tipo: 'carpeta' },
  { ruta: 'proyecto/documentacion/guia.md', tipo: 'archivo', id: 'f_1', tamano: 10 },
  { ruta: 'proyecto/codigo/main.rs', tipo: 'archivo', id: 'f_2', tamano: 20 },
  { ruta: 'notas.md', tipo: 'archivo', id: 'f_3', tamano: 5 },
];

describe('listado de carpetas a partir del manifiesto', () => {
  it('muestra hijos directos de la raíz, carpetas primero', () => {
    const entradas = entradasDeManifiesto(manifiesto, '');
    expect(entradas.map((e) => [e.tipo, e.titulo, e.ruta])).toEqual([
      ['carpeta', 'proyecto', 'proyecto'],
      ['archivo', 'notas.md', 'notas.md'],
    ]);
  });

  it('entra en una carpeta y deriva subcarpetas de las rutas', () => {
    const entradas = entradasDeManifiesto(manifiesto, 'proyecto');
    expect(entradas.map((e) => [e.tipo, e.titulo, e.ruta])).toEqual([
      ['carpeta', 'codigo', 'proyecto/codigo'],
      ['carpeta', 'documentacion', 'proyecto/documentacion'],
    ]);
    const doc = entradasDeManifiesto(manifiesto, 'proyecto/documentacion');
    expect(doc).toHaveLength(1);
    expect(doc[0].id).toBe('f_1');
    expect(doc[0].tamano).toBe(10);
  });

  it('lista todas las carpetas derivadas', () => {
    expect(carpetasDeManifiesto(manifiesto)).toEqual([
      'proyecto',
      'proyecto/codigo',
      'proyecto/documentacion',
    ]);
  });
});
