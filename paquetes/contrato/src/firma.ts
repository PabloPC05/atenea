import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * La firma de la puerta hacia las apps (contrato §4.4).
 *
 * La puerta firma la petición tal y como la recibe la app (con el prefijo de la app ya quitado) y la app la
 * comprueba con la misma cadena canónica:
 *
 *   <método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>
 *
 * Este módulo es la única implementación: lo usan la puerta, las apps y la batería de conformidad, para que
 * no se separen.
 */

/** Cabeceras con las que la puerta dice quién llama. */
export const CABECERAS_FIRMA = {
  sujeto: 'x-atenea-sujeto',
  permisos: 'x-atenea-permisos',
  hora: 'x-atenea-hora',
  firma: 'x-atenea-firma',
} as const;

/** Margen aceptado entre la hora de la puerta y la de la app (contrato §4.4: 30 s). */
export const VENTANA_FIRMA_MS = 30_000;

/** Los permisos del contrato, de menor a mayor. */
export const PERMISOS = ['leer', 'enviar', 'gestionar'] as const;
export type Permiso = (typeof PERMISOS)[number];

export type PeticionFirmable = {
  /** Método HTTP. Se normaliza a mayúsculas. */
  metodo: string;
  /** Ruta con consulta, tal y como se firma (la que ve la app). */
  ruta: string;
  /** `sesion:<id>`, `dispositivo:<id>`, `agente:<id>` o `anonimo`. */
  sujeto: string;
  /** Permisos, o bien como lista o bien como el valor literal de la cabecera. */
  permisos: string | readonly string[];
  /** Epoch en milisegundos. */
  hora: number;
  cuerpo: Buffer | Uint8Array | string;
};

export type ClaveFirma = Buffer | Uint8Array | string;

export type MotivoFirmaInvalida = 'sin_firma' | 'firma_invalida' | 'fuera_de_plazo';

export type ResultadoVerificacion =
  | { ok: true }
  | { ok: false; codigo: MotivoFirmaInvalida; mensaje: string };

function aBuffer(valor: Buffer | Uint8Array | string): Buffer {
  if (typeof valor === 'string') return Buffer.from(valor, 'utf8');
  if (Buffer.isBuffer(valor)) return valor;
  return Buffer.from(valor);
}

/** sha256 del cuerpo, en hex minúscula. Un cuerpo vacío tiene su propio hash, no es la cadena vacía. */
export function huellaCuerpo(cuerpo: Buffer | Uint8Array | string): string {
  return createHash('sha256').update(aBuffer(cuerpo)).digest('hex');
}

/**
 * Los permisos en el orden del contrato (`leer,enviar,gestionar`), sin espacios.
 * `gestionar` implica los otros dos y `enviar` implica `leer`, así que se expanden.
 */
export function permisosCanonicos(permisos: readonly string[]): string {
  const conjunto = new Set(permisos.map((p) => p.trim().toLowerCase()).filter((p) => p.length > 0));
  if (conjunto.has('gestionar')) {
    conjunto.add('enviar');
    conjunto.add('leer');
  }
  if (conjunto.has('enviar')) conjunto.add('leer');
  return PERMISOS.filter((p) => conjunto.has(p)).join(',');
}

/** El valor de la cabecera `X-Atenea-Permisos`, tal y como se firma. */
export function valorPermisos(permisos: string | readonly string[]): string {
  return typeof permisos === 'string' ? permisos : permisosCanonicos(permisos);
}

/** ¿El sujeto y los permisos permiten esta acción? `gestionar` incluye `enviar`, que incluye `leer`. */
export function tienePermiso(permisos: string | readonly string[], necesario: Permiso): boolean {
  const valor = valorPermisos(permisos);
  if (valor.length === 0) return false;
  const conjunto = new Set(permisosCanonicos(valor.split(',')).split(',').filter((p) => p.length > 0));
  return conjunto.has(necesario);
}

/** La cadena canónica que se firma. */
export function cadenaCanonica(peticion: PeticionFirmable): string {
  return [
    peticion.metodo.toUpperCase(),
    peticion.ruta,
    peticion.sujeto,
    valorPermisos(peticion.permisos),
    String(peticion.hora),
    huellaCuerpo(peticion.cuerpo),
  ].join('\n');
}

/** HMAC-SHA256 en hex minúscula de la cadena canónica. */
export function firmarPeticion(peticion: PeticionFirmable, clave: ClaveFirma): string {
  return createHmac('sha256', aBuffer(clave)).update(cadenaCanonica(peticion), 'utf8').digest('hex');
}

/**
 * Comprueba la firma de una petición recibida en la app: primero la ventana de tiempo, luego el HMAC.
 * Devuelve el motivo para que la app pueda contestar 401 con un mensaje útil.
 */
export function verificarFirma(
  peticion: PeticionFirmable & { firma: string | undefined },
  clave: ClaveFirma,
  opciones: { ahora?: number; ventanaMs?: number } = {},
): ResultadoVerificacion {
  const ahora = opciones.ahora ?? Date.now();
  const ventanaMs = opciones.ventanaMs ?? VENTANA_FIRMA_MS;
  const firma = (peticion.firma ?? '').trim().toLowerCase();

  if (firma.length === 0) {
    return { ok: false, codigo: 'sin_firma', mensaje: 'Falta la cabecera X-Atenea-Firma.' };
  }
  if (!Number.isFinite(peticion.hora) || Math.abs(ahora - peticion.hora) > ventanaMs) {
    return {
      ok: false,
      codigo: 'fuera_de_plazo',
      mensaje: `La hora de la firma no está dentro de ${Math.round(ventanaMs / 1000)} s.`,
    };
  }
  if (!/^[0-9a-f]+$/.test(firma) || firma.length !== 64) {
    return { ok: false, codigo: 'firma_invalida', mensaje: 'La firma no tiene la forma de un HMAC-SHA256 en hex.' };
  }
  const esperada = Buffer.from(firmarPeticion(peticion, clave), 'hex');
  const recibida = Buffer.from(firma, 'hex');
  if (esperada.length !== recibida.length || !timingSafeEqual(esperada, recibida)) {
    return { ok: false, codigo: 'firma_invalida', mensaje: 'La firma no corresponde a la petición.' };
  }
  return { ok: true };
}

/**
 * Las cabeceras firmadas, listas para mandar a la app. Lo usan la puerta, el servidor de juguete y la
 * batería de conformidad: si alguien cambia la cadena canónica, cambia en un solo sitio.
 */
export function cabecerasFirmadas(
  peticion: Omit<PeticionFirmable, 'hora'> & { hora?: number },
  clave: ClaveFirma,
): Record<string, string> {
  const hora = peticion.hora ?? Date.now();
  const completa: PeticionFirmable = { ...peticion, hora };
  return {
    'X-Atenea-Sujeto': completa.sujeto,
    'X-Atenea-Permisos': valorPermisos(completa.permisos),
    'X-Atenea-Hora': String(hora),
    'X-Atenea-Firma': firmarPeticion(completa, clave),
  };
}

/** Lee las cuatro cabeceras de una petición HTTP (sin importar mayúsculas). */
export function peticionDesdeCabeceras(
  metodo: string,
  ruta: string,
  cabeceras: Headers | Record<string, string | string[] | undefined>,
  cuerpo: Buffer | Uint8Array | string,
): PeticionFirmable & { firma: string | undefined } {
  const leer = (nombre: string): string | undefined => {
    if (cabeceras instanceof Headers) return cabeceras.get(nombre) ?? undefined;
    const buscada = nombre.toLowerCase();
    for (const [clave, valor] of Object.entries(cabeceras)) {
      if (clave.toLowerCase() !== buscada) continue;
      if (Array.isArray(valor)) return valor[0];
      return valor;
    }
    return undefined;
  };
  const horaTexto = leer(CABECERAS_FIRMA.hora) ?? '';
  return {
    metodo,
    ruta,
    sujeto: leer(CABECERAS_FIRMA.sujeto) ?? '',
    permisos: leer(CABECERAS_FIRMA.permisos) ?? '',
    hora: Number.parseInt(horaTexto, 10),
    cuerpo,
    firma: leer(CABECERAS_FIRMA.firma),
  };
}
