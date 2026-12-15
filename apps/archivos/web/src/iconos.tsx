// Los iconos: dibujos sencillos, en el color del texto, sin imágenes de fuera (la CSP no deja cargar nada externo).
//
// Cada tipo de archivo tiene el suyo, para que la lista se lea de un vistazo; los de la interfaz (subir, carpeta nueva,
// lista, cuadrícula, menú, compartir, descargar, copiar, revocar) son los mismos en toda la suite.

import type { TipoDeIcono } from './formato';

type Props = { tipo: TipoDeIcono | 'subir' | 'carpeta-nueva' | 'lista' | 'cuadricula' | 'menu' | 'compartir' | 'descargar' | 'copiar' | 'revocar' | 'recuperar' | 'papelera' | 'orden' };

/** El dibujo de cada cosa, en un `viewBox` de 24×24 que se escala solo. */
const DIBUJOS: Record<Props['tipo'], string> = {
  carpeta: 'M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l1.8 2.2h9A1.5 1.5 0 0 1 21 9.7v8.8A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z',
  pdf: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  imagen: 'M6 3h8l4 4v14H6zM14 3v4h4M9 15l2-2 2 2 3-3M9 11.5a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8',
  texto: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 15h6M9 18h3',
  documento: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 15h6M9 18h4',
  hoja: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h6M12 3v18',
  presentacion: 'M3 4h18v12H3zM12 16v5M8 21h8',
  comprimido: 'M6 3h8l4 4v14H6zM14 3v4h4M12 11v2M12 15v2M12 19v1',
  audio: 'M9 18V6l10-2v12M9 18a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0M19 16a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0',
  video: 'M3 6h13v12H3zM16 10l5-3v10l-5-3',
  codigo: 'M6 3h8l4 4v14H6zM14 3v4h4M11 11l-2 2 2 2M13 11l2 2-2 2',
  otro: 'M6 3h8l4 4v14H6zM14 3v4h4',
  subir: 'M12 17V4M7 9l5-5 5 5M4 17v3h16v-3',
  'carpeta-nueva': 'M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l1.8 2.2h9A1.5 1.5 0 0 1 21 9.7v8.8A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5zM12 11v5M9.5 13.5h5',
  lista: 'M4 6h16M4 12h16M4 18h16',
  cuadricula: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  compartir: 'M15 3h6v6M21 3l-9 9M10 5H5v14h14v-5',
  descargar: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  copiar: 'M9 9h11v12H9zM4 15V3h11',
  revocar: 'M5 5l14 14M19 5L5 19',
  recuperar: 'M4 12a8 8 0 1 0 8-8M4 4v8h8',
  papelera: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
  orden: 'M12 5v14M8 9l4-4 4 4M8 15l4 4 4-4',
};

const CON_RELLENO = new Set<Props['tipo']>(['carpeta', 'carpeta-nueva']);

/** Un icono. Si no se le da `etiqueta`, se queda fuera de los lectores de pantalla (va al lado del texto). */
export function Icono({ tipo, etiqueta }: Props & { etiqueta?: string }) {
  const relleno = CON_RELLENO.has(tipo);
  return (
    <svg
      viewBox="0 0 24 24"
      fill={relleno ? 'currentColor' : 'none'}
      stroke="currentColor"
      stroke-width={relleno ? 0 : 1.6}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={etiqueta ? undefined : 'true'}
      role={etiqueta ? 'img' : undefined}
      aria-label={etiqueta}
      focusable="false"
    >
      <path d={DIBUJOS[tipo]} />
    </svg>
  );
}
