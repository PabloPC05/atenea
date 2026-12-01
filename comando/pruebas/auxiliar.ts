// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Lo común de las pruebas del comando: lanzarlo de verdad (como lo lanzaría un agente) y una carpeta temporal para la
// configuración, para no tocar la de nadie.

import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const RAIZ = dirname(dirname(fileURLToPath(import.meta.url)));
export const RUTA_BIN = join(RAIZ, "bin", "atenea");

export type Corrida = { codigo: number; salida: string; error: string };

/**
 * Lanza `atenea` con un entorno mínimo y limpio (nada de `ATENEA_*` heredado): el que se pase y poco más.
 * `entrada` va por la entrada estándar, para `--texto -`: puede ser texto o bytes (un binario que subir).
 */
export function correr(args: string[], entorno: Record<string, string> = {}, entrada: string | Buffer = ""): Promise<Corrida> {
	return new Promise((resolver, rechazar) => {
		const hijo = spawn(process.execPath, [RUTA_BIN, ...args], {
			cwd: RAIZ,
			env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: entorno.HOME ?? "/tmp", ...entorno },
			stdio: ["pipe", "pipe", "pipe"]
		});
		const salida: Buffer[] = [];
		const error: Buffer[] = [];
		hijo.stdout.on("data", (trozo: Buffer) => salida.push(trozo));
		hijo.stderr.on("data", (trozo: Buffer) => error.push(trozo));
		hijo.on("error", rechazar);
		hijo.on("close", (codigo) =>
			resolver({ codigo: codigo ?? -1, salida: Buffer.concat(salida).toString("utf8"), error: Buffer.concat(error).toString("utf8") })
		);
		hijo.stdin.end(entrada);
	});
}

/**
 * Lanza `atenea` con `mib` MiB por la entrada estándar **sin cerrarla**: sirve para ver si el comando corta en cuanto pasa
 * de su tope o se queda esperando al final, que es lo que hace leyéndola entera.
 * `colgado` es `true` si hubo que matarlo al agotarse `esperaMs`.
 */
export function correrConEntradaAbierta(
	args: string[],
	entorno: Record<string, string> = {},
	mib = 40,
	esperaMs = 8000
): Promise<Corrida & { colgado: boolean }> {
	return new Promise((resolver, rechazar) => {
		const hijo = spawn(process.execPath, [RUTA_BIN, ...args], {
			cwd: RAIZ,
			env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: entorno.HOME ?? "/tmp", ...entorno },
			stdio: ["pipe", "pipe", "pipe"]
		});
		const salida: Buffer[] = [];
		const error: Buffer[] = [];
		const trozo = Buffer.alloc(1024 * 1024, 0x61);
		let escritos = 0;
		let colgado = false;
		hijo.stdout.on("data", (dato: Buffer) => salida.push(dato));
		hijo.stderr.on("data", (dato: Buffer) => error.push(dato));
		hijo.on("error", rechazar);
		// Si el comando corta y sale, lo que quedaba por escribir da EPIPE: es justo lo que se busca.
		hijo.stdin.on("error", () => {});
		const plazo = setTimeout(() => {
			colgado = true;
			hijo.kill("SIGKILL");
		}, esperaMs);
		const meter = () => {
			while (escritos < mib) {
				escritos += 1;
				if (!hijo.stdin.write(trozo)) {
					hijo.stdin.once("drain", meter);
					return;
				}
			}
		};
		meter();
		hijo.on("close", (codigo) => {
			clearTimeout(plazo);
			resolver({
				codigo: codigo ?? -1,
				salida: Buffer.concat(salida).toString("utf8"),
				error: Buffer.concat(error).toString("utf8"),
				colgado
			});
		});
	});
}

/** Una carpeta temporal con su `XDG_CONFIG_HOME`, que se borra al acabar. */
export async function carpetaTemporal(): Promise<{ raiz: string; config: string; limpiar: () => Promise<void> }> {
	const raiz = await mkdtemp(join(tmpdir(), "atenea-comando-"));
	const config = join(raiz, "config");
	await mkdir(config, { recursive: true });
	return { raiz, config, limpiar: () => rm(raiz, { recursive: true, force: true }) };
}

/** Deja la clave en `$XDG_CONFIG_HOME/atenea/clave` con los permisos que se digan. */
export async function guardarClave(config: string, clave: string, modo = 0o600): Promise<string> {
	const carpeta = join(config, "atenea");
	await mkdir(carpeta, { recursive: true });
	const ruta = join(carpeta, "clave");
	await writeFile(ruta, `${clave}\n`, "utf8");
	await chmod(ruta, modo);
	return ruta;
}
