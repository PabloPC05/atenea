// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

// Utilidades de formato, validación y rutas compartidas por las pantallas.

export const ALFABETO_CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Normaliza un código de emparejamiento como el contrato §4.2, o devuelve null si no vale. */
export function normalizarCodigoEmparejamiento(texto: string): string | null {
  let limpio = '';
  for (const caracter of texto) {
    if (/\s/.test(caracter) || caracter === '-') continue;
    const mayuscula = caracter.toUpperCase();
    const normal = mayuscula === 'I' || mayuscula === 'L' ? '1' : mayuscula === 'O' ? '0' : mayuscula;
    if (!ALFABETO_CROCKFORD.includes(normal)) return null;
    limpio += normal;
  }
  return limpio.length === 8 ? limpio : null;
}

/** Un código legible con guion en medio: ABCD-2345. */
export function codigoLegible(texto: string): string {
  const normalizado = normalizarCodigoEmparejamiento(texto) ?? texto.trim().toUpperCase();
  return normalizado.length === 8 ? `${normalizado.slice(0, 4)}-${normalizado.slice(4)}` : normalizado;
}

/** Convierte el texto de reglas de exclusión (una por línea) en lista, ignorando vacíos y comentarios. */
export function partirLineasIgnorar(texto: string): string[] {
  return texto
    .split(/\r?\n/)
    .map((linea) => linea.trim())
    .filter((linea) => linea.length > 0 && !linea.startsWith('#') && !linea.startsWith('//'));
}

export function formatearTamano(bytes?: number | null): string {
  if (bytes === undefined || bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const unidades = ['KB', 'MB', 'GB', 'TB'];
  let valor = bytes / 1024;
  let indice = 0;
  while (valor >= 1024 && indice < unidades.length - 1) {
    valor /= 1024;
    indice += 1;
  }
  return `${valor.toFixed(valor >= 10 ? 0 : 1)} ${unidades[indice]}`;
}

export function formatearFecha(iso?: string | null): string {
  if (!iso) return '—';
  const valor = new Date(iso);
  if (Number.isNaN(valor.getTime())) return iso;
  return valor.toLocaleString('es', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function nombreBase(ruta: string): string {
  const limpia = ruta.replace(/\/+$/, '');
  const pos = limpia.lastIndexOf('/');
  return pos >= 0 ? limpia.slice(pos + 1) : limpia;
}

export function rutaPadre(ruta: string): string {
  const limpia = ruta.replace(/^\/+|\/+$/g, '');
  const pos = limpia.lastIndexOf('/');
  return pos >= 0 ? limpia.slice(0, pos) : '';
}

export function unirRuta(carpeta: string, nombre: string): string {
  const base = carpeta.replace(/^\/+|\/+$/g, '');
  const hijo = nombre.replace(/^\/+|\/+$/g, '');
  return base ? `${base}/${hijo}` : hijo;
}

/** Valida la dirección del servidor como lo hace el cliente Rust (HTTPS o HTTP local). */
export function validarServidor(servidor: string): string | null {
  const limpio = servidor.trim();
  if (!limpio) return 'Escribe la dirección del servidor.';
  let url: URL;
  try {
    url = new URL(limpio);
  } catch {
    return 'La dirección no es una URL válida.';
  }
  const local = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname.toLowerCase());
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return 'La dirección tiene que ser https:// (o http:// en 127.0.0.1 para pruebas).';
  }
  return null;
}

/** Lee un archivo como base64 puro (sin la cabecera `data:`), para subirlo por Tauri. */
export async function archivoABase64(archivo: File): Promise<string> {
  const datos = new Uint8Array(await archivo.arrayBuffer());
  let binario = '';
  const trozo = 0x8000;
  for (let i = 0; i < datos.length; i += trozo) {
    binario += String.fromCharCode(...datos.subarray(i, i + trozo));
  }
  return btoa(binario);
}

/** Dispara una descarga en el navegador/webview a partir de base64. */
export function descargarBase64(nombre: string, tipo: string, base64: string): void {
  const binario = atob(base64);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i += 1) bytes[i] = binario.charCodeAt(i);
  const blob = new Blob([bytes], { type: tipo || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre || 'archivo';
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  URL.revokeObjectURL(url);
}
