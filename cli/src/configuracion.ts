// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// La configuración del comando: a qué puerta se habla y con qué clave. Solo secretos en archivos (contrato §9); la clave
// puede venir de `ATENEA_CLAVE` por comodidad, pero lo recomendado es el archivo 0600 de `~/.config/atenea/`.

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CODIGOS, Fallo } from "./errores.ts";

export type Configuracion = {
	/** La dirección de la puerta, sin barra final. */
	url: string;
	/** La clave del agente (32 bytes en base64url, contrato §4.2). */
	clave: string;
	/** De dónde salió la clave, para los mensajes (`ATENEA_CLAVE` o una ruta). */
	origenClave: string;
	/** Certificado de la CA de la instalación, si se dio `ATENEA_CA`. */
	ca?: string;
	/** Plazo de cada petición, en milisegundos. */
	plazoMs: number;
};

const CLAVE_EN_ENTORNO = "ATENEA_CLAVE";
const ARCHIVO_EN_ENTORNO = "ATENEA_CLAVE_ARCHIVO";

/** La carpeta de configuración: `$XDG_CONFIG_HOME/atenea` o `~/.config/atenea`. */
export function carpetaDeConfiguracion(entorno: NodeJS.ProcessEnv = process.env): string {
	const xdg = entorno.XDG_CONFIG_HOME?.trim();
	return join(xdg && xdg !== "" ? xdg : join(homedir(), ".config"), "atenea");
}

/** La ruta del archivo de clave por defecto: `~/.config/atenea/clave`. */
export function archivoDeClavePorDefecto(entorno: NodeJS.ProcessEnv = process.env): string {
	return join(carpetaDeConfiguracion(entorno), "clave");
}

/** ¿Esta dirección es de la propia máquina? Para esas se admite `http://` (las pruebas y la puerta de juguete). */
export function esLocal(url: URL): boolean {
	return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname);
}

function leerClaveDeArchivo(ruta: string, porDefecto: boolean): string {
	let texto: string;
	try {
		texto = readFileSync(ruta, "utf8");
	} catch (error) {
		const codigo = (error as NodeJS.ErrnoException).code;
		if (codigo === "ENOENT" && porDefecto) {
			throw new Fallo(
				`no encuentro la clave del agente. Guarda la que te dio la puerta en ${ruta} (permisos 0600) o ponla en ${CLAVE_EN_ENTORNO}`,
				CODIGOS.configuracion
			);
		}
		throw new Fallo(`no pude leer la clave de ${ruta} (${codigo ?? "error"})`, CODIGOS.configuracion);
	}
	// Un archivo de secretos que puede leer todo el mundo no es un archivo de secretos (contrato §9). Vale igual para el
	// archivo de `ATENEA_CLAVE_ARCHIVO`: la comprobación no se salta por decir la ruta a mano.
	const modo = statSync(ruta).mode & 0o777;
	if ((modo & 0o077) !== 0) {
		throw new Fallo(
			`la clave de ${ruta} la puede leer más gente que tú (permisos ${modo.toString(8)}): ponla en 0600 con \`chmod 600 ${ruta}\``,
			CODIGOS.configuracion
		);
	}
	const clave = texto.trim();
	if (!clave) throw new Fallo(`el archivo de la clave (${ruta}) está vacío`, CODIGOS.configuracion);
	return clave;
}

/**
 * Lee la configuración del entorno. Sin `ATENEA_URL` no hay nada que hacer (código 3). La clave, por este orden:
 * `ATENEA_CLAVE` (si no está vacía), el archivo de `ATENEA_CLAVE_ARCHIVO`, o `~/.config/atenea/clave`.
 * Con `opciones.sinClave` (la orden `salud`) se puede ir sin clave.
 */
export function cargarConfiguracion(
	opciones: { sinClave?: boolean; entorno?: NodeJS.ProcessEnv } = {}
): Configuracion {
	const entorno = opciones.entorno ?? process.env;
	const crudo = entorno.ATENEA_URL?.trim();
	if (!crudo) {
		throw new Fallo(
			`falta ATENEA_URL: la dirección de tu puerta, por ejemplo https://atenea.ejemplo.com`,
			CODIGOS.configuracion
		);
	}
	let url: URL;
	try {
		url = new URL(crudo);
	} catch {
		throw new Fallo(`ATENEA_URL no es una dirección: «${crudo}»`, CODIGOS.configuracion);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Fallo(`ATENEA_URL tiene que ser https:// (o http:// en tu propia máquina): «${crudo}»`, CODIGOS.configuracion);
	}
	if (url.protocol === "http:" && !esLocal(url) && entorno.ATENEA_PERMITIR_HTTP !== "1") {
		throw new Fallo(
			`ATENEA_URL va sin TLS («${crudo}») y no es tu propia máquina: la clave viajaría en claro. Usa https:// o, si es una prueba, ATENEA_PERMITIR_HTTP=1`,
			CODIGOS.configuracion
		);
	}

	const plazo = Number(entorno.ATENEA_PLAZO ?? "10000");
	const plazoMs = Number.isFinite(plazo) && plazo > 0 ? plazo : 10_000;
	const ca = entorno.ATENEA_CA?.trim() || undefined;

	if (opciones.sinClave && !entorno[CLAVE_EN_ENTORNO]?.trim() && !entorno[ARCHIVO_EN_ENTORNO]?.trim()) {
		return { url: url.origin + url.pathname.replace(/\/+$/, ""), clave: "", origenClave: "", plazoMs, ...(ca ? { ca } : {}) };
	}

	let clave: string;
	let origenClave: string;
	const delEntorno = entorno[CLAVE_EN_ENTORNO]?.trim();
	const rutaIndicada = entorno[ARCHIVO_EN_ENTORNO]?.trim();
	if (delEntorno) {
		clave = delEntorno;
		origenClave = CLAVE_EN_ENTORNO;
	} else if (rutaIndicada) {
		clave = leerClaveDeArchivo(rutaIndicada, false);
		origenClave = rutaIndicada;
	} else {
		const ruta = archivoDeClavePorDefecto(entorno);
		clave = leerClaveDeArchivo(ruta, true);
		origenClave = ruta;
	}
	return {
		url: url.origin + url.pathname.replace(/\/+$/, ""),
		clave,
		origenClave,
		plazoMs,
		...(ca ? { ca } : {})
	};
}
