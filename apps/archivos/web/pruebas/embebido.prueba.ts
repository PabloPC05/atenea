// El modo embebido de la web de Archivos: detección, tema compartido y aviso al padre ante un 401.

import { afterEach, describe, expect, test, vi } from 'vitest';

import { FalloApi } from '../src/api';
import { alFallo } from '../src/app';
import { avisarSinSesionAlPadre, estaEmbebido, iniciarTema } from '../src/embebido';

const consulta = (search: string) => {
  window.history.replaceState(null, '', `/archivos/${search}`);
};

afterEach(() => {
  consulta('');
  document.documentElement.removeAttribute('data-tema');
  document.documentElement.classList.remove('embebido');
  document.documentElement.removeAttribute('data-embebido');
  vi.restoreAllMocks();
});

describe('modo embebido', () => {
  test('se detecta con ?embebido=1 o dentro de un marco', () => {
    expect(estaEmbebido()).toBe(false);
    consulta('?embebido=1');
    expect(estaEmbebido()).toBe(true);
  });

  test('acepta ?tema=claro|oscuro y escucha atenea:tema solo del mismo origen', () => {
    consulta('?tema=oscuro');
    iniciarTema();
    expect(document.documentElement.getAttribute('data-tema')).toBe('oscuro');

    window.dispatchEvent(new MessageEvent('message', { data: { tipo: 'atenea:tema', tema: 'claro' }, origin: window.location.origin }));
    expect(document.documentElement.getAttribute('data-tema')).toBe('claro');

    window.dispatchEvent(new MessageEvent('message', { data: { tipo: 'atenea:tema', tema: 'oscuro' }, origin: 'https://otro.ejemplo' }));
    expect(document.documentElement.getAttribute('data-tema')).toBe('claro');
  });

  test('ante un 401 avisa al padre antes de redirigir a la portada', () => {
    consulta('?embebido=1');
    const enviar = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    const ir = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    alFallo(new FalloApi(401, 'sin_sesion', 'No hay sesión.'), vi.fn());
    expect(enviar).toHaveBeenCalledWith({ tipo: 'atenea:sin-sesion' }, window.location.origin);
    expect(ir).toHaveBeenCalledWith('/');

    enviar.mockClear();
    consulta('');
    avisarSinSesionAlPadre();
    expect(enviar).not.toHaveBeenCalled();
  });
});
