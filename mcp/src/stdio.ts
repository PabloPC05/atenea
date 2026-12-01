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
	opciones: { entrada?: Readable; salida?: Writable } = {}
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

	// De uno en uno: MCP no exige paralelismo y así las respuestas salen en orden.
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
		// Un rechazo sin recoger cerraría el proceso (y el cliente se quedaría sin las demás respuestas): se contesta y
		// se sigue leyendo.
		let respuesta: Respuesta | undefined;
		try {
			respuesta = await manejador.manejar(mensaje);
		} catch (error) {
			escribir(respuestaInterna((error as Error).message ?? "fallo del servidor", mensaje.id ?? null));
			continue;
		}
		if (respuesta) escribir(respuesta);
	}
}
