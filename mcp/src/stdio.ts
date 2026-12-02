// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El transporte stdio de MCP: un mensaje JSON-RPC por línea, la respuesta por línea, y nada más en la salida (lo que se
// escriba ahí que no sea JSON-RPC rompe el cliente).

import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { respuestaInterna, respuestaInvalida, type Manejador, type Mensaje, type Respuesta } from "./manejador.ts";

/** Sirve el manejador por una entrada y una salida (por defecto, la entrada y la salida estándar). */
export async function servirStdio(
	manejador: Manejador,
	opciones: { entrada?: Readable; salida?: Writable; archivosLocales?: boolean } = {}
): Promise<void> {
	const entrada = opciones.entrada ?? process.stdin;
	const salida = opciones.salida ?? process.stdout;
	const lineas = createInterface({ input: entrada, crlfDelay: Infinity });

	const escribir = (mensaje: unknown) => {
		try {
			salida.write(`${JSON.stringify(mensaje)}\n`);
		} catch (error) {
			// Si el cliente cerró la tubería, se acaba sin ruido.
			if ((error as NodeJS.ErrnoException).code === "EPIPE") return;
			throw error;
		}
	};

	// Cada mensaje se atiende sin esperar al anterior: una llamada lenta no puede dejar sin respuesta a un `ping`, ni impedir que
	// se lea el `notifications/cancelled` que la cancela. Las respuestas salen cuando están (el `id` dice de quién son).
	const enCurso = new Map<string | number, AbortController>();
	const pendientes = new Set<Promise<void>>();

	const atender = async (mensaje: Mensaje): Promise<void> => {
		const controlador = new AbortController();
		const id = mensaje.id;
		if (id !== undefined && id !== null) enCurso.set(id, controlador);
		try {
			// Un rechazo sin recoger cerraría el proceso (y el cliente se quedaría sin las demás respuestas): se contesta y
			// se sigue leyendo.
			const respuesta = await manejador.manejar(mensaje, { senal: controlador.signal, archivosLocales: opciones.archivosLocales ?? true });
			// Lo cancelado no se contesta (MCP: «el receptor no debería enviar respuesta»).
			if (respuesta && !controlador.signal.aborted) escribir(respuesta);
		} catch (error) {
			if (!controlador.signal.aborted) escribir(respuestaInterna((error as Error).message ?? "fallo del servidor", mensaje.id ?? null));
		} finally {
			if (id !== undefined && id !== null) enCurso.delete(id);
		}
	};

	for await (const linea of lineas) {
		const limpia = linea.trim();
		if (!limpia) continue;
		let mensaje: Mensaje;
		try {
			mensaje = JSON.parse(limpia) as Mensaje;
		} catch {
			escribir(respuestaInvalida("eso no es JSON"));
			continue;
		}
		if (mensaje === null || typeof mensaje !== "object" || Array.isArray(mensaje)) {
			escribir(respuestaInvalida("un mensaje de JSON-RPC es un objeto"));
			continue;
		}
		if (mensaje.method === "notifications/cancelled") {
			const requestId = (mensaje.params as { requestId?: unknown } | undefined)?.requestId;
			if (typeof requestId === "string" || typeof requestId === "number") enCurso.get(requestId)?.abort();
			continue;
		}
		const tarea = atender(mensaje).finally(() => pendientes.delete(tarea));
		pendientes.add(tarea);
	}
	// El cliente cerró la entrada (un `printf … | atenea-mcp`, por ejemplo): lo que quedaba a medias se termina y se contesta.
	await Promise.allSettled([...pendientes]);
}
