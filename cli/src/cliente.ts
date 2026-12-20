// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El cliente de la puerta: una petición HTTP cada vez, con la clave del agente en la cabecera `Authorization` y el
// `Idempotency-Key` en las escrituras (contrato §4.2 y §5). Se usa `node:https` a pelo (y no `fetch`) para poder dar un
// certificado propio de la instalación sin dependencias.

import { request as solicitudHttp } from "node:http";
import { request as solicitudHttps } from "node:https";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { CODIGOS, Fallo, codigoDeEstado, mensajeDeError } from "./errores.ts";
import type { Configuracion } from "./configuracion.ts";

export type Metodo = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type Peticion = {
	metodo: Metodo;
	/** Ruta absoluta desde la raíz de la puerta, sin consulta: `/api/v1/buscar`. */
	ruta: string;
	consulta?: Record<string, string | number | undefined>;
	/** Un objeto va en JSON; un `Buffer` es el cuerpo tal cual (las subidas de archivos van en crudo). */
	cuerpo?: unknown;
	/** Si no se da en una escritura, se genera una y se reutiliza al reintentar. */
	claveIdempotencia?: string;
	/** Una petición POST que no tiene efecto (una vista previa) no lleva `Idempotency-Key`. */
	sinIdempotencia?: boolean;
};

const AGENTE = "atenea/0.1";

/** Tope de una respuesta de la puerta: una puerta comprometida o un error de una app no se comen la memoria del agente. */
export const MAXIMO_RESPUESTA = 32 * 1024 * 1024;

/** El cuerpo JSON de una respuesta, o el texto si no era JSON. */
function interpretar(texto: string): unknown {
	const limpio = texto.trim();
	if (!limpio) return undefined;
	if (!limpio.startsWith("{") && !limpio.startsWith("[")) return limpio;
	try {
		return JSON.parse(limpio);
	} catch {
		return limpio;
	}
}

function rutaConConsulta(peticion: Peticion): string {
	const consulta = new URLSearchParams();
	for (const [nombre, valor] of Object.entries(peticion.consulta ?? {})) {
		if (valor === undefined || valor === "") continue;
		consulta.set(nombre, String(valor));
	}
	const texto = consulta.toString();
	return texto ? `${peticion.ruta}?${texto}` : peticion.ruta;
}

const deRed = (error: NodeJS.ErrnoException & { motivo?: string }): boolean =>
	["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "CERT_HAS_EXPIRED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT"].includes(
		error.code ?? ""
	);

/**
 * Los fallos que significan «la puerta no dice los permisos de la clave»: no existe la ruta, contesta un 500, va lenta
 * (429) o no contesta. Con esos no se bloquea la orden: se manda la petición y decide la puerta con su 403.
 */
const CODIGOS_SIN_PERMISOS: readonly number[] = [CODIGOS.fallo, CODIGOS.no_encontrado, CODIGOS.red, CODIGOS.demasiadas];

export function sinPermisos(error: unknown): boolean {
	return error instanceof Fallo && CODIGOS_SIN_PERMISOS.includes(error.codigo);
}

/** Los permisos de una respuesta de la puerta: lista de cadenas o `"leer,enviar"`. `undefined` si no los dice. */
export function permisosDe(valor: unknown): string[] | undefined {
	const crudos = typeof valor === "string" ? valor.split(",") : Array.isArray(valor) ? valor : undefined;
	if (!crudos) return undefined;
	const limpios = crudos.map((permiso) => String(permiso).trim()).filter((permiso) => permiso !== "");
	return limpios;
}

/**
 * El nombre de archivo de un `Content-Disposition` (RFC 6266): `filename*=UTF-8''…` si viene (con sus `%XX`) y, si no,
 * `filename="…"`. Es lo que dice la app; quien lo use tiene que limpiarlo antes de crear nada con ese nombre.
 */
export function nombreDeDisposicion(cabecera: string | undefined): string | undefined {
	if (!cabecera) return undefined;
	const extendido = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(cabecera);
	if (extendido?.[2]) {
		try {
			return decodeURIComponent(extendido[2].trim());
		} catch {
			/* un %XX roto: se prueba con el sencillo */
		}
	}
	const sencillo = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(cabecera);
	const valor = sencillo?.[1] ?? sencillo?.[2];
	return valor ? valor.trim() : undefined;
}

export class Cliente {
	readonly config: Configuracion;
	#ca: string | undefined;
	/** `undefined` = no se ha preguntado; `null` = la puerta no dice los permisos. */
	#permisos: string[] | null | undefined;

	constructor(config: Configuracion) {
		this.config = config;
		if (config.ca) {
			try {
				this.#ca = readFileSync(config.ca, "utf8");
			} catch (error) {
				throw new Fallo(
					`no pude leer el certificado de ATENEA_CA (${config.ca}): ${(error as NodeJS.ErrnoException).code ?? "error"}`,
					CODIGOS.configuracion
				);
			}
		}
	}

	/** Una petición a la puerta. Devuelve el cuerpo ya interpretado (o `undefined` si no traía). */
	async pedir(peticion: Peticion, opciones: { reintentos?: number; esperaMs?: number } = {}): Promise<unknown> {
		const intentos = (opciones.reintentos ?? 1) + 1;
		const esEscritura = peticion.metodo !== "GET" && !peticion.sinIdempotencia;
		const claveIdempotencia = esEscritura ? (peticion.claveIdempotencia ?? randomUUID()) : undefined;
		let ultimoFallo: Fallo | undefined;
		for (let intento = 1; intento <= intentos; intento++) {
			// Entre un intento y el siguiente se espera un poco si se pide (los trozos de una subida: una red que se cae no
			// vuelve en el acto); por defecto, ninguna espera.
			if (intento > 1 && opciones.esperaMs) await new Promise((resolver) => setTimeout(resolver, opciones.esperaMs! * (intento - 1)));
			try {
				const { estado, texto } = await this.#enviar(peticion, claveIdempotencia);
				const datos = interpretar(texto);
				if (estado >= 200 && estado < 300) return datos;
				const { codigo, mensaje } = mensajeDeError(datos, estado);
				const fallo = new Fallo(`${codigo}: ${mensaje}`, codigoDeEstado(estado), { estado, codigo, datos });
				// Un 502/503/504 al escribir se reintenta con la misma clave: la puerta no habrá repetido el efecto (§5).
				const reintentable = esEscritura && [502, 503, 504].includes(estado);
				if (!reintentable || intento === intentos) throw fallo;
				ultimoFallo = fallo;
			} catch (error) {
				if (!(error instanceof Fallo)) throw error;
				if (error.codigo !== CODIGOS.red || intento === intentos) throw error;
				ultimoFallo = error;
			}
		}
		throw ultimoFallo ?? new Fallo("no pude hablar con la puerta", CODIGOS.red);
	}

	/**
	 * Los permisos de la clave (`GET /api/v1/dispositivos/quien`, contrato §4.3), una vez por proceso. `permisos` es `undefined` si la puerta
	 * contesta pero no los dice: entonces no se supone nada y decide ella con el 403.
	 * Con `refrescar` se pregunta otra vez (el MCP lo hace en cada `tools/list`: los permisos pueden cambiar).
	 *
	 * La puerta los da como una cadena separada por comas (`"leer,enviar"`, lo que se firma en `X-Atenea-Permisos`); se
	 * aceptan también en lista, que es como los daba la puerta de juguete.
	 */
	async permisos(opciones: { refrescar?: boolean } = {}): Promise<{
		id?: string;
		sujeto?: string;
		tipo?: string;
		nombre?: string;
		permisos: string[] | undefined;
	}> {
		if (!opciones.refrescar && this.#permisos !== undefined) {
			return { permisos: this.#permisos ?? undefined };
		}
		const datos = (await this.pedir({ metodo: "GET", ruta: "/api/v1/dispositivos/quien" })) as
			| { id?: unknown; sujeto?: unknown; tipo?: unknown; nombre?: unknown; permisos?: unknown }
			| undefined;
		this.#permisos = permisosDe(datos?.permisos);
		return {
			permisos: this.#permisos ?? undefined,
			...(typeof datos?.id === "string" ? { id: datos.id } : {}),
			...(typeof datos?.sujeto === "string" ? { sujeto: datos.sujeto } : {}),
			...(typeof datos?.tipo === "string" ? { tipo: datos.tipo } : {}),
			...(typeof datos?.nombre === "string" ? { nombre: datos.nombre } : {})
		};
	}

	/**
	 * ¿La clave tiene este permiso? `gestionar` incluye `enviar`, y `enviar` incluye `leer` (contrato §4.4).
	 * Si la puerta no dice los permisos, se contesta que sí: la última palabra la tiene su 403.
	 */
	async puede(permiso: "leer" | "enviar" | "gestionar"): Promise<boolean> {
		const { permisos } = await this.permisos();
		if (permisos === undefined) return true;
		if (permisos.includes("gestionar")) return true;
		if (permisos.includes("enviar")) return permiso !== "gestionar";
		return permisos.includes("leer") && permiso === "leer";
	}

	/** Lo común de una petición: la dirección comprobada, las cabeceras y las opciones de `node:http(s)`. */
	#preparar(peticion: Peticion, claveIdempotencia: string | undefined, bytes?: Buffer) {
		const url = new URL(this.config.url + rutaConConsulta(peticion));
		// La puerta reparte por prefijo (contrato §3): si la ruta final no es la que se pidió (un `..` en un valor suelto, que
		// `new URL` colapsa), no se manda nada. La segunda barrera está en `ruta()` (capacidades.ts).
		const prefijo = new URL(this.config.url).pathname.replace(/\/+$/, "");
		const esperada = `${prefijo}${peticion.ruta}`;
		if (url.pathname !== esperada) {
			throw new Fallo(`la ruta «${peticion.ruta}» se sale de ${prefijo || "/"}: no la mando`, CODIGOS.uso);
		}
		const cabeceras: Record<string, string> = {
			Accept: "application/json",
			"Accept-Encoding": "identity",
			"User-Agent": AGENTE
		};
		if (this.config.clave) cabeceras.Authorization = `Bearer ${this.config.clave}`;
		if (bytes) {
			cabeceras["Content-Type"] = peticion.cuerpo instanceof Uint8Array ? "application/octet-stream" : "application/json; charset=utf-8";
			cabeceras["Content-Length"] = String(bytes.byteLength);
		}
		if (claveIdempotencia) cabeceras["Idempotency-Key"] = claveIdempotencia;

		const esHttps = url.protocol === "https:";
		const opcionesSolicitud = {
			protocol: url.protocol,
			hostname: url.hostname.replace(/^\[|\]$/g, ""),
			port: url.port ? Number(url.port) : esHttps ? 443 : 80,
			path: `${url.pathname}${url.search}`,
			method: peticion.metodo,
			headers: cabeceras,
			...(esHttps && this.#ca ? { ca: this.#ca } : {})
		};
		return { esHttps, opcionesSolicitud };
	}

	#enviar(peticion: Peticion, claveIdempotencia: string | undefined): Promise<{ estado: number; texto: string }> {
		// Un `Buffer` es el cuerpo tal cual (una subida de archivos va en crudo, no en JSON con base64).
		const enCrudo = peticion.cuerpo instanceof Uint8Array;
		const cuerpo = peticion.cuerpo === undefined || enCrudo ? undefined : Buffer.from(JSON.stringify(peticion.cuerpo), "utf8");
		// Sin copiar: un trozo de 8 MiB no tiene por qué ocupar dos veces.
		const crudo = enCrudo ? (peticion.cuerpo as Uint8Array) : undefined;
		const bytes = crudo ? Buffer.from(crudo.buffer, crudo.byteOffset, crudo.byteLength) : cuerpo;
		const { esHttps, opcionesSolicitud } = this.#preparar(peticion, claveIdempotencia, bytes);

		return new Promise((resolver, rechazar) => {
			const solicitud = (esHttps ? solicitudHttps : solicitudHttp)(opcionesSolicitud, (respuesta) => {
				const trozos: Buffer[] = [];
				let tamano = 0;
				respuesta.on("data", (trozo: Buffer) => {
					tamano += trozo.byteLength;
					if (tamano > MAXIMO_RESPUESTA) {
						respuesta.destroy();
						rechazar(
							new Fallo(
								`la respuesta de la puerta pasa de ${MAXIMO_RESPUESTA / (1024 * 1024)} MiB (${peticion.metodo} ${peticion.ruta}): la corto sin quedármela en memoria`,
								CODIGOS.fallo
							)
						);
						return;
					}
					trozos.push(trozo);
				});
				respuesta.on("end", () => resolver({ estado: respuesta.statusCode ?? 0, texto: Buffer.concat(trozos).toString("utf8") }));
				respuesta.on("error", (error: NodeJS.ErrnoException) => rechazar(this.#falloDeRed(error)));
			});
			solicitud.setTimeout(this.config.plazoMs, () => {
				const error = Object.assign(new Error("plazo agotado"), { code: "ETIMEDOUT" });
				solicitud.destroy(error);
			});
			solicitud.on("error", (error: NodeJS.ErrnoException) => rechazar(this.#falloDeRed(error)));
			if (bytes) solicitud.write(bytes);
			solicitud.end();
		});
	}

	/**
	 * Baja la respuesta de un GET **a disco**, según llega: nunca se junta en memoria, así que no tiene más tope que el
	 * disco. `abrir` se llama con las cabeceras de una respuesta buena (el tamaño y el nombre que dice la app) y devuelve
	 * dónde dejar la parte a medias, o lanza un fallo para no bajar nada. Si algo sale mal, la parte se borra: no quedan
	 * restos. El plazo es el de inactividad (`ATENEA_PLAZO`), no el de toda la bajada.
	 */
	descargar(
		peticion: Peticion,
		abrir: (cabeceras: { nombre?: string; tamano?: number; tipo?: string }) => string
	): Promise<{ parte: string; bytes: number; sha256: string; nombre?: string }> {
		const preparada = this.#preparar({ ...peticion, metodo: "GET" }, undefined);
		const esHttps = preparada.esHttps;
		const opcionesSolicitud = { ...preparada.opcionesSolicitud, headers: { ...preparada.opcionesSolicitud.headers, Accept: "*/*" } };
		return new Promise((resolver, rechazar) => {
			let parte: string | undefined;
			let fd: number | undefined;
			let terminado = false;
			const acabar = (fallo?: Fallo, resultado?: { parte: string; bytes: number; sha256: string; nombre?: string }) => {
				if (terminado) return;
				terminado = true;
				if (fd !== undefined) {
					try {
						closeSync(fd);
					} catch {
						/* ya cerrado */
					}
					fd = undefined;
				}
				if (fallo) {
					if (parte) rmSync(parte, { force: true });
					rechazar(fallo);
				} else resolver(resultado as NonNullable<typeof resultado>);
			};
			const solicitud = (esHttps ? solicitudHttps : solicitudHttp)(opcionesSolicitud, (respuesta) => {
				const estado = respuesta.statusCode ?? 0;
				if (estado < 200 || estado >= 300) {
					// Un error trae un JSON pequeño: se lee (con tope) para decir qué pasó y se descarta lo demás.
					const trozos: Buffer[] = [];
					let tamano = 0;
					respuesta.on("data", (trozo: Buffer) => {
						tamano += trozo.byteLength;
						if (tamano <= 64 * 1024) trozos.push(trozo);
					});
					respuesta.on("end", () => {
						const datos = interpretar(Buffer.concat(trozos).toString("utf8"));
						const { codigo, mensaje } = mensajeDeError(datos, estado);
						acabar(new Fallo(`${codigo}: ${mensaje}`, codigoDeEstado(estado), { estado, codigo, datos }));
					});
					respuesta.on("error", (error: NodeJS.ErrnoException) => acabar(this.#falloDeRed(error)));
					return;
				}
				const largo = Number(respuesta.headers["content-length"]);
				const tamanoDicho = Number.isFinite(largo) && respuesta.headers["content-length"] !== undefined ? largo : undefined;
				const disposicion = respuesta.headers["content-disposition"];
				const nombre = nombreDeDisposicion(typeof disposicion === "string" ? disposicion : undefined);
				try {
					parte = abrir({
						...(nombre ? { nombre } : {}),
						...(tamanoDicho !== undefined ? { tamano: tamanoDicho } : {}),
						...(typeof respuesta.headers["content-type"] === "string" ? { tipo: respuesta.headers["content-type"] } : {})
					});
					fd = openSync(parte, "wx", 0o600);
				} catch (error) {
					respuesta.destroy();
					acabar(error instanceof Fallo ? error : new Fallo(`no pude abrir donde dejar la descarga: ${(error as Error).message}`, CODIGOS.fallo));
					return;
				}
				const huella = createHash("sha256");
				let recibidos = 0;
				respuesta.on("data", (trozo: Buffer) => {
					if (fd === undefined) return;
					try {
						writeSync(fd, trozo);
					} catch (error) {
						respuesta.destroy();
						acabar(new Fallo(`no pude escribir en disco (${(error as NodeJS.ErrnoException).code ?? "error"}): ${(error as Error).message}`, CODIGOS.fallo));
						return;
					}
					huella.update(trozo);
					recibidos += trozo.byteLength;
				});
				respuesta.on("end", () => {
					if (tamanoDicho !== undefined && recibidos !== tamanoDicho) {
						acabar(new Fallo(`la descarga se cortó: llegaron ${recibidos} de ${tamanoDicho} bytes`, CODIGOS.red));
						return;
					}
					acabar(undefined, { parte: parte as string, bytes: recibidos, sha256: huella.digest("hex"), ...(nombre ? { nombre } : {}) });
				});
				// Una conexión que se cae a mitad de respuesta avisa con `aborted` y `error`, no con `end`.
				respuesta.on("error", (error: NodeJS.ErrnoException) => acabar(this.#falloDeRed(error)));
				respuesta.on("aborted", () => acabar(new Fallo("la descarga se cortó: la puerta cerró la conexión a medias", CODIGOS.red)));
			});
			solicitud.setTimeout(this.config.plazoMs, () => {
				const error = Object.assign(new Error("plazo agotado"), { code: "ETIMEDOUT" });
				solicitud.destroy(error);
			});
			solicitud.on("error", (error: NodeJS.ErrnoException) => acabar(this.#falloDeRed(error)));
			solicitud.end();
		});
	}

	#falloDeRed(error: NodeJS.ErrnoException): Fallo {
		if (deRed(error)) {
			const detalle =
				error.code === "ETIMEDOUT"
					? `la puerta no contestó en ${this.config.plazoMs / 1000} s (${this.config.url})`
					: `no pude hablar con la puerta (${error.code}: ${this.config.url})`;
			return new Fallo(detalle, CODIGOS.red, { codigo: error.code });
		}
		return new Fallo(`fallo de red: ${error.message}`, CODIGOS.red, { codigo: error.code });
	}
}
