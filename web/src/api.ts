// Los tipos de la API de Archivos (docs/API.md) y el cliente HTTP de la web: `fetch` del mismo origen, con la clave de
// idempotencia en las escrituras (contrato §5), y los errores del servidor tal y como vienen (`codigo` y `mensaje`).

/** La ruta de la API de Archivos: relativa y del mismo origen, como pide el contrato (§3). */
export const API = '/api/v1/archivos';

export type Elemento = {
  id: string | null;
  tipo: 'archivo' | 'carpeta';
  titulo: string;
  ruta: string;
  tamano: number | null;
  fecha: string;
  ruta_web?: string;
};

export type Listado = {
  carpeta: string;
  total: number;
  elementos: Elemento[];
  siguiente: string | null;
};

export type Documento = {
  id: string;
  tipo: 'archivo';
  titulo: string;
  ruta: string;
  tamano: number;
  fecha: string;
  /** El índice lo calcula aparte: hasta que pase, viene vacío. */
  sha256: string | null;
  en_papelera: boolean;
  ruta_web: string;
  cita: string;
};

export type Resultado = Documento & {
  resumen: string | null;
  en: 'nombre' | 'texto';
  ruta: string;
};

export type Busqueda = {
  total: number;
  resultados: Resultado[];
  siguiente: string | null;
};

export type TextoDeDocumento = {
  id: string;
  ruta: string;
  texto: string;
  total: number;
  desde: number;
  siguiente: number | null;
};

export type Enlace = {
  id: string;
  tipo: 'descarga' | 'subida';
  documento: string | null;
  ruta: string | null;
  carpeta: string | null;
  nombre: string | null;
  creado: string;
  caduca: string;
  usos: number;
  usos_hechos: number;
  revocado: string | null;
  usado: string | null;
  bytes: number | null;
  caducado: boolean;
  vivo: boolean;
  /** Solo al crearlo: la dirección con el token, que no se vuelve a enseñar. */
  url?: string;
};

export type Enlaces = { total: number; elementos: Enlace[]; siguiente: string | null };

export type ElementoDePapelera = {
  id: string;
  ruta: string;
  tipo: string;
  nombre: string;
  borrado: string;
  caduca: string;
  ruta_web?: string;
};

export type Papelera = { total: number; elementos: ElementoDePapelera[]; siguiente: string | null };

export type Usos = { id: string; documento: Documento; usos: unknown[]; nota: string };

export type Evento = { tipo: string; id: string | null; fecha: string; datos: Record<string, unknown> };

export type FalloDelServidor = { codigo: string; mensaje: string };

/** Un fallo de la API, con su código y su frase (y el estado HTTP, para saber si es un 401 o un 403). */
export class FalloApi extends Error {
  readonly estado: number;
  readonly codigo: string;

  constructor(estado: number, codigo: string, mensaje: string) {
    super(mensaje);
    this.name = 'FalloApi';
    this.estado = estado;
    this.codigo = codigo;
  }
}

/** Una clave de idempotencia nueva: una por acción del usuario (la misma si se reintenta). */
export function claveNueva(): string {
  const azar = globalThis.crypto?.randomUUID?.();
  return azar ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export type OpcionesDePeticion = {
  metodo?: string;
  /** Un cuerpo JSON. */
  cuerpo?: unknown;
  /** Un cuerpo tal cual (los trozos de una subida). */
  crudo?: Blob | ArrayBuffer | Uint8Array;
  /** Para cortar la petición (cancelar una subida). */
  senal?: AbortSignal;
  /** La clave de idempotencia, si quien llama quiere reutilizar una. */
  clave?: string;
};

/** Pide a la API y devuelve el JSON; si falla, lanza `FalloApi` con lo que diga el servidor. */
export async function pedir<T>(ruta: string, opciones: OpcionesDePeticion = {}): Promise<T> {
  const metodo = opciones.metodo ?? 'GET';
  const cabeceras: Record<string, string> = { accept: 'application/json' };
  let cuerpo: BodyInit | undefined;

  if (opciones.crudo !== undefined) {
    cabeceras['content-type'] = 'application/octet-stream';
    cuerpo = opciones.crudo as BodyInit;
  } else if (opciones.cuerpo !== undefined) {
    cabeceras['content-type'] = 'application/json';
    cuerpo = JSON.stringify(opciones.cuerpo);
  }
  // Toda escritura lleva su clave (§5): repetirla en 24 h devuelve lo mismo sin repetir el efecto.
  if (metodo !== 'GET' && metodo !== 'HEAD') cabeceras['idempotency-key'] = opciones.clave ?? claveNueva();

  let respuesta: Response;
  try {
    respuesta = await fetch(`${API}${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo, signal: opciones.senal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new FalloApi(0, 'sin_conexion', 'No se ha podido hablar con el servidor. ¿Sigue en pie?');
  }

  if (respuesta.status === 204) return undefined as T;
  const texto = await respuesta.text();
  let datos: unknown = null;
  if (texto.trim().length > 0) {
    try {
      datos = JSON.parse(texto);
    } catch {
      datos = null;
    }
  }

  if (!respuesta.ok) {
    const fallo = (datos as { error?: FalloDelServidor } | null)?.error;
    throw new FalloApi(
      respuesta.status,
      fallo?.codigo ?? 'error_desconocido',
      fallo?.mensaje ?? `El servidor ha contestado ${respuesta.status}.`,
    );
  }
  return datos as T;
}

/** Lo que hay en una carpeta (carpetas primero, luego por nombre; el servidor ya lo ordena así). */
export function listarCarpeta(carpeta: string, despues: string | null = null): Promise<Listado> {
  const consulta = new URLSearchParams({ carpeta, limite: '200' });
  if (despues !== null) consulta.set('despues', despues);
  return pedir<Listado>(`/archivos?${consulta.toString()}`);
}

/** Busca por nombre y por el texto de los documentos (§7). */
export function buscar(consulta: string, despues: string | null = null, carpeta = ''): Promise<Busqueda> {
  const parametros = new URLSearchParams({ q: consulta, limite: '200' });
  if (despues !== null) parametros.set('despues', despues);
  if (carpeta !== '') parametros.set('en', carpeta);
  return pedir<Busqueda>(`/buscar?${parametros.toString()}`);
}

/** El ID de una ruta (con sus datos): sirve también para saber si una ruta es un archivo y cuál es su ID. */
export function documentoPorRuta(ruta: string): Promise<Documento> {
  return pedir<Documento>(`/id?${new URLSearchParams({ ruta }).toString()}`);
}

/** Un documento por su ID, con la cita de la memoria (§6). */
export function documentoPorId(id: string): Promise<Documento> {
  return pedir<Documento>(`/resolver/${encodeURIComponent(id)}`);
}

/** El texto de un documento (los PDF también: el servidor los convierte). */
export function textoDeDocumento(id: string, max = 100_000): Promise<TextoDeDocumento> {
  return pedir<TextoDeDocumento>(`/leer?${new URLSearchParams({ id, max: String(max) }).toString()}`);
}

/** Qué notas de la memoria lo citan (hoy viene vacío: lo llenará la memoria). */
export function usosDeDocumento(id: string): Promise<Usos> {
  return pedir<Usos>(`/usos/${encodeURIComponent(id)}`);
}

/** Los enlaces para compartir (los del sujeto que llama). */
export function listarEnlaces(): Promise<Enlaces> {
  return pedir<Enlaces>('/compartir?limite=200');
}

/** Crea un enlace: `caduca` en segundos (7 días por defecto) y `usos` (1 por defecto). */
export function crearEnlace(datos: { id?: string; ruta?: string; caduca?: number; usos?: number }): Promise<Enlace> {
  return pedir<Enlace>('/compartir', { metodo: 'POST', cuerpo: datos });
}

/** Revoca un enlace: la siguiente petición ya no vale. */
export function revocarEnlace(id: string): Promise<Enlace> {
  return pedir<Enlace>(`/compartir/${encodeURIComponent(id)}`, { metodo: 'DELETE' });
}

/** La papelera: lo que hay y cuándo se purga. */
export function verPapelera(despues: string | null = null): Promise<Papelera> {
  const consulta = new URLSearchParams({ limite: '200' });
  if (despues !== null) consulta.set('despues', despues);
  return pedir<Papelera>(`/papelera?${consulta.toString()}`);
}

/** Lo que se puede hacer con archivos y carpetas (§5.2). Todas piden el permiso `gestionar`. */
export const escrituras = {
  crearCarpeta: (carpeta: string, nombre: string) => pedir<{ ruta: string }>('/carpetas', { metodo: 'POST', cuerpo: { carpeta, nombre } }),
  mover: (datos: { id?: string; ruta?: string; carpeta?: string; nombre?: string }) =>
    pedir<{ ruta: string; id: string | null }>('/mover', { metodo: 'POST', cuerpo: datos }),
  copiar: (datos: { id?: string; ruta?: string; carpeta?: string; nombre?: string }) =>
    pedir<{ ruta: string }>('/copiar', { metodo: 'POST', cuerpo: datos }),
  aLaPapelera: (datos: { id?: string; ruta?: string }) => pedir<{ ruta: string }>('/papelera', { metodo: 'POST', cuerpo: datos }),
  recuperar: (id: string) => pedir<{ ruta: string }>('/recuperar', { metodo: 'POST', cuerpo: { id } }),
};

/** La dirección de los bytes de un documento (para descargarlo). */
export function urlDeDescarga(id: string): string {
  return `${API}/descargar?${new URLSearchParams({ id }).toString()}`;
}

/**
 * La dirección de la vista previa: el servidor la sirve en línea (PDF e imágenes), que es lo que puede enseñar el
 * navegador sin ejecutar nada. Va por la web (`/<app>/ver/<id>`), no por la API.
 */
export function urlDeVistaPrevia(id: string, prefijoWeb: string): string {
  return `${prefijoWeb}/ver/${encodeURIComponent(id)}`;
}

/**
 * Los eventos en vivo (§8). Mientras la pestaña está abierta, cada evento avisa para refrescar lo que se está viendo;
 * `EventSource` reconecta solo y manda `Last-Event-ID`, así que no se pierde nada.
 */
export function escucharEventos(alEvento: (evento: Evento) => void): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  const fuente = new EventSource(`${API}/eventos`);
  fuente.onmessage = (mensaje: MessageEvent<string>) => {
    try {
      alEvento(JSON.parse(mensaje.data) as Evento);
    } catch {
      // Un evento que no se entiende no rompe la web: se ignora.
    }
  };
  return () => fuente.close();
}
