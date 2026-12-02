// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El transporte HTTP de MCP (Streamable HTTP, sin sesiones): `POST /mcp` con un mensaje JSON-RPC y su respuesta en JSON.
// Sin flujo de servidor a cliente (`GET /mcp` contesta 405): este servidor no empuja nada, solo contesta.
//
// Escucha en 127.0.0.1 y **siempre** exige token: si no se da uno, se genera al arrancar y se dice por stderr. Además no
// acepta peticiones de un navegador (ni `Origin` ni `Content-Type` que no sea JSON): una página cualquiera del navegador del
// dueño podría, si no, escribir en la memoria por `127.0.0.1` con una petición «simple» y sin preflight.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { respuestaInterna, respuestaInvalida, type Manejador, type Mensaje, type Respuesta } from "./manejador.ts";

export type OpcionesHttp = {
	host?: string;
	puerto?: number;
	/** Si no se da, se genera uno al azar (el servidor nunca escucha sin token). */
	token?: string;
	/** Tamaño máximo de una petición (MCP no lleva binarios; 1 MiB sobra). */
	maximo?: number;
	/** ¿Pueden las herramientas leer archivos de esta máquina? Por HTTP, apagado salvo que se pida: el cliente puede no ser de aquí. */
	archivosLocales?: boolean;
};

export type ServidorHttp = {
	url: string;
	/** El token que hay que mandar en `Authorization: Bearer <token>`, se haya dado o se haya generado. */
	token: string;
	/** ¿Lo ha generado el servidor? Entonces hay que enseñarlo, porque si no no lo sabe nadie. */
	tokenGenerado: boolean;
	cerrar: () => Promise<void>;
};

function leerCuerpo(peticion: IncomingMessage, maximo: number): Promise<string> {
	return new Promise((resolver, rechazar) => {
		const trozos: Buffer[] = [];
		let tamano = 0;
		peticion.on("data", (trozo: Buffer) => {
			tamano += trozo.byteLength;
			if (tamano > 8 * maximo) {
				// Quien manda esto no tiene remedio: se le corta. Hasta aquí se le deja acabar de enviar, para poder contestarle 413
				// (cerrar a media subida le da al cliente un «conexión reiniciada» en vez de un motivo).
				rechazar(Object.assign(new Error("demasiado grande"), { codigo: "DEMASIADO_GRANDE" }));
				peticion.destroy();
				return;
			}
			if (tamano <= maximo) trozos.push(trozo);
		});
		peticion.on("end", () => {
			if (tamano > maximo) rechazar(Object.assign(new Error("demasiado grande"), { codigo: "DEMASIADO_GRANDE" }));
			else resolver(Buffer.concat(trozos).toString("utf8"));
		});
		peticion.on("error", rechazar);
	});
}

function responderJson(respuesta: ServerResponse, estado: number, cuerpo: unknown, cabeceras: Record<string, string> = {}): void {
	const texto = JSON.stringify(cuerpo);
	respuesta.writeHead(estado, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": String(Buffer.byteLength(texto)),
		...cabeceras
	});
	respuesta.end(texto);
}

/** ¿El `Content-Type` es JSON? Un navegador solo puede mandar `application/json` después de un preflight. */
function esJson(cabecera: string | undefined): boolean {
	return (cabecera ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";
}

/** Compara el token sin dar pistas por el tiempo que tarda. */
function tokenIgual(recibido: string, esperado: string): boolean {
	const a = Buffer.from(recibido, "utf8");
	const b = Buffer.from(esperado, "utf8");
	return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}

/** Levanta el servidor HTTP de MCP. */
export function levantarHttp(manejador: Manejador, opciones: OpcionesHttp = {}): Promise<ServidorHttp> {
	const host = opciones.host ?? "127.0.0.1";
	const puerto = opciones.puerto ?? 0;
	const maximo = opciones.maximo ?? 1024 * 1024;
	const tokenGenerado = !opciones.token;
	const token = opciones.token ?? randomBytes(32).toString("base64url");

	const servidor = createServer(async (peticion, respuesta) => {
		const url = new URL(peticion.url ?? "/", `http://${host}`);
		const metodo = peticion.method ?? "GET";

		if (url.pathname === "/salud" && metodo === "GET") {
			responderJson(respuesta, 200, { estado: "bien", herramientas: manejador.herramientas.length });
			return;
		}
		if (url.pathname !== "/mcp") {
			responderJson(respuesta, 404, { error: { codigo: "no_encontrado", mensaje: "aquí se habla MCP en /mcp" } });
			return;
		}
		// Lo primero, la puerta de atrás del navegador: una página puede mandar un `POST` «simple» (sin preflight) con
		// `Content-Type: text/plain`, pero no puede quitarse de encima la cabecera `Origin`.
		if (peticion.headers.origin !== undefined) {
			responderJson(respuesta, 403, {
				error: { codigo: "origen_no_admitido", mensaje: "este servidor no atiende peticiones de un navegador: usa un cliente de MCP" }
			});
			return;
		}
		if (metodo === "POST" && !esJson(peticion.headers["content-type"])) {
			responderJson(respuesta, 415, {
				error: { codigo: "tipo_no_admitido", mensaje: "el cuerpo tiene que ir en application/json" }
			});
			return;
		}
		if (metodo === "GET" || metodo === "DELETE") {
			respuesta.writeHead(405, { Allow: "POST", "Content-Type": "application/json; charset=utf-8" });
			respuesta.end(JSON.stringify({ error: { codigo: "metodo_no_admitido", mensaje: "este servidor no tiene flujo: usa POST /mcp" } }));
			return;
		}
		if (metodo !== "POST") {
			respuesta.writeHead(405, { Allow: "POST" });
			respuesta.end();
			return;
		}
		const autorizacion = peticion.headers.authorization ?? "";
		if (!tokenIgual(autorizacion, `Bearer ${token}`)) {
			responderJson(respuesta, 401, { error: { codigo: "no_autorizado", mensaje: "falta el token de este servidor MCP" } });
			return;
		}

		let texto: string;
		try {
			texto = await leerCuerpo(peticion, maximo);
		} catch {
			responderJson(respuesta, 413, { error: { codigo: "demasiado_grande", mensaje: `la petición pasa de ${maximo} bytes` } });
			return;
		}

		let mensaje: Mensaje;
		try {
			mensaje = JSON.parse(texto) as Mensaje;
		} catch {
			responderJson(respuesta, 400, respuestaInvalida("eso no es JSON"));
			return;
		}
		if (mensaje === null || typeof mensaje !== "object" || Array.isArray(mensaje)) {
			responderJson(respuesta, 400, respuestaInvalida("un mensaje de JSON-RPC es un objeto"));
			return;
		}

		// Este servidor no tiene sesiones: si el cliente trae una, se le devuelve la misma; si no, no se inventa ninguna.
		const sesion = peticion.headers["mcp-session-id"];
		const cabeceras: Record<string, string> = typeof sesion === "string" && sesion !== "" ? { "Mcp-Session-Id": sesion } : {};

		// Un rechazo sin recoger termina el proceso entero (y con él a los demás clientes): se contesta 500 y se sigue.
		// Si el cliente corta la conexión (es lo que hace el del SDK al cancelar), la llamada se deja y no se contesta.
		const controlador = new AbortController();
		respuesta.on("close", () => {
			if (!respuesta.writableEnded) controlador.abort();
		});
		let contestacion: Respuesta | undefined;
		try {
			contestacion = await manejador.manejar(mensaje, { senal: controlador.signal, archivosLocales: opciones.archivosLocales ?? false });
			if (controlador.signal.aborted) return;
		} catch (error) {
			if (controlador.signal.aborted) return;
			responderJson(respuesta, 500, respuestaInterna((error as Error).message ?? "fallo del servidor", mensaje.id ?? null), cabeceras);
			return;
		}
		if (!contestacion) {
			// Una notificación no se contesta con cuerpo (202, como dice el transporte).
			respuesta.writeHead(202, cabeceras);
			respuesta.end();
			return;
		}
		responderJson(respuesta, 200, contestacion, cabeceras);
	});

	return new Promise((resolver) => {
		servidor.listen(puerto, host, () => {
			const direccion = servidor.address() as AddressInfo;
			const visible = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
			resolver({
				url: `http://${visible}:${direccion.port}`,
				token,
				tokenGenerado,
				cerrar: () =>
					new Promise((cerrado) => {
						servidor.close(() => cerrado());
						servidor.closeAllConnections?.();
					})
			});
		});
	});
}
