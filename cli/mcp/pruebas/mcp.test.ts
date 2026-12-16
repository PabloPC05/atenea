// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Pruebas del servidor MCP: el manejador (initialize, tools/list, tools/call), los dos transportes (stdio y HTTP) y que
// los permisos de la clave se respetan sin que la puerta tenga que decir 403.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Cliente } from "../../src/cliente.ts";
import type { Configuracion } from "../../src/configuracion.ts";
import { carpetaTemporal } from "../../pruebas/auxiliar.ts";
import { levantarPuerta, type PuertaDeJuguete } from "../../pruebas/puerta-juguete.ts";
import { crearManejador, type Manejador, type Respuesta } from "../src/manejador.ts";
import { levantarHttp } from "../src/http.ts";
import { servirStdio } from "../src/stdio.ts";
import { Readable, Writable } from "node:stream";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ_MCP = dirname(dirname(fileURLToPath(import.meta.url)));
const RUTA_MCP = join(RAIZ_MCP, "bin", "atenea-mcp");

const CLAVE_GESTIONAR = "clave-gestionar-0123456789";
const CLAVE_LEER = "clave-leer-0123456789";

let puerta: PuertaDeJuguete;
let temporal: Awaited<ReturnType<typeof carpetaTemporal>>;

beforeEach(async () => {
	puerta = await levantarPuerta();
	temporal = await carpetaTemporal();
});

afterEach(async () => {
	await puerta.cerrar();
	await temporal.limpiar();
});

function configuracion(clave = CLAVE_GESTIONAR): Configuracion {
	return { url: puerta.url, clave, origenClave: "prueba", plazoMs: 5000 };
}

async function manejadorCon(clave = CLAVE_GESTIONAR): Promise<Manejador> {
	return crearManejador(new Cliente(configuracion(clave)));
}

const TOKEN_HTTP = "token-de-prueba-0123456789";

/** Un puerto libre de verdad: el MCP no acepta el 0 desde el entorno, así que se le pide uno al sistema. */
async function puertoLibre(): Promise<number> {
	const servidor = createServer();
	await new Promise<void>((resolver) => servidor.listen(0, "127.0.0.1", () => resolver()));
	const puerto = (servidor.address() as AddressInfo).port;
	await new Promise<void>((resolver) => servidor.close(() => resolver()));
	return puerto;
}

/** El binario de verdad por HTTP, esperando a que diga por stderr dónde escucha. */
async function mcpPorHttp(): Promise<{ url: string; hijo: ChildProcess; error: () => string }> {
	const hijo = spawn(process.execPath, [RUTA_MCP, "--http"], {
		env: {
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			HOME: temporal.raiz,
			ATENEA_URL: puerta.url,
			ATENEA_CLAVE: CLAVE_GESTIONAR,
			ATENEA_MCP_TOKEN: TOKEN_HTTP,
			ATENEA_MCP_PUERTO: String(await puertoLibre())
		},
		stdio: ["pipe", "pipe", "pipe"]
	});
	let errores = "";
	hijo.stderr.on("data", (trozo: Buffer) => {
		errores += trozo.toString("utf8");
	});
	hijo.stdout.resume();
	hijo.stdin.end();
	const url = await new Promise<string>((resolver, rechazar) => {
		const plazo = setTimeout(() => rechazar(new Error(`el MCP no dijo dónde escucha: ${errores}`)), 10_000);
		const mirar = () => {
			const encontrado = /http:\/\/127\.0\.0\.1:\d+\/mcp/.exec(errores);
			if (encontrado) {
				clearTimeout(plazo);
				resolver(encontrado[0].replace(/\/mcp$/, ""));
				return;
			}
			if (hijo.exitCode !== null) {
				clearTimeout(plazo);
				rechazar(new Error(`el MCP se cerró (${hijo.exitCode}): ${errores}`));
				return;
			}
			setTimeout(mirar, 20);
		};
		mirar();
	});
	return { url, hijo, error: () => errores };
}

/** Un manejador que revienta en `tools/list`: ningún transporte puede llevarse el proceso por delante. */
const manejadorRoto: Manejador = {
	herramientas: [],
	permisos: undefined,
	manejar: async (mensaje) =>
		mensaje.method === "tools/list"
			? Promise.reject(new Error("la puerta se cayó"))
			: { jsonrpc: "2.0", id: mensaje.id ?? null, result: {} }
};

let siguienteId = 1;
function pedir(metodo: string, params?: unknown): { jsonrpc: "2.0"; id: number; method: string; params?: unknown } {
	return { jsonrpc: "2.0", id: siguienteId++, method: metodo, ...(params !== undefined ? { params } : {}) };
}

const llamar = (nombre: string, argumentos: Record<string, unknown> = {}) =>
	pedir("tools/call", { name: nombre, arguments: argumentos });

const contenido = (respuesta: Respuesta | undefined): { text: string; isError?: boolean } => {
	const resultado = respuesta?.result as { content: { type: string; text: string }[]; isError?: boolean } | undefined;
	assert.ok(resultado, "la respuesta tiene que traer resultado");
	assert.equal(resultado.content[0]?.type, "text");
	return { text: resultado.content[0]?.text ?? "", isError: resultado.isError };
};

const herramientasDe = (respuesta: Respuesta | undefined): { name: string; description: string; inputSchema: { properties: Record<string, unknown>; required: string[] } }[] => {
	const resultado = respuesta?.result as { tools: { name: string; description: string; inputSchema: { properties: Record<string, unknown>; required: string[] } }[] } | undefined;
	assert.ok(resultado?.tools, "tools/list tiene que traer herramientas");
	return resultado.tools;
};

describe("el protocolo", () => {
	it("initialize contesta la versión, el nombre y las capacidades", async () => {
		const manejador = await manejadorCon();
		const respuesta = await manejador.manejar(pedir("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "prueba" } }));
		const resultado = respuesta?.result as { protocolVersion: string; serverInfo: { name: string }; capabilities: { tools: unknown } };
		assert.equal(respuesta?.jsonrpc, "2.0");
		assert.equal(resultado.protocolVersion, "2025-06-18");
		assert.equal(resultado.serverInfo.name, "atenea");
		assert.ok(resultado.capabilities.tools);
	});

	it("una notificación no se contesta", async () => {
		const manejador = await manejadorCon();
		assert.equal(await manejador.manejar({ jsonrpc: "2.0", method: "notifications/initialized" }), undefined);
	});

	it("un método que no existe es un error de JSON-RPC", async () => {
		const manejador = await manejadorCon();
		const respuesta = await manejador.manejar(pedir("resources/list"));
		assert.equal(respuesta?.error?.code, -32601);
		assert.match(respuesta?.error?.message ?? "", /no conozco/);
	});

	it("ping contesta vacío", async () => {
		const manejador = await manejadorCon();
		const respuesta = await manejador.manejar(pedir("ping"));
		assert.deepEqual(respuesta?.result, {});
	});
});

describe("las herramientas", () => {
	it("con gestionar están todas, con su esquema y su «confirmar»", async () => {
		const manejador = await manejadorCon();
		const herramientas = herramientasDe(await manejador.manejar(pedir("tools/list")));
		const nombres = herramientas.map((herramienta) => herramienta.name);
		for (const esperada of ["atenea_buscar", "atenea_leer", "atenea_correo_enviar", "atenea_archivos_recientes", "atenea_archivos_borrar", "atenea_archivos_vaciar_papelera", "atenea_memoria_escribir", "atenea_salud"]) {
			assert.ok(nombres.includes(esperada), `falta ${esperada}`);
		}
		const enviar = herramientas.find((herramienta) => herramienta.name === "atenea_correo_enviar");
		// «confirmar» no es obligatorio en el esquema (con `simular` no hace falta), pero se declara y se explica.
		assert.ok(enviar?.inputSchema.properties.confirmar, "las que salen fuera declaran confirmar");
		assert.ok(!enviar?.inputSchema.required.includes("confirmar"));
		assert.ok(enviar?.inputSchema.required.includes("para"));
		assert.ok(enviar?.inputSchema.properties.simular, "las escrituras admiten simular");
		const buscar = herramientas.find((herramienta) => herramienta.name === "atenea_buscar");
		assert.ok(buscar?.inputSchema.required.includes("texto"));
	});

	it("«atenea_archivos_bajar» escribe en el disco del servidor: sin permiso de disco ni se ofrece ni se hace", async () => {
		const manejador = await manejadorCon();
		const nombres = (opciones?: { archivosLocales: boolean }) =>
			manejador.manejar(pedir("tools/list"), opciones).then((r) => herramientasDe(r).map((herramienta) => herramienta.name));
		assert.ok((await nombres({ archivosLocales: true })).includes("atenea_archivos_bajar"), "por stdio se ofrece");
		assert.ok((await nombres()).includes("atenea_archivos_bajar"), "por defecto (stdio) se ofrece");
		assert.ok(!(await nombres({ archivosLocales: false })).includes("atenea_archivos_bajar"), "por HTTP, apagada, no se ofrece");

		const destino = join(temporal.raiz, "no-debe-existir.bin");
		const antes = puerta.peticiones.length;
		const respuesta = await manejador.manejar(llamar("atenea_archivos_bajar", { documento: "f_7k2m9xqa", a: destino }), { archivosLocales: false });
		const { text, isError } = contenido(respuesta);
		assert.equal(isError, true);
		assert.match(text, /ATENEA_MCP_ARCHIVOS_LOCALES/);
		assert.equal(existsSync(destino), false, "no se escribió nada en el disco");
		assert.equal(puerta.peticiones.length, antes, "ni siquiera se pidió el documento");
	});

	it("con solo leer no se ofrecen las que escriben", async () => {
		const manejador = await manejadorCon(CLAVE_LEER);
		const nombres = herramientasDe(await manejador.manejar(pedir("tools/list"))).map((herramienta) => herramienta.name);
		assert.ok(nombres.includes("atenea_buscar"));
		assert.ok(nombres.includes("atenea_leer"));
		assert.ok(nombres.includes("atenea_correo_listar"));
		assert.ok(!nombres.includes("atenea_correo_enviar"));
		assert.ok(!nombres.includes("atenea_archivos_borrar"));
		assert.ok(!nombres.includes("atenea_memoria_escribir"));
	});

	it("con enviar se ofrecen las de enviar pero no las de gestionar", async () => {
		const manejador = await manejadorCon("clave-enviar-0123456789");
		const nombres = herramientasDe(await manejador.manejar(pedir("tools/list"))).map((herramienta) => herramienta.name);
		assert.ok(nombres.includes("atenea_correo_enviar"));
		assert.ok(nombres.includes("atenea_archivos_compartir"));
		assert.ok(!nombres.includes("atenea_correo_marcar"));
		assert.ok(!nombres.includes("atenea_correo_borrar"));
	});

	it("si la puerta no dice los permisos, se ofrecen todas", async () => {
		await puerta.cerrar();
		puerta = await levantarPuerta({ fallos: { "/api/v1/dispositivos/quien": 404 } });
		const manejador = await manejadorCon(CLAVE_LEER);
		const nombres = herramientasDe(await manejador.manejar(pedir("tools/list"))).map((herramienta) => herramienta.name);
		assert.ok(nombres.includes("atenea_correo_borrar"));
	});

	it("archivos recientes y vaciar-papelera salen de la misma tabla, con confirmación la destructiva", async () => {
		const manejador = await manejadorCon();
		const recientes = await manejador.manejar(llamar("atenea_archivos_recientes", { limite: 2 }));
		const datos = recientes?.result as { content: { text: string }[]; isError?: boolean; structuredContent?: { elementos: { id: string }[] } };
		assert.equal(datos.isError, false);
		assert.equal(datos.structuredContent?.elementos.length, 2);
		assert.match(datos.content[0]?.text ?? "", /f_7k2m9xqa/);

		const sinConfirmar = await manejador.manejar(llamar("atenea_archivos_vaciar_papelera"));
		assert.equal(contenido(sinConfirmar).isError, true);
		assert.match(contenido(sinConfirmar).text, /confirmar/);
		const confirmado = await manejador.manejar(llamar("atenea_archivos_vaciar_papelera", { confirmar: true }));
		assert.equal(contenido(confirmado).isError, false, contenido(confirmado).text);
		assert.match(contenido(confirmado).text, /vaciada/);

		const herramientas = herramientasDe(await manejador.manejar(pedir("tools/list")));
		const vaciar = herramientas.find((herramienta) => herramienta.name === "atenea_archivos_vaciar_papelera");
		assert.ok(vaciar?.inputSchema.properties.confirmar);
		assert.ok(!vaciar?.inputSchema.required.includes("confirmar"));
	});

	it("buscar devuelve el mismo texto compacto que el comando", async () => {
		const manejador = await manejadorCon();
		const { text, isError } = contenido(await manejador.manejar(llamar("atenea_buscar", { texto: "factura" })));
		assert.equal(isError, false);
		assert.match(text, /c_3hq8z0v2k1ma · 2026-11-26 · correo · Factura de noviembre/);
	});

	it("buscar con structuredContent", async () => {
		const manejador = await manejadorCon();
		const respuesta = await manejador.manejar(llamar("atenea_buscar", { texto: "café" }));
		const resultado = respuesta?.result as { structuredContent?: { total: number; resultados: { id: string }[] } };
		assert.ok(resultado.structuredContent);
		assert.ok((resultado.structuredContent.resultados ?? []).some((item) => item.id === "temas/cafe.md"));
	});

	it("leer un archivo devuelve la ficha y el texto", async () => {
		const manejador = await manejadorCon();
		const { text } = contenido(await manejador.manejar(llamar("atenea_leer", { elemento: "f_3p8n2wqz" })));
		assert.match(text, /^f_3p8n2wqz · 2026-11-20 · archivo · lista\.md/);
		assert.match(text, /# Lista/);
	});

	it("citar da la cita del contrato", async () => {
		const manejador = await manejadorCon();
		const { text } = contenido(await manejador.manejar(llamar("atenea_citar", { elemento: "c_3hq8z0v2k1ma" })));
		assert.equal(text, "[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Factura de noviembre»]");
	});

	it("una escritura sin confirmar no se hace y se marca isError", async () => {
		const manejador = await manejadorCon();
		const respuesta = await manejador.manejar(llamar("atenea_correo_enviar", { para: ["ana@ejemplo.com"], texto: "hola" }));
		const { text, isError } = contenido(respuesta);
		assert.equal(isError, true);
		assert.match(text, /no se hizo nada/);
		assert.equal((respuesta?.result as { _meta?: Record<string, number> })._meta?.["atenea/codigo"], 8);
		assert.equal(puerta.peticiones.filter((peticion) => peticion.metodo === "POST").length, 0);
	});

	it("una escritura con confirmar se hace, con su clave de idempotencia", async () => {
		const manejador = await manejadorCon();
		const { text, isError } = contenido(
			await manejador.manejar(llamar("atenea_correo_enviar", { para: ["ana@ejemplo.com"], asunto: "Hola", texto: "hola", confirmar: true }))
		);
		assert.equal(isError, false);
		assert.match(text, /^enviado · c_env/);
		const envio = puerta.peticiones.find((peticion) => peticion.ruta === "/api/v1/correo/enviar");
		assert.ok(envio?.idempotencia, "la escritura lleva Idempotency-Key");
	});

	it("simular no manda nada", async () => {
		const manejador = await manejadorCon();
		const { text, isError } = contenido(await manejador.manejar(llamar("atenea_correo_enviar", { para: ["ana@ejemplo.com"], texto: "x", simular: true })));
		assert.equal(isError, false);
		assert.match(text, /"simulado": true/);
		assert.equal(puerta.peticiones.filter((peticion) => peticion.metodo === "POST").length, 0);
	});

	it("una herramienta que no existe es un error de JSON-RPC (-32602), como dice el protocolo", async () => {
		const manejador = await manejadorCon();
		const respuesta = await manejador.manejar(llamar("atenea_nada"));
		assert.equal(respuesta?.error?.code, -32602);
		assert.match(respuesta?.error?.message ?? "", /no existe la herramienta/);
	});

	it("los fallos de la puerta llegan con su código", async () => {
		const manejador = await manejadorCon();
		const respuesta = await manejador.manejar(llamar("atenea_leer", { elemento: "c_000000000000" }));
		const { text, isError } = contenido(respuesta);
		assert.equal(isError, true);
		assert.match(text, /no hay el correo c_000000000000/);
		assert.equal((respuesta?.result as { _meta?: Record<string, number> })._meta?.["atenea/codigo"], 6);
	});

	it("si falta un argumento obligatorio, lo dice", async () => {
		const manejador = await manejadorCon();
		const { text, isError } = contenido(await manejador.manejar(llamar("atenea_buscar", {})));
		assert.equal(isError, true);
		assert.match(text, /falta «texto»/);
	});
});

describe("transporte stdio", () => {
	it("una línea por mensaje y una respuesta por línea", async () => {
		const manejador = await manejadorCon();
		const iniciar = pedir("initialize", { protocolVersion: "2025-06-18" });
		const lista = pedir("tools/list");
		const buscar = pedir("tools/call", { name: "atenea_buscar", arguments: { texto: "café" } });
		const mensajesIds = { initialize: iniciar.id, lista: lista.id, buscar: buscar.id };
		const mensajes = [
			JSON.stringify(iniciar),
			JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
			JSON.stringify(lista),
			"esto no es json",
			JSON.stringify(buscar)
		];
		const salida: string[] = [];
		const entrada = Readable.from([`${mensajes.join("\n")}\n`]);
		const colector = new Writable({
			write(trozo: Buffer, _codificacion, siguiente) {
				salida.push(trozo.toString("utf8"));
				siguiente();
			}
		});
		await servirStdio(manejador, { entrada, salida: colector });
		const respuestas = salida
			.join("")
			.split("\n")
			.filter(Boolean)
			.map((linea) => JSON.parse(linea) as Respuesta);
		// La notificación no se contesta: salen cuatro respuestas para cinco mensajes.
		assert.equal(respuestas.length, 4, "initialize, tools/list, el JSON roto y tools/call");
		// Se atienden a la vez, así que el orden de salida no es el de entrada: cada respuesta se busca por su id.
		const roto = respuestas.find((respuesta) => respuesta.error?.code === -32700);
		assert.ok(roto, "el JSON roto contesta -32700");
		const porId = (id: number | string) => respuestas.find((respuesta) => respuesta.id === id);
		assert.ok(porId(mensajesIds.initialize)?.result);
		assert.ok(Array.isArray((porId(mensajesIds.lista)?.result as { tools: unknown[] }).tools));
		assert.match(contenido(porId(mensajesIds.buscar)).text, /Café|Cafe/);
	});

	it("el programa arranca, contesta y se cierra cuando se cierra la entrada", async () => {
		const lineas = [JSON.stringify(pedir("initialize", {})), JSON.stringify(pedir("tools/call", { name: "atenea_salud", arguments: {} }))];
		const salida = await new Promise<string>((resolver, rechazar) => {
			const hijo = spawn(process.execPath, [RUTA_MCP], {
				env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ATENEA_URL: puerta.url, ATENEA_CLAVE: CLAVE_GESTIONAR, HOME: temporal.raiz },
				stdio: ["pipe", "pipe", "pipe"]
			});
			const trozos: Buffer[] = [];
			hijo.stdout.on("data", (trozo: Buffer) => trozos.push(trozo));
			hijo.on("error", rechazar);
			hijo.on("close", () => resolver(Buffer.concat(trozos).toString("utf8")));
			hijo.stdin.end(`${lineas.join("\n")}\n`);
		});
		const respuestas = salida.trim().split("\n").map((linea) => JSON.parse(linea) as Respuesta);
		assert.equal(respuestas.length, 2);
		assert.equal((respuestas[0]?.result as { serverInfo: { name: string } }).serverInfo.name, "atenea");
		assert.equal(contenido(respuestas[1]).text, "bien · versión juguete");
	});
});

describe("transporte HTTP", () => {
	/** Un POST a /mcp con las cabeceras que se digan. */
	async function enviar(url: string, cuerpo: unknown, cabeceras: Record<string, string> = {}): Promise<Response> {
		return fetch(`${url}/mcp`, {
			method: "POST",
			headers: { Accept: "application/json, text/event-stream", ...cabeceras },
			body: typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo)
		});
	}

	it("si no se le da token, se lo inventa: el transporte nunca escucha abierto", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador);
		try {
			assert.equal(servidor.tokenGenerado, true);
			assert.ok(servidor.token.length > 20, "el token tiene que ser largo para no adivinarlo");

			const sinToken = await enviar(servidor.url, pedir("tools/list"), { "Content-Type": "application/json" });
			assert.equal(sinToken.status, 401);

			const conToken = await enviar(servidor.url, pedir("initialize", { protocolVersion: "2025-06-18" }), {
				"Content-Type": "application/json",
				Authorization: `Bearer ${servidor.token}`
			});
			assert.equal(conToken.status, 200);
			const datos = (await conToken.json()) as Respuesta;
			assert.equal((datos.result as { serverInfo: { name: string } }).serverInfo.name, "atenea");
		} finally {
			await servidor.cerrar();
		}
	});

	it("una página web no puede escribir en la memoria aunque tenga el token", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador);
		try {
			// La petición «simple» de la auditoría: sin preflight, `text/plain` y una cabecera `Origin` de una web cualquiera.
			const crudo = JSON.stringify(
				llamar("atenea_memoria_escribir", { nota: "desde-la-web.md", texto: "escrito por una página", confirmar: true })
			);
			const desdeLaWeb = await enviar(servidor.url, crudo, {
				"Content-Type": "text/plain",
				Origin: "https://malo.ejemplo",
				Authorization: `Bearer ${servidor.token}`
			});
			assert.equal(desdeLaWeb.status, 403);
			assert.match(((await desdeLaWeb.json()) as { error: { codigo: string } }).error.codigo, /origen_no_admitido/);

			// Y sin el tipo JSON tampoco, aunque no venga de un navegador.
			const tipoRaro = await enviar(servidor.url, crudo, {
				"Content-Type": "text/plain",
				Authorization: `Bearer ${servidor.token}`
			});
			assert.equal(tipoRaro.status, 415);

			assert.ok(!puerta.datos.notas.some((nota) => nota.ruta === "desde-la-web.md"), "no se puede haber escrito la nota");
		} finally {
			await servidor.cerrar();
		}
	});

	it("la sesión se devuelve solo si el cliente la manda (no se inventa)", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador);
		try {
			const conSesion = await enviar(servidor.url, pedir("tools/list"), {
				"Content-Type": "application/json",
				Authorization: `Bearer ${servidor.token}`,
				"Mcp-Session-Id": "la-del-cliente"
			});
			assert.equal(conSesion.status, 200);
			assert.equal(conSesion.headers.get("mcp-session-id"), "la-del-cliente");

			const sinSesion = await enviar(servidor.url, pedir("tools/list"), {
				"Content-Type": "application/json",
				Authorization: `Bearer ${servidor.token}`
			});
			assert.equal(sinSesion.status, 200);
			assert.equal(sinSesion.headers.get("mcp-session-id"), null, "no se inventa una sesión que no se usa");
		} finally {
			await servidor.cerrar();
		}
	});

	it("una notificación se contesta con 202 y sin cuerpo", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador);
		try {
			const respuesta = await enviar(servidor.url, { jsonrpc: "2.0", method: "notifications/initialized" }, {
				"Content-Type": "application/json",
				Authorization: `Bearer ${servidor.token}`
			});
			assert.equal(respuesta.status, 202);
			assert.equal(await respuesta.text(), "");
		} finally {
			await servidor.cerrar();
		}
	});

	it("sin flujo de servidor a cliente: GET contesta 405", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador);
		try {
			const respuesta = await fetch(`${servidor.url}/mcp`, { headers: { Authorization: `Bearer ${servidor.token}` } });
			assert.equal(respuesta.status, 405);
			assert.equal(respuesta.headers.get("allow"), "POST");
			const salud = await fetch(`${servidor.url}/salud`);
			assert.equal(salud.status, 200);
		} finally {
			await servidor.cerrar();
		}
	});

	it("con token propio, se usa ese y no otro", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador, { token: "secreto-local" });
		try {
			assert.equal(servidor.tokenGenerado, false);
			assert.equal(servidor.token, "secreto-local");
			const sin = await enviar(servidor.url, pedir("tools/list"), { "Content-Type": "application/json" });
			assert.equal(sin.status, 401);
			const con = await enviar(servidor.url, pedir("tools/list"), {
				"Content-Type": "application/json",
				Authorization: "Bearer secreto-local"
			});
			assert.equal(con.status, 200);
			const otro = await enviar(servidor.url, pedir("tools/list"), {
				"Content-Type": "application/json",
				Authorization: "Bearer otro-token-cualquiera"
			});
			assert.equal(otro.status, 401);
		} finally {
			await servidor.cerrar();
		}
	});
});

describe("arranque", () => {
	it("sin configuración sale con 3 y lo dice por stderr", async () => {
		const sinUrl = await new Promise<{ codigo: number; error: string }>((resolver) => {
			const hijo = spawn(process.execPath, [RUTA_MCP], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: temporal.raiz }, stdio: ["pipe", "pipe", "pipe"] });
			const trozos: Buffer[] = [];
			hijo.stderr.on("data", (trozo: Buffer) => trozos.push(trozo));
			hijo.on("close", (codigo) => resolver({ codigo: codigo ?? -1, error: Buffer.concat(trozos).toString("utf8") }));
			hijo.stdin.end();
		});
		assert.equal(sinUrl.codigo, 3);
		assert.match(sinUrl.error, /falta ATENEA_URL/);
	});
});

// Lo que salió de la auditoría del PR: los permisos al día, el límite de verdad y una puerta que dice 500 en la identidad.

describe("los permisos, al día", () => {
	it("tools/list vuelve a preguntar: si revocan la clave, deja de ofrecer lo que escribía", async () => {
		const manejador = await manejadorCon();
		const antes = herramientasDe(await manejador.manejar(pedir("tools/list"))).map((herramienta) => herramienta.name);
		assert.ok(antes.includes("atenea_correo_borrar"));

		const agente = puerta.agentes.find((candidato) => candidato.clave === CLAVE_GESTIONAR);
		assert.ok(agente, "el agente de juguete tiene que existir");
		agente.permisos = ["leer"];

		const despues = herramientasDe(await manejador.manejar(pedir("tools/list"))).map((herramienta) => herramienta.name);
		assert.ok(despues.includes("atenea_buscar"));
		assert.ok(!despues.includes("atenea_correo_borrar"), "ya no puede borrar: no se ofrece");
		assert.ok(!despues.includes("atenea_memoria_escribir"));

		const intento = contenido(await manejador.manejar(llamar("atenea_memoria_escribir", { nota: "x.md", texto: "x" })));
		assert.equal(intento.isError, true);
		// O ya no está la herramienta (lo correcto) o la puerta dice 403: lo que no puede es escribir.
		assert.ok(!puerta.datos.notas.some((nota) => nota.ruta === "x.md"));
	});
});

describe("el límite del contrato (§5)", () => {
	it("el esquema dice de 1 a 200 y el servidor lo cumple aunque el cliente se lo salte", async () => {
		const manejador = await manejadorCon();
		const herramientas = herramientasDe(await manejador.manejar(pedir("tools/list")));
		const listar = herramientas.find((herramienta) => herramienta.name === "atenea_correo_listar");
		const limite = listar?.inputSchema.properties.limite as { minimum?: number; maximum?: number } | undefined;
		assert.equal(limite?.minimum, 1);
		assert.equal(limite?.maximum, 200);

		const respuesta = await manejador.manejar(llamar("atenea_correo_listar", { limite: 5000 }));
		const { text, isError } = contenido(respuesta);
		assert.equal(isError, true);
		assert.match(text, /entre 1 y 200/);
		assert.equal((respuesta?.result as { _meta?: Record<string, number> })._meta?.["atenea/codigo"], 2);

		const cero = contenido(await manejador.manejar(llamar("atenea_correo_listar", { limite: 0 })));
		assert.equal(cero.isError, true);

		const bien = contenido(await manejador.manejar(llamar("atenea_correo_listar", { limite: 2 })));
		assert.equal(bien.isError, false);
	});
});

describe("una clave revocada no mata el servidor", () => {
	it("tools/list, con el binario y por HTTP, contesta el error de la puerta y sigue sirviendo", async () => {
		const { url, hijo, error } = await mcpPorHttp();
		const enviar = (cuerpo: unknown) =>
			fetch(`${url}/mcp`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN_HTTP}` },
				body: JSON.stringify(cuerpo)
			});
		try {
			const antes = await enviar(pedir("tools/list"));
			assert.equal(antes.status, 200);
			assert.ok(herramientasDe((await antes.json()) as Respuesta).length > 0);

			// Se revoca la clave: la puerta contesta 401 en /dispositivos/quien (contrato §4.2.4: vale en la petición siguiente).
			const indice = puerta.agentes.findIndex((agente) => agente.clave === CLAVE_GESTIONAR);
			assert.ok(indice >= 0);
			puerta.agentes.splice(indice, 1);

			const despues = await enviar(pedir("tools/list"));
			assert.equal(despues.status, 200, "tiene que contestar, no cerrarse");
			const respuesta = (await despues.json()) as Respuesta;
			assert.equal(respuesta.error?.code as number, -32603);
			assert.match(respuesta.error?.message ?? "", /no vale/, "el mensaje de la puerta tiene que llegar");
			assert.equal((respuesta.error?.data as Record<string, number> | undefined)?.["atenea/codigo"], 4, "401 es el código 4");

			const luego = await enviar(pedir("ping"));
			assert.equal(luego.status, 200, "el servidor sigue atendiendo");
			const ping = (await luego.json()) as Respuesta;
			assert.deepEqual(ping.result, {});
			assert.equal(ping.error, undefined);
			assert.equal(hijo.exitCode, null, `el proceso no puede haberse cerrado: ${error()}`);
		} finally {
			hijo.kill("SIGKILL");
		}
	});

	it("por HTTP, un manejador que revienta contesta 500 y no se lleva el proceso", async () => {
		const servidor = await levantarHttp(manejadorRoto);
		try {
			const respuesta = await fetch(`${servidor.url}/mcp`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${servidor.token}` },
				body: JSON.stringify(pedir("tools/list"))
			});
			assert.equal(respuesta.status, 500);
			assert.equal(((await respuesta.json()) as Respuesta).error?.code as number, -32603);
		} finally {
			await servidor.cerrar();
		}
	});

	it("por stdio, un manejador que revienta contesta el error y sigue leyendo", async () => {
		const salida: string[] = [];
		const entrada = Readable.from([`${JSON.stringify(pedir("tools/list"))}\n${JSON.stringify(pedir("ping"))}\n`]);
		const colector = new Writable({
			write(trozo: Buffer, _codificacion, siguiente) {
				salida.push(trozo.toString("utf8"));
				siguiente();
			}
		});
		await servirStdio(manejadorRoto, { entrada, salida: colector });
		const respuestas = salida
			.join("")
			.split("\n")
			.filter(Boolean)
			.map((linea) => JSON.parse(linea) as Respuesta);
		// Se atienden a la vez: el orden de salida no es el de entrada, así que se comparan sin orden.
		assert.deepEqual(
			respuestas.map((respuesta) => respuesta.error?.code ?? "bien").sort(),
			[-32603, "bien"].sort()
		);
	});
});

describe("la puerta que no dice los permisos", () => {
	for (const estado of [404, 500, 429]) {
		it(`un ${estado} en /dispositivos/quien no impide arrancar: se ofrecen todas y decide su 403`, async () => {
			await puerta.cerrar();
			puerta = await levantarPuerta({ fallos: { "/api/v1/dispositivos/quien": estado } });
			const manejador = await manejadorCon(CLAVE_LEER);
			const nombres = herramientasDe(await manejador.manejar(pedir("tools/list"))).map((herramienta) => herramienta.name);
			assert.ok(nombres.includes("atenea_buscar"));
			assert.ok(nombres.includes("atenea_correo_borrar"));
		});
	}
});
