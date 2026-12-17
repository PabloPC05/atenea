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

/** Lo último que se ha tocado en cualquier carpeta: solo documentos vivos, del más reciente al más antiguo. */
export type Recientes = { total: number; elementos: Documento[]; siguiente: string | null };

/** La ruta de la memoria (§3): la puerta la reparte como las demás apps, y sin ella no hay usos que mirar. */
export const MEMORIA = '/api/v1/memoria';

/** La cita de un documento en una nota de la memoria (contrato §6). */
export type UsoDeMemoria = {
  /** La nota que lo cita, por su ruta en la memoria (`temas/proyectos.md`). */
  nota: string;
  titulo: string;
  /** La línea (1-based) donde está la cita. */
  linea: number;
  texto: string;
  cita: string;
};

/**
 * Los usos de un documento: qué notas de la memoria lo citan (§6, contrato v0.6). Los da **la memoria**
 * (`GET /api/v1/memoria/usos/<id>`), no Archivos: las notas no las ve Archivos. Sin memoria se dice, y la web sigue.
 */
export type Usos = {
  usos: UsoDeMemoria[];
  /** `true` si la memoria no está instalada o no ha contestado: entonces no se sabe, y se dice. */
  sinMemoria: boolean;
};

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

/** Pide a la API de Archivos y devuelve el JSON; si falla, lanza `FalloApi` con lo que diga el servidor. */
export function pedir<T>(ruta: string, opciones: OpcionesDePeticion = {}): Promise<T> {
  return pedirA<T>(API, ruta, opciones);
}

/**
 * Lo mismo, contra el prefijo de otra app de la suite (`/api/v1/memoria/…`, contrato §3): la puerta las reparte igual,
 * y la web no sabe su dominio.
 */
async function pedirA<T>(base: string, ruta: string, opciones: OpcionesDePeticion = {}): Promise<T> {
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
    respuesta = await fetch(`${base}${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo, signal: opciones.senal });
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

/**
 * Qué notas de la memoria citan un documento (§6, v0.6). La memoria es opcional: si no está instalada (404) o no
 * contesta (502, 504), se devuelve `sinMemoria` y la web lo dice sin romperse. Un 401 se deja salir: es que no hay
 * sesión, y de eso se encarga `alPerderLaSesion`.
 */
export async function usosDeDocumento(id: string): Promise<Usos> {
  try {
    const datos = await pedirA<{ usos?: UsoDeMemoria[] }>(MEMORIA, `/usos/${encodeURIComponent(id)}`);
    return { usos: Array.isArray(datos?.usos) ? datos.usos : [], sinMemoria: false };
  } catch (error) {
    if (error instanceof FalloApi && error.estado === 401) throw error;
    return { usos: [], sinMemoria: true };
  }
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

/** Los documentos vivos por fecha de modificación, el más reciente primero. */
export function listarRecientes(despues: string | null = null): Promise<Recientes> {
  const consulta = new URLSearchParams({ limite: '200' });
  if (despues !== null) consulta.set('despues', despues);
  return pedir<Recientes>(`/recientes?${consulta.toString()}`);
}

/** Vacía la papelera de una vez: borrado definitivo de todo lo que hay en ella. */
export function vaciarPapelera(): Promise<{ eliminados: number }> {
  return pedir<{ eliminados: number }>('/papelera', { metodo: 'DELETE' });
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


// --- los espacios de trabajo y sus perfiles/sincronización ------------------------------------------------------

/** Un espacio de trabajo: la bóveda principal o una raíz adicional configurada en el servidor. */
export type Espacio = {
  id: string;
  nombre: string;
  indexarIds: boolean;
  soloLectura: boolean;
};

/** Una entrada al listar una carpeta de un espacio. */
export type EntradaDeEspacio = {
  nombre: string;
  ruta: string;
  tipo: 'archivo' | 'carpeta';
  tamano: number | null;
  modificado: string;
};

export type ListadoDeEspacio = {
  espacio: string;
  ruta: string;
  entradas: EntradaDeEspacio[];
};

export type PerfilDeSincronizacion = {
  dispositivo_id: string;
  espacio_id: string;
  espacio: string;
  activo: boolean;
  ignorar: string[];
  ignorar_json: string;
  solo_lectura: boolean;
  actualizado_en: string;
};

/** Los espacios configurados, con la bóveda principal siempre la primera. */
export async function listarEspacios(): Promise<Espacio[]> {
  const datos = await pedir<{ espacios?: Espacio[] }>('/espacios');
  return Array.isArray(datos?.espacios) ? datos.espacios : [];
}

/** Lo que hay en una carpeta de un espacio. */
export function listarEspacio(espacio: string, ruta = ''): Promise<ListadoDeEspacio> {
  const consulta = new URLSearchParams();
  if (ruta !== '') consulta.set('ruta', ruta);
  const texto = consulta.toString();
  return pedir<ListadoDeEspacio>(`/espacios/${encodeURIComponent(espacio)}/listar${texto ? `?${texto}` : ''}`);
}

/** Crea una carpeta dentro de un espacio (con sus padres si faltan). */
export function crearCarpetaEnEspacio(espacio: string, ruta: string): Promise<{ ruta: string }> {
  return pedir<{ ruta: string }>(`/espacios/${encodeURIComponent(espacio)}/carpeta`, { metodo: 'POST', cuerpo: { ruta } });
}

/** Sube un archivo a una ruta exacta de un espacio. */
export function subirAEspacio(espacio: string, ruta: string, archivo: Blob): Promise<{ ruta: string; tamano: number }> {
  return pedir<{ ruta: string; tamano: number }>(
    `/espacios/${encodeURIComponent(espacio)}/subir?${new URLSearchParams({ ruta }).toString()}`,
    { metodo: 'PUT', crudo: archivo },
  );
}

/** La dirección de descarga de un archivo de un espacio. */
export function urlDeDescargaDeEspacio(espacio: string, ruta: string): string {
  return `${API}/espacios/${encodeURIComponent(espacio)}/descargar?${new URLSearchParams({ ruta }).toString()}`;
}

/** Los perfiles de sincronización (todos si quien llama puede gestionar, o los de un dispositivo). */
export function listarPerfilesDeSincronizacion(dispositivo: string | null = null): Promise<{ perfiles: PerfilDeSincronizacion[] }> {
  const consulta = dispositivo ? `?${new URLSearchParams({ dispositivo }).toString()}` : '';
  return pedir<{ perfiles: PerfilDeSincronizacion[] }>(`/sync/perfiles${consulta}`);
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
