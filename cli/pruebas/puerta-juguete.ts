// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// La puerta de juguete: un servidor pequeño que imita la API de verdad de las cuatro piezas —la puerta, el correo, los
// archivos y la memoria— con sus rutas, sus formas de respuesta, sus permisos y su idempotencia. Es lo único contra lo que
// se prueban el comando y el MCP: nada de servicios reales, todo en 127.0.0.1 y en memoria.
//
// Lo que imita, palabra por palabra de la documentación de cada repo:
//   la puerta   `/api/v1/buscar` (§7, con `app` y `caidas`), `/api/v1/dispositivos/quien` (§4.3, v0.6) y `/salud`
//   correo      `GET /correos`, `GET /correos/<id>`, `POST /preparar | /enviar | /responder | /reenviar | /marcar | /mover`
//   archivos    `GET /archivos | /leer | /id | /ruta | /resolver`, `POST /subir | /subidas (+ PUT /subidas/<id>/trozos, POST …/cerrar) | /mover | /papelera | /compartir | /carpetas`
//   memoria     `GET|POST /notas`, `GET|PUT|DELETE /notas/<ruta>`, `POST /notas/mover | /notas/<ruta>/editar`, `/resolver`, `/usos`
//
// No es la puerta de verdad: no hay passkeys, ni dispositivos, ni firma hacia las apps. Aquí la puerta *es* las apps.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type Permiso = "leer" | "enviar" | "gestionar";

export type Agente = {
	clave: string;
	id: string;
	/** `agente` o `dispositivo`, como en la puerta de verdad. */
	tipo: string;
	nombre: string;
	permisos: Permiso[];
	/** El `sujeto` con el que firma la puerta (`agente:<id>`); si no se dice, se compone con el tipo y el id. */
	sujeto?: string;
};

export type Correo = {
	id: string;
	cuenta: string;
	carpeta: string;
	de: string;
	para: string;
	asunto: string;
	fecha: string;
	texto: string;
	leido: boolean;
	destacado: boolean;
	/** Los adjuntos (opcional): `texto` para los de texto, `base64` para el resto, como los da la acción `adjunto` de Correo. */
	adjuntos?: { nombre: string; tipo: string; texto?: string; base64?: string }[];
};

export type Documento = {
	id: string;
	carpeta: string;
	nombre: string;
	fecha: string;
	tamano: number;
	texto?: string;
};

export type Nota = { ruta: string; titulo: string; fecha: string; texto: string };

export type EspacioJuguete = { id: string; nombre: string; indexarIds?: boolean; soloLectura?: boolean };
export type ArchivoDeEspacio = { ruta: string; contenido?: string; tamano?: number; fecha?: string };

export type Datos = {
	correo: Correo[];
	archivos: Documento[];
	carpetas: string[];
	notas: Nota[];
	espacios?: EspacioJuguete[];
	archivosDeEspacios?: Record<string, ArchivoDeEspacio[]>;
	carpetasDeEspacios?: Record<string, string[]>;
	perfilesSync?: Record<string, Record<string, { activo: boolean; ignorar: string[]; solo_lectura?: boolean }>>;
};

export type PeticionRegistrada = {
	metodo: string;
	ruta: string;
	consulta: Record<string, string>;
	autorizacion: string | undefined;
	idempotencia: string | undefined;
	cuerpo: unknown;
	/** Los bytes tal cual de una subida (`POST /archivos/subir`). */
	cuerpoCrudo?: Buffer;
};

export type Opciones = {
	/** `preparar` da a las personas como cadenas (`ana@ejemplo.com`) y no como `{ name, address }`: las dos formas existen. */
	personasComoCadenas?: boolean;
	agentes?: Agente[];
	datos?: Partial<Datos>;
	/** Rutas que fallan: { "/api/v1/correo/correos": 500 }. */
	fallos?: Record<string, number>;
	/** Apps que no contestan en `/api/v1/buscar`: se apuntan en `caidas` (contrato §7). */
	caidas?: string[];
	/** Milisegundos de espera antes de contestar, por ruta (para probar plazos). */
	lentitud?: Record<string, number>;
	/** Tamaño máximo del cuerpo en bytes (contrato §5: cada app documenta el suyo; 413 si se pasa). */
	tamanoMaximo?: number;
	/** Rutas que contestan un JSON enorme, con un campo de N bytes (para probar el tope de respuesta del comando). */
	inflado?: Record<string, number>;
	/** No guarda lo que se sube por trozos (solo su tamaño y su sha256): para subir cientos de MiB sin llenar la memoria de la prueba. */
	sinGuardar?: boolean;
	/**
	 * Fallos inyectados en las subidas por trozos, para probar que se aguanta un corte. `trozo` es el número (de 1) de la
	 * petición `PUT …/trozos` que falla, `como` qué le pasa: `cortar` guarda el trozo y corta la conexión sin contestar (se
	 * pierde la respuesta), `503` contesta 503 sin guardarlo, `cortar-sin-guardar` corta sin guardarlo. Con `veces` se repite.
	 */
	fallaTrozo?: { trozo: number; como: "cortar" | "cortar-sin-guardar" | "503"; veces?: number };
	/** Corta la conexión de `GET /archivos/descargar` tras tantos bytes (una descarga que se corta a medias). */
	cortarDescarga?: number;
	/** `/dispositivos/quien` sin `sujeto`, como una puerta anterior a la v0.6 (el comando lo compone con `tipo` e `id`). */
	sinSujeto?: boolean;
};

export type PuertaDeJuguete = {
	url: string;
	peticiones: PeticionRegistrada[];
	datos: Datos;
	agentes: Agente[];
	/** Los bytes de lo subido (`POST /subir` o por trozos), por el `f_…` que se le dio. */
	subidos: Map<string, Buffer>;
	/** Lo subido por trozos con `sinGuardar`: su tamaño y su sha256. */
	huellas: Map<string, { tamano: number; sha256: string }>;
	/** Las opciones con las que se levantó, que se pueden cambiar en caliente (por ejemplo, dejar de inyectar un fallo). */
	ajustes: Opciones;
	/** Se olvida de todas las subidas a medias, como una app que las ha caducado. */
	olvidarSubidas: () => void;
	/** Las subidas por trozos que siguen abiertas (a medias): lo que no se ha cerrado ni cancelado. */
	subidasAbiertas: () => string[];
	cerrar: () => Promise<void>;
};

const DIA = "2026-11-26T09:30:00Z";

/**
 * Bytes de juguete **reproducibles** de cualquier tamaño: un bloque de 1 MiB que se repite, numerado. Sirven para bajar cientos de MiB
 * sin tenerlos en memoria (la puerta de juguete los saca según toca) y para saber su sha256 sin guardarlos.
 */
const BLOQUE = (() => {
	const bloque = Buffer.alloc(1024 * 1024);
	let h = createHash("sha256").update("atenea-juguete").digest();
	for (let i = 0; i < bloque.length; i += 32) {
		bloque.set(h, i);
		h = createHash("sha256").update(h).digest();
	}
	return bloque;
})();

/** Cada bloque lleva su número al principio: un trozo cambiado de sitio, o repetido, no pasa por bueno. */
export function* bytesDeJuguete(tamano: number): Generator<Buffer> {
	let numero = 0;
	for (let resto = tamano; resto > 0; resto -= BLOQUE.byteLength) {
		const bloque = Buffer.from(BLOQUE);
		bloque.writeBigUInt64BE(BigInt(numero++), 0);
		yield resto >= BLOQUE.byteLength ? bloque : bloque.subarray(0, resto);
	}
}

export function huellaDeJuguete(tamano: number): string {
	const hash = createHash("sha256");
	for (const trozo of bytesDeJuguete(tamano)) hash.update(trozo);
	return hash.digest("hex");
}

export function agentesDeJuguete(): Agente[] {
	return [
		{ clave: "clave-gestionar-0123456789", id: "a1", tipo: "agente", nombre: "Agente de pruebas", permisos: ["gestionar"] },
		{ clave: "clave-enviar-0123456789", id: "a2", tipo: "agente", nombre: "Agente que solo envía", permisos: ["enviar"] },
		{ clave: "clave-leer-0123456789", id: "a3", tipo: "agente", nombre: "Agente de solo lectura", permisos: ["leer"] },
		{ clave: "clave-sin-permisos-0123", id: "a4", tipo: "agente", nombre: "Agente sin permisos", permisos: [] }
	];
}

export function datosDeJuguete(): Datos {
	return {
		correo: [
			{
				id: "c_3hq8z0v2k1ma",
				cuenta: "ana@ejemplo.com",
				carpeta: "entrada",
				de: "bruno@ejemplo.com",
				para: "ana@ejemplo.com",
				asunto: "Factura de noviembre",
				fecha: DIA,
				texto: "Hola Ana:\n\nTe paso la factura de noviembre.\n\nUn saludo,\nBruno\n",
				leido: false,
				destacado: false
			},
			{
				id: "c_9vt2xw4m7qla",
				cuenta: "ana@ejemplo.com",
				carpeta: "entrada",
				de: "carla@ejemplo.com",
				para: "ana@ejemplo.com",
				asunto: "Comida del sábado",
				fecha: "2026-11-25T18:02:00Z",
				texto: "¿Quedamos a la una?\n",
				leido: true,
				destacado: false
			},
			{
				id: "c_5mn4pq8rt2wa",
				cuenta: "ana@ejemplo.com",
				carpeta: "archivo",
				de: "bruno@ejemplo.com",
				para: "ana@ejemplo.com",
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
				tamano: 1200
			},
			{
				id: "f_3p8n2wqz",
				carpeta: "Notas",
				nombre: "lista.md",
				fecha: "2026-11-20T10:00:00Z",
				tamano: 42,
				texto: "# Lista\n\n- pan\n- café\n"
			},
			{
				id: "f_8v1c4rtb",
				carpeta: "",
				nombre: "suelto.txt",
				fecha: "2026-11-01T12:00:00Z",
				tamano: 12,
				texto: "hola mundo\n"
			}
		],
		carpetas: ["", "Facturas", "Notas"],
		espacios: [
			{ id: "boveda", nombre: "Bóveda", indexarIds: true, soloLectura: false },
			{ id: "proyectos", nombre: "Proyectos", indexarIds: false, soloLectura: false }
		],
		archivosDeEspacios: {
			proyectos: [
				{ ruta: "codigo/app.js", contenido: "console.log('hola');\n", tamano: 20, fecha: DIA },
				{ ruta: "documentacion/guia.md", contenido: "# Guía\n", tamano: 8, fecha: DIA }
			]
		},
		carpetasDeEspacios: { proyectos: ["codigo", "documentacion"] },
		perfilesSync: { },
		notas: [
			{
				ruta: "proyectos/alfa.md",
				titulo: "Alfa",
				fecha: DIA,
				texto: "# Alfa\n\nProyecto de juguete.\n\n[véase el documento [doc: f_7k2m9xqa · Facturas/factura-noviembre.pdf]]\n"
			},
			{ ruta: "temas/cafe.md", titulo: "Café", fecha: "2026-11-19T07:00:00Z", texto: "# Café\n\nEspresso, filtrado y moka.\n" },
			{ ruta: "inbox.md", titulo: "Bandeja", fecha: "2026-11-24T20:00:00Z", texto: "# Bandeja\n\nResponder a Bruno.\n" }
		]
	};
}

/** El `hash` de una nota, como el que devuelve la memoria (lo que hay que dar para escribirla). */
function hashDe(texto: string): string {
	return createHash("sha256").update(texto, "utf8").digest("hex").slice(0, 12);
}

/** El `c_` de un correo de juguete, para las respuestas que lo dan. */
const idDeCorreo = (correo: Correo) => correo.id;

/** La ficha de un correo para citar (lo que devuelve `GET /resolver/<id>`, contrato §6). */
function resolverCorreo(correo: Correo) {
	return {
		id: idDeCorreo(correo),
		id_c: idDeCorreo(correo),
		tipo: "correo",
		titulo: correo.asunto,
		resumen: correo.texto.replace(/\s+/g, " ").trim().slice(0, 120),
		fecha: correo.fecha,
		de: correo.de,
		cuenta: correo.cuenta,
		cita: `[correo: ${idDeCorreo(correo)} · ${correo.fecha.slice(0, 10)} · «${correo.asunto}»]`,
		ruta_web: `/correo/correo/${idDeCorreo(correo)}`,
		carpetas: [correo.carpeta]
	};
}

/** Un documento en la forma de la API de archivos. */
function documento(datos: Datos, doc: Documento) {
	const ruta = [doc.carpeta, doc.nombre].filter(Boolean).join("/");
	return {
		id: doc.id,
		tipo: "archivo",
		titulo: doc.nombre,
		ruta,
		tamano: doc.tamano,
		fecha: doc.fecha,
		sha256: "0".repeat(64),
		en_papelera: false,
		ruta_web: `/archivos/${ruta}`,
		cita: `[doc: ${doc.id} · ${ruta}]`
	};
}

/** Una nota en la forma de la API de la memoria. */
function notaCompleta(nota: Nota) {
	const nombre = (nota.ruta.split("/").pop() ?? nota.ruta).replace(/\.md$/i, "");
	return {
		id: nota.ruta,
		tipo: "nota",
		ruta: nota.ruta,
		nombre,
		titulo: nota.titulo,
		resumen: nota.texto.replace(/^#.*$/gm, "").replace(/\s+/g, " ").trim().slice(0, 120),
		texto: nota.texto,
		hash: hashDe(nota.texto),
		fecha: nota.fecha,
		secciones: [],
		frontmatter: {},
		cita: `[[${nombre}]]`,
		ruta_web: null
	};
}

/** La fila de un correo en un listado o en una búsqueda. */
function filaDeCorreo(correo: Correo) {
	return {
		id: idDeCorreo(correo),
		id_c: idDeCorreo(correo),
		cuenta: correo.cuenta,
		fecha: correo.fecha,
		de: correo.de,
		para: correo.para,
		asunto: correo.asunto,
		extracto: correo.texto.replace(/\s+/g, " ").trim().slice(0, 120),
		leido: correo.leido,
		...(correo.destacado ? { destacado: true } : {}),
		carpetas: [correo.carpeta]
	};
}

/** La fila de una búsqueda (§7), con `ruta_web` a `null` cuando la app no tiene web (la memoria). */
function filaDeBusqueda(parte: string, fila: { id: string; tipo: string; titulo: string; resumen: string; fecha: string; ruta_web: string | null }) {
	return { app: parte, ...fila };
}

/** ¿El texto contiene todas las palabras (sin acentos ni mayúsculas)? */
function coincide(texto: string, consulta: string): boolean {
	const limpiar = (valor: string) =>
		valor
			.normalize("NFD")
			.replace(/[\u0300-\u036f]/g, "")
			.toLowerCase();
	const buscado = limpiar(consulta).split(/\s+/).filter(Boolean);
	const donde = limpiar(texto);
	return buscado.every((palabra) => donde.includes(palabra));
}

export function levantarPuerta(opciones: Opciones = {}): Promise<PuertaDeJuguete> {
	const peticiones: PeticionRegistrada[] = [];
	const agentes = opciones.agentes ?? agentesDeJuguete();
	const datos: Datos = { ...datosDeJuguete(), ...opciones.datos };
	const idempotencias = new Map<string, { estado: number; cuerpo: unknown }>();
	let contador = 0;
	const subidos = new Map<string, Buffer>();
	const huellas = new Map<string, { tamano: number; sha256: string }>();
	let trozosVistos = 0;
	let fallosHechos = 0;
	/** Las subidas por trozos a medias: lo recibido hasta ahora. */
	const subidas = new Map<
		string,
		{ carpeta: string; nombre: string; bytes: number; recibido: Buffer[]; recibidos: number; hash: ReturnType<typeof createHash>; ultimo: Buffer }
	>();
	/** Los documentos tirados a la papelera (para que `DELETE /papelera` cuente lo que vacía). */
	const papelera = new Map<string, Documento>();

	function responderJson(respuesta: ServerResponse, estado: number, cuerpo: unknown): void {
		const texto = JSON.stringify(cuerpo);
		respuesta.writeHead(estado, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(texto)) });
		respuesta.end(texto);
	}

	function responderError(respuesta: ServerResponse, estado: number, codigo: string, mensaje: string): void {
		responderJson(respuesta, estado, { error: { codigo, mensaje } });
	}

	/** Lo que pide cada ruta: el permiso que la app de verdad comprueba antes de hacer nada. */
	function permisoDe(metodo: string, ruta: string): Permiso {
		if (ruta.startsWith("/api/v1/memoria")) {
			if (metodo === "GET") return "leer";
			return "gestionar";
		}
		if (ruta.startsWith("/api/v1/archivos")) {
			if (metodo === "GET") return "leer";
			if (/\/compartir/.test(ruta)) return "enviar";
			return "gestionar";
		}
		if (ruta.startsWith("/api/v1/correo")) {
			if (metodo === "GET") return "leer";
			if (/\/(preparar|adjunto)$/.test(ruta)) return "leer";
			if (/\/(enviar|responder|reenviar)$/.test(ruta)) return "enviar";
			return "gestionar";
		}
		return "leer";
	}

	function tienePermiso(agente: Agente, permiso: Permiso): boolean {
		if (agente.permisos.includes("gestionar")) return true;
		if (agente.permisos.includes("enviar")) return permiso !== "gestionar";
		return agente.permisos.includes("leer") && permiso === "leer";
	}

	async function leerCuerpo(peticion: IncomingMessage, maximo: number): Promise<Buffer> {
		return new Promise((resolver, rechazar) => {
			const trozos: Buffer[] = [];
			let tamano = 0;
			// Como la puerta de verdad: al pasarse se sigue leyendo (sin guardar nada) y se contesta 413, no se corta la conexión.
			peticion.on("data", (trozo: Buffer) => {
				tamano += trozo.byteLength;
				if (tamano <= maximo) trozos.push(trozo);
			});
			peticion.on("end", () => (tamano > maximo ? rechazar(Object.assign(new Error("cuerpo_demasiado_grande"), { codigo: 413 })) : resolver(Buffer.concat(trozos))));
			peticion.on("error", rechazar);
		});
	}

	/** Una página de resultados con su cursor opaco (una cadena, §5): `<prefijo>:<posición>`. `undefined` si el cursor no vale. */
	function paginar<T>(todos: T[], despues: string | undefined, limite: number, prefijo: string): { pagina: T[]; siguiente?: string } | undefined {
		let desde = 0;
		if (despues !== undefined && despues !== "") {
			const abierto = new RegExp(`^${prefijo}:(\\d+)$`).exec(despues);
			if (!abierto) return undefined;
			desde = Number(abierto[1]);
		}
		const pagina = todos.slice(desde, desde + limite);
		return { pagina, ...(desde + limite < todos.length ? { siguiente: `${prefijo}:${desde + limite}` } : {}) };
	}

	/** Busca en una parte lo que coincide, con la forma del contrato (§7). */
	function buscarEn(parte: string, consulta: string, limite: number) {
		const filas: ReturnType<typeof filaDeBusqueda>[] = [];
		if (parte === "correo") {
			for (const correo of datos.correo) {
				if (!coincide(`${correo.asunto} ${correo.texto} ${correo.de}`, consulta)) continue;
				filas.push(
					filaDeBusqueda("correo", {
						id: correo.id,
						tipo: "correo",
						titulo: correo.asunto,
						resumen: correo.texto.replace(/\s+/g, " ").trim().slice(0, 120),
						fecha: correo.fecha,
						ruta_web: `/correo/correo/${correo.id}`
					})
				);
			}
		} else if (parte === "archivos") {
			for (const doc of datos.archivos) {
				if (!coincide(`${doc.nombre} ${doc.carpeta} ${doc.texto ?? ""}`, consulta)) continue;
				filas.push(
					filaDeBusqueda("archivos", {
						id: doc.id,
						tipo: "archivo",
						titulo: doc.nombre,
						resumen: (doc.texto ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
						fecha: doc.fecha,
						ruta_web: `/archivos/${[doc.carpeta, doc.nombre].filter(Boolean).join("/")}`
					})
				);
			}
		} else {
			for (const nota of datos.notas) {
				if (!coincide(`${nota.titulo} ${nota.texto} ${nota.ruta}`, consulta)) continue;
				filas.push(
					filaDeBusqueda("memoria", {
						id: nota.ruta,
						tipo: "nota",
						titulo: nota.titulo,
						resumen: nota.texto.replace(/^#.*$/gm, "").replace(/\s+/g, " ").trim().slice(0, 120),
						fecha: nota.fecha,
						ruta_web: null
					})
				);
			}
		}
		return { total: filas.length, resultados: filas };
	}

	/** Las notas que citan un `f_…` o un `c_…` (lo que devuelve la memoria en `/usos/<id>`). */
	function usosDe(id: string) {
		const cita = id.startsWith("f_") ? `[doc: ${id}` : id.startsWith("c_") ? `[correo: ${id}` : "";
		if (!cita) return [];
		const usos: { nota: string; titulo: string; linea: number; texto: string; cita: string }[] = [];
		for (const nota of datos.notas) {
			nota.texto.split("\n").forEach((linea, indice) => {
				if (!linea.includes(id)) return;
				const encontrada = new RegExp(`\\[doc: ${id}[^\\]]*\\]|\\[correo: ${id}[^\\]]*\\]`).exec(linea);
				usos.push({
					nota: nota.ruta,
					titulo: nota.titulo,
					linea: indice + 1,
					texto: linea.trim(),
					cita: encontrada ? encontrada[0] : `${cita}]`
				});
			});
		}
		return usos;
	}

	const servidor: Server = createServer(async (peticion, respuesta) => {
		const url = new URL(peticion.url ?? "/", "http://127.0.0.1");
		const metodo = peticion.method ?? "GET";
		const ruta = url.pathname;
		const consulta = Object.fromEntries(url.searchParams);
		const autorizacion = peticion.headers.authorization;
		const idempotencia = peticion.headers["idempotency-key"] as string | undefined;

		let crudo: Buffer;
		try {
			crudo = await leerCuerpo(peticion, opciones.tamanoMaximo ?? 25 * 1024 * 1024);
		} catch {
			responderError(respuesta, 413, "cuerpo_demasiado_grande", "El cuerpo pasa del límite de esta ruta.");
			return;
		}
		const esJson = (peticion.headers["content-type"] ?? "").includes("application/json");
		let cuerpo: unknown;
		if (esJson && crudo.length > 0) {
			try {
				cuerpo = JSON.parse(crudo.toString("utf8"));
			} catch {
				responderError(respuesta, 400, "peticion_invalida", "eso no es JSON");
				return;
			}
		}

		const registro: PeticionRegistrada = {
			metodo,
			ruta,
			consulta,
			autorizacion,
			idempotencia,
			cuerpo,
			...(crudo.length && !esJson ? { cuerpoCrudo: crudo } : {})
		};
		peticiones.push(registro);

		if (ruta === "/salud") {
			responderJson(respuesta, 200, { estado: "bien", version: "juguete" });
			return;
		}

		const relleno = opciones.inflado?.[ruta];
		if (relleno !== undefined) {
			responderJson(respuesta, 200, { total: 0, resultados: [], relleno: "a".repeat(relleno) });
			return;
		}
		for (const [patron, retraso] of Object.entries(opciones.lentitud ?? {})) {
			if (ruta === patron || ruta.startsWith(patron)) await new Promise((seguir) => setTimeout(seguir, retraso));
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

		// Las rutas que fallan a propósito, también `/dispositivos/quien`: es como se prueba que una puerta sin esa ruta no
		// bloquea las órdenes (decide su 403).
		const fallo = opciones.fallos?.[ruta] ?? opciones.fallos?.[`${metodo} ${ruta}`];
		if (fallo !== undefined) {
			responderError(respuesta, fallo, fallo === 401 ? "no_autorizado" : "error", `esta ruta falla a propósito (${fallo})`);
			return;
		}

		// La puerta dice quién llama: cualquier clave válida, sin más permisos (contrato §4.3).
		if (ruta === "/api/v1/dispositivos/quien") {
			responderJson(respuesta, 200, {
				// `sujeto` es lo que firma la puerta: `agente:<id>` o `dispositivo:<id>`.
				...(opciones.sinSujeto ? {} : { sujeto: agente.sujeto ?? `${agente.tipo}:${agente.id}` }),
				id: agente.id,
				tipo: agente.tipo,
				nombre: agente.nombre,
				// La puerta de verdad los da como cadena separada por comas (lo que se firma en `X-Atenea-Permisos`).
				permisos: agente.permisos.join(",")
			});
			return;
		}
		// El nombre de la v0.5, que la puerta sigue sirviendo por compatibilidad: el comando ya no lo usa.
		if (ruta === "/api/v1/dispositivos/yo") {
			responderJson(respuesta, 200, {
				id: agente.id,
				tipo: agente.tipo,
				nombre: agente.nombre,
				permisos: agente.permisos.join(",")
			});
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


		const partes = ruta.split("/").filter(Boolean); // ["api","v1", app, …]
		const app = partes[2] ?? "";
		const resto = "/" + partes.slice(3).join("/");
		const limite = Math.min(Number(consulta.limite ?? 50) || 50, 200);
		const cuerpoObjeto = (cuerpo ?? {}) as Record<string, unknown>;
		const texto = (clave: string) => (typeof cuerpoObjeto[clave] === "string" ? (cuerpoObjeto[clave] as string) : undefined);
		const listaDe = (clave: string): string[] => {
			const valor = cuerpoObjeto[clave];
			if (Array.isArray(valor)) return valor.map((item) => String(item));
			if (typeof valor === "string" && valor.trim()) return valor.split(",").map((item) => item.trim()).filter(Boolean);
			return [];
		};

		// --- la puerta: la búsqueda de todas las apps (contrato §7) ---
		if (ruta === "/api/v1/buscar" && metodo === "GET") {
			const caidas = opciones.caidas ?? [];
			const porParte = ["correo", "archivos", "memoria"]
				.filter((parte) => !caidas.includes(parte))
				.map((parte) => buscarEn(parte, consulta.q ?? "", limite));
			const resultados = porParte.flatMap((trozo) => trozo.resultados);
			const dada = paginar(resultados, consulta.despues, limite, "j");
			if (!dada) {
				responderError(respuesta, 400, "cursor_invalido", "Ese cursor no es de esta búsqueda.");
				return;
			}
			responderJson(respuesta, 200, {
				total: porParte.reduce((suma, trozo) => suma + trozo.total, 0),
				resultados: dada.pagina,
				...(dada.siguiente ? { siguiente: dada.siguiente } : {}),
				...(caidas.length ? { caidas } : {})
			});
			return;
		}

		// --- correo ---
		if (app === "correo") {
			if (resto === "/buscar" && metodo === "GET") {
				const encontrado = buscarEn("correo", consulta.q ?? "", limite);
				const dada = paginar(encontrado.resultados, consulta.despues, limite, "p");
				if (!dada) {
					responderError(respuesta, 400, "cursor_invalido", "Ese cursor no es de esta búsqueda.");
					return;
				}
				contestar(200, { total: encontrado.total, resultados: dada.pagina, siguiente: dada.siguiente ?? null });
				return;
			}
			if (resto === "/correos" && metodo === "GET") {
				let lista = datos.correo;
				if (consulta.carpeta) lista = lista.filter((correo) => correo.carpeta === consulta.carpeta);
				const desde = Number(consulta.despues ?? 0) || 0;
				const trozo = lista.slice(desde, desde + limite);
				const siguiente = desde + trozo.length < lista.length ? String(desde + trozo.length) : null;
				contestar(200, { correos: trozo.map(filaDeCorreo), siguiente });
				return;
			}
			const uno = /^\/correos\/([^/]+)$/.exec(resto);
			if (uno && metodo === "GET") {
				const id = decodeURIComponent(uno[1] as string);
				const correo = datos.correo.find((candidato) => candidato.id === id);
				if (!correo) {
					responderError(respuesta, 404, "no_esta", `no hay el correo ${id} en esta instalación`);
					return;
				}
				contestar(200, {
					...filaDeCorreo(correo),
					texto: correo.texto,
					adjuntos: [],
					mensajes_en_hilo: 1,
					cita: resolverCorreo(correo).cita
				});
				return;
			}
			if (resto === "/preparar" && metodo === "POST") {
				const correo = datos.correo.find((candidato) => candidato.id === texto("id"));
				if (!correo) {
					responderError(respuesta, 404, "no_esta", "no hay ese correo");
					return;
				}
				const reenviar = texto("modo") === "reenviar";
				contestar(200, {
					// Como el Correo de verdad: las personas son `{ name, address }`, no cadenas.
					para: reenviar ? [] : opciones.personasComoCadenas ? [correo.de] : [{ name: "Quien escribió", address: correo.de }],
					cc: reenviar ? [] : opciones.personasComoCadenas ? ["copia@ejemplo.com"] : [{ name: "", address: "copia@ejemplo.com" }],
					asunto: reenviar ? `RV: ${correo.asunto}` : `RE: ${correo.asunto}`,
					// Como Correo: el original citado con «> » (y, al reenviar, sin cabecera) y la ficha de cada adjunto.
					citado: `${reenviar ? "" : `El ${correo.fecha}, ${correo.de} escribió:`}\n${correo.texto.split("\n").map((linea) => `> ${linea}`).join("\n")}`,
					deSugerido: correo.de,
					adjuntos: (correo.adjuntos ?? []).map((adjunto, indice) => ({
						indice,
						nombre: adjunto.nombre,
						tipo: adjunto.tipo,
						tamano: Buffer.from(adjunto.base64 ?? adjunto.texto ?? "", adjunto.base64 ? "base64" : "utf8").length
					})),
					enRespuestaA: `<${correo.id}@ejemplo.com>`,
					referencias: [`<${correo.id}@ejemplo.com>`]
				});
				return;
			}
			if (resto === "/adjunto" && metodo === "POST") {
				const correo = datos.correo.find((candidato) => candidato.id === texto("id"));
				const adjunto = correo?.adjuntos?.[Number(cuerpoObjeto.indice)];
				if (!correo || !adjunto) {
					responderError(respuesta, 404, "no_esta", "no hay ese adjunto");
					return;
				}
				// Como Correo: un adjunto de texto llega como `texto`, cualquier otro como `base64`.
				contestar(200, adjunto.texto !== undefined ? { nombre: adjunto.nombre, tipo: adjunto.tipo, texto: adjunto.texto } : { nombre: adjunto.nombre, tipo: adjunto.tipo, tamano: Buffer.from(adjunto.base64 ?? "", "base64").length, base64: adjunto.base64 });
				return;
			}
			if ((resto === "/enviar" || resto === "/responder" || resto === "/reenviar") && metodo === "POST") {
				// Y como el de verdad, `enviar`/`responder`/`reenviar` solo aceptan direcciones en cadena.
				const personas = [cuerpoObjeto.para, cuerpoObjeto.cc].flat().filter((valor) => valor !== undefined);
				if (personas.some((valor) => typeof valor !== "string")) {
					responderError(respuesta, 400, "peticion_invalida", "«para» y «cc» son direcciones en cadena");
					return;
				}
				const para = listaDe("para");
				if (!para.length) {
					responderError(respuesta, 400, "falta_para", "falta a quién enviarlo");
					return;
				}
				contador += 1;
				const idC = `c_env${String(contador).padStart(9, "0")}`;
				// El correo real deja el enviado en la carpeta `enviados`: la copia es lo que permite comprobar que una
				// repetición con la misma clave de idempotencia no manda dos veces.
				datos.correo.push({
					id: idC,
					cuenta: "ana@ejemplo.com",
					carpeta: "enviados",
					de: "ana@ejemplo.com",
					para: para.join(", "),
					asunto: texto("asunto") ?? "",
					fecha: DIA,
					texto: texto("texto") ?? "",
					leido: true,
					destacado: false,
					...(Array.isArray(cuerpoObjeto.adjuntos)
						? { adjuntos: (cuerpoObjeto.adjuntos as { nombre: string; tipo: string; base64: string }[]).map((a) => ({ nombre: a.nombre, tipo: a.tipo, base64: a.base64 })) }
						: {})
				});
				contestar(200, {
					id: `envio-${contador}`,
					id_c: idC,
					envio: `envio-${contador}`,
					estado: "enviado",
					de: "ana@ejemplo.com",
					para
				});
				return;
			}
			if (resto === "/marcar" && metodo === "POST") {
				const ids = listaDe("ids");
				const hechos: string[] = [];
				for (const id of ids) {
					const correo = datos.correo.find((candidato) => candidato.id === id);
					if (!correo) continue;
					if (typeof cuerpoObjeto.leido === "boolean") correo.leido = cuerpoObjeto.leido;
					if (typeof cuerpoObjeto.destacado === "boolean") correo.destacado = cuerpoObjeto.destacado;
					hechos.push(id);
				}
				contestar(200, { hechos, errores: [] });
				return;
			}
			if (resto === "/mover" && metodo === "POST") {
				const destino = texto("destino");
				if (!destino) {
					responderError(respuesta, 400, "falta_destino", "faltan ids o destino");
					return;
				}
				const hechos: string[] = [];
				for (const id of listaDe("ids")) {
					const correo = datos.correo.find((candidato) => candidato.id === id);
					if (!correo) continue;
					correo.carpeta = destino.toLowerCase();
					hechos.push(id);
				}
				contestar(200, { hechos, errores: [] });
				return;
			}
			const resolucion = /^\/resolver\/([^/]+)$/.exec(resto);
			if (resolucion && metodo === "GET") {
				const id = decodeURIComponent(resolucion[1] as string);
				const correo = datos.correo.find((candidato) => candidato.id === id);
				if (!correo) {
					responderError(respuesta, 404, "no_esta", `no hay el correo ${id} en esta instalación`);
					return;
				}
				contestar(200, resolverCorreo(correo));
				return;
			}
		}

		// --- archivos ---
		if (app === "archivos") {
			const espacios = datos.espacios ?? [{ id: "boveda", nombre: "Bóveda", indexarIds: true, soloLectura: false }];
			const archivosDe = (id: string): ArchivoDeEspacio[] => {
				if (!datos.archivosDeEspacios) datos.archivosDeEspacios = {};
				if (!datos.archivosDeEspacios[id]) datos.archivosDeEspacios[id] = [];
				return datos.archivosDeEspacios[id];
			};
			const carpetasDe = (id: string): string[] => {
				if (!datos.carpetasDeEspacios) datos.carpetasDeEspacios = {};
				if (!datos.carpetasDeEspacios[id]) datos.carpetasDeEspacios[id] = [];
				return datos.carpetasDeEspacios[id];
			};
			if (resto === "/espacios" && metodo === "GET") {
				contestar(200, { espacios: espacios.map((e) => ({ id: e.id, nombre: e.nombre, indexarIds: e.indexarIds ?? false, soloLectura: e.soloLectura ?? false })) });
				return;
			}
			const enEspacio = /^\/espacios\/([^/]+)\/(listar|descargar|subir|carpeta|mover|borrar|manifiesto)$/.exec(resto);
			if (enEspacio) {
				const idEspacio = decodeURIComponent(enEspacio[1] as string);
				const accion = enEspacio[2] as string;
				const espacio = espacios.find((e) => e.id === idEspacio);
				if (!espacio) {
					responderError(respuesta, 404, "no_encontrado", `No existe el espacio «${idEspacio}».`);
					return;
				}
				const ruta = consulta.ruta ?? "";
				const archivos = archivosDe(idEspacio);
				const carpetas = carpetasDe(idEspacio);
				const nombreDeRuta = (r: string) => (r === "" ? "" : r);
				if (accion === "listar" && metodo === "GET") {
					const prefijo = ruta === "" ? "" : `${ruta}/`;
					const entradas: Record<string, unknown>[] = [];
					for (const rutaCarpeta of carpetas) {
						if (!rutaCarpeta.startsWith(prefijo) || rutaCarpeta === ruta) continue;
						const restoCarpeta = rutaCarpeta.slice(prefijo.length);
						if (restoCarpeta === "" || restoCarpeta.includes("/")) continue;
						entradas.push({ nombre: nombreDeRuta(restoCarpeta), ruta: rutaCarpeta, tipo: "carpeta", tamano: null, modificado: DIA });
					}
					for (const archivo of archivos) {
						if (!archivo.ruta.startsWith(prefijo) || archivo.ruta === ruta) continue;
						const restoArchivo = archivo.ruta.slice(prefijo.length);
						if (restoArchivo === "" || restoArchivo.includes("/")) continue;
						entradas.push({
							nombre: restoArchivo,
							ruta: archivo.ruta,
							tipo: "archivo",
							tamano: archivo.tamano ?? Buffer.byteLength(archivo.contenido ?? ""),
							modificado: archivo.fecha ?? DIA
						});
					}
					contestar(200, { espacio: idEspacio, ruta, entradas });
					return;
				}
				if (accion === "descargar" && metodo === "GET") {
					const archivo = archivos.find((a) => a.ruta === ruta);
					if (!archivo) {
						responderError(respuesta, 404, "no_encontrado", `No existe «${ruta}».`);
						return;
					}
					const bytes = Buffer.from(archivo.contenido ?? "", "utf8");
					respuesta.writeHead(200, {
						"Content-Type": "application/octet-stream",
						"Content-Length": String(bytes.byteLength),
						"Content-Disposition": `attachment; filename="${archivo.ruta.split("/").pop() ?? "archivo"}"`,
						ETag: `"${archivo.ruta}-${bytes.byteLength}"`,
						"Last-Modified": new Date(DIA).toUTCString()
					});
					respuesta.end(bytes);
					return;
				}
				if (accion === "subir" && metodo === "PUT") {
					if (espacio.soloLectura) {
						responderError(respuesta, 403, "sin_permiso", "El espacio es de solo lectura.");
						return;
					}
					if (!ruta) {
						responderError(respuesta, 400, "peticion_invalida", "Falta la ruta.");
						return;
					}
					const existente = archivos.find((a) => a.ruta === ruta);
					const contenido = crudo.toString("utf8");
					if (existente) {
						existente.contenido = contenido;
						existente.tamano = crudo.byteLength;
					} else {
						archivos.push({ ruta, contenido, tamano: crudo.byteLength, fecha: DIA });
					}
					const partes = ruta.split("/");
					partes.pop();
					let camino = "";
					for (const parte of partes) {
						camino = camino === "" ? parte : `${camino}/${parte}`;
						if (!carpetas.includes(camino)) carpetas.push(camino);
					}
					contestar(200, { espacio: idEspacio, ruta, tamano: crudo.byteLength });
					return;
				}
				if (accion === "carpeta" && metodo === "POST") {
					if (espacio.soloLectura) {
						responderError(respuesta, 403, "sin_permiso", "El espacio es de solo lectura.");
						return;
					}
					const cuerpoCarpeta = cuerpo as Record<string, unknown> | undefined;
					const rutaCarpeta = typeof cuerpoCarpeta?.ruta === "string" ? cuerpoCarpeta.ruta : [cuerpoCarpeta?.carpeta, cuerpoCarpeta?.nombre].filter(Boolean).join("/");
					if (!rutaCarpeta) {
						responderError(respuesta, 400, "peticion_invalida", "Falta la ruta de la carpeta.");
						return;
					}
					const partes = ("/" + rutaCarpeta).split("/").filter(Boolean);
					let camino = "";
					for (const parte of partes) {
						camino = camino === "" ? parte : `${camino}/${parte}`;
						if (!carpetas.includes(camino)) carpetas.push(camino);
					}
					contestar(200, { espacio: idEspacio, ruta: rutaCarpeta });
					return;
				}
				if (accion === "mover" && metodo === "POST") {
					if (espacio.soloLectura) {
						responderError(respuesta, 403, "sin_permiso", "El espacio es de solo lectura.");
						return;
					}
					const cuerpoMover = cuerpo as Record<string, unknown> | undefined;
					const de = String(cuerpoMover?.de ?? cuerpoMover?.ruta ?? "");
					const a = String(cuerpoMover?.a ?? cuerpoMover?.destino ?? "");
					const archivo = archivos.find((x) => x.ruta === de);
					if (!de || !a || !archivo) {
						responderError(respuesta, 404, "no_encontrado", `No existe «${de}».`);
						return;
					}
					archivo.ruta = a;
					contestar(200, { espacio: idEspacio, de, ruta: a });
					return;
				}
				if (accion === "borrar" && metodo === "DELETE") {
					if (espacio.soloLectura) {
						responderError(respuesta, 403, "sin_permiso", "El espacio es de solo lectura.");
						return;
					}
					const indice = archivos.findIndex((x) => x.ruta === ruta);
					if (indice >= 0) archivos.splice(indice, 1);
					for (let i = carpetas.length - 1; i >= 0; i--) if (carpetas[i] === ruta || (carpetas[i] as string).startsWith(`${ruta}/`)) carpetas.splice(i, 1);
					contestar(200, { espacio: idEspacio, ruta, borrado: true });
					return;
				}
				if (accion === "manifiesto" && metodo === "GET") {
					const dispositivo = consulta.dispositivo;
					const perfil = dispositivo ? datos.perfilesSync?.[dispositivo]?.[idEspacio] : undefined;
					const ignorar = perfil?.ignorar ?? [];
					const coincide = (r: string, patron: string): boolean => {
						const limpio = patron.replace(/^\/+/, "").replace(/\/+$/, "");
						if (!limpio) return false;
						const regex = new RegExp(`^${limpio.split("*").map((t) => t.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
						if (limpio.includes("/")) return regex.test(r);
						return r.split("/").some((parte) => regex.test(parte));
					};
					const entradas: Record<string, unknown>[] = [];
					const activo = perfil?.activo !== false;
					if (activo) {
						for (const carpeta of carpetas) {
							if (ignorar.some((p) => coincide(carpeta, p))) continue;
							entradas.push({ ruta: carpeta, tipo: "carpeta", tamano: null, modificadoMs: Date.parse(DIA) });
						}
						for (const archivo of archivos) {
							if (ignorar.some((p) => coincide(archivo.ruta, p))) continue;
							entradas.push({ ruta: archivo.ruta, tipo: "archivo", tamano: archivo.tamano ?? 0, modificadoMs: Date.parse(archivo.fecha ?? DIA), huella: `${archivo.tamano ?? 0}-0` });
						}
					}
					contestar(200, { espacio: idEspacio, generadoEn: new Date().toISOString(), entradas });
					return;
				}
			}
			if (resto === "/sync/perfiles" && metodo === "GET") {
				const filtro = consulta.dispositivo;
				const perfiles: Record<string, unknown>[] = [];
				for (const [dispositivo, porEspacio] of Object.entries(datos.perfilesSync ?? {})) {
					if (filtro && filtro !== dispositivo) continue;
					for (const [espacioId, perfil] of Object.entries(porEspacio)) {
						perfiles.push({
							dispositivo_id: dispositivo,
							espacio_id: espacioId,
							espacio: espacioId,
							activo: perfil.activo,
							ignorar: perfil.ignorar,
							ignorar_json: JSON.stringify(perfil.ignorar),
							solo_lectura: perfil.solo_lectura === true,
							actualizado_en: DIA
						});
					}
				}
				contestar(200, { perfiles });
				return;
			}
			const perfilDe = /^\/sync\/perfiles\/([^/]+)$/.exec(resto);
			if (perfilDe && metodo === "PUT") {
				const dispositivo = decodeURIComponent(perfilDe[1] as string);
				const cuerpoPerfil = (cuerpo ?? {}) as Record<string, unknown>;
				if (!datos.perfilesSync) datos.perfilesSync = {};
				const porEspacio = (datos.perfilesSync[dispositivo] ??= {});
				if (typeof cuerpoPerfil.espacio === "string") {
					const idEspacio = cuerpoPerfil.espacio;
					const anterior = porEspacio[idEspacio];
					porEspacio[idEspacio] = {
						activo: typeof cuerpoPerfil.activo === "boolean" ? cuerpoPerfil.activo : (anterior?.activo ?? true),
						ignorar: Array.isArray(cuerpoPerfil.ignorar) ? (cuerpoPerfil.ignorar as string[]) : (anterior?.ignorar ?? []),
						solo_lectura: typeof cuerpoPerfil.solo_lectura === "boolean" ? cuerpoPerfil.solo_lectura : (anterior?.solo_lectura ?? false)
					};
				} else {
					const fuente = cuerpoPerfil.espacios ?? cuerpoPerfil.perfiles ?? [];
					for (const clave of Object.keys(porEspacio)) delete porEspacio[clave];
					const entradas = Array.isArray(fuente) ? fuente : Object.entries(fuente as Record<string, unknown>).map(([id, v]) => (typeof v === "object" && v !== null ? { espacio: id, ...(v as Record<string, unknown>) } : { espacio: id, activo: Boolean(v) }));
					for (const entrada of entradas) {
						if (typeof entrada === "string") {
							porEspacio[entrada] = { activo: true, ignorar: Array.isArray(cuerpoPerfil.ignorar) ? (cuerpoPerfil.ignorar as string[]) : [], solo_lectura: false };
						} else if (entrada && typeof entrada === "object") {
							const obj = entrada as Record<string, unknown>;
							const idEspacio = String(obj.espacio ?? obj.espacio_id ?? obj.id ?? "");
							if (!idEspacio) continue;
							porEspacio[idEspacio] = {
								activo: obj.activo !== false,
								ignorar: Array.isArray(obj.ignorar) ? (obj.ignorar as string[]) : [],
								solo_lectura: obj.solo_lectura === true
							};
						}
					}
				}
				const perfiles = Object.entries(porEspacio).map(([espacioId, perfil]) => ({
					dispositivo_id: dispositivo,
					espacio_id: espacioId,
					espacio: espacioId,
					activo: perfil.activo,
					ignorar: perfil.ignorar,
					ignorar_json: JSON.stringify(perfil.ignorar),
					solo_lectura: perfil.solo_lectura === true,
					actualizado_en: DIA
				}));
				contestar(200, { perfiles });
				return;
			}
			if (resto === "/buscar" && metodo === "GET") {
				const encontrado = buscarEn("archivos", consulta.q ?? "", limite);
				const dada = paginar(encontrado.resultados, consulta.despues, limite, "p");
				if (!dada) {
					responderError(respuesta, 400, "cursor_invalido", "Ese cursor no es de esta búsqueda.");
					return;
				}
				contestar(200, { total: encontrado.total, resultados: dada.pagina, siguiente: dada.siguiente ?? null });
				return;
			}
			if (resto === "/recientes" && metodo === "GET") {
				const ordenados = [...datos.archivos].sort((a, b) => (a.fecha === b.fecha ? a.nombre.localeCompare(b.nombre) : a.fecha < b.fecha ? 1 : -1));
				const dada = paginar(ordenados, consulta.despues, limite, "r");
				if (!dada) {
					responderError(respuesta, 400, "cursor_invalido", "Ese cursor no es de recientes.");
					return;
				}
				contestar(200, {
					total: ordenados.length,
					elementos: dada.pagina.map((doc) => documento(datos, doc)),
					siguiente: dada.siguiente ?? null
				});
				return;
			}
			if (resto === "/archivos" && metodo === "GET") {
				const carpeta = consulta.carpeta ?? "";
				const dentro = datos.archivos.filter((doc) => doc.carpeta === carpeta);
				const subcarpetas = datos.carpetas
					.filter((rutaCarpeta) => rutaCarpeta !== carpeta && (carpeta === "" ? !rutaCarpeta.includes("/") : rutaCarpeta.startsWith(`${carpeta}/`) && !rutaCarpeta.slice(carpeta.length + 1).includes("/")))
					.map((rutaCarpeta) => ({
						id: null,
						tipo: "carpeta",
						titulo: rutaCarpeta.split("/").pop(),
						ruta: rutaCarpeta,
						tamano: null,
						fecha: DIA,
						ruta_web: `/archivos/${rutaCarpeta}`
					}));
				const elementos = [
					...subcarpetas,
					...dentro.map((doc) => ({
						id: doc.id,
						tipo: "archivo",
						titulo: doc.nombre,
						ruta: [doc.carpeta, doc.nombre].filter(Boolean).join("/"),
						tamano: doc.tamano,
						fecha: doc.fecha,
						ruta_web: `/archivos/${[doc.carpeta, doc.nombre].filter(Boolean).join("/")}`
					}))
				];
				contestar(200, { carpeta, total: elementos.length, truncado: false, elementos, siguiente: null });
				return;
			}
			if (resto === "/leer" && metodo === "GET") {
				const id = consulta.id ?? "";
				const doc = datos.archivos.find((candidato) => candidato.id === id);
				if (!doc) {
					responderError(respuesta, 404, "no_encontrado", `No existe el documento ${id}.`);
					return;
				}
				if (!doc.texto) {
					responderError(respuesta, 422, "sin_texto", "No hay texto que sacar de ese documento.");
					return;
				}
				contestar(200, {
					id: doc.id,
					ruta: [doc.carpeta, doc.nombre].filter(Boolean).join("/"),
					texto: doc.texto,
					total: doc.texto.length,
					desde: 0,
					siguiente: null
				});
				return;
			}
			if (resto === "/id" && metodo === "GET") {
				const rutaPedida = consulta.ruta ?? "";
				const doc = datos.archivos.find((candidato) => [candidato.carpeta, candidato.nombre].filter(Boolean).join("/") === rutaPedida);
				if (!doc) {
					responderError(respuesta, 404, "no_encontrado", `No existe «${rutaPedida}».`);
					return;
				}
				contestar(200, documento(datos, doc));
				return;
			}
			if (resto === "/ruta" && metodo === "GET") {
				const doc = datos.archivos.find((candidato) => candidato.id === (consulta.id ?? ""));
				if (!doc) {
					responderError(respuesta, 404, "no_encontrado", `No existe el documento ${consulta.id}.`);
					return;
				}
				contestar(200, documento(datos, doc));
				return;
			}
			const resolucion = /^\/resolver\/([^/]+)$/.exec(resto);
			if (resolucion && metodo === "GET") {
				const doc = datos.archivos.find((candidato) => candidato.id === decodeURIComponent(resolucion[1] as string));
				if (!doc) {
					responderError(respuesta, 404, "no_encontrado", `No existe el documento ${resolucion[1]}.`);
					return;
				}
				contestar(200, documento(datos, doc));
				return;
			}
			if (resto === "/descargar" && metodo === "GET") {
				const id = consulta.id ?? "";
				const doc = datos.archivos.find((candidato) => candidato.id === id);
				if (!doc) {
					responderError(respuesta, 404, "no_encontrado", `No existe el documento ${id}.`);
					return;
				}
				// Los bytes subidos, el texto del documento o, si es de los grandes de juguete, bytes reproducibles sacados según toca.
				const guardado = subidos.get(id) ?? (doc.texto !== undefined ? Buffer.from(doc.texto, "utf8") : undefined);
				const tamano = guardado ? guardado.byteLength : doc.tamano;
				respuesta.writeHead(200, {
					"Content-Type": "application/octet-stream",
					"Content-Length": String(tamano),
					"Content-Disposition": `attachment; filename="${doc.nombre.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(doc.nombre)}`
				});
				if (guardado) {
					respuesta.end(guardado);
					return;
				}
				const generador = bytesDeJuguete(tamano);
				const siguiente = (): void => {
					for (;;) {
						const trozo = generador.next();
						if (trozo.done) {
							respuesta.end();
							return;
						}
						if (!respuesta.write(trozo.value)) {
							respuesta.once("drain", siguiente);
							return;
						}
					}
				};
				if (opciones.cortarDescarga !== undefined) {
					// Corta la conexión tras N bytes, para ver que una bajada cortada no deja restos.
					const limiteDeBytes = opciones.cortarDescarga;
					let enviados = 0;
					const original = respuesta.write.bind(respuesta);
					respuesta.write = ((trozo: Buffer) => {
						enviados += trozo.byteLength;
						const ok = original(trozo);
						if (enviados >= limiteDeBytes) peticion.socket.destroy();
						return ok;
					}) as typeof respuesta.write;
				}
				siguiente();
				return;
			}
			if (resto === "/subir" && metodo === "POST") {
				const carpeta = consulta.carpeta ?? "";
				const nombre = consulta.nombre ?? "archivo";
				if (carpeta && !datos.carpetas.includes(carpeta)) {
					responderError(respuesta, 404, "no_encontrado", "No existe esa carpeta.");
					return;
				}
				contador += 1;
				const id = `f_sub${String(contador).padStart(5, "0")}`;
				const bytes = crudo.byteLength;
				datos.archivos.push({ id, carpeta, nombre, fecha: DIA, tamano: bytes, texto: bytes < 4096 ? crudo.toString("utf8") : undefined });
				subidos.set(id, crudo);
				contestar(201, { id, ruta: [carpeta, nombre].filter(Boolean).join("/"), tamano: bytes });
				return;
			}
			// Subir por trozos (contrato §5, docs/API.md de archivos): preparar, trozos que empiezan donde va la subida, cerrar.
			if (resto === "/subidas" && metodo === "POST") {
				const carpeta = texto("carpeta") ?? "";
				const nombre = texto("nombre") ?? "";
				// `bytes` es opcional, como en Archivos: sin él (la entrada estándar no sabe cuánto va a haber) no se comprueba el total.
				const dicho = cuerpo ? (cuerpo as Record<string, unknown>).bytes : undefined;
				const bytes = typeof dicho === "number" ? dicho : Number.POSITIVE_INFINITY;
				if (!nombre || bytes < 0 || (dicho !== undefined && typeof dicho !== "number")) {
					responderError(respuesta, 422, "peticion_invalida", "Hacen falta carpeta y nombre (y bytes, si se sabe).");
					return;
				}
				if (carpeta && !datos.carpetas.includes(carpeta)) {
					responderError(respuesta, 404, "no_encontrado", "No existe esa carpeta.");
					return;
				}
				contador += 1;
				const id = `s_sub${String(contador).padStart(5, "0")}`;
				subidas.set(id, { carpeta, nombre, bytes, recibido: [], recibidos: 0, hash: createHash("sha256"), ultimo: Buffer.alloc(0) });
				contestar(201, { id, carpeta, nombre, bytes, recibidos: 0, caduca: new Date(Date.now() + 24 * 3600 * 1000).toISOString() });
				return;
			}
			const porTrozos = /^\/subidas\/([^/]+)(\/trozos|\/cerrar)?$/.exec(resto);
			if (porTrozos) {
				const idSubida = decodeURIComponent(porTrozos[1] as string);
				const subida = subidas.get(idSubida);
				if (!subida) {
					responderError(respuesta, 404, "no_encontrado", `No existe la subida ${idSubida}.`);
					return;
				}
				if (porTrozos[2] === "/trozos" && metodo === "PUT") {
					trozosVistos += 1;
					const falla = opciones.fallaTrozo;
					const toca = falla !== undefined && trozosVistos >= falla.trozo && fallosHechos < (falla.veces ?? 1);
					if (toca && falla.como === "503") {
						fallosHechos += 1;
						responderError(respuesta, 503, "no_disponible", "inyectado: no disponible");
						return;
					}
					if (toca && falla.como === "cortar-sin-guardar") {
						fallosHechos += 1;
						peticion.socket.destroy();
						return;
					}
					const desde = Number(consulta.desde);
					if (!Number.isInteger(desde) || desde < 0 || desde > subida.recibidos) {
						responderError(respuesta, 409, "conflicto", `Esta subida va por ${subida.recibidos} bytes: el trozo tiene que empezar ahí («desde=${subida.recibidos}»).`);
						return;
					}
					// Como Archivos: se puede reenviar un trozo que ya estaba si los bytes coinciden (aquí, el último recibido).
					let nuevo = crudo;
					if (desde < subida.recibidos) {
						const solapado = Math.min(subida.recibidos - desde, crudo.byteLength);
						const inicioUltimo = subida.recibidos - subida.ultimo.byteLength;
						if (desde < inicioUltimo || !subida.ultimo.subarray(desde - inicioUltimo, desde - inicioUltimo + solapado).equals(crudo.subarray(0, solapado))) {
							responderError(respuesta, 409, "conflicto", `Esos primeros ${solapado} bytes ya estaban recibidos y no son los mismos: no se puede seguir así.`);
							return;
						}
						nuevo = crudo.subarray(solapado);
					}
					if (subida.recibidos + nuevo.byteLength > subida.bytes) {
						responderError(respuesta, 409, "conflicto", "El trozo pasa de los bytes anunciados.");
						return;
					}
					if (nuevo.byteLength > 0) {
						if (!opciones.sinGuardar) subida.recibido.push(nuevo);
						subida.hash.update(nuevo);
						subida.ultimo = Buffer.from(nuevo);
						subida.recibidos += nuevo.byteLength;
					}
					if (toca && falla.como === "cortar") {
						fallosHechos += 1;
						peticion.socket.destroy();
						return;
					}
					contestar(200, { id: idSubida, bytes: Number.isFinite(subida.bytes) ? subida.bytes : null, recibidos: subida.recibidos });
					return;
				}
				if (porTrozos[2] === "/cerrar" && metodo === "POST") {
					if (Number.isFinite(subida.bytes) && subida.recibidos !== subida.bytes) {
						responderError(respuesta, 409, "conflicto", `Faltan bytes: van ${subida.recibidos} de ${subida.bytes}.`);
						return;
					}
					contador += 1;
					const id = `f_sub${String(contador).padStart(5, "0")}`;
					if (opciones.sinGuardar) huellas.set(id, { tamano: subida.recibidos, sha256: subida.hash.digest("hex") });
					else subidos.set(id, Buffer.concat(subida.recibido));
					datos.archivos.push({ id, carpeta: subida.carpeta, nombre: subida.nombre, fecha: DIA, tamano: subida.recibidos });
					subidas.delete(idSubida);
					contestar(201, { id, ruta: [subida.carpeta, subida.nombre].filter(Boolean).join("/"), tamano: subida.recibidos });
					return;
				}
				if (!porTrozos[2] && metodo === "DELETE") {
					subidas.delete(idSubida);
					contestar(200, { id: idSubida });
					return;
				}
			}
			if (resto === "/mover" && metodo === "POST") {
				const id = texto("id");
				const doc = datos.archivos.find((candidato) => candidato.id === id);
				if (!doc) {
					responderError(respuesta, 404, "no_encontrado", `No existe el documento ${id}.`);
					return;
				}
				const carpeta = texto("carpeta");
				const nombre = texto("nombre");
				const de = [doc.carpeta, doc.nombre].filter(Boolean).join("/");
				if (carpeta !== undefined) doc.carpeta = carpeta;
				if (nombre !== undefined) doc.nombre = nombre;
				contestar(200, { de, a: [doc.carpeta, doc.nombre].filter(Boolean).join("/"), ruta: [doc.carpeta, doc.nombre].filter(Boolean).join("/"), id });
				return;
			}
			if (resto === "/papelera" && metodo === "POST") {
				const id = texto("id") ?? consulta.id ?? "";
				const indice = datos.archivos.findIndex((candidato) => candidato.id === id || [candidato.carpeta, candidato.nombre].filter(Boolean).join("/") === id);
				if (indice < 0) {
					responderError(respuesta, 404, "no_encontrado", `No existe el documento ${id}.`);
					return;
				}
				const [doc] = datos.archivos.splice(indice, 1);
				if (doc) papelera.set(doc.id, doc);
				contestar(200, { ruta: [doc?.carpeta, doc?.nombre].filter(Boolean).join("/"), id, caduca: "2026-12-26T00:00:00Z" });
				return;
			}
			if (resto === "/papelera" && metodo === "DELETE") {
				const eliminados = papelera.size;
				papelera.clear();
				contestar(200, { eliminados });
				return;
			}
			if (resto === "/compartir" && metodo === "POST") {
				const id = texto("id");
				const doc = datos.archivos.find((candidato) => candidato.id === id);
				if (!doc) {
					responderError(respuesta, 404, "no_encontrado", `No existe el documento ${id}.`);
					return;
				}
				const caducaSegundos = Number(cuerpoObjeto.caduca ?? 7 * 24 * 3600);
				contador += 1;
				contestar(200, {
					id: `e_${String(contador).padStart(8, "0")}`,
					tipo: "descarga",
					documento: doc.id,
					ruta: [doc.carpeta, doc.nombre].filter(Boolean).join("/"),
					caduca: new Date(Date.parse(DIA) + caducaSegundos * 1000).toISOString(),
					usos: Number(cuerpoObjeto.usos ?? 1),
					usos_hechos: 0,
					vivo: true,
					url: `https://atenea.ejemplo.com/api/v1/archivos/compartido/${"a".repeat(43)}`
				});
				return;
			}
			if (resto === "/carpetas" && metodo === "POST") {
				const carpeta = texto("carpeta") ?? "";
				const nombre = texto("nombre") ?? "";
				const nueva = [carpeta, nombre].filter(Boolean).join("/");
				if (!nombre) {
					responderError(respuesta, 400, "peticion_invalida", "falta el nombre de la carpeta");
					return;
				}
				datos.carpetas.push(nueva);
				contestar(201, { ruta: nueva });
				return;
			}
		}

		// --- memoria ---
		if (app === "memoria") {
			if (resto === "/buscar" && metodo === "GET") {
				const encontrado = buscarEn("memoria", consulta.q ?? "", limite);
				const dada = paginar(encontrado.resultados, consulta.despues, limite, "p");
				if (!dada) {
					responderError(respuesta, 400, "cursor_invalido", "Ese cursor no es de esta búsqueda.");
					return;
				}
				contestar(200, { total: encontrado.total, resultados: dada.pagina, siguiente: dada.siguiente ?? null });
				return;
			}
			if (resto === "/notas" && metodo === "GET") {
				let lista = datos.notas;
				if (consulta.carpeta) lista = lista.filter((nota) => nota.ruta.startsWith(`${consulta.carpeta}/`) || nota.ruta === consulta.carpeta);
				const desde = Number(consulta.despues ?? 0) || 0;
				const trozo = lista.slice(desde, desde + Math.min(limite, 50));
				const siguiente = desde + trozo.length < lista.length ? String(desde + trozo.length) : null;
				contestar(200, {
					carpeta: consulta.carpeta ?? "",
					total: lista.length,
					notas: trozo.map((nota) => {
						const completa = notaCompleta(nota);
						const { texto: _texto, hash: _hash, ...ficha } = completa;
						return ficha;
					}),
					siguiente
				});
				return;
			}
			const editar = /^\/notas\/(.+)\/editar$/.exec(resto);
			if (editar && metodo === "POST") {
				const nota = datos.notas.find((candidato) => candidato.ruta === decodeURIComponent(editar[1] as string));
				if (!nota) {
					responderError(respuesta, 404, "no_encontrado", "No existe esa nota.");
					return;
				}
				const hash = texto("hash");
				if (hash !== undefined && hash !== hashDe(nota.texto)) {
					responderError(respuesta, 409, "conflicto", "la nota cambió desde que la leíste");
					return;
				}
				const ediciones = Array.isArray(cuerpoObjeto.ediciones) ? (cuerpoObjeto.ediciones as Record<string, unknown>[]) : [];
				let nuevo = nota.texto;
				for (const cambio of ediciones) {
					const de = String(cambio.de ?? "");
					const a = String(cambio.a ?? "");
					if (!de) continue;
					nuevo = cambio.todas === true ? nuevo.split(de).join(a) : nuevo.replace(de, a);
				}
				nota.texto = nuevo;
				contestar(200, { commit: `c${++contador}`, ruta: nota.ruta, hash: hashDe(nota.texto), avisos: [] });
				return;
			}
			if (resto === "/notas/mover" && metodo === "POST") {
				const de = texto("de") ?? "";
				const a = texto("a") ?? "";
				const nota = datos.notas.find((candidato) => candidato.ruta === de);
				if (!nota) {
					responderError(respuesta, 404, "no_encontrado", "No existe esa nota.");
					return;
				}
				const hash = texto("hash");
				if (hash !== undefined && hash !== hashDe(nota.texto)) {
					responderError(respuesta, 409, "conflicto", "la nota cambió desde que la leíste");
					return;
				}
				nota.ruta = a;
				nota.titulo = (a.split("/").pop() ?? a).replace(/\.md$/i, "");
				contestar(200, { commit: `c${++contador}`, ruta: a, hash: hashDe(nota.texto), avisos: [] });
				return;
			}
			if (resto === "/notas" && metodo === "POST") {
				const rutaNueva = texto("ruta") ?? "";
				const contenido = texto("contenido") ?? "";
				if (!rutaNueva) {
					responderError(respuesta, 400, "peticion_invalida", "falta la ruta");
					return;
				}
				if (datos.notas.some((candidata) => candidata.ruta === rutaNueva)) {
					responderError(respuesta, 409, "conflicto", "ya hay una nota en esa ruta");
					return;
				}
				const titulo = (rutaNueva.split("/").pop() ?? rutaNueva).replace(/\.md$/i, "");
				datos.notas.push({ ruta: rutaNueva, titulo, fecha: DIA, texto: contenido });
				contestar(201, { commit: `c${++contador}`, ruta: rutaNueva, hash: hashDe(contenido), avisos: [] });
				return;
			}
			const unaNota = /^\/notas\/(.+)$/.exec(resto);
			if (unaNota) {
				const rutaNota = decodeURIComponent(unaNota[1] as string);
				const nota = datos.notas.find((candidato) => candidato.ruta === rutaNota);
				if (metodo === "GET") {
					if (!nota) {
						responderError(respuesta, 404, "no_encontrado", "No existe esa nota.");
						return;
					}
					contestar(200, notaCompleta(nota));
					return;
				}
				if (!nota) {
					responderError(respuesta, 404, "no_encontrado", "No existe esa nota.");
					return;
				}
				if (metodo === "PUT") {
					const hash = texto("hash");
					if (!hash) {
						responderError(respuesta, 400, "peticion_invalida", "falta el hash de la versión que leíste");
						return;
					}
					if (hash !== hashDe(nota.texto)) {
						responderError(respuesta, 409, "conflicto", "la nota cambió desde que la leíste");
						return;
					}
					nota.texto = texto("contenido") ?? "";
					contestar(200, { commit: `c${++contador}`, ruta: nota.ruta, hash: hashDe(nota.texto), avisos: [] });
					return;
				}
				if (metodo === "DELETE") {
					const hash = consulta.hash;
					if (!hash) {
						responderError(respuesta, 400, "peticion_invalida", "falta el hash de la versión que leíste");
						return;
					}
					if (hash !== hashDe(nota.texto)) {
						responderError(respuesta, 409, "conflicto", "la nota cambió desde que la leíste");
						return;
					}
					datos.notas = datos.notas.filter((candidata) => candidata.ruta !== nota.ruta);
					contestar(200, { commit: `c${++contador}`, ruta: nota.ruta, hash: null, avisos: [] });
					return;
				}
			}
			const resolucion = /^\/resolver\/(.+)$/.exec(resto);
			if (resolucion && metodo === "GET") {
				let buscada = decodeURIComponent(resolucion[1] as string).replace(/^\[\[|\]\]$/g, "");
				if (!buscada.endsWith(".md")) buscada = `${buscada}.md`;
				const nota =
					datos.notas.find((candidato) => candidato.ruta === buscada) ??
					datos.notas.find((candidato) => candidato.ruta.endsWith(`/${buscada}`) || candidato.titulo.toLowerCase() === buscada.replace(/\.md$/, "").toLowerCase());
				if (!nota) {
					responderError(respuesta, 404, "no_encontrado", "No existe esa nota.");
					return;
				}
				const completa = notaCompleta(nota);
				contestar(200, {
					id: completa.id,
					tipo: "nota",
					ruta: completa.ruta,
					nombre: completa.nombre,
					titulo: completa.titulo,
					resumen: completa.resumen,
					fecha: completa.fecha,
					cita: completa.cita,
					ruta_web: null,
					en_archivo: false
				});
				return;
			}
			const usos = /^\/usos\/([^/]+)$/.exec(resto);
			if (usos && metodo === "GET") {
				const id = decodeURIComponent(usos[1] as string);
				if (!/^[fc]_[a-z0-9]+$/.test(id)) {
					responderError(respuesta, 400, "peticion_invalida", "un ID es f_… o c_…");
					return;
				}
				const encontrados = usosDe(id);
				contestar(200, { id, total: encontrados.length, usos: encontrados });
				return;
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
				subidos,
				huellas,
				ajustes: opciones,
				olvidarSubidas: () => subidas.clear(),
				subidasAbiertas: () => [...subidas.keys()],
				cerrar: () =>
					new Promise((cerrado) => {
						servidor.close(() => cerrado());
						servidor.closeAllConnections?.();
					})
			});
		});
	});
}
