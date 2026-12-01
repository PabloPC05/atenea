// El transporte HTTP de MCP (Streamable HTTP, sin sesiones): `POST /mcp` con un mensaje JSON-RPC y su respuesta en JSON.
// Sin flujo de servidor a cliente (`GET /mcp` contesta 405): este servidor no empuja nada, solo contesta.
//
// Escucha en 127.0.0.1 por defecto. Si se da un token (`ATENEA_MCP_TOKEN`), las peticiones tienen que traerlo.

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { respuestaInvalida, type Manejador, type Mensaje } from "./manejador.ts";

export type OpcionesHttp = {
	host?: string;
	puerto?: number;
	/** Si se da, hace falta `Authorization: Bearer <token>`. */
	token?: string;
	/** Tamaño máximo de una petición (MCP no lleva binarios; 1 MiB sobra). */
	maximo?: number;
};

export type ServidorHttp = { url: string; cerrar: () => Promise<void> };

function leerCuerpo(peticion: IncomingMessage, maximo: number): Promise<string> {
	return new Promise((resolver, rechazar) => {
		const trozos: Buffer[] = [];
		let tamano = 0;
		peticion.on("data", (trozo: Buffer) => {
			tamano += trozo.byteLength;
			if (tamano > maximo) {
				rechazar(Object.assign(new Error("demasiado grande"), { codigo: "DEMASIADO_GRANDE" }));
				peticion.destroy();
				return;
			}
			trozos.push(trozo);
		});
		peticion.on("end", () => resolver(Buffer.concat(trozos).toString("utf8")));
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

/** Levanta el servidor HTTP de MCP. */
export function levantarHttp(manejador: Manejador, opciones: OpcionesHttp = {}): Promise<ServidorHttp> {
	const host = opciones.host ?? "127.0.0.1";
	const puerto = opciones.puerto ?? 0;
	const maximo = opciones.maximo ?? 1024 * 1024;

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
		if (opciones.token) {
			const autorizacion = peticion.headers.authorization ?? "";
			if (autorizacion !== `Bearer ${opciones.token}`) {
				responderJson(respuesta, 401, { error: { codigo: "no_autorizado", mensaje: "falta el token de este servidor MCP" } });
				return;
			}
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

		const sesion = (peticion.headers["mcp-session-id"] as string | undefined) ?? randomUUID();
		const cabeceras: Record<string, string> = { "Mcp-Session-Id": sesion };

		const contestacion = await manejador.manejar(mensaje);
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
				cerrar: () =>
					new Promise((cerrado) => {
						servidor.close(() => cerrado());
						servidor.closeAllConnections?.();
					})
			});
		});
	});
}
