// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Bajar un documento de Archivos a un archivo de este equipo, **a disco y según llega**: ni el comando ni el MCP juntan el
// archivo en memoria, así que no hay más tope que el espacio que quede.
//
// Se escribe primero en una parte a medias, en la misma carpeta de destino (`.atenea-parte-…`), y solo cuando ha llegado
// entero (y del tamaño que dijo la app) se pone en su sitio, sin pisar nada salvo que se pida. Si falla o se interrumpe, la
// parte se borra: no quedan restos. La app no da bajadas parciales (no hay `Range`), así que no se reanuda: se baja otra vez.

import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, lstatSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Cliente } from "./cliente.ts";
import { CODIGOS, Fallo } from "./errores.ts";

export type PedidoDeBajada = {
	ruta: string;
	consulta: Record<string, string>;
	/** Un archivo o una carpeta. Sin él, la carpeta actual con el nombre que dice la app. */
	destino?: string | undefined;
	sobrescribir: boolean;
};

/** Un nombre que se pueda crear sin salirse de la carpeta: lo que dice la app es información, no una ruta. */
export function nombreSeguro(nombre: string | undefined): string {
	const ultimo = (nombre ?? "").split(/[\\/]/).pop() ?? "";
	// eslint-disable-next-line no-control-regex
	const limpio = ultimo.replace(/[\u0000-\u001f\u007f]/g, "_").trim();
	if (limpio === "" || limpio === "." || limpio === "..") return "documento";
	return limpio.length > 200 ? limpio.slice(0, 200) : limpio;
}

/** Qué hay en una ruta, sin seguir un enlace: `undefined` si no hay nada. */
function quehay(ruta: string): "carpeta" | "otro" | undefined {
	try {
		const info = lstatSync(ruta);
		return info.isDirectory() ? "carpeta" : "otro";
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new Fallo(`no pude mirar ${ruta} (${(error as NodeJS.ErrnoException).code ?? "error"})`, CODIGOS.uso);
	}
}

/** ¿Es una carpeta, siguiendo enlaces (`--a ~/enlace-a-una-carpeta` vale)? */
function esCarpeta(ruta: string): boolean {
	try {
		return statSync(ruta).isDirectory();
	} catch {
		return false;
	}
}

export async function bajarDocumento(
	cliente: Cliente,
	pedido: PedidoDeBajada
): Promise<{ ruta: string; bytes: number; sha256: string }> {
	let carpeta: string;
	let nombreDado: string | undefined;
	if (pedido.destino === undefined) {
		carpeta = process.cwd();
	} else {
		const destino = resolve(pedido.destino);
		if (esCarpeta(destino)) {
			carpeta = destino;
		} else if (/[\\/]$/.test(pedido.destino)) {
			throw new Fallo(`${pedido.destino} no es una carpeta que exista`, CODIGOS.uso);
		} else {
			carpeta = dirname(destino);
			if (!esCarpeta(carpeta)) throw new Fallo(`no existe la carpeta ${carpeta}`, CODIGOS.uso);
			nombreDado = basename(destino);
		}
	}

	let final = "";
	let parte: string | undefined;
	const limpiar = (): void => {
		if (parte) rmSync(parte, { force: true });
	};
	// Ctrl-C o `kill` a mitad: la parte a medias no se queda.
	const alInterrumpir = (senal: NodeJS.Signals): void => {
		limpiar();
		process.exit(senal === "SIGINT" ? 130 : 143);
	};
	process.once("SIGINT", alInterrumpir);
	process.once("SIGTERM", alInterrumpir);
	try {
		const hecho = await cliente.descargar({ metodo: "GET", ruta: pedido.ruta, consulta: pedido.consulta }, (cabeceras) => {
			final = join(carpeta, nombreDado ?? nombreSeguro(cabeceras.nombre));
			// Se mira ahora, antes de bajar nada: si no se puede dejar ahí, no se gasta la red.
			const existente = quehay(final);
			if (existente === "carpeta") throw new Fallo(`${final} es una carpeta: dime otro nombre con --a`, CODIGOS.uso);
			if (existente && !pedido.sobrescribir) {
				throw new Fallo(`ya existe ${final}: no lo piso. Usa --sobrescribir o dime otro destino con --a`, CODIGOS.uso);
			}
			parte = join(carpeta, `.atenea-parte-${randomBytes(6).toString("hex")}`);
			return parte;
		});
		parte = hecho.parte;
		poner(hecho.parte, final, pedido.sobrescribir);
		parte = undefined;
		return { ruta: final, bytes: hecho.bytes, sha256: hecho.sha256 };
	} catch (error) {
		limpiar();
		throw error;
	} finally {
		process.removeListener("SIGINT", alInterrumpir);
		process.removeListener("SIGTERM", alInterrumpir);
	}
}

/** La parte, en su sitio. Sin `sobrescribir` no se pisa nada, ni aunque aparezca otro archivo mientras se bajaba. */
function poner(parte: string, final: string, sobrescribir: boolean): void {
	// La parte se creó 0600; el archivo final lleva los permisos de siempre (lo que deja la `umask`).
	chmodSync(parte, 0o666 & ~process.umask());
	if (sobrescribir) {
		renameSync(parte, final);
		return;
	}
	try {
		// Un enlace duro falla si el destino existe: es un «crear sin pisar» que no tiene carrera.
		linkSync(parte, final);
		rmSync(parte, { force: true });
	} catch (error) {
		const codigo = (error as NodeJS.ErrnoException).code;
		if (codigo === "EEXIST") throw new Fallo(`ya existe ${final}: no lo piso. Usa --sobrescribir o dime otro destino con --a`, CODIGOS.uso);
		// Sistemas de archivos sin enlaces duros (FAT, algunos montajes): se comprueba y se cambia de nombre.
		if (codigo === "EPERM" || codigo === "ENOTSUP" || codigo === "EOPNOTSUPP" || codigo === "ENOSYS") {
			if (quehay(final)) throw new Fallo(`ya existe ${final}: no lo piso. Usa --sobrescribir o dime otro destino con --a`, CODIGOS.uso);
			renameSync(parte, final);
			return;
		}
		throw new Fallo(`no pude dejar el archivo en ${final} (${codigo ?? "error"})`, CODIGOS.fallo);
	}
}
