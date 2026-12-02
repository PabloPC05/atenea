// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El arranque del servidor MCP: elige transporte (`stdio` por defecto, `http` con `--http` o `ATENEA_MCP_TRANSPORTE=http`),
// lee la configuración de la clave del agente y prepara las herramientas.

import { Cliente } from "../../comando/src/cliente.ts";
import { cargarConfiguracion } from "../../comando/src/configuracion.ts";
import { CODIGOS, Fallo } from "../../comando/src/errores.ts";
import { crearManejador } from "./manejador.ts";
import { servirStdio } from "./stdio.ts";
import { levantarHttp } from "./http.ts";

/** El puerto por defecto del MCP por HTTP (la puerta es 8790, correo 8791, archivos 8792 y memoria 8781). */
export const PUERTO_POR_DEFECTO = 8793;

export async function arrancar(argv: string[] = process.argv.slice(2)): Promise<void> {
	const transporte = argv.includes("--http")
		? "http"
		: (process.env.ATENEA_MCP_TRANSPORTE ?? "stdio").trim().toLowerCase();
	if (transporte !== "stdio" && transporte !== "http") {
		throw new Fallo(`ATENEA_MCP_TRANSPORTE no admite «${transporte}»: vale stdio o http`, CODIGOS.configuracion);
	}

	const cliente = new Cliente(cargarConfiguracion());
	const manejador = await crearManejador(cliente);

	if (transporte === "stdio") {
		// Por stdio el cliente es un proceso de esta máquina que lanzó el propio dueño: puede leer sus archivos.
		await servirStdio(manejador, { archivosLocales: process.env.ATENEA_MCP_ARCHIVOS_LOCALES !== "0" });
		return;
	}

	const puerto = Number(process.env.ATENEA_MCP_PUERTO ?? PUERTO_POR_DEFECTO);
	if (!Number.isInteger(puerto) || puerto <= 0) {
		throw new Fallo(`ATENEA_MCP_PUERTO tiene que ser un puerto: «${process.env.ATENEA_MCP_PUERTO}»`, CODIGOS.configuracion);
	}
	const servidor = await levantarHttp(manejador, {
		host: process.env.ATENEA_MCP_HOST ?? "127.0.0.1",
		puerto,
		archivosLocales: process.env.ATENEA_MCP_ARCHIVOS_LOCALES === "1",
		...(process.env.ATENEA_MCP_TOKEN ? { token: process.env.ATENEA_MCP_TOKEN } : {})
	});
	const comoSeEntra = servidor.tokenGenerado
		? `token generado para esta ejecución: ${servidor.token} (o pon el tuyo en ATENEA_MCP_TOKEN)`
		: "token de ATENEA_MCP_TOKEN";
	process.stderr.write(
		`atenea-mcp: escuchando en ${servidor.url}/mcp con ${manejador.herramientas.length} herramientas (${process.env.ATENEA_URL}); ${comoSeEntra}\n`
	);
}

/** Arranca y, si algo va mal, lo dice en una línea por stderr y sale con 3 (configuración) o 1. */
export async function arrancarDesdeCli(argv: string[] = process.argv.slice(2)): Promise<void> {
	try {
		await arrancar(argv);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EPIPE") return;
		const fallo = error instanceof Fallo ? error : new Fallo((error as Error).message ?? "fallo", 1);
		process.stderr.write(`atenea-mcp: ${fallo.message}\n`);
		process.exitCode = fallo.codigo;
	}
}
