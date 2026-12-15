// Las rutas de la web: la dirección de una carpeta, la de una búsqueda y la que pide una dirección del navegador. La web
// vive bajo el prefijo que le pone el servidor (`/archivos`), que en estas pruebas es el del documento.

import { describe, expect, test } from 'vitest';

import { conBusqueda, ir, parsear, prefijo, urlDeCarpeta, urlDeVista } from '../src/rutas';

describe('el prefijo', () => {
  test('sale del <base> que pone el servidor (aquí, el de la dirección del documento)', () => {
    expect(prefijo()).toBe('/archivos');
  });
});

describe('las direcciones de la web', () => {
  test('una carpeta, con sus trozos codificados y la raíz con su barra', () => {
    expect(urlDeCarpeta('')).toBe('/archivos/');
    expect(urlDeCarpeta('Universidad')).toBe('/archivos/Universidad');
    expect(urlDeCarpeta('Idea con acentos/2024')).toBe('/archivos/Idea%20con%20acentos/2024');
  });

  test('las vistas que no son una carpeta', () => {
    expect(urlDeVista('recientes')).toBe('/archivos/recientes');
    expect(urlDeVista('papelera')).toBe('/archivos/papelera');
    expect(urlDeVista('compartidos')).toBe('/archivos/compartidos');
  });

  test('la búsqueda va en la dirección, para poder recargarla; vacía, no ensucia', () => {
    expect(conBusqueda('/archivos/Universidad', 'tasa')).toBe('/archivos/Universidad?q=tasa');
    expect(conBusqueda('/archivos/Universidad', '  ')).toBe('/archivos/Universidad');
    expect(conBusqueda('/archivos/Universidad', 'a b')).toBe('/archivos/Universidad?q=a%20b');
  });
});

describe('leer una dirección', () => {
  test('la raíz es la carpeta raíz', () => {
    expect(parsear('/archivos/', '')).toEqual({ vista: { tipo: 'carpeta', carpeta: '' }, consulta: '' });
    expect(parsear('/archivos', '')).toEqual({ vista: { tipo: 'carpeta', carpeta: '' }, consulta: '' });
  });

  test('una ruta es una ruta: la web decide luego si es carpeta o archivo', () => {
    expect(parsear('/archivos/Universidad', '')).toEqual({ vista: { tipo: 'ruta', ruta: 'Universidad' }, consulta: '' });
    expect(parsear('/archivos/Universidad/tasa.pdf', '')).toEqual({ vista: { tipo: 'ruta', ruta: 'Universidad/tasa.pdf' }, consulta: '' });
  });

  test('los trozos vienen codificados y se entienden', () => {
    expect(parsear('/archivos/Idea%20con%20acentos%2F2024', '').vista).toEqual({ tipo: 'ruta', ruta: 'Idea con acentos/2024' });
  });

  test('las vistas especiales, solo cuando son ellas solas', () => {
    expect(parsear('/archivos/recientes', '').vista).toEqual({ tipo: 'recientes' });
    expect(parsear('/archivos/papelera', '').vista).toEqual({ tipo: 'papelera' });
    expect(parsear('/archivos/compartidos', '').vista).toEqual({ tipo: 'compartidos' });
    // Una carpeta que se llame así, dentro de otra, no es la vista: es una carpeta.
    expect(parsear('/archivos/Universidad/recientes', '').vista).toEqual({ tipo: 'ruta', ruta: 'Universidad/recientes' });
  });

  test('la búsqueda sale de la consulta', () => {
    expect(parsear('/archivos/Universidad', '?q=tasa').consulta).toBe('tasa');
    expect(parsear('/archivos/', '').consulta).toBe('');
  });

  test('una dirección rara no rompe nada', () => {
    expect(parsear('/archivos/%E0%A4%A', '').vista).toEqual({ tipo: 'ruta', ruta: '%E0%A4%A' });
  });
});

describe('navegar', () => {
  test('cambia la dirección y avisa a la aplicación, sin recargar', () => {
    window.history.replaceState({}, '', '/archivos/');
    let avisada = false;
    const escuchar = () => {
      avisada = true;
    };
    window.addEventListener('popstate', escuchar);
    try {
      ir('/archivos/Universidad');
      expect(window.location.pathname).toBe('/archivos/Universidad');
      expect(avisada).toBe(true);
    } finally {
      window.removeEventListener('popstate', escuchar);
    }
  });

  test('a la misma dirección no se navega otra vez', () => {
    window.history.replaceState({}, '', '/archivos/Fotos');
    let veces = 0;
    const escuchar = () => {
      veces += 1;
    };
    window.addEventListener('popstate', escuchar);
    try {
      ir('/archivos/Fotos');
      expect(veces).toBe(0);
    } finally {
      window.removeEventListener('popstate', escuchar);
    }
  });
});
