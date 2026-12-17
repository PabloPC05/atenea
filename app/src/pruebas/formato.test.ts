// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
  codigoLegible,
  formatearTamano,
  nombreBase,
  normalizarCodigoEmparejamiento,
  partirLineasIgnorar,
  rutaPadre,
  unirRuta,
  validarServidor,
} from '../formato';

describe('formato y validaciones', () => {
  it('normaliza el código de emparejamiento como el contrato', () => {
    expect(normalizarCodigoEmparejamiento(' abcd-2345 ')).toBe('ABCD2345');
    expect(normalizarCodigoEmparejamiento('iLo01ABC')).toBe('11001ABC');
    expect(normalizarCodigoEmparejamiento('ABCD234U')).toBeNull();
    expect(normalizarCodigoEmparejamiento('ABCD234')).toBeNull();
    expect(codigoLegible('abcd2345')).toBe('ABCD-2345');
  });

  it('parte las reglas de exclusión ignorando vacíos y comentarios', () => {
    expect(
      partirLineasIgnorar('node_modules\n\n# comentario\n/*/codigo/*\n  target  \n// otro\n.venv'),
    ).toEqual(['node_modules', '/*/codigo/*', 'target', '.venv']);
  });

  it('formatea tamaños y fechas básicas', () => {
    expect(formatearTamano(null)).toBe('—');
    expect(formatearTamano(512)).toBe('512 B');
    expect(formatearTamano(2048)).toBe('2.0 KB');
    expect(formatearTamano(10 * 1024 * 1024)).toBe('10 MB');
  });

  it('maneja rutas con barra', () => {
    expect(nombreBase('proyecto/documentacion/guia.md')).toBe('guia.md');
    expect(nombreBase('guia.md')).toBe('guia.md');
    expect(rutaPadre('proyecto/documentacion/guia.md')).toBe('proyecto/documentacion');
    expect(rutaPadre('guia.md')).toBe('');
    expect(unirRuta('proyecto/', '/codigo')).toBe('proyecto/codigo');
  });

  it('valida la dirección del servidor como el cliente', () => {
    expect(validarServidor('https://atenea.ejemplo.com')).toBeNull();
    expect(validarServidor('http://127.0.0.1:8790')).toBeNull();
    expect(validarServidor('http://atenea.ejemplo.com')).toContain('https://');
    expect(validarServidor('no es una url')).toContain('URL');
    expect(validarServidor('')).toContain('dirección');
  });
});
