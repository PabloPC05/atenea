// Las funciones que deciden cómo se ve lo que hay: los tamaños, las fechas, el orden y el icono de cada tipo.

import { describe, expect, test } from 'vitest';

import { diasHasta, extensionDe, formatearFecha, formatearFechaHora, formatearTamano, ordenar, seVeEnLinea, tipoDeIcono } from '../src/formato';

type Elemento = { tipo: 'archivo' | 'carpeta'; titulo: string; fecha: string; tamano: number | null };

const carpeta = (titulo: string, fecha = '2026-11-20T09:00:00Z'): Elemento => ({ tipo: 'carpeta', titulo, fecha, tamano: null });
const archivo = (titulo: string, tamano: number, fecha = '2026-11-19T18:00:00Z'): Elemento => ({ tipo: 'archivo', titulo, tamano, fecha });

describe('formatearTamano', () => {
  test('usa las unidades que se leen, con la coma del español', () => {
    expect(formatearTamano(0)).toBe('0 B');
    expect(formatearTamano(999)).toBe('999 B');
    expect(formatearTamano(1024)).toBe('1 KB');
    expect(formatearTamano(1536)).toBe('1,5 KB');
    expect(formatearTamano(20 * 1024 * 1024)).toBe('20 MB');
    expect(formatearTamano(3.4 * 1024 ** 3)).toBe('3,4 GB');
  });

  test('lo que no es un tamaño se dice con un guion', () => {
    expect(formatearTamano(null)).toBe('—');
    expect(formatearTamano(undefined)).toBe('—');
    expect(formatearTamano(-1)).toBe('—');
    expect(formatearTamano(Number.NaN)).toBe('—');
  });
});

describe('las fechas', () => {
  test('se leen en español, y la hora solo cuando se pide', () => {
    expect(formatearFecha('2026-12-08T14:05:00Z')).toMatch(/08.*dic.*2026/);
    expect(formatearFechaHora('2026-12-08T14:05:00Z')).toMatch(/8 de diciembre de 2026/);
    expect(formatearFechaHora('2026-12-08T14:05:00Z')).toMatch(/14:05/);
  });

  test('una fecha que no se entiende no rompe la lista', () => {
    expect(formatearFecha('no es una fecha')).toBe('—');
    expect(formatearFecha(null)).toBe('—');
    expect(formatearFechaHora('')).toBe('—');
  });

  test('los días que le quedan a algo de la papelera', () => {
    const ahora = Date.parse('2026-12-01T00:00:00Z');
    expect(diasHasta('2026-12-31T00:00:00Z', ahora)).toBe(30);
    expect(diasHasta('2026-11-30T00:00:00Z', ahora)).toBe(0);
    expect(diasHasta('2026-12-01T12:00:00Z', ahora)).toBe(1);
  });
});

describe('el orden', () => {
  const lista = [archivo('tasa.pdf', 18_233), carpeta('Universidad'), archivo('acta.txt', 123), carpeta('Fotos'), archivo('Presupuesto 2026.csv', 40)];

  test('las carpetas van siempre delante, y luego por nombre, como las personas', () => {
    const nombres = ordenar(lista, 'nombre', 'asc').map((elemento) => elemento.titulo);
    expect(nombres).toEqual(['Fotos', 'Universidad', 'acta.txt', 'Presupuesto 2026.csv', 'tasa.pdf']);
  });

  test('por tamaño y por fecha, y del derecho o al revés', () => {
    const tamanos = ordenar(lista, 'tamano', 'asc').map((elemento) => elemento.tamano);
    expect(tamanos).toEqual([null, null, 40, 123, 18_233]);

    const alReves = ordenar(lista, 'tamano', 'desc').filter((elemento) => elemento.tipo === 'archivo').map((elemento) => elemento.tamano);
    expect(alReves).toEqual([18_233, 123, 40]);

    const fechas = ordenar([archivo('a', 1, '2026-01-01T00:00:00Z'), archivo('b', 1, '2026-03-01T00:00:00Z')], 'fecha', 'desc').map((elemento) => elemento.titulo);
    expect(fechas).toEqual(['b', 'a']);
  });

  test('no toca la lista que se le da', () => {
    const copia = [...lista];
    ordenar(lista, 'nombre', 'asc');
    expect(lista).toEqual(copia);
  });

  test('los nombres con números se ordenan como se espera (2 antes que 10)', () => {
    const nombres = ordenar([archivo('archivo 10.txt', 1), archivo('archivo 2.txt', 1)], 'nombre', 'asc').map((elemento) => elemento.titulo);
    expect(nombres).toEqual(['archivo 2.txt', 'archivo 10.txt']);
  });
});

describe('los iconos', () => {
  test('una carpeta es una carpeta, y un archivo se mira por su extensión', () => {
    expect(tipoDeIcono({ tipo: 'carpeta', titulo: 'Universidad' })).toBe('carpeta');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'tasa.PDF' })).toBe('pdf');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'viaje.png' })).toBe('imagen');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'notas.md' })).toBe('texto');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'informe.docx' })).toBe('documento');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'cuentas.xlsx' })).toBe('hoja');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'charla.pptx' })).toBe('presentacion');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'copia.zip' })).toBe('comprimido');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'cancion.mp3' })).toBe('audio');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'viaje.mp4' })).toBe('video');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'main.ts' })).toBe('codigo');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'sin-extension' })).toBe('otro');
    expect(tipoDeIcono({ tipo: 'archivo', titulo: '.oculto' })).toBe('otro');
  });

  test('lo que se ve en línea es lo que el servidor sirve en la vista previa, no lo que lleva icono de imagen', () => {
    // El servidor (EN_LINEA de servidor/src/web.mjs) no manda un SVG ni un HEIC en línea: un SVG se ejecutaría en el
    // origen de la suite y un HEIC el navegador no lo pinta. Los dos llevan icono de imagen, y los dos dan 415.
    for (const titulo of ['tasa.pdf', 'acta.txt', 'viaje.png', 'foto.jpg', 'foto.jpeg', 'animado.gif', 'logo.webp', 'foto.avif']) {
      expect(seVeEnLinea(titulo), titulo).toBe(true);
    }
    for (const titulo of ['esquema.svg', 'foto.heic', 'informe.docx', 'copia.zip', 'sin-extension']) {
      expect(seVeEnLinea(titulo), titulo).toBe(false);
    }
    // Un SVG con mayúsculas también es un SVG.
    expect(seVeEnLinea('Esquema.SVG')).toBe(false);
    expect(tipoDeIcono({ tipo: 'archivo', titulo: 'esquema.svg' })).toBe('imagen');
  });

  test('la extensión es lo de detrás del último punto, en minúscula', () => {
    expect(extensionDe('tasa.PDF')).toBe('pdf');
    expect(extensionDe('archivo.tar.gz')).toBe('gz');
    expect(extensionDe('sin-extension')).toBe('');
  });
});
