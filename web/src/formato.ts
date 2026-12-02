// Cómo se enseñan los datos: los tamaños, las fechas, el orden y el icono de cada tipo de archivo. Todo son funciones
// puras, que es lo que se prueba en `pruebas/formato.prueba.ts`.

import type { Elemento } from './api';

export type TipoDeIcono =
  | 'carpeta'
  | 'pdf'
  | 'imagen'
  | 'texto'
  | 'documento'
  | 'hoja'
  | 'presentacion'
  | 'comprimido'
  | 'audio'
  | 'video'
  | 'codigo'
  | 'otro';

/** La extensión de un nombre, en minúscula y sin el punto. */
export function extensionDe(nombre: string): string {
  const punto = nombre.lastIndexOf('.');
  return punto > 0 ? nombre.slice(punto + 1).toLowerCase() : '';
}

const POR_EXTENSION: Record<string, TipoDeIcono> = {
  pdf: 'pdf',
  png: 'imagen',
  jpg: 'imagen',
  jpeg: 'imagen',
  gif: 'imagen',
  webp: 'imagen',
  avif: 'imagen',
  heic: 'imagen',
  svg: 'imagen',
  txt: 'texto',
  md: 'texto',
  rtf: 'texto',
  csv: 'hoja',
  doc: 'documento',
  docx: 'documento',
  odt: 'documento',
  pages: 'documento',
  xls: 'hoja',
  xlsx: 'hoja',
  ods: 'hoja',
  numbers: 'hoja',
  ppt: 'presentacion',
  pptx: 'presentacion',
  odp: 'presentacion',
  key: 'presentacion',
  zip: 'comprimido',
  tar: 'comprimido',
  gz: 'comprimido',
  bz2: 'comprimido',
  xz: 'comprimido',
  '7z': 'comprimido',
  rar: 'comprimido',
  mp3: 'audio',
  m4a: 'audio',
  wav: 'audio',
  flac: 'audio',
  ogg: 'audio',
  mp4: 'video',
  mov: 'video',
  mkv: 'video',
  webm: 'video',
  avi: 'video',
  ts: 'codigo',
  tsx: 'codigo',
  js: 'codigo',
  jsx: 'codigo',
  mjs: 'codigo',
  json: 'codigo',
  css: 'codigo',
  html: 'codigo',
  py: 'codigo',
  sh: 'codigo',
  rs: 'codigo',
  go: 'codigo',
  swift: 'codigo',
  nix: 'codigo',
  toml: 'codigo',
  yml: 'codigo',
  yaml: 'codigo',
};

/** De qué es un elemento, para su icono: una carpeta, o el tipo que diga su extensión. */
export function tipoDeIcono(elemento: { tipo: 'archivo' | 'carpeta'; titulo: string }): TipoDeIcono {
  if (elemento.tipo === 'carpeta') return 'carpeta';
  return POR_EXTENSION[extensionDe(elemento.titulo)] ?? 'otro';
}

/** El nombre que se le da a cada tipo, para los textos de accesibilidad. */
export const NOMBRE_DEL_TIPO: Record<TipoDeIcono, string> = {
  carpeta: 'Carpeta',
  pdf: 'PDF',
  imagen: 'Imagen',
  texto: 'Texto',
  documento: 'Documento',
  hoja: 'Hoja de cálculo',
  presentacion: 'Presentación',
  comprimido: 'Archivo comprimido',
  audio: 'Audio',
  video: 'Vídeo',
  codigo: 'Código',
  otro: 'Archivo',
};

/**
 * Lo que el servidor sirve en línea en la vista previa (`EN_LINEA` de `servidor/src/web.mjs`): PDF, texto y las imágenes
 * que el navegador pinta de verdad. Un SVG o un HEIC no están: el servidor los manda como descarga (415 en la vista
 * previa), así que aquí no se pintan como una imagen rota; se dice que se bajen.
 */
const SE_VEN_EN_LINEA = new Set(['pdf', 'txt', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif']);

/** Si la vista previa de este archivo la puede enseñar el navegador. Lo dice el servidor, no el icono. */
export function seVeEnLinea(titulo: string): boolean {
  return SE_VEN_EN_LINEA.has(extensionDe(titulo));
}

/** Un tamaño en la forma en que se lee (1024 → «1 KB»), con la coma decimal del español. */
export function formatearTamano(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const unidades = ['KB', 'MB', 'GB', 'TB'];
  let valor = bytes / 1024;
  let vuelta = 0;
  while (valor >= 1024 && vuelta < unidades.length - 1) {
    valor /= 1024;
    vuelta += 1;
  }
  const redondeado = valor >= 10 ? Math.round(valor) : Math.round(valor * 10) / 10;
  return `${String(redondeado).replace('.', ',')} ${unidades[vuelta]}`;
}

const FECHA_CORTA = new Intl.DateTimeFormat('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
const FECHA_LARGA = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** Un momento del contrato (ISO) como fecha corta; si no se entiende, un guion. */
export function formatearFecha(iso: string | null | undefined): string {
  if (!iso) return '—';
  const momento = new Date(iso);
  if (Number.isNaN(momento.getTime())) return '—';
  return FECHA_CORTA.format(momento);
}

/** La misma fecha con la hora, para los detalles. */
export function formatearFechaHora(iso: string | null | undefined): string {
  if (!iso) return '—';
  const momento = new Date(iso);
  if (Number.isNaN(momento.getTime())) return '—';
  return FECHA_LARGA.format(momento);
}

/** Cuándo se purga lo de la papelera, dicho de forma que sirva (no solo la fecha: cuánto queda). */
export function diasHasta(iso: string, ahora = Date.now()): number {
  const momento = new Date(iso).getTime();
  if (Number.isNaN(momento)) return 0;
  return Math.max(0, Math.ceil((momento - ahora) / (24 * 3600 * 1000)));
}

export type CampoDeOrden = 'nombre' | 'fecha' | 'tamano';
export type Sentido = 'asc' | 'desc';

/**
 * Ordena lo que hay en una carpeta: las carpetas siempre delante (como en cualquier explorador) y, dentro de cada
 * grupo, por el campo que se pida. Con los nombres, el orden es el de las personas: «archivo 2» va antes que
 * «archivo 10».
 */
export function ordenar<T extends Pick<Elemento, 'tipo' | 'titulo' | 'fecha' | 'tamano'>>(
  elementos: readonly T[],
  campo: CampoDeOrden = 'nombre',
  sentido: Sentido = 'asc',
): T[] {
  const comparar = (a: T, b: T): number => {
    if (a.tipo !== b.tipo) return a.tipo === 'carpeta' ? -1 : 1;
    let diferencia = 0;
    if (campo === 'nombre') diferencia = a.titulo.localeCompare(b.titulo, 'es', { numeric: true, sensitivity: 'base' });
    else if (campo === 'fecha') diferencia = (Date.parse(a.fecha) || 0) - (Date.parse(b.fecha) || 0);
    else diferencia = (a.tamano ?? -1) - (b.tamano ?? -1);
    if (diferencia !== 0) return sentido === 'asc' ? diferencia : -diferencia;
    // A igualdad, por nombre (si no, la lista baila entre pintadas).
    return a.titulo.localeCompare(b.titulo, 'es', { numeric: true, sensitivity: 'base' });
  };
  return [...elementos].sort(comparar);
}

/** La clave de la selección de un elemento: su ruta (única dentro de una carpeta). */
export const claveDe = (elemento: Pick<Elemento, 'ruta'>): string => elemento.ruta;
