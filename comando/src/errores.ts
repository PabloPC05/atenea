// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Fallos del comando y códigos de salida. Los códigos son parte de la interfaz: los usan los agentes para decidir qué
// hacer (reintentar, pedir permiso, avisar). No se cambian sin decirlo en el README y en el contrato.

export const CODIGOS = {
	/** Todo bien. */
	bien: 0,
	/** La puerta contestó con un error que no es de permiso, de red ni de uso (400, 409, 500…). */
	fallo: 1,
	/** Mal los argumentos: opción desconocida, falta el texto o el destino. */
	uso: 2,
	/** Falta configuración: `ATENEA_URL`, la clave, el archivo de la CA, permisos del archivo de clave… */
	configuracion: 3,
	/** 401: la clave no vale (revocada, caducada o mal copiada). */
	no_autorizado: 4,
	/** 403: la clave no tiene el permiso que pide la orden. */
	permiso: 5,
	/** 404: no existe lo que se pide. */
	no_encontrado: 6,
	/** No se pudo hablar con la puerta: sin conexión, TLS, plazo agotado. */
	red: 7,
	/** Hacía falta `--si` y no estaba: no se hizo nada. */
	sin_confirmar: 8,
	/** 429: demasiadas peticiones. */
	demasiadas: 9
} as const;

/** Un fallo con su mensaje para la persona y el código de salida que le toca. */
export class Fallo extends Error {
	readonly codigo: number;
	/** Lo que dijo la puerta, si dijo algo (para `--json` y para quien llame al MCP). */
	readonly detalle: unknown;

	constructor(mensaje: string, codigo: number = CODIGOS.fallo, detalle?: unknown) {
		super(mensaje);
		this.name = "Fallo";
		this.codigo = codigo;
		this.detalle = detalle;
	}
}

/** El código de salida que toca por un estado HTTP. */
export function codigoDeEstado(estado: number): number {
	if (estado === 401) return CODIGOS.no_autorizado;
	if (estado === 403) return CODIGOS.permiso;
	if (estado === 404) return CODIGOS.no_encontrado;
	if (estado === 429) return CODIGOS.demasiadas;
	return CODIGOS.fallo;
}

/** El cuerpo de error del contrato (§5): `{ "error": { "codigo", "mensaje" } }`. Saca un mensaje en una línea. */
export function mensajeDeError(datos: unknown, estado: number): { codigo: string; mensaje: string } {
	const error = (datos as { error?: { codigo?: unknown; mensaje?: unknown } } | undefined)?.error;
	const codigo = typeof error?.codigo === "string" && error.codigo ? error.codigo : "error";
	const mensaje = typeof error?.mensaje === "string" && error.mensaje ? error.mensaje : "";
	return { codigo, mensaje: mensaje || `la puerta contestó ${estado}` };
}
