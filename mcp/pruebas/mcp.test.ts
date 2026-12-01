// Pruebas del servidor MCP: el manejador (initialize, tools/list, tools/call), los dos transportes (stdio y HTTP) y que
// los permisos de la clave se respetan sin que la puerta tenga que decir 403.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Cliente } from "../../comando/src/cliente.ts";
import type { Configuracion } from "../../comando/src/configuracion.ts";
import { carpetaTemporal } from "../../comando/pruebas/auxiliar.ts";
import { levantarPuerta, type PuertaDeJuguete } from "../../comando/pruebas/puerta-juguete.ts";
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
		for (const esperada of ["atenea_buscar", "atenea_leer", "atenea_correo_enviar", "atenea_archivos_borrar", "atenea_memoria_escribir", "atenea_salud"]) {
			assert.ok(nombres.includes(esperada), `falta ${esperada}`);
		}
		const enviar = herramientas.find((herramienta) => herramienta.name === "atenea_correo_enviar");
		assert.ok(enviar?.inputSchema.required.includes("confirmar"));
		assert.ok(enviar?.inputSchema.required.includes("para"));
		assert.ok(enviar?.inputSchema.properties.simular, "las escrituras admiten simular");
		const buscar = herramientas.find((herramienta) => herramienta.name === "atenea_buscar");
		assert.ok(buscar?.inputSchema.required.includes("texto"));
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
		puerta = await levantarPuerta({ fallos: { "/api/v1/agentes/yo": 404 } });
		const manejador = await manejadorCon(CLAVE_LEER);
		const nombres = herramientasDe(await manejador.manejar(pedir("tools/list"))).map((herramienta) => herramienta.name);
		assert.ok(nombres.includes("atenea_correo_borrar"));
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

	it("leer un documento devuelve la ficha y el texto", async () => {
		const manejador = await manejadorCon();
		const { text } = contenido(await manejador.manejar(llamar("atenea_leer", { elemento: "f_3p8n2wqz" })));
		assert.match(text, /^f_3p8n2wqz · 2026-11-20 · documento · lista\.md/);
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
		const envio = puerta.peticiones.find((peticion) => peticion.ruta === "/api/v1/correo/mensajes");
		assert.ok(envio?.idempotencia, "la escritura lleva Idempotency-Key");
	});

	it("simular no manda nada", async () => {
		const manejador = await manejadorCon();
		const { text, isError } = contenido(await manejador.manejar(llamar("atenea_correo_enviar", { para: ["ana@ejemplo.com"], texto: "x", simular: true })));
		assert.equal(isError, false);
		assert.match(text, /"simulado": true/);
		assert.equal(puerta.peticiones.filter((peticion) => peticion.metodo === "POST").length, 0);
	});

	it("una herramienta que no existe es un error contado, no un fallo del protocolo", async () => {
		const manejador = await manejadorCon();
		const { text, isError } = contenido(await manejador.manejar(llamar("atenea_nada")));
		assert.equal(isError, true);
		assert.match(text, /no existe la herramienta/);
	});

	it("los fallos de la puerta llegan con su código", async () => {
		const manejador = await manejadorCon();
		const respuesta = await manejador.manejar(llamar("atenea_leer", { elemento: "c_000000000000" }));
		const { text, isError } = contenido(respuesta);
		assert.equal(isError, true);
		assert.match(text, /no hay ningún correo/);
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
		const mensajes = [
			JSON.stringify(pedir("initialize", { protocolVersion: "2025-06-18" })),
			JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
			JSON.stringify(pedir("tools/list")),
			"esto no es json",
			JSON.stringify(pedir("tools/call", { name: "atenea_buscar", arguments: { texto: "café" } }))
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
		assert.ok(respuestas[0]?.result);
		assert.ok(Array.isArray((respuestas[1]?.result as { tools: unknown[] }).tools));
		assert.equal(respuestas[2]?.error?.code, -32700);
		assert.match(contenido(respuestas[3]).text, /Café|Cafe/);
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
	it("POST /mcp contesta JSON-RPC y da sesión", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador);
		try {
			const inicializar = await fetch(`${servidor.url}/mcp`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
				body: JSON.stringify(pedir("initialize", { protocolVersion: "2025-06-18" }))
			});
			assert.equal(inicializar.status, 200);
			assert.ok(inicializar.headers.get("mcp-session-id"), "tiene que dar Mcp-Session-Id");
			const datos = (await inicializar.json()) as Respuesta;
			assert.equal((datos.result as { serverInfo: { name: string } }).serverInfo.name, "atenea");

			const lista = await fetch(`${servidor.url}/mcp`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(pedir("tools/list"))
			});
			const herramientas = herramientasDe((await lista.json()) as Respuesta);
			assert.ok(herramientas.length > 10);
		} finally {
			await servidor.cerrar();
		}
	});

	it("una notificación se contesta con 202 y sin cuerpo", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador);
		try {
			const respuesta = await fetch(`${servidor.url}/mcp`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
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
			const respuesta = await fetch(`${servidor.url}/mcp`);
			assert.equal(respuesta.status, 405);
			assert.equal(respuesta.headers.get("allow"), "POST");
			const salud = await fetch(`${servidor.url}/salud`);
			assert.equal(salud.status, 200);
		} finally {
			await servidor.cerrar();
		}
	});

	it("con token, sin token no se entra", async () => {
		const manejador = await manejadorCon();
		const servidor = await levantarHttp(manejador, { token: "secreto-local" });
		try {
			const sin = await fetch(`${servidor.url}/mcp`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(pedir("tools/list"))
			});
			assert.equal(sin.status, 401);
			const con = await fetch(`${servidor.url}/mcp`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: "Bearer secreto-local" },
				body: JSON.stringify(pedir("tools/list"))
			});
			assert.equal(con.status, 200);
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
