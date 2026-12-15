// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Subir un archivo a Archivos, del tamaño que sea y gastando poca memoria.
//
// Hasta 8 MiB, un `POST /subir` en crudo. Por encima, por trozos de 8 MiB (contrato §5: la puerta corta el cuerpo en 25 MiB
// y los trozos caben siempre): `POST /subidas`, un `PUT /subidas/<id>/trozos?desde=N` por trozo y `POST /subidas/<id>/cerrar`.
// El archivo se lee **del disco, un trozo cada vez** (o de la entrada estándar, igual): en memoria no hay nunca más que uno o
// dos trozos, sin importar lo grande que sea. No hay tope propio: lo pone la app (`ATENEA_ARCHIVOS_MAX_SUBIDA_MB`, 413).
//
// Reanudar: al preparar una subida de un archivo se apunta en `$XDG_STATE_HOME/atenea/subidas/` (0600, sin la clave) qué
// subida es y hasta dónde llegó. Si la orden se corta (la red, un Ctrl-C), repetir **la misma orden** sigue donde iba: la app
// acepta que se reenvíe el último trozo si los bytes coinciden, así que no hace falta preguntarle por dónde va. Si la subida
// falla de verdad (un 4xx: no hay sitio, no hay permiso, el trozo no coincide…) se cancela en la app y se borra el apunte:
// no quedan restos. Lo que viene por la entrada estándar no se puede volver a leer, así que no se reanuda: si falla, se cancela.

import { createHash, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Cliente } from "./cliente.ts";
import { CODIGOS, Fallo } from "./errores.ts";

export const RUTA_ARCHIVOS = "/api/v1/archivos";

/** Lo que se manda de una vez al subir por trozos, y el tamaño por encima del cual se sube así (contrato §5). */
export const TROZO_DE_SUBIDA = 8 * 1024 * 1024;

/** Cuántas veces se reintenta un trozo que falla por la red o por un 5xx, y cuánto se espera (crece con cada intento). */
const REINTENTOS_DE_TROZO = 3;
const ESPERA_DE_TROZO_MS = 400;

export type PedidoDeSubida = {
	/** Un archivo, o `-` para la entrada estándar. */
	origen: string;
	carpeta: string | undefined;
	nombre: string;
	/** `--clave-idempotencia`: cada paso lleva una derivada de ella. Sin ella, una al azar que se guarda para reanudar. */
	claveIdempotencia?: string | undefined;
};

type Apunte = {
	version: 1;
	url: string;
	ruta: string;
	carpeta: string;
	nombre: string;
	bytes: number;
	mtimeMs: number;
	/** El id de la subida en la app. */
	subida: string;
	/** Hasta dónde se confirmó. */
	recibidos: number;
	clave: string;
	caduca: string;
};

// --- el apunte de una subida a medias ----------------------------------------------------------

function carpetaDeApuntes(): string {
	const base = process.env.XDG_STATE_HOME && process.env.XDG_STATE_HOME !== "" ? process.env.XDG_STATE_HOME : join(homedir(), ".local", "state");
	return join(base, "atenea", "subidas");
}

const archivoDeApunte = (url: string, ruta: string, carpeta: string, nombre: string): string =>
	join(carpetaDeApuntes(), `${createHash("sha256").update(JSON.stringify([url, ruta, carpeta, nombre])).digest("hex").slice(0, 32)}.json`);

/** El apunte, si es de esta misma orden y de este mismo archivo (mismo tamaño y fecha) y la subida no ha caducado. */
function leerApunte(archivo: string, esperado: Pick<Apunte, "url" | "ruta" | "carpeta" | "nombre" | "bytes" | "mtimeMs">): Apunte | undefined {
	try {
		const apunte = JSON.parse(readFileSync(archivo, "utf8")) as Apunte;
		const igual =
			apunte.version === 1 &&
			apunte.url === esperado.url &&
			apunte.ruta === esperado.ruta &&
			apunte.carpeta === esperado.carpeta &&
			apunte.nombre === esperado.nombre &&
			apunte.bytes === esperado.bytes &&
			apunte.mtimeMs === esperado.mtimeMs &&
			typeof apunte.subida === "string" &&
			typeof apunte.clave === "string" &&
			Number.isInteger(apunte.recibidos) &&
			apunte.recibidos >= 0 &&
			apunte.recibidos <= apunte.bytes;
		// Un minuto de margen: no se reanuda una subida que está a punto de caducar en la app.
		if (igual && Date.parse(apunte.caduca) > Date.now() + 60_000) return apunte;
	} catch {
		/* no hay apunte, o no se entiende */
	}
	return undefined;
}

function guardarApunte(archivo: string, apunte: Apunte): void {
	// Que no se pueda guardar no puede hacer fallar la subida: solo se pierde poder reanudarla.
	try {
		mkdirSync(carpetaDeApuntes(), { recursive: true, mode: 0o700 });
		writeFileSync(archivo, JSON.stringify(apunte), { mode: 0o600 });
	} catch {
		/* sin reanudar */
	}
}

const borrarApunte = (archivo: string): void => rmSync(archivo, { force: true });

// --- leer --------------------------------------------------------------------------------------

/** Un trozo del archivo, por su posición. Si el archivo se acortó mientras se subía, es un fallo, no un trozo corto. */
function leerTrozo(fd: number, desde: number, largo: number, nombre: string, reserva: Buffer): Buffer {
	const trozo = reserva.subarray(0, largo);
	let leidos = 0;
	while (leidos < largo) {
		const n = readSync(fd, trozo, leidos, largo - leidos, desde + leidos);
		if (n === 0) throw new Fallo(`${nombre} cambió mientras se subía (se acortó): no sigo`, CODIGOS.uso);
		leidos += n;
	}
	return trozo;
}

/** La entrada estándar por trozos, sin que haga falta que se cierre para empezar. */
class EntradaEstandar {
	/** Hasta `reserva.length` bytes, en la reserva: menos solo si se acabó la entrada. Vacío al final. */
	leer(reserva: Buffer): Buffer {
		const trozo = reserva;
		const max = reserva.byteLength;
		let leidos = 0;
		while (leidos < max) {
			let n: number;
			try {
				n = readSync(0, trozo, leidos, max - leidos, null);
			} catch (error) {
				const codigo = (error as NodeJS.ErrnoException).code;
				// macOS dice `EOF` al final; una terminal sin datos todavía dice `EAGAIN` y hay que darle un momento.
				if (codigo === "EOF") break;
				if (codigo === "EAGAIN") {
					Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
					continue;
				}
				break;
			}
			if (n === 0) break;
			leidos += n;
		}
		return leidos === max ? trozo : trozo.subarray(0, leidos);
	}
}

// --- los fallos de la app ----------------------------------------------------------------------

const estadoDe = (error: unknown): number | undefined => {
	const detalle = error instanceof Fallo ? (error.detalle as { estado?: unknown } | undefined) : undefined;
	return typeof detalle?.estado === "number" ? detalle.estado : undefined;
};

/**
 * ¿Es un fallo de los que no tiene sentido reintentar? Un 4xx (salvo 408 y 429), o algo que no es un fallo de la puerta (un
 * error al leer el archivo). La red, un plazo, un 429 y los 5xx pueden pasar y repetir la orden los arregla.
 */
function esDefinitivo(error: unknown): boolean {
	if (!(error instanceof Fallo)) return true;
	if (error.codigo === CODIGOS.red || error.codigo === CODIGOS.demasiadas) return false;
	const estado = estadoDe(error);
	if (estado === undefined) return error.codigo === CODIGOS.uso;
	return estado >= 400 && estado < 500 && estado !== 408 && estado !== 429;
}

const dejarEstar = (cliente: Cliente, subida: string): Promise<unknown> =>
	cliente
		.pedir({ metodo: "DELETE", ruta: `${RUTA_ARCHIVOS}/subidas/${encodeURIComponent(subida)}` }, { reintentos: 0 })
		.catch(() => undefined);

const claveDe = (base: string | undefined, paso: string): { claveIdempotencia?: string } => (base ? { claveIdempotencia: `${base}:${paso}` } : {});

// --- subir -------------------------------------------------------------------------------------

/** Sube el archivo y devuelve lo que contestó la app (`{ id, ruta, tamano }`). */
export async function subirArchivo(cliente: Cliente, pedido: PedidoDeSubida): Promise<unknown> {
	return pedido.origen === "-" ? subirDeEntradaEstandar(cliente, pedido) : subirDeArchivo(cliente, pedido);
}

const subirEntero = (cliente: Cliente, pedido: PedidoDeSubida, contenido: Buffer): Promise<unknown> =>
	cliente.pedir({
		metodo: "POST",
		ruta: `${RUTA_ARCHIVOS}/subir`,
		consulta: { carpeta: pedido.carpeta, nombre: pedido.nombre },
		cuerpo: contenido,
		...(pedido.claveIdempotencia ? { claveIdempotencia: pedido.claveIdempotencia } : {})
	});

async function subirDeArchivo(cliente: Cliente, pedido: PedidoDeSubida): Promise<unknown> {
	const ruta = resolve(pedido.origen);
	let info;
	try {
		info = statSync(ruta);
	} catch (error) {
		throw new Fallo(`no pude leer ${pedido.origen} (${(error as NodeJS.ErrnoException).code ?? "error"})`, CODIGOS.uso);
	}
	if (!info.isFile()) throw new Fallo(`${pedido.origen} no es un archivo`, CODIGOS.uso);

	if (info.size <= TROZO_DE_SUBIDA) {
		const contenido = readFileSync(ruta);
		// Pudo crecer entre el `stat` y la lectura: lo que no cabe de una vez, por trozos con otra orden.
		if (contenido.byteLength > TROZO_DE_SUBIDA) throw new Fallo(`${pedido.origen} cambió mientras se leía: repite la orden`, CODIGOS.uso);
		return subirEntero(cliente, pedido, contenido);
	}

	const carpeta = pedido.carpeta ?? "";
	const archivoApunte = archivoDeApunte(cliente.config.url, ruta, carpeta, pedido.nombre);
	const esperado = { url: cliente.config.url, ruta, carpeta, nombre: pedido.nombre, bytes: info.size, mtimeMs: info.mtimeMs };
	const fd = openSync(ruta, "r");
	// Un solo búfer para todos los trozos: cada uno se manda (y, si hace falta, se reintenta) antes de leer el siguiente.
	const reserva = Buffer.allocUnsafe(TROZO_DE_SUBIDA);
	try {
		let apunte = leerApunte(archivoApunte, esperado);
		for (let vuelta = 0; ; vuelta++) {
			const reanudada = apunte !== undefined;
			const clave = pedido.claveIdempotencia ?? apunte?.clave ?? randomUUID();
			try {
				if (!apunte) {
					const preparada = (await cliente.pedir(
						{ metodo: "POST", ruta: `${RUTA_ARCHIVOS}/subidas`, cuerpo: { carpeta, nombre: pedido.nombre, bytes: info.size }, ...claveDe(clave, "preparar") },
						{ reintentos: REINTENTOS_DE_TROZO, esperaMs: ESPERA_DE_TROZO_MS }
					)) as { id?: unknown; caduca?: unknown } | undefined;
					if (typeof preparada?.id !== "string") throw new Fallo("la app no dijo el id de la subida por trozos", CODIGOS.fallo);
					apunte = {
						version: 1,
						...esperado,
						subida: preparada.id,
						recibidos: 0,
						clave,
						caduca: typeof preparada.caduca === "string" ? preparada.caduca : new Date(Date.now() + 23 * 3600 * 1000).toISOString()
					};
					guardarApunte(archivoApunte, apunte);
				}
				return await seguirPorTrozos(cliente, pedido, fd, info.size, apunte, archivoApunte, clave, reserva);
			} catch (error) {
				// Reanudando, la subida pudo caducar o borrarse en la app (404): se empieza otra, una sola vez.
				if (reanudada && vuelta === 0 && estadoDe(error) === 404 && apunte) {
					borrarApunte(archivoApunte);
					apunte = undefined;
					continue;
				}
				if (apunte && esDefinitivo(error)) {
					await dejarEstar(cliente, apunte.subida);
					borrarApunte(archivoApunte);
					throw error;
				}
				if (apunte && error instanceof Fallo) {
					throw new Fallo(
						`${error.message}. La subida sigue a medias en la app (${apunte.recibidos} de ${info.size} bytes): repite la misma orden para seguir donde iba`,
						error.codigo,
						error.detalle
					);
				}
				throw error;
			}
		}
	} finally {
		closeSync(fd);
	}
}

async function seguirPorTrozos(
	cliente: Cliente,
	pedido: PedidoDeSubida,
	fd: number,
	tamano: number,
	apunte: Apunte,
	archivoApunte: string,
	clave: string,
	reserva: Buffer
): Promise<unknown> {
	const base = `${RUTA_ARCHIVOS}/subidas/${encodeURIComponent(apunte.subida)}`;
	const reintentos = { reintentos: REINTENTOS_DE_TROZO, esperaMs: ESPERA_DE_TROZO_MS };
	try {
		for (let desde = apunte.recibidos; desde < tamano; desde += TROZO_DE_SUBIDA) {
			const largo = Math.min(TROZO_DE_SUBIDA, tamano - desde);
			await cliente.pedir(
				{ metodo: "PUT", ruta: `${base}/trozos`, consulta: { desde }, cuerpo: leerTrozo(fd, desde, largo, pedido.origen, reserva), ...claveDe(clave, `trozo-${desde}`) },
				reintentos
			);
			apunte.recibidos = desde + largo;
			guardarApunte(archivoApunte, apunte);
		}
	} catch (error) {
		// Si ya estaba cerrada (la orden anterior se cortó justo al cerrar), solo falta cerrar otra vez: con la misma clave la
		// app contesta lo mismo que la primera vez.
		if (!(estadoDe(error) === 409 && /cerrada/i.test((error as Fallo).message))) throw error;
	}
	const cerrada = await cliente.pedir({ metodo: "POST", ruta: `${base}/cerrar`, cuerpo: {}, ...claveDe(clave, "cerrar") }, reintentos);
	borrarApunte(archivoApunte);
	return cerrada;
}

async function subirDeEntradaEstandar(cliente: Cliente, pedido: PedidoDeSubida): Promise<unknown> {
	const entrada = new EntradaEstandar();
	// Dos búferes que se turnan: uno se está mandando mientras el otro se llena (más de dos nunca hacen falta).
	const reservas = [Buffer.allocUnsafe(TROZO_DE_SUBIDA), Buffer.allocUnsafe(TROZO_DE_SUBIDA)] as const;
	let turno = 0;
	const siguienteTrozo = (): Buffer => entrada.leer(reservas[turno++ % 2] as Buffer);
	const primero = siguienteTrozo();
	// Se mira si hay algo detrás para saber si cabe de una vez: exactamente 8 MiB y fin sigue siendo un solo cuerpo.
	let segundo = primero.byteLength === TROZO_DE_SUBIDA ? siguienteTrozo() : Buffer.alloc(0);
	if (segundo.byteLength === 0) return subirEntero(cliente, pedido, primero);

	const clave = pedido.claveIdempotencia;
	const reintentos = { reintentos: REINTENTOS_DE_TROZO, esperaMs: ESPERA_DE_TROZO_MS };
	// No se sabe cuánto va a haber: la subida se prepara sin `bytes` y la app no comprueba el total al cerrar.
	const preparada = (await cliente.pedir(
		{ metodo: "POST", ruta: `${RUTA_ARCHIVOS}/subidas`, cuerpo: { carpeta: pedido.carpeta ?? "", nombre: pedido.nombre }, ...claveDe(clave, "preparar") },
		reintentos
	)) as { id?: unknown } | undefined;
	if (typeof preparada?.id !== "string") throw new Fallo("la app no dijo el id de la subida por trozos", CODIGOS.fallo);
	const base = `${RUTA_ARCHIVOS}/subidas/${encodeURIComponent(preparada.id)}`;
	try {
		let desde = 0;
		let actual = primero;
		for (;;) {
			await cliente.pedir({ metodo: "PUT", ruta: `${base}/trozos`, consulta: { desde }, cuerpo: actual, ...claveDe(clave, `trozo-${desde}`) }, reintentos);
			desde += actual.byteLength;
			if (segundo.byteLength === 0) break;
			actual = segundo;
			segundo = actual.byteLength === TROZO_DE_SUBIDA ? siguienteTrozo() : Buffer.alloc(0);
		}
		return await cliente.pedir({ metodo: "POST", ruta: `${base}/cerrar`, cuerpo: {}, ...claveDe(clave, "cerrar") }, reintentos);
	} catch (error) {
		// Lo que llegó por la entrada estándar no se puede volver a leer: no hay a qué volver, y no se deja nada a medias.
		await dejarEstar(cliente, preparada.id);
		throw error;
	}
}

// Para las pruebas y para el simulacro.
export const trozosDe = (bytes: number): number[] => {
	const desdes: number[] = [];
	for (let desde = 0; desde < bytes; desde += TROZO_DE_SUBIDA) desdes.push(desde);
	return desdes;
};

