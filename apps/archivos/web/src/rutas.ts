// Las rutas de la web: todo cuelga de `/<app>/` y la dirección del navegador cambia al navegar, para que un enlace a
// una carpeta o a un archivo se pueda recargar y compartir. La web nunca sabe su dominio.

/** Las vistas que no son una carpeta. */
const VISTAS = ['recientes', 'compartidos', 'papelera'] as const;
export type VistaEspecial = (typeof VISTAS)[number];

export type Vista =
  | { tipo: 'carpeta'; carpeta: string }
  | { tipo: 'ruta'; ruta: string }
  | { tipo: VistaEspecial };

/**
 * El prefijo con el que la sirve la puerta: el `<base href>` que pone el servidor en el index.html. Sin él (en
 * desarrollo, con `npm run dev`), la web vive en la raíz.
 */
export function prefijo(): string {
  const base = document.baseURI;
  // En las pruebas (o si alguien abre el HTML sin servidor) no hay dirección: se queda en la raíz.
  if (!base.startsWith('http')) return '';
  const camino = new URL(base).pathname.replace(/\/+$/, '');
  return camino === '/' ? '' : camino;
}

/** Decodifica un trozo de la ruta; si viene mal, se queda como está (no se rompe la página por una URL rara). */
function decodificar(trozo: string): string {
  try {
    return decodeURIComponent(trozo);
  } catch {
    return trozo;
  }
}

/** La vista que pide una dirección (`/archivos/Proyectos?q=tasa`), y su búsqueda. */
export function parsear(pathname: string, buscar: string): { vista: Vista; consulta: string } {
  const p = prefijo();
  let relativa = pathname;
  if (p !== '' && (relativa === p || relativa.startsWith(`${p}/`))) relativa = relativa.slice(p.length);
  relativa = relativa.replace(/^\/+/, '');

  const consulta = new URLSearchParams(buscar).get('q') ?? '';
  const trozos = relativa.split('/').filter((trozo) => trozo.length > 0).map(decodificar);
  if (trozos.length === 0) return { vista: { tipo: 'carpeta', carpeta: '' }, consulta };
  if (trozos.length === 1 && (VISTAS as readonly string[]).includes(trozos[0] as string)) {
    return { vista: { tipo: trozos[0] as VistaEspecial }, consulta };
  }
  return { vista: { tipo: 'ruta', ruta: trozos.join('/') }, consulta };
}


/** El espacio que pide la dirección (`?espacio=proyectos`), o vacío para la bóveda principal. */
export function espacioDe(buscar: string): string {
  return (new URLSearchParams(buscar).get('espacio') ?? '').trim();
}

/**
 * La dirección de una carpeta (o un archivo) de un espacio: la misma ruta de siempre, con `?espacio=` cuando no es la
 * bóveda principal. La bóveda no ensucia nunca la dirección.
 */
export function urlDeEspacio(espacio: string, ruta = ''): string {
  const base = urlDeCarpeta(ruta);
  if (espacio === '' || espacio === 'boveda') return base;
  const separador = base.includes('?') ? '&' : '?';
  return `${base}${separador}espacio=${encodeURIComponent(espacio)}`;
}

/** La dirección de una carpeta (o de un archivo: dentro de una carpeta, una ruta). */
export function urlDeCarpeta(carpeta: string): string {
  const p = prefijo();
  if (carpeta === '') return `${p}/`;
  return `${p}/${carpeta.split('/').map(encodeURIComponent).join('/')}`;
}

/** La dirección de una vista que no es una carpeta. */
export function urlDeVista(vista: VistaEspecial): string {
  return `${prefijo()}/${vista}`;
}

/** La misma dirección, con la búsqueda puesta (los resultados se ven en la misma vista). */
export function conBusqueda(url: string, consulta: string): string {
  const limpia = consulta.trim();
  return limpia === '' ? url : `${url}?q=${encodeURIComponent(limpia)}`;
}

/**
 * Navega sin recargar: cambia la dirección y avisa a la aplicación, que vuelve a leerla. Con la tecla de atrás del
 * navegador pasa lo mismo (su `popstate`).
 */
export function ir(url: string): void {
  if (url === `${window.location.pathname}${window.location.search}`) return;
  window.history.pushState({}, '', url);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** El nombre de la última parte de una ruta («tasa.pdf» en «Proyectos/tasa.pdf»). */
export function nombreDe(ruta: string): string {
  const trozos = ruta.split('/');
  return trozos[trozos.length - 1] ?? ruta;
}

/** La carpeta que contiene una ruta ("" si está en la raíz). */
export function carpetaDe(ruta: string): string {
  const trozos = ruta.split('/');
  trozos.pop();
  return trozos.join('/');
}
