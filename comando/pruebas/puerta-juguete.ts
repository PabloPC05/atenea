// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// La puerta de juguete: un servidor pequeño que imita la API del contrato (§5, §6, §7) y las rutas que el comando espera
// de las apps, con sus permisos, su idempotencia y sus errores. Es lo único contra lo que se prueban el comando y el MCP:
// nada de servicios reales, todo en 127.0.0.1 y en memoria.
//
// No es la puerta de verdad: no hay passkeys, ni dispositivos, ni firma hacia las apps. Aquí la puerta *es* las apps.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";

export type Permiso = "leer" | "enviar" | "gestionar";

export type Agente = {
	clave: string;
	id: string;
	nombre: string;
	permisos: Permiso[];
};

export type Correo = {
	id: string;
	carpeta: string;
	cuenta: string;
	de: string;
	para: string[];
	asunto: string;
	fecha: string;
	texto: string;
	leido: boolean;
	destacado: boolean;
};

export type Documento = {
	id: string;
	carpeta: string;
	nombre: string;
	fecha: string;
	tamano: number;
	texto?: string;
	contenido_base64?: string;
};

export type Nota = { ruta: string; titulo: string; fecha: string; texto: string };

export type Datos = { correo: Correo[]; archivos: Documento[]; carpetas: string[]; notas: Nota[] };

export type PeticionRegistrada = {
	metodo: string;
	ruta: string;
	consulta: Record<string, string>;
	autorizacion: string | undefined;
	idempotencia: string | undefined;
	cuerpo: unknown;
};

export type Opciones = {
	agentes?: Agente[];
	datos?: Partial<Datos>;
	/** Rutas que fallan: { "/api/v1/correo/buscar": 500 }. */
	fallos?: Record<string, number>;
	/** Milisegundos de espera antes de contestar, por ruta (para probar plazos). */
	lentitud?: Record<string, number>;
	/** Tamaño máximo del cuerpo en bytes (contrato §5: cada app documenta el suyo; 413 si se pasa). */
	tamanoMaximo?: number;
	/** Rutas que contestan un JSON enorme, con un campo de N bytes (para probar el tope de respuesta del comando). */
	inflado?: Record<string, number>;
};

export type PuertaDeJuguete = {
	url: string;
	peticiones: PeticionRegistrada[];
	datos: Datos;
	agentes: Agente[];
	cerrar: () => Promise<void>;
};

const DIA = "2026-11-26T09:30:00Z";

export function agentesDeJuguete(): Agente[] {
	return [
		{ clave: "clave-gestionar-0123456789", id: "a1", nombre: "Agente de pruebas", permisos: ["gestionar"] },
		{ clave: "clave-enviar-0123456789", id: "a2", nombre: "Agente que solo envía", permisos: ["enviar"] },
		{ clave: "clave-leer-0123456789", id: "a3", nombre: "Agente de solo lectura", permisos: ["leer"] },
		{ clave: "clave-sin-permisos-0123", id: "a4", nombre: "Agente sin permisos", permisos: [] }
	];
}

export function datosDeJuguete(): Datos {
	return {
		correo: [
			{
				id: "c_3hq8z0v2k1ma",
				carpeta: "entrada",
				cuenta: "ana@ejemplo.com",
				de: "bruno@ejemplo.com",
				para: ["ana@ejemplo.com"],
				asunto: "Factura de noviembre",
				fecha: DIA,
				texto: "Hola Ana:\n\nTe paso la factura de noviembre.\n\nUn saludo,\nBruno\n",
				leido: false,
				destacado: false
			},
			{
				id: "c_9vt2xw4m7qla",
				carpeta: "entrada",
				cuenta: "ana@ejemplo.com",
				de: "carla@ejemplo.com",
				para: ["ana@ejemplo.com"],
				asunto: "Comida del sábado",
				fecha: "2026-11-25T18:02:00Z",
				texto: "¿Quedamos a la una?\n",
				leido: true,
				destacado: false
			},
			{
				id: "c_5mn4pq8rt2wa",
				carpeta: "archivo",
				cuenta: "ana@ejemplo.com",
				de: "bruno@ejemplo.com",
				para: ["ana@ejemplo.com"],
				asunto: "Presupuesto antiguo",
				fecha: "2026-10-02T08:00:00Z",
				texto: "El presupuesto del año pasado.\n",
				leido: true,
				destacado: false
			}
		],
		archivos: [
			{
				id: "f_7k2m9xqa",
				carpeta: "Facturas",
				nombre: "factura-noviembre.pdf",
				fecha: DIA,
				tamano: 1200,
				contenido_base64: "JVBERi0xLjQK"
			},
			{
				id: "f_3p8n2wqz",
				carpeta: "Notas",
				nombre: "lista.md",
				fecha: "2026-11-20T10:00:00Z",
				tamano: 42,
				texto: "# Lista\n\n- pan\n- café\n",
				contenido_base64: "IyBMaXN0YQoKLSBwYW4KLSBjYWbDqQo="
			},
			{
				id: "f_8v1c4rtb",
				carpeta: "",
				nombre: "suelto.txt",
				fecha: "2026-11-01T12:00:00Z",
				tamano: 12,
				texto: "hola mundo\n",
				contenido_base64: "aG9sYSBtdW5kbwo="
			}
		],
		carpetas: ["", "Facturas", "Notas"],
		notas: [
			{ ruta: "proyectos/alfa.md", titulo: "Alfa", fecha: DIA, texto: "# Alfa\n\nProyecto de juguete.\n\n[véase el documento [doc: f_7k2m9xqa · Facturas/factura-noviembre.pdf]]\n" },
			{ ruta: "temas/cafe.md", titulo: "Café", fecha: "2026-11-19T07:00:00Z", texto: "# Café\n\nEspresso, filtrado y moka.\n" },
			{ ruta: "inbox.md", titulo: "Bandeja", fecha: "2026-11-24T20:00:00Z", texto: "# Bandeja\n\nResponder a Bruno.\n" }
		]
	};
}

/** Sin acentos y en minúsculas, para buscar como lo haría una persona. */
function plano(texto: string): string {
	return texto
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
}

function responderJson(respuesta: ServerResponse, estado: number, cuerpo: unknown): void {
	const texto = cuerpo === undefined ? "" : JSON.stringify(cuerpo);
	respuesta.writeHead(estado, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": String(Buffer.byteLength(texto))
	});
	respuesta.end(texto);
}

function responderError(respuesta: ServerResponse, estado: number, codigo: string, mensaje: string): void {
	responderJson(respuesta, estado, { error: { codigo, mensaje } });
}

/** Los permisos que da la clave: `gestionar` incluye los otros dos y `enviar` incluye `leer` (contrato §4.4). */
export function tienePermiso(agente: Agente, permiso: Permiso): boolean {
	if (agente.permisos.includes("gestionar")) return true;
	if (permiso === "gestionar") return false;
	if (agente.permisos.includes("enviar")) return true;
	return permiso === "leer";
}

/** Qué permiso pide cada ruta (las lecturas, `leer`; enviar y compartir, `enviar`; lo demás, `gestionar`). */
function permisoDe(metodo: string, ruta: string): Permiso {
	if (metodo === "GET") return "leer";
	if (metodo === "POST" && /^\/api\/v1\/correo\/mensajes(\/[^/]+(\/responder|\/reenviar)?)?$/.test(ruta)) return "enviar";
	if (metodo === "POST" && /^\/api\/v1\/archivos\/documentos\/[^/]+\/compartir$/.test(ruta)) return "enviar";
	return "gestionar";
}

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

const cursorDe = (indice: number): string => Buffer.from(`i:${indice}`).toString("base64url");
function indiceDe(cursor: string | null): number {
	if (!cursor) return 0;
	try {
		const texto = Buffer.from(cursor, "base64url").toString("utf8");
		const indice = Number(texto.replace(/^i:/, ""));
		return Number.isInteger(indice) && indice >= 0 ? indice : 0;
	} catch {
		return 0;
	}
}

/** La búsqueda de una app: `{ total, resultados }` con los campos del contrato §7. */
function buscarEn(datos: Datos, parte: string, consulta: string, limite: number) {
	const buscado = plano(consulta);
	const incluye = (...campos: (string | undefined)[]) => campos.some((campo) => campo && plano(campo).includes(buscado));
	if (parte === "correo") {
		const encontrados = datos.correo
			.filter((mensaje) => incluye(mensaje.asunto, mensaje.texto, mensaje.de))
			.map((mensaje) => ({
				id: mensaje.id,
				tipo: "correo",
				titulo: mensaje.asunto,
				resumen: mensaje.texto.replace(/\s+/g, " ").trim().slice(0, 120),
				fecha: mensaje.fecha,
				ruta_web: `/correo/mensaje/${mensaje.id}`
			}));
		return { total: encontrados.length, resultados: encontrados.slice(0, limite) };
	}
	if (parte === "archivos") {
		const encontrados = datos.archivos
			.filter((documento) => incluye(documento.nombre, documento.carpeta, documento.texto))
			.map((documento) => ({
				id: documento.id,
				tipo: "documento",
				titulo: documento.nombre,
				resumen: [documento.carpeta, documento.texto?.replace(/\s+/g, " ").trim()].filter(Boolean).join(" · ").slice(0, 120),
				fecha: documento.fecha,
				ruta_web: `/archivos/${encodeURIComponent(documento.id)}`
			}));
		return { total: encontrados.length, resultados: encontrados.slice(0, limite) };
	}
	const encontrados = datos.notas
		.filter((nota) => incluye(nota.titulo, nota.texto, nota.ruta))
		.map((nota) => ({
			id: nota.ruta,
			tipo: "nota",
			titulo: nota.titulo,
			resumen: nota.texto.replace(/\s+/g, " ").trim().slice(0, 120),
			fecha: nota.fecha,
			ruta_web: `/${nota.ruta}`
		}));
	return { total: encontrados.length, resultados: encontrados.slice(0, limite) };
}

/** Levanta la puerta de juguete en 127.0.0.1 (puerto libre). */
export function levantarPuerta(opciones: Opciones = {}): Promise<PuertaDeJuguete> {
	const agentes = opciones.agentes ?? agentesDeJuguete();
	const datos: Datos = { ...datosDeJuguete(), ...(opciones.datos ?? {}) };
	const peticiones: PeticionRegistrada[] = [];
	const tamanoMaximo = opciones.tamanoMaximo ?? 1024 * 1024;
	/** Lo que ya se contestó por clave de idempotencia (24 h en el contrato; aquí, mientras viva el servidor). */
	const idempotencias = new Map<string, { estado: number; cuerpo: unknown }>();

	const servidor: Server = createServer(async (peticion, respuesta) => {
		const url = new URL(peticion.url ?? "/", "http://127.0.0.1");
		const ruta = url.pathname;
		const metodo = peticion.method ?? "GET";

		let cuerpo: unknown;
		let textoCuerpo = "";
		if (metodo !== "GET" && metodo !== "DELETE") {
			try {
				textoCuerpo = await leerCuerpo(peticion, tamanoMaximo);
				cuerpo = textoCuerpo ? JSON.parse(textoCuerpo) : undefined;
			} catch (error) {
				if ((error as { codigo?: string }).codigo === "DEMASIADO_GRANDE") {
					responderError(respuesta, 413, "demasiado_grande", `el cuerpo pasa de ${tamanoMaximo} bytes`);
				} else {
					responderError(respuesta, 400, "peticion_invalida", "el cuerpo no es JSON");
				}
				return;
			}
		}

		const autorizacion = peticion.headers.authorization;
		const idempotencia = peticion.headers["idempotency-key"] as string | undefined;
		peticiones.push({
			metodo,
			ruta,
			consulta: Object.fromEntries(url.searchParams),
			autorizacion,
			idempotencia,
			cuerpo
		});

		const lentitud = opciones.lentitud?.[ruta];
		if (lentitud) await new Promise((seguir) => setTimeout(seguir, lentitud));

		const fallo = opciones.fallos?.[ruta];
		if (fallo) {
			responderError(respuesta, fallo, "fallo_de_juguete", `esta ruta falla a propósito (${fallo})`);
			return;
		}

		const relleno = opciones.inflado?.[ruta];
		if (relleno) {
			// Una respuesta enorme de verdad, para ver si el comando la corta o se la queda entera.
			responderJson(respuesta, 200, { total: 0, resultados: [], relleno: "a".repeat(relleno) });
			return;
		}

		if (ruta === "/salud") {
			responderJson(respuesta, 200, { estado: "bien", version: "juguete" });
			return;
		}

		const agente = agentes.find((candidato) => autorizacion === `Bearer ${candidato.clave}`);
		if (!ruta.startsWith("/api/v1/")) {
			responderError(respuesta, 404, "no_encontrado", "esa ruta no existe");
			return;
		}
		if (!agente) {
			responderError(respuesta, 401, "no_autorizado", "la clave del agente no vale");
			return;
		}

		// Repetir la misma clave de idempotencia devuelve lo mismo sin repetir el efecto (contrato §5).
		if (idempotencia) {
			const guardada = idempotencias.get(idempotencia);
			if (guardada) {
				responderJson(respuesta, guardada.estado, guardada.cuerpo);
				return;
			}
		}
		const contestar = (estado: number, contenido: unknown) => {
			if (idempotencia && estado < 300) idempotencias.set(idempotencia, { estado, cuerpo: contenido });
			responderJson(respuesta, estado, contenido);
		};

		const permiso = permisoDe(metodo, ruta);
		if (!tienePermiso(agente, permiso)) {
			responderError(respuesta, 403, "permiso_insuficiente", `la clave no tiene el permiso «${permiso}»`);
			return;
		}

		const limite = Math.min(Number(url.searchParams.get("limite") ?? 50) || 50, 200);
		const partes = ruta.split("/").filter(Boolean); // ["api","v1", part, resto…]
		const parte = partes[2] ?? "";
		const resto = "/" + partes.slice(3).join("/");

		if (ruta === "/api/v1/agentes/yo") {
			responderJson(respuesta, 200, { id: agente.id, nombre: agente.nombre, permisos: agente.permisos });
			return;
		}

		if (ruta === "/api/v1/buscar" && metodo === "GET") {
			const consulta = url.searchParams.get("q") ?? "";
			const porParte = ["correo", "archivos", "memoria"].map((una) => buscarEn(datos, una, consulta, limite));
			const resultados = porParte.flatMap((trozo) => trozo.resultados);
			responderJson(respuesta, 200, { total: porParte.reduce((suma, trozo) => suma + trozo.total, 0), resultados });
			return;
		}

		if (resto === "/buscar" && metodo === "GET" && ["correo", "archivos", "memoria"].includes(parte)) {
			responderJson(respuesta, 200, buscarEn(datos, parte, url.searchParams.get("q") ?? "", limite));
			return;
		}

		if (resto.startsWith("/resolver/") && metodo === "GET") {
			const id = decodeURIComponent(resto.slice("/resolver/".length));
			if (parte === "correo") {
				const mensaje = datos.correo.find((candidato) => candidato.id === id);
				if (!mensaje) return responderError(respuesta, 404, "no_encontrado", `no hay ningún correo ${id}`);
				responderJson(respuesta, 200, {
					...mensaje,
					tipo: "correo",
					titulo: mensaje.asunto,
					resumen: mensaje.texto.replace(/\s+/g, " ").trim().slice(0, 120),
					ruta_web: `/correo/mensaje/${mensaje.id}`
				});
				return;
			}
			if (parte === "archivos") {
				const documento = datos.archivos.find((candidato) => candidato.id === id);
				if (!documento) return responderError(respuesta, 404, "no_encontrado", `no hay ningún documento ${id}`);
				responderJson(respuesta, 200, {
					...documento,
					tipo: "documento",
					titulo: documento.nombre,
					ruta: [documento.carpeta, documento.nombre].filter(Boolean).join("/"),
					resumen: documento.texto?.replace(/\s+/g, " ").trim().slice(0, 120) ?? "",
					ruta_web: `/archivos/${encodeURIComponent(documento.id)}`
				});
				return;
			}
			const nota = datos.notas.find((candidata) => candidata.ruta === id);
			if (!nota) return responderError(respuesta, 404, "no_encontrado", `no hay ninguna nota ${id}`);
			responderJson(respuesta, 200, { ...nota, id: nota.ruta, tipo: "nota" });
			return;
		}

		if (resto.startsWith("/usos/") && metodo === "GET") {
			const id = decodeURIComponent(resto.slice("/usos/".length));
			const usos = datos.notas
				.filter((nota) => nota.texto.includes(id))
				.map((nota) => ({ nota: nota.ruta, titulo: nota.titulo, fecha: nota.fecha }));
			responderJson(respuesta, 200, { total: usos.length, usos });
			return;
		}

		// --- correo ---
		if (parte === "correo") {
			if (resto === "/mensajes" && metodo === "GET") {
				const carpeta = url.searchParams.get("carpeta");
				const lista = datos.correo.filter((mensaje) => !carpeta || mensaje.carpeta === carpeta);
				const desde = indiceDe(url.searchParams.get("despues"));
				const trozo = lista.slice(desde, desde + limite);
				const siguiente = desde + trozo.length < lista.length ? cursorDe(desde + trozo.length) : undefined;
				responderJson(respuesta, 200, {
					total: lista.length,
					resultados: trozo.map((mensaje) => ({
						id: mensaje.id,
						tipo: "correo",
						titulo: mensaje.asunto,
						resumen: `${mensaje.de}: ${mensaje.texto.replace(/\s+/g, " ").trim().slice(0, 90)}`,
						fecha: mensaje.fecha,
						leido: mensaje.leido,
						ruta_web: `/correo/mensaje/${mensaje.id}`
					})),
					...(siguiente ? { siguiente } : {})
				});
				return;
			}
			if (resto === "/mensajes" && metodo === "POST") {
				const datosCuerpo = (cuerpo ?? {}) as { para?: string[]; asunto?: string; texto?: string; copia?: string[] };
				if (!Array.isArray(datosCuerpo.para) || datosCuerpo.para.length === 0) {
					return responderError(respuesta, 400, "peticion_invalida", "falta a quién («para»)");
				}
				const id = `c_env${String(datos.correo.length + 1).padStart(3, "0")}xyz`;
				datos.correo.push({
					id,
					carpeta: "enviados",
					cuenta: "ana@ejemplo.com",
					de: "ana@ejemplo.com",
					para: datosCuerpo.para,
					asunto: datosCuerpo.asunto ?? "",
					fecha: "2026-12-01T10:00:00Z",
					texto: datosCuerpo.texto ?? "",
					leido: true,
					destacado: false
				});
				contestar(201, { id, estado: "enviado", para: datosCuerpo.para });
				return;
			}
			const mensaje = /^\/mensajes\/([^/]+)(\/responder|\/reenviar|\/mover)?$/.exec(resto);
			if (mensaje) {
				const id = decodeURIComponent(mensaje[1] as string);
				const accion = mensaje[2] ?? "";
				const encontrado = datos.correo.find((candidato) => candidato.id === id);
				if (!encontrado) return responderError(respuesta, 404, "no_encontrado", `no hay ningún correo ${id}`);
				if (accion === "/responder" && metodo === "POST") {
					contestar(200, { id: `c_rep${id.slice(4, 8)}xyz`, estado: "respondido", a: encontrado.de });
					return;
				}
				if (accion === "/reenviar" && metodo === "POST") {
					const datosCuerpo = (cuerpo ?? {}) as { para?: string[] };
					contestar(200, { id: `c_ree${id.slice(4, 8)}xyz`, estado: "reenviado", para: datosCuerpo.para ?? [] });
					return;
				}
				if (accion === "/mover" && metodo === "POST") {
					const datosCuerpo = (cuerpo ?? {}) as { carpeta?: string };
					if (!datosCuerpo.carpeta) return responderError(respuesta, 400, "peticion_invalida", "falta la carpeta");
					encontrado.carpeta = datosCuerpo.carpeta;
					contestar(200, { id, carpeta: encontrado.carpeta });
					return;
				}
				if (accion === "" && metodo === "PATCH") {
					const datosCuerpo = (cuerpo ?? {}) as { leido?: boolean; destacado?: boolean };
					if (typeof datosCuerpo.leido === "boolean") encontrado.leido = datosCuerpo.leido;
					if (typeof datosCuerpo.destacado === "boolean") encontrado.destacado = datosCuerpo.destacado;
					contestar(200, { id, leido: encontrado.leido, destacado: encontrado.destacado });
					return;
				}
				if (accion === "" && metodo === "DELETE") {
					datos.correo = datos.correo.filter((candidato) => candidato.id !== id);
					contestar(200, { id, borrado: true });
					return;
				}
			}
		}

		// --- archivos ---
		if (parte === "archivos") {
			if (resto === "/documentos" && metodo === "GET") {
				const carpeta = url.searchParams.get("carpeta");
				const rutaPedida = url.searchParams.get("ruta");
				let lista = datos.archivos;
				if (rutaPedida) lista = lista.filter((documento) => [documento.carpeta, documento.nombre].filter(Boolean).join("/") === rutaPedida);
				else if (carpeta !== null) lista = lista.filter((documento) => documento.carpeta === carpeta);
				const desde = indiceDe(url.searchParams.get("despues"));
				const trozo = lista.slice(desde, desde + limite);
				const siguiente = desde + trozo.length < lista.length ? cursorDe(desde + trozo.length) : undefined;
				responderJson(respuesta, 200, {
					total: lista.length,
					resultados: trozo.map((documento) => ({
						id: documento.id,
						tipo: "documento",
						titulo: documento.nombre,
						resumen: documento.carpeta,
						fecha: documento.fecha,
						ruta_web: `/archivos/${encodeURIComponent(documento.id)}`
					})),
					...(siguiente ? { siguiente } : {})
				});
				return;
			}
			if (resto === "/documentos" && metodo === "POST") {
				const datosCuerpo = (cuerpo ?? {}) as { carpeta?: string; nombre?: string; contenido_base64?: string };
				if (!datosCuerpo.nombre) return responderError(respuesta, 400, "peticion_invalida", "falta el nombre");
				const contenido = Buffer.from(datosCuerpo.contenido_base64 ?? "", "base64");
				if (contenido.byteLength > 256) {
					return responderError(respuesta, 413, "demasiado_grande", "el documento pasa del límite de esta app");
				}
				const id = `f_sub${String(datos.archivos.length + 1).padStart(3, "0")}x`;
				datos.archivos.push({
					id,
					carpeta: datosCuerpo.carpeta ?? "",
					nombre: datosCuerpo.nombre,
					fecha: "2026-12-01T10:00:00Z",
					tamano: contenido.byteLength,
					texto: contenido.toString("utf8"),
					contenido_base64: contenido.toString("base64")
				});
				const carpeta = datosCuerpo.carpeta ?? "";
				if (carpeta && !datos.carpetas.includes(carpeta)) datos.carpetas.push(carpeta);
				contestar(201, { id, ruta: carpeta ? `${carpeta}/${datosCuerpo.nombre}` : datosCuerpo.nombre });
				return;
			}
			const documento = /^\/documentos\/([^/]+)(\/mover|\/compartir)?$/.exec(resto);
			if (documento) {
				const id = decodeURIComponent(documento[1] as string);
				const accion = documento[2] ?? "";
				const encontrado = datos.archivos.find((candidato) => candidato.id === id);
				if (!encontrado) return responderError(respuesta, 404, "no_encontrado", `no hay ningún documento ${id}`);
				if (accion === "/mover" && metodo === "POST") {
					const datosCuerpo = (cuerpo ?? {}) as { carpeta?: string };
					if (datosCuerpo.carpeta === undefined) return responderError(respuesta, 400, "peticion_invalida", "falta la carpeta");
					encontrado.carpeta = datosCuerpo.carpeta;
					contestar(200, { id, carpeta: encontrado.carpeta });
					return;
				}
				if (accion === "/compartir" && metodo === "POST") {
					contestar(200, {
						id,
						enlace: `https://atenea.ejemplo.com/s/${createHash("sha256").update(id).digest("hex").slice(0, 10)}`,
						caduca: "2026-12-08T10:00:00Z"
					});
					return;
				}
				if (accion === "" && metodo === "DELETE") {
					datos.archivos = datos.archivos.filter((candidato) => candidato.id !== id);
					contestar(200, { id, borrado: true });
					return;
				}
			}
			if (resto === "/carpetas" && metodo === "GET") {
				responderJson(respuesta, 200, { total: datos.carpetas.length, resultados: datos.carpetas.map((carpeta) => ({ ruta: carpeta })) });
				return;
			}
			if (resto === "/carpetas" && metodo === "POST") {
				const datosCuerpo = (cuerpo ?? {}) as { ruta?: string };
				if (!datosCuerpo.ruta) return responderError(respuesta, 400, "peticion_invalida", "falta la ruta");
				if (datos.carpetas.includes(datosCuerpo.ruta)) return responderError(respuesta, 409, "ya_existe", "esa carpeta ya está");
				datos.carpetas.push(datosCuerpo.ruta);
				contestar(201, { ruta: datosCuerpo.ruta });
				return;
			}
		}

		// --- memoria ---
		if (parte === "memoria") {
			if (resto === "/notas" && metodo === "GET") {
				const desde = indiceDe(url.searchParams.get("despues"));
				const trozo = datos.notas.slice(desde, desde + limite);
				const siguiente = desde + trozo.length < datos.notas.length ? cursorDe(desde + trozo.length) : undefined;
				responderJson(respuesta, 200, {
					total: datos.notas.length,
					resultados: trozo.map((nota) => ({ id: nota.ruta, tipo: "nota", titulo: nota.titulo, resumen: "", fecha: nota.fecha, ruta_web: `/${nota.ruta}` })),
					...(siguiente ? { siguiente } : {})
				});
				return;
			}
			if (resto === "/buscar" && metodo === "GET") {
				responderJson(respuesta, 200, buscarEn(datos, "memoria", url.searchParams.get("q") ?? "", limite));
				return;
			}
			const nota = /^\/notas\/(.+?)(\/anexos|\/mover)?$/.exec(resto);
			if (nota) {
				const rutaNota = decodeURIComponent(nota[1] as string);
				const accion = nota[2] ?? "";
				const encontrada = datos.notas.find((candidata) => candidata.ruta === rutaNota);
				if (accion === "/anexos" && metodo === "POST") {
					if (!encontrada) return responderError(respuesta, 404, "no_encontrado", `no hay ninguna nota ${rutaNota}`);
					encontrada.texto += String((cuerpo as { texto?: string })?.texto ?? "");
					contestar(200, { ruta: rutaNota, anexado: true });
					return;
				}
				if (accion === "/mover" && metodo === "POST") {
					if (!encontrada) return responderError(respuesta, 404, "no_encontrado", `no hay ninguna nota ${rutaNota}`);
					const destino = String((cuerpo as { a?: string })?.a ?? "");
					if (!destino) return responderError(respuesta, 400, "peticion_invalida", "falta la ruta nueva");
					encontrada.ruta = destino;
					contestar(200, { ruta: destino });
					return;
				}
				if (accion === "" && metodo === "GET") {
					if (!encontrada) return responderError(respuesta, 404, "no_encontrado", `no hay ninguna nota ${rutaNota}`);
					responderJson(respuesta, 200, { ...encontrada, id: encontrada.ruta, tipo: "nota" });
					return;
				}
				if (accion === "" && metodo === "PUT") {
					const textoNuevo = String((cuerpo as { texto?: string })?.texto ?? "");
					if (encontrada) encontrada.texto = textoNuevo;
					else datos.notas.push({ ruta: rutaNota, titulo: rutaNota.split("/").pop() ?? rutaNota, fecha: "2026-12-01T10:00:00Z", texto: textoNuevo });
					contestar(200, { ruta: rutaNota, escrito: true });
					return;
				}
				if (accion === "" && metodo === "DELETE") {
					if (!encontrada) return responderError(respuesta, 404, "no_encontrado", `no hay ninguna nota ${rutaNota}`);
					datos.notas = datos.notas.filter((candidata) => candidata.ruta !== rutaNota);
					contestar(200, { ruta: rutaNota, borrada: true });
					return;
				}
			}
		}

		responderError(respuesta, 404, "no_encontrado", `no hay nada en ${metodo} ${ruta}`);
	});

	return new Promise((resolver) => {
		servidor.listen(0, "127.0.0.1", () => {
			const puerto = (servidor.address() as AddressInfo).port;
			resolver({
				url: `http://127.0.0.1:${puerto}`,
				peticiones,
				datos,
				agentes,
				cerrar: () =>
					new Promise((cerrado) => {
						servidor.close(() => cerrado());
						servidor.closeAllConnections?.();
					})
			});
		});
	});
}
