// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// De la tabla de capacidades a herramientas de MCP: el mismo nombre, la misma descripción, el mismo permiso y un esquema
// JSON sacado de los mismos parámetros que lee el comando. Nada se declara dos veces.

import { ACCIONES, type Accion, type Permiso } from "../../comando/src/capacidades.ts";
import { enteroValido, errorDeEntero, type Entrada } from "../../comando/src/opciones.ts";
import { CODIGOS, Fallo } from "../../comando/src/errores.ts";

export type Herramienta = {
	nombre: string;
	descripcion: string;
	esquema: { type: "object"; properties: Record<string, unknown>; required: string[] };
	accion: Accion;
};

const NUMERO_MAXIMO = 200;

const tipoJson = (tipo: "texto" | "entero" | "lista" | "bool"): Record<string, unknown> => {
	if (tipo === "entero") return { type: "integer" };
	if (tipo === "lista") return { type: "array", items: { type: "string" } };
	if (tipo === "bool") return { type: "boolean" };
	return { type: "string" };
};

/** El esquema JSON de una orden: sus valores sueltos, sus opciones y lo de siempre en las escrituras. */
function esquemaDe(accion: Accion): Herramienta["esquema"] {
	const properties: Record<string, unknown> = {};
	const required: string[] = [];
	if (accion.posicional) {
		properties[accion.posicional.nombre] = { type: "string", description: accion.posicional.descripcion };
		if (accion.posicional.requerido) required.push(accion.posicional.nombre);
	}
	for (const parametro of accion.parametros) {
		if (parametro.soloCli) continue;
		properties[parametro.nombre] = {
			...tipoJson(parametro.tipo),
			description: parametro.descripcion,
			...(parametro.elecciones ? { enum: parametro.elecciones } : {}),
			...(parametro.tipo === "entero" ? { minimum: parametro.min ?? 0, maximum: parametro.max ?? NUMERO_MAXIMO } : {})
		};
		if (parametro.requerido) required.push(parametro.nombre);
	}
	if (accion.escritura) {
		properties.clave_idempotencia = {
			type: "string",
			description: "para repetir la escritura sin repetir el efecto (contrato §5)"
		};
		properties.simular = { type: "boolean", description: "enseña la petición que haría y no hace nada" };
	}
	if (accion.confirma) {
		properties.confirmar = {
			type: "boolean",
			description: `hace falta poner true: ${accion.confirma}`
		};
		required.push("confirmar");
	}
	return { type: "object", properties, required };
}

/** ¿La clave tiene este permiso? Con `permisos` sin definir (la puerta no los dice) se dice que sí y decide su 403. */
export function permitePermiso(permisos: string[] | undefined, permiso: Permiso): boolean {
	if (permisos === undefined) return true;
	if (permisos.includes("gestionar")) return true;
	if (permisos.includes("enviar")) return permiso !== "gestionar";
	return permisos.includes("leer") && permiso === "leer";
}

/**
 * Las herramientas que se ofrecen a una clave. Las que piden un permiso que la clave no tiene no se listan: mejor que no
 * estén a que estén para contestar 403 (el contrato dice que el MCP respeta los permisos de la clave).
 */
export function herramientas(permisos: string[] | undefined): Herramienta[] {
	return Object.values(ACCIONES)
		.filter((accion) => accion.permiso === "ninguno" || permitePermiso(permisos, accion.permiso))
		.map((accion) => ({
			nombre: accion.herramienta,
			descripcion: `${accion.resumen} (permiso: ${accion.permiso})${accion.confirma ? ` Hace falta «confirmar: true»: ${accion.confirma}.` : ""}`,
			esquema: esquemaDe(accion),
			accion
		}));
}

/** La herramienta por su nombre (`atenea_correo_enviar`). */
export function herramientaPorNombre(nombre: string): Herramienta | undefined {
	return herramientas(undefined).find((herramienta) => herramienta.nombre === nombre);
}

/**
 * Los argumentos de MCP a la entrada que entiende la tabla (`pos` y `op`), validando lo que hace falta.
 * Lanza Fallo de uso (código 2) si falta algo o no encaja.
 */
export function entradaDe(accion: Accion, argumentos: Record<string, unknown>): Entrada {
	const op: Entrada["op"] = {};
	let pos = "";

	if (accion.posicional) {
		const valor = argumentos[accion.posicional.nombre];
		if (Array.isArray(valor)) pos = valor.map((trozo) => String(trozo)).join(" ").trim();
		else if (typeof valor === "string" || typeof valor === "number") pos = String(valor).trim();
		if (accion.posicional.requerido && !pos) {
			throw new Fallo(`falta «${accion.posicional.nombre}»: ${accion.posicional.descripcion}`, CODIGOS.uso);
		}
	}

	for (const parametro of accion.parametros) {
		if (parametro.soloCli) continue;
		const valor = argumentos[parametro.nombre];
		if (valor === undefined || valor === null || valor === "") continue;
		if (parametro.tipo === "entero") {
			const numero = Number(valor);
			// El esquema JSON lo dice, pero un cliente puede saltárselo: se comprueba aquí también, como en el comando.
			if (!enteroValido(parametro, numero)) throw errorDeEntero(parametro, `«${parametro.nombre}»`);
			op[parametro.nombre] = numero;
		} else if (parametro.tipo === "lista") {
			const lista = Array.isArray(valor) ? valor.map((trozo) => String(trozo)) : String(valor).split(",");
			op[parametro.nombre] = lista.map((trozo) => trozo.trim()).filter(Boolean);
		} else if (parametro.tipo === "bool") {
			op[parametro.nombre] = valor === true;
		} else {
			const texto = String(valor);
			if (parametro.elecciones && !parametro.elecciones.includes(texto)) {
				throw new Fallo(`«${parametro.nombre}» no admite «${texto}»: vale ${parametro.elecciones.join(", ")}`, CODIGOS.uso);
			}
			op[parametro.nombre] = texto;
		}
		if (parametro.requerido && op[parametro.nombre] === undefined) {
			throw new Fallo(`falta «${parametro.nombre}»: ${parametro.descripcion}`, CODIGOS.uso);
		}
	}
	return { pos, op };
}
