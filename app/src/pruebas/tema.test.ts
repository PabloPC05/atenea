// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
  aplicarTema,
  etiquetaTema,
  normalizarTema,
  resolverTema,
  siguienteTema,
} from '../tema';

describe('tema claro/oscuro', () => {
  it('cicla sistema -> claro -> oscuro -> sistema', () => {
    expect(siguienteTema('sistema')).toBe('claro');
    expect(siguienteTema('claro')).toBe('oscuro');
    expect(siguienteTema('oscuro')).toBe('sistema');
    expect(etiquetaTema('sistema')).toBe('Tema: sistema');
  });

  it('normaliza valores raros a sistema', () => {
    expect(normalizarTema('oscuro')).toBe('oscuro');
    expect(normalizarTema('otra-cosa')).toBe('sistema');
    expect(normalizarTema(null)).toBe('sistema');
  });

  it('resuelve el sistema y aplica data-tema', () => {
    expect(resolverTema('sistema', true)).toBe('oscuro');
    expect(resolverTema('sistema', false)).toBe('claro');
    expect(resolverTema('claro', true)).toBe('claro');
    const resuelto = aplicarTema('oscuro', document, false);
    expect(resuelto).toBe('oscuro');
    expect(document.documentElement.dataset.tema).toBe('oscuro');
    aplicarTema('sistema', document, true);
    expect(document.documentElement.dataset.tema).toBe('oscuro');
    aplicarTema('sistema', document, false);
    expect(document.documentElement.dataset.tema).toBe('claro');
  });
});
