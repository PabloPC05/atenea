// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El manejador de MCP: JSON-RPC 2.0 con `initialize`, `tools/list` y `tools/call`, que son las tres cosas que un cliente
// de MCP necesita para usar Atenea. Sin dependencias: el protocolo es pequeño y aquí está lo que se usa, con las versiones
// que hablan los clientes de hoy (2025-06-18).

import { Cliente, sinPermisos } from "../../comando/src/cliente.ts";
import { CODIGOS, Fallo } from "../../comando/src/errores.ts";
import { ejecutarAccion, type Resultado } from "../../comando/src/capacidades.ts";
import { entradaDe, herramientas, permitePermiso, type Herramienta } from "./herramientas.ts";

export const VERSION_PROTOCOLO = "2025-06-18";
export const NOMBRE_SERVIDOR = "atenea";
export const VERSION = "0.1.0";

export type Mensaje = {
	jsonrpc?: string;
	id?: string | number | null;
	method?: string;
	params?: unknown;
};

export type Respuesta = {
	jsonrpc: "2.0";
	id: string | number | null;
	result?: unknown;
	error?: { code: number; message: string; data?: unknown };
};

const CODIGOS_JSONRPC = {
	metodoDesconocido: -32601,
	parametrosInvalidos: -32602,
	peticionInvalida: -32600,
	errorInterno: -32603,
	jsonInvalido: -32700
} as const;

export type Manejador = {
	/** Las herramientas que se ofrecen a esta clave (para probar y para enseñar). */
	readonly herramientas: Herramienta[];
	/** Los permisos que la puerta dijo de la clave; `undefined` si no los dice. */
	readonly permisos: string[] | undefined;
	manejar: (mensaje: Mensaje) => Promise<Respuesta | undefined>;
};

/**
 * Prepara el manejador: pregunta a la puerta quién es la clave y con qué permisos, para no ofrecer lo que no puede hacer.
 * Los permisos se vuelven a preguntar en cada `tools/list`: si el dueño los cambia o revoca la clave, las herramientas que
 * se ofrecen cambian sin reiniciar el servidor. Si la puerta no los dice (404, un 500, un 429) o no contesta, se ofrecen
 * todas y decide ella con su 403.
 */
export async function crearManejador(cliente: Cliente, opciones: { version?: string } = {}): Promise<Manejador> {
	let permisos: string[] | undefined;
	let disponibles: Herramienta[] = [];

	async function refrescar(): Promise<Herramienta[]> {
		try {
			permisos = (await cliente.permisos({ refrescar: true })).permisos;
		} catch (error) {
			if (!sinPermisos(error)) throw error;
			permisos = undefined;
		}
		disponibles = herramientas(permisos);
		return disponibles;
	}

	await refrescar();
	const version = opciones.version ?? VERSION;

	async function llamar(nombre: unknown, argumentos: unknown): Promise<Respuesta["result"]> {
		if (typeof nombre !== "string") {
			throw new Fallo("falta el nombre de la herramienta", CODIGOS.uso);
		}
		const herramienta = disponibles.find((candidata) => candidata.nombre === nombre);
		if (!herramienta) {
			const hay = disponibles.map((candidata) => candidata.nombre).join(", ");
			throw new Fallo(`no existe la herramienta «${nombre}». Hay: ${hay}`, CODIGOS.uso);
		}
		const accion = herramienta.accion;
		const datos = argumentos !== null && typeof argumentos === "object" ? (argumentos as Record<string, unknown>) : {};

		// Lo mismo que `--si` en el comando: lo destructivo o lo que sale fuera no se hace sin decirlo.
		if (accion.confirma && datos.simular !== true && datos.confirmar !== true) {
			throw new Fallo(
				`no se hizo nada: «${accion.clave}» ${accion.confirma}. Repite con "confirmar": true si es lo que quieres (o "simular": true para verlo sin hacerlo)`,
				CODIGOS.sin_confirmar
			);
		}
		if (accion.permiso !== "ninguno" && !permitePermiso(permisos, accion.permiso)) {
			throw new Fallo(`la clave no tiene el permiso «${accion.permiso}», que es el que pide «${accion.clave}»`, CODIGOS.permiso);
		}

		const entrada = entradaDe(accion, datos);
		const resultado: Resultado = await ejecutarAccion(accion, cliente, entrada, {
			simular: datos.simular === true,
			...(typeof datos.clave_idempotencia === "string" ? { claveIdempotencia: datos.clave_idempotencia } : {})
		});

		const texto = resultado.lineas.join("\n");
		const contenido: Record<string, unknown> = {
			content: [{ type: "text", text: texto || "(sin resultados)" }],
			isError: false
		};
		// `structuredContent` tiene que ser un objeto; si no lo es, el dato va en el texto y ya está.
		if (resultado.datos !== null && typeof resultado.datos === "object" && !Array.isArray(resultado.datos)) {
			contenido.structuredContent = resultado.datos;
		}
		if (resultado.avisos?.length) {
			contenido.content = [...(contenido.content as unknown[]), ...resultado.avisos.map((aviso) => ({ type: "text", text: `aviso: ${aviso}` }))];
		}
		return contenido;
	}

	async function manejar(mensaje: Mensaje): Promise<Respuesta | undefined> {
		const id = mensaje.id ?? null;
		const esNotificacion = mensaje.id === undefined;
		const responder = (result: unknown): Respuesta => ({ jsonrpc: "2.0", id, result });
		const fallar = (code: number, message: string, data?: unknown): Respuesta => ({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } });

		if (mensaje.jsonrpc !== undefined && mensaje.jsonrpc !== "2.0") {
			return fallar(CODIGOS_JSONRPC.peticionInvalida, "esto no es JSON-RPC 2.0");
		}

		switch (mensaje.method) {
			case "initialize": {
				const pedido = (mensaje.params ?? {}) as { protocolVersion?: unknown; clientInfo?: { name?: unknown } };
				void pedido;
				return responder({
					protocolVersion: VERSION_PROTOCOLO,
					capabilities: { tools: { listChanged: false } },
					serverInfo: { name: NOMBRE_SERVIDOR, version },
					instructions:
						"Atenea: busca y lee en el correo, los archivos y la memoria de la instalación. Todas las herramientas hablan con la puerta y respetan los permisos de la clave."
				});
			}
			case "notifications/initialized":
			case "notifications/cancelled":
				return undefined;
			case "ping":
				return esNotificacion ? undefined : responder({});
			case "tools/list": {
				// Los permisos de la clave pueden haber cambiado: se preguntan otra vez antes de ofrecer nada. Si la puerta
				// contesta que la clave no vale (401) o que no puede (403), se dice con un error de JSON-RPC y el servidor
				// sigue: dejar que la promesa se rechace aquí mataría el proceso, que atiende a más clientes.
				let actuales: Herramienta[];
				try {
					actuales = await refrescar();
				} catch (error) {
					const fallo = error instanceof Fallo ? error : new Fallo((error as Error).message ?? "fallo", CODIGOS.fallo);
					return fallar(CODIGOS_JSONRPC.errorInterno, `no pude preguntar los permisos de la clave: ${fallo.message}`, {
						"atenea/codigo": fallo.codigo
					});
				}
				return responder({
					tools: actuales.map((herramienta) => ({
						name: herramienta.nombre,
						description: herramienta.descripcion,
						inputSchema: herramienta.esquema
					}))
				});
			}
			case "tools/call": {
				const parametros = (mensaje.params ?? {}) as { name?: unknown; arguments?: unknown };
				try {
					const contenido = await llamar(parametros.name, parametros.arguments);
					return responder(contenido);
				} catch (error) {
					// Un error de la herramienta no es un error de JSON-RPC: se cuenta y se marca `isError` (así lo esperan los clientes).
					const fallo = error instanceof Fallo ? error : new Fallo((error as Error).message ?? "fallo", CODIGOS.fallo);
					return responder({
						content: [{ type: "text", text: fallo.message }],
						isError: true,
						_meta: { "atenea/codigo": fallo.codigo }
					});
				}
			}
			default:
				if (esNotificacion) return undefined;
				return fallar(CODIGOS_JSONRPC.metodoDesconocido, `no conozco «${String(mensaje.method)}»: aquí hay initialize, tools/list, tools/call y ping`);
		}
	}

	return {
		get herramientas() {
			return disponibles;
		},
		get permisos() {
			return permisos;
		},
		manejar
	};
}

/** Un mensaje de JSON-RPC que llegó mal (JSON roto, o cualquier cosa que no sea un objeto). */
export function respuestaInvalida(motivo: string, id: string | number | null = null): Respuesta {
	return { jsonrpc: "2.0", id, error: { code: CODIGOS_JSONRPC.jsonInvalido, message: motivo } };
}

/** Un fallo que no es culpa del mensaje (un rechazo que nadie recogió, por ejemplo): se contesta y no se cae. */
export function respuestaInterna(motivo: string, id: string | number | null = null): Respuesta {
	return { jsonrpc: "2.0", id, error: { code: CODIGOS_JSONRPC.errorInterno, message: motivo } };
}
