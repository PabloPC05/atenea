// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El MCP con un cliente de verdad: el del SDK oficial de MCP (dependencia solo de pruebas, versión fijada), por stdio y por HTTP,
// contra la puerta, Correo, Archivos y la memoria **de verdad** (con el IMAP y el SMTP de juguete del repo de Correo). No toca
// ningún servicio real. Hace falta `ATENEA_PIEZAS` (ver `preparar-piezas.sh`); sin ella, se salta.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer as crearServidorHttp, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv-provider.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { carpetaDePiezas, levantarInstalacion, mensajeDeJuguete, puertoLibre, type Agente, type Instalacion } from "./instalacion.ts";

const RAIZ_MCP = dirname(dirname(fileURLToPath(import.meta.url)));
const RUTA_MCP = join(RAIZ_MCP, "bin", "atenea-mcp");
const piezas = carpetaDePiezas();

type Transporte = "stdio" | "http";
// El resultado de una llamada, tal como lo da el SDK (el esquema de salida no se declara: lo de la herramienta va en `structuredContent`).
type Llamada = { content: Array<{ type: string; text: string }>; isError?: boolean; structuredContent?: Record<string, any>; _meta?: Record<string, unknown> };

type Conexion = {
	cliente: Client;
	/** El proceso del servidor MCP (el que lanzó el cliente por stdio, o el que lanzó la prueba por HTTP). */
	pid: () => number | undefined;
	url?: string;
	cerrar: () => Promise<void>;
};

const esperar = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

/** El entorno mínimo y limpio de un servidor MCP: la puerta y la clave, y un HOME que no es el de nadie. */
function entornoMcp(url: string, clave: string, casa: string, extra: Record<string, string> = {}): Record<string, string> {
	return { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: casa, ATENEA_URL: url, ATENEA_CLAVE: clave, ...extra };
}

/** Lanza el servidor MCP por HTTP y espera a que diga dónde escucha. */
async function lanzarMcpHttp(entorno: Record<string, string>): Promise<{ hijo: ChildProcess; url: string; error: () => string }> {
	const hijo = spawn(process.execPath, [RUTA_MCP, "--http"], { env: entorno, stdio: ["pipe", "pipe", "pipe"] });
	let errores = "";
	hijo.stderr?.on("data", (trozo: Buffer) => (errores += trozo.toString("utf8")));
	hijo.stdout?.resume();
	const url = await new Promise<string>((resolver, rechazar) => {
		const plazo = setTimeout(() => rechazar(new Error(`el MCP no dijo dónde escucha: ${errores}`)), 15_000);
		const mirar = () => {
			const hallado = /escuchando en (http:\/\/[^\s]+?)\/mcp/.exec(errores);
			if (hallado) {
				clearTimeout(plazo);
				resolver(hallado[1] as string);
			} else if (hijo.exitCode !== null) {
				clearTimeout(plazo);
				rechazar(new Error(`el MCP se paró: ${errores}`));
			} else setTimeout(mirar, 50);
		};
		mirar();
	});
	return { hijo, url, error: () => errores };
}

async function pararHijo(hijo: ChildProcess | undefined): Promise<void> {
	if (!hijo || hijo.exitCode !== null || hijo.signalCode !== null) return;
	hijo.kill("SIGTERM");
	for (let i = 0; i < 50 && hijo.exitCode === null && hijo.signalCode === null; i++) await esperar(100);
	if (hijo.exitCode === null && hijo.signalCode === null) hijo.kill("SIGKILL");
}

const texto = (r: Llamada): string => r.content.map((parte) => parte.text).join("\n");
const codigoDe = (r: Llamada): unknown => r._meta?.["atenea/codigo"];

if (!piezas) {
	describe("el MCP con el cliente del SDK oficial contra la instalación de verdad", { skip: "falta ATENEA_PIEZAS (ver mcp/pruebas/preparar-piezas.sh)" }, () => {
		it("se salta", () => {});
	});
} else {
	describe("el MCP con el cliente del SDK oficial contra la instalación de verdad", { timeout: 600_000 }, () => {
		let inst: Instalacion;
		let gestionar: Agente;
		let enviar: Agente;
		let leer: Agente;
		const abiertas: Conexion[] = [];
		const hijosHttp: ChildProcess[] = [];

		async function conectarStdio(clave: string, extra: Record<string, string> = {}): Promise<Conexion> {
			const transporte = new StdioClientTransport({
				command: process.execPath,
				args: [RUTA_MCP],
				env: entornoMcp(inst.url, clave, inst.temporal, extra),
				stderr: "pipe"
			});
			const cliente = new Client({ name: "cliente-de-prueba", version: "1.0.0" });
			await cliente.connect(transporte);
			const conexion: Conexion = {
				cliente,
				pid: () => transporte.pid ?? undefined,
				cerrar: async () => {
					await cliente.close().catch(() => {});
				}
			};
			abiertas.push(conexion);
			return conexion;
		}

		async function conectarHttp(clave: string, opciones: { token?: string; extra?: Record<string, string>; servidor?: { url: string; token: string } } = {}): Promise<Conexion> {
			const token = opciones.token ?? "token-de-prueba-" + randomBytes(6).toString("hex");
			let url = opciones.servidor?.url;
			let hijo: ChildProcess | undefined;
			if (!url) {
				const lanzado = await lanzarMcpHttp(
					entornoMcp(inst.url, clave, inst.temporal, {
						ATENEA_MCP_TOKEN: token,
						ATENEA_MCP_PUERTO: String(await puertoLibre()),
						...opciones.extra
					})
				);
				url = lanzado.url;
				hijo = lanzado.hijo;
				hijosHttp.push(hijo);
			}
			const transporte = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
				requestInit: { headers: { Authorization: `Bearer ${opciones.servidor?.token ?? token}` } }
			});
			const cliente = new Client({ name: "cliente-de-prueba", version: "1.0.0" });
			await cliente.connect(transporte);
			const conexion: Conexion = {
				cliente,
				pid: () => hijo?.pid,
				url,
				cerrar: async () => {
					await cliente.close().catch(() => {});
					await pararHijo(hijo);
				}
			};
			abiertas.push(conexion);
			return conexion;
		}

		const conectar = (transporte: Transporte, clave: string) => (transporte === "stdio" ? conectarStdio(clave) : conectarHttp(clave));

		async function llamar(c: Conexion, nombre: string, argumentos: Record<string, unknown> = {}): Promise<Llamada> {
			return (await c.cliente.callTool({ name: nombre, arguments: argumentos })) as unknown as Llamada;
		}

		before(async () => {
			inst = await levantarInstalacion(piezas);
			gestionar = await inst.crearAgente("agente-gestionar", ["gestionar"]);
			enviar = await inst.crearAgente("agente-enviar", ["enviar"]);
			leer = await inst.crearAgente("agente-leer", ["leer"]);
		});

		after(async () => {
			for (const conexion of abiertas) await conexion.cerrar();
			for (const hijo of hijosHttp) await pararHijo(hijo);
			await inst?.parar();
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("iniciar y listar, por los dos transportes", () => {
			for (const transporte of ["stdio", "http"] as const) {
				it(`${transporte}: el cliente del SDK inicia, ve el servidor y sus herramientas`, async () => {
					const c = await conectar(transporte, gestionar.clave);
					const servidor = c.cliente.getServerVersion();
					assert.equal(servidor?.name, "atenea");
					assert.ok(c.cliente.getServerCapabilities()?.tools, "dice que tiene herramientas");
					assert.match(c.cliente.getInstructions() ?? "", /atenea_buscar/, "las instrucciones orientan al modelo");
					const { tools } = await c.cliente.listTools();
					// 36 por stdio; por HTTP, 35: `atenea_archivos_bajar` escribe en el disco del servidor y ahí va apagada.
					assert.equal(tools.length, transporte === "stdio" ? 36 : 35);
					assert.equal(tools.some((h) => h.name === "atenea_archivos_bajar"), transporte === "stdio");
					await c.cliente.ping();
					await c.cerrar();
				});
			}

			it("una versión del protocolo que el servidor habla se acepta tal cual; una desconocida se contesta con la última", async () => {
				const token = "token-conocido-" + randomBytes(6).toString("hex");
				const lanzado = await lanzarMcpHttp(entornoMcp(inst.url, gestionar.clave, inst.temporal, { ATENEA_MCP_TOKEN: token, ATENEA_MCP_PUERTO: String(await puertoLibre()) }));
				hijosHttp.push(lanzado.hijo);
				for (const [pedida, esperada] of [["2024-11-05", "2024-11-05"], ["2025-03-26", "2025-03-26"], ["2025-06-18", "2025-06-18"], ["2099-01-01", "2025-06-18"]]) {
					const respuesta = await fetch(`${lanzado.url}/mcp`, {
						method: "POST",
						headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
						body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: pedida, capabilities: {}, clientInfo: { name: "x", version: "1" } } })
					});
					const cuerpo = (await respuesta.json()) as { result: { protocolVersion: string } };
					assert.equal(cuerpo.result.protocolVersion, esperada, `pidió ${pedida}`);
				}
				await pararHijo(lanzado.hijo);
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("las descripciones y los esquemas, como los ve un agente", () => {
			let herramientas: Array<{ name: string; title?: string; description?: string; inputSchema: any; annotations?: any }>;
			before(async () => {
				const c = await conectarStdio(gestionar.clave);
				herramientas = (await c.cliente.listTools()).tools as typeof herramientas;
				await c.cerrar();
			});

			it("cada herramienta tiene nombre válido, único, título, descripción útil y anotaciones", () => {
				const vistos = new Set<string>();
				for (const h of herramientas) {
					assert.match(h.name, /^[a-zA-Z0-9_-]{1,64}$/, h.name);
					assert.ok(!vistos.has(h.name), `nombre repetido ${h.name}`);
					vistos.add(h.name);
					assert.ok(h.title && h.title.length >= 3, `${h.name} sin título`);
					assert.ok(h.description && h.description.length >= 25 && h.description.length <= 1500, `${h.name}: descripción de ${h.description?.length} caracteres`);
					assert.ok(h.annotations, `${h.name} sin anotaciones`);
					for (const pista of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
						assert.equal(typeof h.annotations[pista], "boolean", `${h.name}.${pista}`);
					}
				}
			});

			it("los esquemas son JSON Schema válido: se compilan y aceptan lo que deben y rechazan lo que no", () => {
				const validador = new AjvJsonSchemaValidator();
				for (const h of herramientas) {
					assert.equal(h.inputSchema.type, "object", h.name);
					for (const requerido of h.inputSchema.required ?? []) assert.ok(requerido in h.inputSchema.properties, `${h.name}: «${requerido}» es obligatorio y no es un parámetro`);
					const comprobar = validador.getValidator(h.inputSchema);
					const minimo: Record<string, unknown> = {};
					for (const requerido of h.inputSchema.required ?? []) {
						const propiedad = h.inputSchema.properties[requerido];
						minimo[requerido] = propiedad.type === "array" ? ["a"] : propiedad.type === "boolean" ? true : propiedad.type === "integer" ? 1 : "x";
					}
					assert.equal(comprobar(minimo).valid, true, `${h.name}: lo mínimo no valida`);
					if ((h.inputSchema.required ?? []).length) assert.equal(comprobar({}).valid, false, `${h.name}: sin nada tendría que fallar`);
				}
			});

			it("cada parámetro se explica solo, sin jerga de la línea de órdenes", () => {
				for (const h of herramientas) {
					assert.doesNotMatch(h.description ?? "", /--[a-z]|entrada estándar/, `${h.name}: la descripción habla de la CLI`);
					for (const [nombre, propiedad] of Object.entries<any>(h.inputSchema.properties)) {
						assert.ok(propiedad.description && propiedad.description.length >= 6, `${h.name}.${nombre} sin descripción`);
						assert.doesNotMatch(propiedad.description, /--[a-z]|entrada estándar/, `${h.name}.${nombre}: habla de la CLI`);
						if (propiedad.type === "array") assert.ok(propiedad.items?.type, `${h.name}.${nombre}: array sin items`);
						if (propiedad.type === "integer") assert.ok(propiedad.minimum !== undefined && propiedad.maximum !== undefined, `${h.name}.${nombre}: entero sin límites`);
					}
				}
			});

			it("las que salen fuera o destruyen lo dicen, y «confirmar» no es obligatorio (con simular no hace falta)", () => {
				const por = (nombre: string) => herramientas.find((h) => h.name === nombre)!;
				for (const nombre of ["atenea_correo_enviar", "atenea_correo_responder", "atenea_correo_reenviar", "atenea_archivos_compartir"]) {
					assert.equal(por(nombre).annotations.openWorldHint, true, nombre);
					assert.ok(por(nombre).inputSchema.properties.confirmar, `${nombre} declara confirmar`);
					assert.ok(!por(nombre).inputSchema.required.includes("confirmar"), `${nombre}: confirmar no puede ser obligatorio`);
					assert.match(por(nombre).description ?? "", /confirmar: true/);
				}
				for (const nombre of ["atenea_correo_borrar", "atenea_archivos_borrar", "atenea_memoria_borrar"]) {
					assert.equal(por(nombre).annotations.destructiveHint, true, nombre);
					assert.equal(por(nombre).annotations.readOnlyHint, false, nombre);
				}
				for (const h of herramientas.filter((candidata) => /_(listar|leer|buscar|usos|citar|permisos|salud|id|ruta|carpetas)$/.test(candidata.name))) {
					assert.equal(h.annotations.readOnlyHint, true, `${h.name} solo lee`);
				}
			});

			it("la pista de que una nota lleva frontmatter está donde un agente la va a leer", () => {
				const crear = herramientas.find((h) => h.name === "atenea_memoria_crear")!;
				assert.match(crear.description ?? "", /frontmatter/);
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("los permisos de la clave", () => {
			const lista = async (transporte: Transporte, agente: Agente) => {
				const c = await conectar(transporte, agente.clave);
				const nombres = (await c.cliente.listTools()).tools.map((h) => h.name);
				return { c, nombres };
			};

			for (const transporte of ["stdio", "http"] as const) {
				it(`${transporte}: «leer» no ve nada de lo que cambia; «enviar» no ve lo de gestionar; «gestionar» lo ve todo`, async () => {
					const l = await lista(transporte, leer);
					const e = await lista(transporte, enviar);
					const g = await lista(transporte, gestionar);
					for (const prohibida of ["atenea_correo_enviar", "atenea_correo_borrar", "atenea_archivos_subir", "atenea_archivos_compartir", "atenea_memoria_crear", "atenea_memoria_escribir"]) {
						assert.ok(!l.nombres.includes(prohibida), `leer ve ${prohibida}`);
					}
					assert.ok(l.nombres.includes("atenea_buscar") && l.nombres.includes("atenea_memoria_leer") && l.nombres.includes("atenea_permisos"));
					assert.ok(e.nombres.includes("atenea_correo_enviar") && e.nombres.includes("atenea_archivos_compartir"));
					for (const prohibida of ["atenea_correo_borrar", "atenea_correo_marcar", "atenea_archivos_subir", "atenea_memoria_crear"]) {
						assert.ok(!e.nombres.includes(prohibida), `enviar ve ${prohibida}`);
					}
					assert.equal(g.nombres.length, transporte === "stdio" ? 36 : 35);
					assert.ok(l.nombres.length < e.nombres.length && e.nombres.length < g.nombres.length);
					await l.c.cerrar();
					await e.c.cerrar();
					await g.c.cerrar();
				});
			}

			it("atenea_permisos dice quién es cada clave", async () => {
				const c = await conectarStdio(leer.clave);
				const r = await llamar(c, "atenea_permisos");
				assert.equal(r.isError, false);
				assert.equal(r.structuredContent?.permisos, "leer");
				assert.equal(r.structuredContent?.nombre, "agente-leer");
				assert.match(r.structuredContent?.sujeto, /^agente:/);
				await c.cerrar();
			});

			it("llamar a mano a una que la clave no tiene es un fallo de permiso, y no se hace nada", async () => {
				const c = await conectarStdio(leer.clave);
				const r = await llamar(c, "atenea_archivos_carpeta", { ruta: "Prohibida" });
				assert.equal(r.isError, true);
				assert.equal(codigoDe(r), 5, texto(r));
				assert.match(texto(r), /permiso «gestionar»/);
				const g = await conectarStdio(gestionar.clave);
				const lista = await llamar(g, "atenea_archivos_carpetas");
				assert.ok(!(lista.structuredContent?.elementos as Array<{ titulo: string }>).some((e) => e.titulo === "Prohibida"));
				await c.cerrar();
				await g.cerrar();
			});

			it("y aunque el servidor MCP no lo impidiera, la puerta tampoco deja escribir con «leer»: 403 de verdad", async () => {
				const respuesta = await fetch(`${inst.url}/api/v1/archivos/carpetas`, {
					method: "POST",
					headers: { Authorization: `Bearer ${leer.clave}`, "Content-Type": "application/json" },
					body: JSON.stringify({ ruta: "Prohibida" })
				});
				assert.equal(respuesta.status, 403);
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("todas las herramientas, de punta a punta, por stdio (gestionar)", () => {
			let c: Conexion;
			const guardado: { correoLuis?: string; correoAna?: string; doc?: string; nota?: string; hash?: string } = {};
			before(async () => {
				c = await conectarStdio(gestionar.clave);
				assert.equal((await llamar(c, "atenea_archivos_carpeta", { ruta: "Facturas" })).isError, false);
			});
			after(async () => c.cerrar());

			it("salud y permisos", async () => {
				const s = await llamar(c, "atenea_salud");
				assert.equal(s.isError, false, texto(s));
				const p = await llamar(c, "atenea_permisos");
				assert.equal(p.structuredContent?.permisos, "leer,enviar,gestionar");
			});

			it("buscar junta el correo y la memoria (cursor y campos como dice el contrato)", async () => {
				const r = await llamar(c, "atenea_buscar", { texto: "matrícula" });
				assert.equal(r.isError, false, texto(r));
				const resultados = r.structuredContent?.resultados as Array<{ app: string; id: string; tipo: string }>;
				assert.ok(resultados.some((x) => x.app === "correo" && /^c_[0-9a-hjkmnp-tv-z]{12}$/.test(x.id)), "un correo");
				assert.ok(resultados.some((x) => x.app === "memoria" && x.id === "temas/universidad.md"), "una nota");
				const soloMemoria = await llamar(c, "atenea_buscar", { texto: "matrícula", en: ["memoria"], limite: 2 });
				assert.ok((soloMemoria.structuredContent?.resultados as Array<{ app: string }>).every((x) => x.app === "memoria"));
				assert.ok((soloMemoria.structuredContent?.resultados as unknown[]).length <= 2);
			});

			it("correo: listar, leer, marcar, mover y borrar (a la papelera de verdad)", async () => {
				const l = await llamar(c, "atenea_correo_listar");
				assert.equal(l.isError, false, texto(l));
				const correos = l.structuredContent?.correos as Array<{ id: string; de: string; asunto: string }>;
				guardado.correoLuis = correos.find((x) => x.de.startsWith("Luis"))!.id;
				guardado.correoAna = correos.find((x) => x.asunto === "La tasa de la matrícula")!.id;
				const leido = await llamar(c, "atenea_correo_leer", { correo: guardado.correoAna });
				assert.match(leido.structuredContent?.texto, /tasa de la matrícula/);
				assert.match(leido.structuredContent?.cita, /^\[correo: c_/);
				const html = await llamar(c, "atenea_correo_leer", { correo: correos.find((x) => x.asunto === "El presupuesto del trimestre")!.id });
				assert.match(html.structuredContent?.html, /<p>/);

				const marcado = await llamar(c, "atenea_correo_marcar", { correo: guardado.correoAna, leido: true, destacado: true });
				assert.equal(marcado.isError, false, texto(marcado));
				const otra = await llamar(c, "atenea_correo_leer", { correo: guardado.correoAna });
				assert.equal(otra.structuredContent?.destacado, true);
				const sinNada = await llamar(c, "atenea_correo_marcar", { correo: guardado.correoAna });
				assert.equal(sinNada.isError, true);
				assert.match(texto(sinNada), /leido, no_leido, destacado o no_destacado/, "dice parámetros, no opciones de la CLI");

				const movido = await llamar(c, "atenea_correo_mover", { correo: guardado.correoLuis, a: "Archive" });
				assert.equal(movido.isError, false, texto(movido));
				const borrado = await llamar(c, "atenea_correo_borrar", { correo: guardado.correoLuis, confirmar: true });
				assert.equal(borrado.isError, false, texto(borrado));
				const papelera = await llamar(c, "atenea_correo_listar", { carpeta: "Trash" });
				assert.ok((papelera.structuredContent?.correos as Array<{ id: string }>).some((x) => x.id === guardado.correoLuis), "está en la papelera");
			});

			it("correo: enviar y reenviar salen de verdad por el SMTP de juguete; el resultado dice su estado", async () => {
				const antes = inst.juguetes.smtp.recibidos.length;
				const e = await llamar(c, "atenea_correo_enviar", { para: ["luis@ejemplo.com"], asunto: "Una prueba", texto: "Hola, Luis: ñandú y acentos ✓", confirmar: true });
				assert.equal(e.isError, false, texto(e));
				assert.equal(e.structuredContent?.estado, "enviado");
				assert.match(e.structuredContent?.id, /^c_/);
				const r = await llamar(c, "atenea_correo_reenviar", { correo: guardado.correoAna, para: ["luis@ejemplo.com"], texto: "mira esto", confirmar: true });
				assert.equal(r.isError, false, texto(r));
				assert.equal(inst.juguetes.smtp.recibidos.length, antes + 2);
				const ultimo = inst.juguetes.smtp.recibidos[antes] as { para: string[]; fuente: string | Buffer };
				assert.deepEqual(ultimo.para, ["luis@ejemplo.com"]);
				assert.match(String(ultimo.fuente), /Subject: Una prueba/);
				const enviados = await llamar(c, "atenea_correo_listar", { carpeta: "Sent" });
				assert.ok((enviados.structuredContent?.correos as unknown[]).length >= 2);
			});

			it("correo: responder a un correo de una persona sale hacia ella", async () => {
				const antes = inst.juguetes.smtp.recibidos.length;
				// El de Luis ya está en la papelera, pero se puede responder igual.
				const r = await llamar(c, "atenea_correo_responder", { correo: guardado.correoLuis, texto: "Sí, el viernes me va bien", confirmar: true });
				assert.equal(r.isError, false, texto(r));
				assert.equal(inst.juguetes.smtp.recibidos.length, antes + 1);
				assert.deepEqual((inst.juguetes.smtp.recibidos[antes] as { para: string[] }).para, ["luis@ejemplo.com"]);
			});

			// Antes fallaba: `preparar` de Correo da `para` como `{ name, address }` y `responder` solo acepta cadenas (lo arregla el comando).
			it("correo: responder a un correo que iba a más gente (`preparar` da «para» como objetos)", async () => {
				const l = await llamar(c, "atenea_correo_listar");
				const grupo = (l.structuredContent?.correos as Array<{ id: string; asunto: string }>).find((x) => x.asunto === "Cena del grupo")!;
				const r = await llamar(c, "atenea_correo_responder", { correo: grupo.id, texto: "Me apunto", confirmar: true });
				assert.equal(r.isError, false, texto(r));
			});

			it("archivos: carpeta, subir, listar, id, ruta, leer, mover, compartir y borrar", async () => {
				// La carpeta de arriba tiene que existir: crear «Facturas/2026» sin «Facturas» falla, y el error lo dice.
				const sinPadre = await llamar(c, "atenea_archivos_carpeta", { ruta: "Otra/2026" });
				assert.equal(sinPadre.isError, true);
				assert.match(texto(sinPadre), /No existe la carpeta/);
				const carpeta = await llamar(c, "atenea_archivos_carpeta", { ruta: "Facturas/2026" });
				assert.equal(carpeta.isError, false, texto(carpeta));
				const origen = join(inst.temporal, "nota.txt");
				writeFileSync(origen, "El contenido del documento: tilde, ñ y 日本語.\n");
				const sub = await llamar(c, "atenea_archivos_subir", { archivo: origen, a: "Facturas/2026" });
				assert.equal(sub.isError, false, texto(sub));
				guardado.doc = sub.structuredContent?.id;
				assert.match(guardado.doc!, /^f_[0-9a-hjkmnp-tv-z]{8}$/);
				const listado = await llamar(c, "atenea_archivos_listar", { carpeta: "Facturas/2026" });
				assert.equal((listado.structuredContent?.elementos as Array<{ id: string }>)[0]?.id, guardado.doc);
				const carpetas = await llamar(c, "atenea_archivos_carpetas", { carpeta: "Facturas" });
				assert.equal((carpetas.structuredContent?.elementos as Array<{ titulo: string }>)[0]?.titulo, "2026");
				const id = await llamar(c, "atenea_archivos_id", { ruta: "Facturas/2026/nota.txt" });
				assert.equal(id.structuredContent?.id, guardado.doc);
				const ruta = await llamar(c, "atenea_archivos_ruta", { documento: guardado.doc });
				assert.equal(ruta.structuredContent?.ruta, "Facturas/2026/nota.txt");
				const leido = await llamar(c, "atenea_archivos_leer", { documento: guardado.doc });
				assert.match(leido.structuredContent?.texto, /日本語/);
				assert.match(leido.structuredContent?.cita, /^\[doc: f_/);

				const movido = await llamar(c, "atenea_archivos_mover", { documento: guardado.doc, nombre: "renombrada.txt" });
				assert.equal(movido.isError, false, texto(movido));
				const mismoId = await llamar(c, "atenea_archivos_id", { ruta: "Facturas/2026/renombrada.txt" });
				assert.equal(mismoId.structuredContent?.id, guardado.doc, "el id no cambia al renombrar");

				const compartido = await llamar(c, "atenea_archivos_compartir", { documento: guardado.doc, caduca: 3600, usos: 1, confirmar: true });
				assert.equal(compartido.isError, false, texto(compartido));
				assert.match(compartido.structuredContent?.url, /\/compartido\//);
				// El enlace de verdad funciona por la puerta, sin sesión (ruta pública).
				const publico = await fetch(String(compartido.structuredContent?.url).replace("https://atenea.ejemplo.com", inst.url));
				assert.equal(publico.status, 200, "el enlace público se descarga sin clave");
				assert.match(await publico.text(), /日本語/);

				const borrado = await llamar(c, "atenea_archivos_borrar", { documento: guardado.doc, confirmar: true });
				assert.equal(borrado.isError, false, texto(borrado));
				const despues = await llamar(c, "atenea_archivos_listar", { carpeta: "Facturas/2026" });
				assert.equal((despues.structuredContent?.elementos as unknown[]).length, 0, "ya no está en la carpeta");
			});

			it("archivos: un archivo de 20 MiB sube por trozos de 8 MiB y llega idéntico", async () => {
				const grande = join(inst.temporal, "grande.bin");
				const bytes = randomBytes(20 * 1024 * 1024);
				writeFileSync(grande, bytes);
				const r = await llamar(c, "atenea_archivos_subir", { archivo: grande, a: "Facturas" });
				assert.equal(r.isError, false, texto(r));
				assert.equal(r.structuredContent?.tamano, bytes.length);
				const enDisco = readFileSync(join(inst.temporal, "datos", "archivos", "archivos", "Facturas", "grande.bin"));
				assert.equal(createHash("sha256").update(enDisco).digest("hex"), createHash("sha256").update(bytes).digest("hex"));
			});

			it("memoria: crear, leer, anexar, editar, escribir con hash, mover, buscar, listar y borrar (con commits de verdad)", async () => {
				const cuerpo = (extra: string) => `---\nname: Prueba del MCP\ndescription: Una nota de prueba con acentos y emojis\n---\n# Prueba del MCP\n\nTexto con ñ, tildes y 🙂.${extra}\n`;
				const creada = await llamar(c, "atenea_memoria_crear", { nota: "temas/prueba-mcp.md", texto: cuerpo("") });
				assert.equal(creada.isError, false, texto(creada));
				assert.equal(creada.structuredContent?.ruta, "temas/prueba-mcp.md");
				const leida = await llamar(c, "atenea_memoria_leer", { nota: "temas/prueba-mcp.md" });
				assert.match(leida.structuredContent?.texto, /🙂/);
				guardado.hash = leida.structuredContent?.hash;
				const otraVez = await llamar(c, "atenea_memoria_crear", { nota: "temas/prueba-mcp.md", texto: cuerpo("") });
				assert.equal(otraVez.isError, true, "crear no pisa una nota que ya existe");

				const anexada = await llamar(c, "atenea_memoria_anexar", { nota: "temas/prueba-mcp.md", texto: "\nAñadido al final.", hash: guardado.hash });
				assert.equal(anexada.isError, false, texto(anexada));
				const conflicto = await llamar(c, "atenea_memoria_editar", { nota: "temas/prueba-mcp.md", de: "Texto", a: "Cuerpo", hash: guardado.hash });
				assert.equal(conflicto.isError, true, "con el hash de antes hay conflicto");
				assert.match(texto(conflicto), /conflicto|cambiado/i);
				const editada = await llamar(c, "atenea_memoria_editar", { nota: "temas/prueba-mcp.md", de: "Texto con", a: "Cuerpo con" });
				assert.equal(editada.isError, false, texto(editada));

				const nueva = (await llamar(c, "atenea_memoria_leer", { nota: "temas/prueba-mcp.md" })).structuredContent!;
				assert.match(nueva.texto, /Cuerpo con ñ/);
				assert.match(nueva.texto, /Añadido al final/);
				const escrita = await llamar(c, "atenea_memoria_escribir", { nota: "temas/prueba-mcp.md", texto: cuerpo("\nReescrita entera."), hash: nueva.hash });
				assert.equal(escrita.isError, false, texto(escrita));

				const buscada = await llamar(c, "atenea_memoria_buscar", { texto: "Reescrita" });
				assert.ok((buscada.structuredContent?.resultados as Array<{ id: string }>).some((x) => x.id === "temas/prueba-mcp.md"));
				const movida = await llamar(c, "atenea_memoria_mover", { nota: "temas/prueba-mcp.md", a: "proyectos/prueba-mcp.md" });
				assert.equal(movida.isError, false, texto(movida));
				guardado.nota = "proyectos/prueba-mcp.md";
				const listada = await llamar(c, "atenea_memoria_listar", { carpeta: "proyectos" });
				assert.ok((listada.structuredContent?.notas as Array<{ id: string }>).some((x) => x.id === guardado.nota));

				const conMotivo = await llamar(c, "atenea_memoria_anexar", { nota: guardado.nota, texto: "\nCon motivo.", motivo: "Prueba del MCP: motivo propio" });
				assert.equal(conMotivo.isError, false, texto(conMotivo));
				const registro = await import("node:child_process").then(({ execFileSync }) => execFileSync("git", ["log", "--format=%s", "-n", "12"], { cwd: join(inst.temporal, "datos", "memoria", "repo") }).toString());
				assert.match(registro, /Prueba del MCP: motivo propio/, "el motivo llega al commit de la memoria");

				const sinConfirmar = await llamar(c, "atenea_memoria_borrar", { nota: guardado.nota });
				assert.equal(sinConfirmar.isError, true);
				const aun = await llamar(c, "atenea_memoria_leer", { nota: guardado.nota });
				assert.equal(aun.isError, false, "sin confirmar no se borró");
				const borrada = await llamar(c, "atenea_memoria_borrar", { nota: guardado.nota, confirmar: true });
				assert.equal(borrada.isError, false, texto(borrada));
				assert.equal((await llamar(c, "atenea_memoria_leer", { nota: guardado.nota })).isError, true);
			});

			it("la memoria rechaza una nota sin frontmatter y una carpeta que no está permitida, y el error lo cuenta", async () => {
				const sin = await llamar(c, "atenea_memoria_crear", { nota: "temas/sin.md", texto: "# Sin frontmatter\n\nHola" });
				assert.equal(sin.isError, true);
				assert.match(texto(sin), /frontmatter/i);
				const carpeta = await llamar(c, "atenea_memoria_crear", { nota: "secretos/x.md", texto: "---\nname: X\ndescription: x\n---\n# X\n" });
				assert.equal(carpeta.isError, true, texto(carpeta));
			});

			it("citar, usos y leer cierran el círculo: una nota que cita un documento y un correo los devuelve en «usos»", async () => {
				const sub = await llamar(c, "atenea_archivos_subir", { archivo: join(inst.temporal, "nota.txt"), a: "Facturas", nombre: "citada.txt" });
				const doc = sub.structuredContent?.id as string;
				const citaDoc = (await llamar(c, "atenea_citar", { elemento: doc })).structuredContent?.cita as string;
				const citaCorreo = (await llamar(c, "atenea_citar", { elemento: guardado.correoAna! })).structuredContent?.cita as string;
				assert.match(citaDoc, /^\[doc: f_[0-9a-hjkmnp-tv-z]{8} · Facturas\/citada\.txt\]$/);
				assert.match(citaCorreo, /^\[correo: c_[0-9a-hjkmnp-tv-z]{12} · \d{4}-\d{2}-\d{2} · «La tasa de la matrícula»\]$/);
				assert.equal((await llamar(c, "atenea_citar", { elemento: "temas/universidad.md" })).structuredContent?.cita, "[[universidad]]");

				const nota = await llamar(c, "atenea_memoria_crear", {
					nota: "proyectos/con-citas.md",
					texto: `---\nname: Con citas\ndescription: Cita un documento y un correo\n---\n# Con citas\n\nEl documento ${citaDoc} y el correo ${citaCorreo}.\n`
				});
				assert.equal(nota.isError, false, texto(nota));
				for (const elemento of [doc, guardado.correoAna!]) {
					const usos = await llamar(c, "atenea_usos", { elemento });
					assert.equal(usos.isError, false, texto(usos));
					// La memoria da la ruta de la nota en `nota` (el contrato §6 dice `id`: hallazgo para la memoria, ver el informe).
					assert.ok((usos.structuredContent?.usos as Array<{ nota?: string; id?: string }>).some((u) => (u.nota ?? u.id) === "proyectos/con-citas.md"), `usos de ${elemento}: ${JSON.stringify(usos.structuredContent)}`);
					assert.match(texto(usos), /proyectos\/con-citas\.md/, "y el texto que lee el modelo nombra la nota");
				}
				const generico = await llamar(c, "atenea_leer", { elemento: doc });
				assert.match(generico.structuredContent?.texto, /日本語/);
				const nota2 = await llamar(c, "atenea_leer", { elemento: "proyectos/con-citas.md" });
				assert.match(nota2.structuredContent?.texto, /Con citas/);
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("confirmaciones: lo que sale fuera o destruye no se hace sin decirlo", () => {
			it("sin «confirmar» no se hace nada (código 8) y con «simular» se ve la petición y tampoco", async () => {
				const c = await conectarStdio(gestionar.clave);
				const antes = inst.juguetes.smtp.recibidos.length;
				const l = await llamar(c, "atenea_correo_listar");
				const id = (l.structuredContent?.correos as Array<{ id: string }>)[0]!.id;
				const sub = await llamar(c, "atenea_archivos_subir", { archivo: join(inst.temporal, "nota.txt"), a: "Facturas", nombre: "no-borrar.txt" });
				const doc = sub.structuredContent?.id as string;

				const casos: Array<[string, Record<string, unknown>]> = [
					["atenea_correo_enviar", { para: ["luis@ejemplo.com"], texto: "no" }],
					["atenea_correo_responder", { correo: id, texto: "no" }],
					["atenea_correo_reenviar", { correo: id, para: ["luis@ejemplo.com"] }],
					["atenea_correo_borrar", { correo: id }],
					["atenea_archivos_borrar", { documento: doc }],
					["atenea_archivos_compartir", { documento: doc }],
					["atenea_memoria_borrar", { nota: "yo/yo.md" }]
				];
				for (const [nombre, args] of casos) {
					const sin = await llamar(c, nombre, args);
					assert.equal(sin.isError, true, `${nombre} sin confirmar`);
					assert.equal(codigoDe(sin), 8, `${nombre}: ${texto(sin)}`);
					assert.match(texto(sin), /confirmar/);
					const falso = await llamar(c, nombre, { ...args, confirmar: false });
					assert.equal(falso.isError, true, `${nombre} con confirmar: false`);
					const simulado = await llamar(c, nombre, { ...args, simular: true });
					assert.equal(simulado.isError, false, `${nombre} simulado: ${texto(simulado)}`);
					assert.equal(simulado.structuredContent?.simulado, true, nombre);
				}
				assert.equal(inst.juguetes.smtp.recibidos.length, antes, "no salió ni un correo");
				assert.equal((await llamar(c, "atenea_archivos_id", { ruta: "Facturas/no-borrar.txt" })).isError, false, "el documento sigue ahí");
				assert.equal((await llamar(c, "atenea_memoria_leer", { nota: "yo/yo.md" })).isError, false, "la nota sigue ahí");
				const papelera = await llamar(c, "atenea_correo_listar", { carpeta: "Trash" });
				assert.ok(!(papelera.structuredContent?.correos as Array<{ id: string }>).some((x) => x.id === id), "el correo no está en la papelera");
				await c.cerrar();
			});

			it("«clave_idempotencia»: repetir un envío con la misma clave sale una sola vez", async () => {
				const c = await conectarStdio(gestionar.clave);
				const antes = inst.juguetes.smtp.recibidos.length;
				const args = { para: ["luis@ejemplo.com"], asunto: "Una sola vez", texto: "no me repitas", confirmar: true, clave_idempotencia: "envio-" + randomBytes(4).toString("hex") };
				const a = await llamar(c, "atenea_correo_enviar", args);
				const b = await llamar(c, "atenea_correo_enviar", args);
				assert.equal(a.isError, false, texto(a));
				assert.equal(b.isError, false, texto(b));
				assert.equal(a.structuredContent?.id, b.structuredContent?.id, "la misma respuesta");
				assert.equal(inst.juguetes.smtp.recibidos.length, antes + 1, "un solo correo salió");
				const otra = await llamar(c, "atenea_correo_enviar", { ...args, clave_idempotencia: "otra-" + randomBytes(4).toString("hex") });
				assert.equal(otra.isError, false, texto(otra));
				assert.equal(inst.juguetes.smtp.recibidos.length, antes + 2, "con otra clave, otro correo");
				await c.cerrar();
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("errores: el agente recibe algo con lo que corregirse", () => {
			for (const transporte of ["stdio", "http"] as const) {
				it(`${transporte}: argumentos malos son isError con código de uso (2) y un texto que dice qué arreglar`, async () => {
					const c = await conectar(transporte, gestionar.clave);
					const casos: Array<[string, Record<string, unknown>, RegExp]> = [
						["atenea_buscar", {}, /falta «texto»/],
						["atenea_buscar", { texto: "x", limite: 0 }, /limite/],
						["atenea_buscar", { texto: "x", limite: 201 }, /limite/],
						["atenea_buscar", { texto: "x", limite: "muchos" }, /limite/],
						["atenea_buscar", { texto: "x", en: ["nada"] }, /correo, archivos, memoria/],
						["atenea_correo_marcar", { correo: "c_000000000000" }, /leido/],
						["atenea_archivos_compartir", { documento: "f_00000000", caduca: 5, confirmar: true }, /caduca/],
						["atenea_memoria_crear", { nota: "temas/x.md", texto: "-" }, /no admite «-»/],
						["atenea_archivos_subir", { archivo: "-", a: "Facturas" }, /no admite «-»/]
					];
					for (const [nombre, args, patron] of casos) {
						const r = await llamar(c, nombre, args);
						assert.equal(r.isError, true, `${nombre} ${JSON.stringify(args)}`);
						assert.equal(codigoDe(r), 2, `${nombre}: ${texto(r)}`);
						assert.match(texto(r), patron, nombre);
						assert.doesNotMatch(texto(r), /--[a-z]/, `${nombre}: el error habla de opciones de la CLI`);
					}
					await c.cerrar();
				});

				it(`${transporte}: lo que no existe es isError con código 6, y el protocolo da sus errores de JSON-RPC`, async () => {
					const c = await conectar(transporte, gestionar.clave);
					for (const [nombre, args] of [
						["atenea_correo_leer", { correo: "c_000000000000" }],
						["atenea_archivos_leer", { documento: "f_00000000" }],
						["atenea_archivos_id", { ruta: "No/existe.txt" }],
						["atenea_memoria_leer", { nota: "temas/no-existe.md" }],
						["atenea_leer", { elemento: "c_000000000000" }],
						["atenea_leer", { elemento: "f_00000000" }],
						["atenea_citar", { elemento: "f_00000000" }]
					] as Array<[string, Record<string, unknown>]>) {
						const r = await llamar(c, nombre, args);
						assert.equal(r.isError, true, `${nombre} ${JSON.stringify(args)}: ${texto(r)}`);
						assert.equal(codigoDe(r), 6, `${nombre}: ${texto(r)}`);
					}
					await assert.rejects(c.cliente.callTool({ name: "atenea_no_existe", arguments: {} }), (error: unknown) => error instanceof McpError && error.code === -32602 && /no existe la herramienta/.test(error.message));
					await assert.rejects(c.cliente.request({ method: "metodo/raro" } as never, { parse: (x: unknown) => x } as never), (error: unknown) => error instanceof McpError && error.code === -32601);
					// Lo mal hecho no tumba nada: el servidor sigue contestando.
					assert.equal((await llamar(c, "atenea_permisos")).isError, false);
					await c.cerrar();
				});
			}

			it("«archivo» por HTTP está apagado (el cliente puede no ser de esta máquina) y por stdio lee del disco", async () => {
				const http = await conectarHttp(gestionar.clave);
				const origen = join(inst.temporal, "solo-stdio.txt");
				writeFileSync(origen, "contenido\n");
				const r = await llamar(http, "atenea_archivos_subir", { archivo: origen, a: "Facturas" });
				assert.equal(r.isError, true);
				assert.match(texto(r), /ATENEA_MCP_ARCHIVOS_LOCALES/);
				const nota = await llamar(http, "atenea_memoria_crear", { nota: "temas/desde-archivo.md", archivo: origen });
				assert.equal(nota.isError, true);
				assert.match(texto(nota), /manda el contenido en «texto»/);
				// Y bajar escribe en el disco del servidor: por HTTP apagado no se ofrece ni se hace (aunque el documento exista).
				assert.ok(!(await http.cliente.listTools()).tools.some((h) => h.name === "atenea_archivos_bajar"));
				const prohibido = join(inst.temporal, "no-debe-existir.txt");
				const sinPermiso = await llamar(http, "atenea_archivos_bajar", { documento: "f_aaaaaaaa", a: prohibido });
				assert.equal(sinPermiso.isError, true);
				assert.match(texto(sinPermiso), /ATENEA_MCP_ARCHIVOS_LOCALES/);
				assert.throws(() => readFileSync(prohibido), /ENOENT/);
				await http.cerrar();

				const encendido = await conectarHttp(gestionar.clave, { extra: { ATENEA_MCP_ARCHIVOS_LOCALES: "1" } });
				const bien = await llamar(encendido, "atenea_archivos_subir", { archivo: origen, a: "Facturas" });
				assert.equal(bien.isError, false, texto(bien));
				assert.ok((await encendido.cliente.listTools()).tools.some((h) => h.name === "atenea_archivos_bajar"));
				const bajado = join(inst.temporal, "bajado.txt");
				const baja = await llamar(encendido, "atenea_archivos_bajar", { documento: bien.structuredContent?.id, a: bajado });
				assert.equal(baja.isError, false, texto(baja));
				assert.equal(readFileSync(bajado, "utf8"), "contenido\n");
				await encendido.cerrar();
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("la clave se revoca a mitad", () => {
			for (const transporte of ["stdio", "http"] as const) {
				it(`${transporte}: el servidor cuenta el 401 y sigue en pie; otro cliente con otra clave sigue funcionando`, async () => {
					const agente = await inst.crearAgente(`efimero-${transporte}`, ["gestionar"]);
					const c = await conectar(transporte, agente.clave);
					assert.equal((await llamar(c, "atenea_correo_listar")).isError, false);
					assert.ok((await c.cliente.listTools()).tools.length > 20);

					await inst.revocar(agente.id);

					// tools/list pregunta los permisos otra vez: la puerta dice 401 y llega como error de JSON-RPC con el código de Atenea.
					await assert.rejects(c.cliente.listTools(), (error: unknown) => {
						assert.ok(error instanceof McpError, String(error));
						assert.equal(error.code, -32603);
						assert.equal((error.data as Record<string, unknown> | undefined)?.["atenea/codigo"], 4);
						return true;
					});
					// tools/call: isError con el 401 y el código 4.
					const r = await llamar(c, "atenea_correo_listar");
					assert.equal(r.isError, true);
					assert.equal(codigoDe(r), 4, texto(r));
					// Y el servidor sigue vivo: contesta al ping y vuelve a contar el mismo error, no se cae.
					await c.cliente.ping();
					assert.equal(codigoDe(await llamar(c, "atenea_buscar", { texto: "x" })), 4);

					const otro = await conectar(transporte, gestionar.clave);
					assert.equal((await llamar(otro, "atenea_correo_listar")).isError, false);
					await c.cerrar();
					await otro.cerrar();
				});
			}

			it("si el servidor HTTP atiende a varios clientes, revocar la clave del proceso no deja a nadie más colgado", async () => {
				const agente = await inst.crearAgente("efimero-compartido", ["gestionar"]);
				const c = await conectarHttp(agente.clave);
				const segundo = await conectarHttp(gestionar.clave, { servidor: { url: c.url!, token: "no-sirve" } }).catch((error: Error) => error);
				assert.ok(segundo instanceof Error, "sin el token del servidor no se entra");
				await inst.revocar(agente.id);
				await assert.rejects(c.cliente.listTools());
				const respuesta = await fetch(`${c.url}/salud`);
				assert.equal(respuesta.status, 200, "el proceso sigue sirviendo");
				await c.cerrar();
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("cancelar y reconectar", () => {
			/** Una «puerta» que contesta rápido a quién eres y se queda colgada con todo lo demás, para poder cancelar algo que tarda. */
			async function puertaLenta(): Promise<{ url: string; colgadas: () => number; liberar: () => void; cerrar: () => Promise<void> }> {
				const colgadas: Array<() => void> = [];
				const servidor: Server = crearServidorHttp((peticion, respuesta) => {
					if (peticion.url?.startsWith("/api/v1/dispositivos/quien")) {
						respuesta.writeHead(200, { "Content-Type": "application/json" });
						respuesta.end(JSON.stringify({ sujeto: "agente:lenta", tipo: "agente", nombre: "lenta", permisos: "leer,enviar,gestionar" }));
						return;
					}
					colgadas.push(() => {
						respuesta.writeHead(200, { "Content-Type": "application/json" });
						respuesta.end(JSON.stringify({ total: 0, resultados: [] }));
					});
				});
				await new Promise<void>((resolver) => servidor.listen(0, "127.0.0.1", () => resolver()));
				return {
					url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
					colgadas: () => colgadas.length,
					liberar: () => colgadas.splice(0).forEach((responder) => responder()),
					cerrar: async () => {
						colgadas.splice(0).forEach((responder) => responder());
						servidor.closeAllConnections();
						await new Promise<void>((resolver) => servidor.close(() => resolver()));
					}
				};
			}

			it("stdio, a pelo: lo cancelado no se contesta y mientras tanto el servidor sigue atendiendo (ping, otras llamadas)", async () => {
				const lenta = await puertaLenta();
				const hijo = spawn(process.execPath, [RUTA_MCP], { env: entornoMcp(lenta.url, "x".repeat(24), inst.temporal, { ATENEA_PLAZO: "60000" }), stdio: ["pipe", "pipe", "pipe"] });
				const respuestas: Array<{ id?: number; result?: unknown; error?: unknown }> = [];
				let acumulado = "";
				hijo.stdout!.on("data", (trozo: Buffer) => {
					acumulado += trozo.toString("utf8");
					let corte: number;
					while ((corte = acumulado.indexOf("\n")) >= 0) {
						respuestas.push(JSON.parse(acumulado.slice(0, corte)));
						acumulado = acumulado.slice(corte + 1);
					}
				});
				const enviar = (mensaje: unknown) => hijo.stdin!.write(`${JSON.stringify(mensaje)}\n`);
				const hasta = async (condicion: () => boolean, que: string) => {
					for (let i = 0; i < 100 && !condicion(); i++) await esperar(50);
					assert.ok(condicion(), que);
				};
				try {
					enviar({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
					await hasta(() => respuestas.some((r) => r.id === 1), "initialize");
					enviar({ jsonrpc: "2.0", method: "notifications/initialized" });
					// Una llamada que se queda colgada en la puerta, y después otra: una no puede bloquear a la otra.
					enviar({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "atenea_buscar", arguments: { texto: "tarda" } } });
					await hasta(() => lenta.colgadas() === 1, "la búsqueda llegó a la puerta");
					const t0 = Date.now();
					enviar({ jsonrpc: "2.0", id: 3, method: "ping" });
					await hasta(() => respuestas.some((r) => r.id === 3), "el ping tiene que contestarse con la búsqueda colgada");
					assert.ok(Date.now() - t0 < 2000, "el ping no espera a la búsqueda");
					enviar({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "atenea_salud", arguments: {} } });
					enviar({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2, reason: "ya no la quiero" } });
					enviar({ jsonrpc: "2.0", id: 5, method: "tools/list" });
					await hasta(() => respuestas.some((r) => r.id === 5), "tools/list tras cancelar");
					lenta.liberar();
					await esperar(500);
					assert.ok(!respuestas.some((r) => r.id === 2), "lo cancelado no se contesta, ni aunque la puerta acabe contestando");
					assert.ok(respuestas.some((r) => r.id === 5 && r.result));
				} finally {
					await pararHijo(hijo);
					await lenta.cerrar();
				}
			});

			it("el cliente del SDK cancela una llamada lenta (por los dos transportes) y puede seguir usando la misma conexión", async () => {
				for (const transporte of ["stdio", "http"] as const) {
					const lenta = await puertaLenta();
					let c: Conexion;
					if (transporte === "stdio") {
						const t = new StdioClientTransport({ command: process.execPath, args: [RUTA_MCP], env: entornoMcp(lenta.url, "y".repeat(24), inst.temporal, { ATENEA_PLAZO: "60000" }) });
						const cliente = new Client({ name: "cancelador", version: "1" });
						await cliente.connect(t);
						c = { cliente, pid: () => t.pid ?? undefined, cerrar: async () => void (await cliente.close().catch(() => {})) };
					} else {
						const lanzado = await lanzarMcpHttp(entornoMcp(lenta.url, "y".repeat(24), inst.temporal, { ATENEA_PLAZO: "60000", ATENEA_MCP_TOKEN: "tok-cancelar-0123456789", ATENEA_MCP_PUERTO: String(await puertoLibre()) }));
						hijosHttp.push(lanzado.hijo);
						const cliente = new Client({ name: "cancelador", version: "1" });
						await cliente.connect(new StreamableHTTPClientTransport(new URL(`${lanzado.url}/mcp`), { requestInit: { headers: { Authorization: "Bearer tok-cancelar-0123456789" } } }));
						c = { cliente, pid: () => lanzado.hijo.pid, cerrar: async () => { await cliente.close().catch(() => {}); await pararHijo(lanzado.hijo); } };
					}
					try {
						const control = new AbortController();
						const lenta1 = c.cliente.callTool({ name: "atenea_buscar", arguments: { texto: "tarda" } }, undefined, { signal: control.signal });
						for (let i = 0; i < 100 && lenta.colgadas() === 0; i++) await esperar(50);
						assert.equal(lenta.colgadas(), 1, `${transporte}: la llamada llegó a la puerta`);
						control.abort(new Error("cancelada en la prueba"));
						await assert.rejects(lenta1, /cancelada en la prueba|abort/i);
						const t0 = Date.now();
						await c.cliente.ping();
						const lista = await c.cliente.listTools();
						assert.ok(lista.tools.length > 20);
						assert.ok(Date.now() - t0 < 3000, `${transporte}: tras cancelar, el servidor sigue ágil (${Date.now() - t0} ms)`);
						// (no `atenea_salud`: esa pregunta va a `/salud`, que esta puerta de juguete deja colgada con todo lo demás)
						const s = await llamar(c, "atenea_permisos");
						assert.equal(s.isError, false, texto(s));
					} finally {
						await c.cerrar();
						await lenta.cerrar();
					}
				}
			});

			it("stdio: si el servidor muere de golpe, el cliente se entera y una conexión nueva funciona", async () => {
				const c = await conectarStdio(gestionar.clave);
				assert.equal((await llamar(c, "atenea_permisos")).isError, false);
				process.kill(c.pid()!, "SIGKILL");
				await assert.rejects(llamar(c, "atenea_permisos"), /closed|cerrad|EPIPE|terminad/i);
				const nuevo = await conectarStdio(gestionar.clave);
				assert.equal((await llamar(nuevo, "atenea_permisos")).isError, false);
				await nuevo.cerrar();
			});

			it("stdio: cerrar el cliente cierra el servidor (no quedan procesos sueltos)", async () => {
				const c = await conectarStdio(gestionar.clave);
				const pid = c.pid()!;
				await c.cerrar();
				for (let i = 0; i < 40; i++) {
					try {
						process.kill(pid, 0);
					} catch {
						return;
					}
					await esperar(100);
				}
				assert.fail(`el servidor ${pid} sigue vivo tras cerrar el cliente`);
			});

			it("HTTP: si el servidor se cae y vuelve (mismo puerto y token), un cliente nuevo entra y el viejo se entera del corte", async () => {
				const token = "tok-reconectar-" + randomBytes(5).toString("hex");
				const puerto = String(await puertoLibre());
				const entorno = entornoMcp(inst.url, gestionar.clave, inst.temporal, { ATENEA_MCP_TOKEN: token, ATENEA_MCP_PUERTO: puerto });
				const primero = await lanzarMcpHttp(entorno);
				hijosHttp.push(primero.hijo);
				const viejo = new Client({ name: "viejo", version: "1" });
				await viejo.connect(new StreamableHTTPClientTransport(new URL(`${primero.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
				assert.equal(((await viejo.callTool({ name: "atenea_permisos", arguments: {} })) as unknown as Llamada).isError, false);

				await pararHijo(primero.hijo);
				await assert.rejects(viejo.callTool({ name: "atenea_permisos", arguments: {} }), "con el servidor caído, la llamada falla");

				const segundo = await lanzarMcpHttp(entorno);
				hijosHttp.push(segundo.hijo);
				// El servidor no tiene sesiones: el mismo cliente (sin reiniciar la sesión) también puede seguir; uno nuevo seguro.
				const nuevo = new Client({ name: "nuevo", version: "1" });
				await nuevo.connect(new StreamableHTTPClientTransport(new URL(`${segundo.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
				assert.equal(((await nuevo.callTool({ name: "atenea_permisos", arguments: {} })) as unknown as Llamada).isError, false);
				const delViejo = (await viejo.callTool({ name: "atenea_permisos", arguments: {} }).catch((error: Error) => error)) as Llamada | Error;
				assert.ok(delViejo instanceof Error || delViejo.isError === false, "el cliente viejo, o falla limpio o sigue: nunca se cuelga");
				await nuevo.close().catch(() => {});
				await viejo.close().catch(() => {});
				await pararHijo(segundo.hijo);
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("HTTP: lo que no deja pasar", () => {
			let url: string;
			let token: string;
			before(async () => {
				token = "tok-http-" + randomBytes(6).toString("hex");
				const lanzado = await lanzarMcpHttp(entornoMcp(inst.url, gestionar.clave, inst.temporal, { ATENEA_MCP_TOKEN: token, ATENEA_MCP_PUERTO: String(await puertoLibre()) }));
				hijosHttp.push(lanzado.hijo);
				url = lanzado.url;
			});

			const mensaje = { jsonrpc: "2.0", id: 1, method: "tools/list" };
			const post = (cabeceras: Record<string, string>, cuerpo: string = JSON.stringify(mensaje)) => fetch(`${url}/mcp`, { method: "POST", headers: cabeceras, body: cuerpo });

			it("sin token o con otro, el cliente del SDK ni entra", async () => {
				for (const cabeceras of [{}, { Authorization: "Bearer otro" }, { Authorization: `Basic ${token}` }]) {
					const cliente = new Client({ name: "malo", version: "1" });
					await assert.rejects(cliente.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: cabeceras } })), /401|autoriz|Unauthorized/i);
				}
			});

			it("una petición con Origin (un navegador) es 403; con otro Content-Type, 415; un GET, 405 y un JSON roto, 400", async () => {
				assert.equal((await post({ "Content-Type": "application/json", Authorization: `Bearer ${token}`, Origin: "https://malo.ejemplo.com" })).status, 403);
				assert.equal((await post({ "Content-Type": "text/plain", Authorization: `Bearer ${token}` })).status, 415);
				assert.equal((await fetch(`${url}/mcp`, { headers: { Authorization: `Bearer ${token}` } })).status, 405);
				assert.equal((await post({ "Content-Type": "application/json", Authorization: `Bearer ${token}` }, "{no es json")).status, 400);
				assert.equal((await post({ "Content-Type": "application/json", Authorization: `Bearer ${token}` }, JSON.stringify([mensaje]))).status, 400, "los lotes de JSON-RPC no existen en 2025-06-18");
				assert.equal((await fetch(`${url}/otra-cosa`)).status, 404);
			});

			it("la respuesta es JSON (no un flujo) y devuelve el Mcp-Session-Id que le dieron, sin inventar ninguno", async () => {
				const sin = await post({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });
				assert.match(sin.headers.get("content-type") ?? "", /application\/json/);
				assert.equal(sin.headers.get("mcp-session-id"), null);
				const con = await post({ "Content-Type": "application/json", Authorization: `Bearer ${token}`, "Mcp-Session-Id": "sesion-de-otro" });
				assert.equal(con.headers.get("mcp-session-id"), "sesion-de-otro");
			});

			it("una notificación se contesta 202 sin cuerpo", async () => {
				const r = await post({ "Content-Type": "application/json", Authorization: `Bearer ${token}` }, JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
				assert.equal(r.status, 202);
				assert.equal(await r.text(), "");
			});

			it("un cuerpo de más de 1 MiB es 413", async () => {
				const r = await post({ "Content-Type": "application/json", Authorization: `Bearer ${token}` }, JSON.stringify({ ...mensaje, params: { relleno: "x".repeat(1_200_000) } }));
				assert.equal(r.status, 413);
			});
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("a la vez", () => {
			for (const transporte of ["stdio", "http"] as const) {
				it(`${transporte}: veinte llamadas en paralelo con la misma conexión, cada una con su respuesta`, async () => {
					const c = await conectar(transporte, gestionar.clave);
					const peticiones = Array.from({ length: 20 }, (_, i) =>
						i % 3 === 0
							? llamar(c, "atenea_buscar", { texto: "matrícula", limite: i + 1 })
							: i % 3 === 1
								? llamar(c, "atenea_memoria_leer", { nota: i % 2 ? "yo/yo.md" : "proyectos/atenea.md" })
								: llamar(c, "atenea_correo_listar", { limite: 2 })
					);
					const resultados = await Promise.all(peticiones);
					resultados.forEach((r, i) => {
						assert.equal(r.isError, false, `${i}: ${texto(r)}`);
						if (i % 3 === 0) assert.ok(r.structuredContent?.resultados);
						if (i % 3 === 1) assert.equal(r.structuredContent?.ruta ?? r.structuredContent?.id, i % 2 ? "yo/yo.md" : "proyectos/atenea.md");
						if (i % 3 === 2) assert.ok(r.structuredContent?.correos);
					});
					await c.cerrar();
				});
			}
		});

		/* ------------------------------------------------------------------------------------------------------ */
		describe("un correo nuevo, visto por el agente", () => {
			it("llega al IMAP de juguete, y el agente lo encuentra con buscar y listar", async () => {
				const c = await conectarStdio(gestionar.clave);
				inst.juguetes.imap.nuevo({
					cuenta: "ana@ejemplo.com",
					carpeta: "INBOX",
					fuente: mensajeDeJuguete({ asunto: "Aviso urgente del casero", cuerpo: "La caldera nueva se instala el lunes.", id: "caldera-0001@ejemplo.com", de: "Casero <casero@ejemplo.com>" })
				});
				let hallado = false;
				for (let i = 0; i < 40 && !hallado; i++) {
					const r = await llamar(c, "atenea_buscar", { texto: "caldera", en: ["correo"] });
					hallado = ((r.structuredContent?.resultados as unknown[]) ?? []).length > 0;
					if (!hallado) await esperar(500);
				}
				assert.ok(hallado, "el correo nuevo aparece en la búsqueda");
				const l = await llamar(c, "atenea_correo_listar", { limite: 1 });
				assert.equal((l.structuredContent?.correos as Array<{ asunto: string }>)[0]?.asunto, "Aviso urgente del casero");
				await c.cerrar();
			});

			it("reenviar lleva el correo original dentro, con su cuerpo y su adjunto (bytes idénticos)", async () => {
				const c = await conectarStdio(gestionar.clave);
				const binario = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 7 + 3) % 256));
				const frontera = "frontera-de-prueba-42";
				const fuente = [
					"MIME-Version: 1.0",
					"From: Casero <casero@ejemplo.com>",
					"To: ana@ejemplo.com",
					"Subject: Contrato de la caldera",
					"Date: " + new Date().toUTCString(),
					"Message-ID: <contrato-0001@ejemplo.com>",
					`Content-Type: multipart/mixed; boundary="${frontera}"`,
					"",
					`--${frontera}`,
					'Content-Type: text/plain; charset="utf-8"',
					"",
					"Te paso el contrato firmado de la caldera.",
					`--${frontera}`,
					'Content-Type: application/octet-stream; name="contrato.bin"',
					'Content-Disposition: attachment; filename="contrato.bin"',
					"Content-Transfer-Encoding: base64",
					"",
					binario.toString("base64").replace(/(.{76})/g, "$1\r\n"),
					`--${frontera}--`,
					""
				].join("\r\n");
				inst.juguetes.imap.nuevo({ cuenta: "ana@ejemplo.com", carpeta: "INBOX", fuente });
				let id: string | undefined;
				for (let i = 0; i < 40 && !id; i++) {
					const r = await llamar(c, "atenea_correo_listar", { limite: 10 });
					id = (r.structuredContent?.correos as Array<{ id: string; asunto: string }> | undefined)?.find((x) => x.asunto === "Contrato de la caldera")?.id;
					if (!id) await esperar(500);
				}
				assert.ok(id, "el correo con adjunto aparece");
				const antes = inst.juguetes.smtp.recibidos.length;
				const r = await llamar(c, "atenea_correo_reenviar", { correo: id, para: ["luis@ejemplo.com"], texto: "Mira esto.", confirmar: true });
				assert.equal(r.isError, false, texto(r));
				for (let i = 0; i < 40 && inst.juguetes.smtp.recibidos.length === antes; i++) await esperar(500);
				const sale = String(inst.juguetes.smtp.recibidos[antes]?.fuente ?? "");
				assert.ok(sale, "el correo salió por el SMTP de juguete");
				const plano = sale.replace(/=\r?\n/g, "").replace(/\r?\n/g, "\n");
				assert.match(plano, /Subject: RV: Contrato de la caldera/);
				assert.match(plano, /Mira esto\./);
				assert.match(plano, /Mensaje reenviado/);
				assert.match(plano, /Te paso el contrato firmado de la caldera\./, "lleva el cuerpo del original");
				assert.match(plano, /filename="?contrato\.bin/, "lleva el adjunto");
				assert.ok(sale.replace(/\s+/g, "").includes(binario.toString("base64").replace(/\s+/g, "")), "con los bytes idénticos");
				await c.cerrar();
			});
		});
	});
}
