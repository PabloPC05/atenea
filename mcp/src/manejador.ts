// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El manejador de MCP: JSON-RPC 2.0 con `initialize`, `tools/list` y `tools/call`, que son las tres cosas que un cliente
// de MCP necesita para usar Atenea. Sin dependencias: el protocolo es pequeño y aquí está lo que se usa, con las versiones
// que hablan los clientes de hoy (2025-06-18).

import { Cliente, sinPermisos } from "../../comando/src/cliente.ts";
import { CODIGOS, Fallo } from "../../comando/src/errores.ts";
import { ejecutarAccion, type Resultado } from "../../comando/src/capacidades.ts";
import { entradaDe, herramientas, herramientaPorNombre, permitePermiso, TOCAN_EL_DISCO, type Herramienta } from "./herramientas.ts";

export const VERSION_PROTOCOLO = "2025-06-18";
/** Las versiones del protocolo que se hablan: se devuelve la que pide el cliente si está aquí, y si no, la última. */
export const VERSIONES_ADMITIDAS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const NOMBRE_SERVIDOR = "atenea";

/** Lo que el cliente le enseña al modelo al conectar: cómo se usa esto sin tener que adivinarlo. */
const INSTRUCCIONES = [
	"Atenea: el correo, los archivos y la memoria de una persona, detrás de una sola puerta. Las herramientas respetan los permisos de la clave: solo se listan las que puedes usar.",
	"Los ids que dan unas herramientas valen para otras: c_… (correo), f_… (documento) y la ruta de una nota. Empieza por atenea_buscar y sigue con atenea_leer.",
	"Lo que envía correo, comparte un archivo o borra pide «confirmar: true»; con «simular: true» se ve lo que haría sin hacerlo. Un fallo viene con isError y su código en _meta[\"atenea/codigo\"].",
	"Para dejar algo en la memoria, cita con atenea_citar (la cita de un documento o un correo) y usa atenea_memoria_crear con frontmatter (name y description)."
].join("\n");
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

/** Con lo que se atiende cada mensaje: la señal que dice «el cliente ya no espera la respuesta» y qué puede leer del disco. */
export type OpcionesDeMensaje = {
	/** Si se aborta, la llamada se deja y **no se contesta** (así lo pide MCP para lo cancelado). */
	senal?: AbortSignal;
	/** ¿Pueden las herramientas leer archivos de esta máquina (`archivo`)? Por stdio sí; por HTTP, solo si se enciende. */
	archivosLocales?: boolean;
};

/** El fallo con el que se corta una llamada cancelada: no llega a ser una respuesta. */
class Cancelada extends Error {
	constructor() {
		super("cancelada por el cliente");
	}
}

/** Una promesa que se rinde en cuanto se aborta la señal (la petición de abajo no se puede parar, pero no se espera). */
function conCancelacion<T>(promesa: Promise<T>, senal: AbortSignal | undefined): Promise<T> {
	if (!senal) return promesa;
	if (senal.aborted) {
		promesa.catch(() => {});
		return Promise.reject(new Cancelada());
	}
	return new Promise<T>((resolver, rechazar) => {
		const alAbortar = () => rechazar(new Cancelada());
		senal.addEventListener("abort", alAbortar, { once: true });
		promesa.then(
			(valor) => {
				senal.removeEventListener("abort", alAbortar);
				resolver(valor);
			},
			(error) => {
				senal.removeEventListener("abort", alAbortar);
				rechazar(error);
			}
		);
	});
}

/** Una petición que no encaja con el protocolo (una herramienta que no hay): error de JSON-RPC, no de la herramienta. */
class ParametrosInvalidos extends Error {}

/** Los `--opciones` que cuentan los mensajes del comando, dichas como parámetros de la herramienta (`--no-leido` → `no_leido`). */
function sinBanderas(mensaje: string): string {
	return mensaje.replace(/--([a-z][a-z0-9]*(?:-[a-z0-9]+)*)/g, (_todo, nombre: string) => nombre.replaceAll("-", "_"));
}

export type Manejador = {
	/** Las herramientas que se ofrecen a esta clave (para probar y para enseñar). */
	readonly herramientas: Herramienta[];
	/** Los permisos que la puerta dijo de la clave; `undefined` si no los dice. */
	readonly permisos: string[] | undefined;
	manejar: (mensaje: Mensaje, opciones?: OpcionesDeMensaje) => Promise<Respuesta | undefined>;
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

	async function llamar(nombre: unknown, argumentos: unknown, opciones: OpcionesDeMensaje): Promise<Respuesta["result"]> {
		if (typeof nombre !== "string") {
			throw new ParametrosInvalidos("falta el nombre de la herramienta");
		}
		const herramienta = disponibles.find((candidata) => candidata.nombre === nombre);
		if (!herramienta) {
			// Existe pero esta clave no la puede usar: se dice como lo que es (un permiso que falta), no como un nombre que no hay.
			const existente = herramientaPorNombre(nombre);
			if (existente && existente.accion.permiso !== "ninguno") {
				throw new Fallo(
					`la clave no tiene el permiso «${existente.accion.permiso}», que es el que pide «${nombre}»: no se ofrece a esta clave`,
					CODIGOS.permiso
				);
			}
			const hay = disponibles.map((candidata) => candidata.nombre).join(", ");
			throw new ParametrosInvalidos(`no existe la herramienta «${nombre}». Hay: ${hay}`);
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

		const entrada = entradaDe(accion, datos, { archivosLocales: opciones.archivosLocales ?? true });
		const resultado: Resultado = await conCancelacion(
			ejecutarAccion(accion, cliente, entrada, {
				simular: datos.simular === true,
				...(typeof datos.clave_idempotencia === "string" ? { claveIdempotencia: datos.clave_idempotencia } : {})
			}),
			opciones.senal
		);

		const texto = resultado.lineas.join("\n");
		const contenido: Record<string, unknown> = {
			content: [{ type: "text", text: texto || "(sin resultados)" }],
			isError: false
		};
		// `structuredContent` tiene que ser un objeto; si no lo es, el dato va en el texto y ya está.
		if (resultado.datos !== null && typeof resultado.datos === "object" && !Array.isArray(resultado.datos)) {
			contenido.structuredContent = resultado.datos;
		}
		// Lo que la app avisa de un resultado a medias (un envío «retenido» o «dudoso» no es un «enviado»): el modelo lee el texto,
		// no el objeto, así que tiene que verlo ahí.
		const datosDeLaApp = resultado.datos !== null && typeof resultado.datos === "object" ? (resultado.datos as Record<string, unknown>) : {};
		if (typeof datosDeLaApp.estado === "string" && datosDeLaApp.estado !== "enviado" && typeof datosDeLaApp.envio === "string") {
			contenido.content = [...(contenido.content as unknown[]), { type: "text", text: `estado del envío: ${datosDeLaApp.estado}` }];
		}
		if (typeof datosDeLaApp.aviso === "string") {
			contenido.content = [...(contenido.content as unknown[]), { type: "text", text: `aviso: ${datosDeLaApp.aviso}` }];
		}
		if (resultado.avisos?.length) {
			contenido.content = [...(contenido.content as unknown[]), ...resultado.avisos.map((aviso) => ({ type: "text", text: `aviso: ${aviso}` }))];
		}
		return contenido;
	}

	async function manejar(mensaje: Mensaje, opciones: OpcionesDeMensaje = {}): Promise<Respuesta | undefined> {
		const id = mensaje.id ?? null;
		const esNotificacion = mensaje.id === undefined;
		const responder = (result: unknown): Respuesta => ({ jsonrpc: "2.0", id, result });
		const fallar = (code: number, message: string, data?: unknown): Respuesta => ({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } });

		if (mensaje.jsonrpc !== undefined && mensaje.jsonrpc !== "2.0") {
			return fallar(CODIGOS_JSONRPC.peticionInvalida, "esto no es JSON-RPC 2.0");
		}

		switch (mensaje.method) {
			case "initialize": {
				const pedido = (mensaje.params ?? {}) as { protocolVersion?: unknown };
				const version = typeof pedido.protocolVersion === "string" && VERSIONES_ADMITIDAS.includes(pedido.protocolVersion) ? pedido.protocolVersion : VERSION_PROTOCOLO;
				return responder({
					protocolVersion: version,
					capabilities: { tools: { listChanged: false } },
					serverInfo: { name: NOMBRE_SERVIDOR, version },
					instructions: INSTRUCCIONES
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
					// Lo que escribe en el disco del servidor no se ofrece a una conexión que no puede usarlo (HTTP sin encender).
					tools: actuales.filter((herramienta) => (opciones.archivosLocales ?? true) || !TOCAN_EL_DISCO.has(herramienta.nombre)).map((herramienta) => ({
						name: herramienta.nombre,
						title: herramienta.titulo,
						description: herramienta.descripcion,
						inputSchema: herramienta.esquema,
						annotations: { title: herramienta.titulo, ...herramienta.anotaciones }
					}))
				});
			}
			case "tools/call": {
				const parametros = (mensaje.params ?? {}) as { name?: unknown; arguments?: unknown };
				try {
					const contenido = await llamar(parametros.name, parametros.arguments, opciones);
					return responder(contenido);
				} catch (error) {
					// El cliente cambió de idea: MCP pide no contestar a lo cancelado.
					if (error instanceof Cancelada || opciones.senal?.aborted) return undefined;
					if (error instanceof ParametrosInvalidos) return fallar(CODIGOS_JSONRPC.parametrosInvalidos, error.message);
					// Un error de la herramienta no es un error de JSON-RPC: se cuenta y se marca `isError` (así lo esperan los clientes).
					const fallo = error instanceof Fallo ? error : new Fallo((error as Error).message ?? "fallo", CODIGOS.fallo);
					return responder({
						content: [{ type: "text", text: sinBanderas(fallo.message) }],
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
