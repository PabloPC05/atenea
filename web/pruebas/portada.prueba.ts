// La portada de la puerta (contrato v0.7): a dónde manda la web de Archivos a quien no tiene sesión.

import { afterEach, describe, expect, test, vi } from 'vitest';

import { FalloApi } from '../src/api';
import { alFallo, portadaDeLaPuerta } from '../src/app';

const ponerPortada = (contenido: string | null) => {
  document.head.querySelectorAll('meta[name="atenea-portada"]').forEach((m) => m.remove());
  if (contenido === null) return;
  const meta = document.createElement('meta');
  meta.setAttribute('name', 'atenea-portada');
  meta.setAttribute('content', contenido);
  document.head.appendChild(meta);
};

afterEach(() => {
  ponerPortada(null);
  vi.restoreAllMocks();
});

describe('la portada de la puerta', () => {
  test('sin <meta> (un solo origen, lo de siempre) es `/`', () => {
    expect(portadaDeLaPuerta()).toBe('/');
  });

  test('con la que puso el servidor, esa', () => {
    ponerPortada('/atenea/');
    expect(portadaDeLaPuerta()).toBe('/atenea/');
  });

  test('solo vale una ruta de este origen: lo demás es `/`', () => {
    for (const mala of ['//otro.example', '/\\otro.example', 'https://otro.example/', 'javascript:alert(1)', 'atenea/', '', '/a/../b', '/a?x=1', '/a b']) {
      ponerPortada(mala);
      expect(portadaDeLaPuerta(), mala).toBe('/');
    }
  });

  test('ante un 401 se va a la portada; ante otro fallo, no se va a ningún sitio y se cuenta', () => {
    const ir = vi.fn();
    vi.spyOn(window.location, 'assign').mockImplementation(ir);
    const contar = vi.fn();

    ponerPortada('/atenea/');
    alFallo(new FalloApi(401, 'sin_sesion', 'No hay sesión.'), contar);
    expect(ir).toHaveBeenCalledWith('/atenea/');
    expect(contar).not.toHaveBeenCalled();

    ir.mockClear();
    ponerPortada(null);
    alFallo(new FalloApi(401, 'sin_sesion', 'No hay sesión.'), contar);
    expect(ir).toHaveBeenCalledWith('/');

    ir.mockClear();
    alFallo(new FalloApi(404, 'no_encontrado', 'No está.'), contar);
    expect(ir).not.toHaveBeenCalled();
    expect(contar).toHaveBeenCalledWith('No está.');
  });
});
