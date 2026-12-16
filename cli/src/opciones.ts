// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Leer las opciones de la línea de órdenes. Sin dependencias: lo mismo sirve para el comando y para el MCP (que saca de
// la misma tabla el esquema JSON de cada herramienta).

import { CODIGOS, Fallo } from "./errores.ts";

export type TipoOpcion = "texto" | "entero" | "lista" | "bool";

export type Parametro = {
	/** Nombre sin guiones, con guion bajo donde la orden lleve guion (`copia_oculta`). En la CLI vale `--copia-oculta`. */
	nombre: string;
	tipo: TipoOpcion;
	descripcion: string;
	/** Si falta, es un error de uso (código 2). */
	requerido?: boolean;
	/** Valores admitidos; cualquier otro es un error de uso. */
	elecciones?: readonly string[];
	/** Para los enteros: el mínimo (por defecto 0) y el máximo (sin tope si no se dice). Los usan el comando y el MCP. */
	min?: number;
	max?: number;
	/** Solo para el comando: el MCP no la ofrece (por ejemplo `--json`, `--si` o `--simular`). */
	soloCli?: boolean;
};

/** Un valor suelto (sin `--`): el texto que se busca, el ID que se lee, la ruta de la nota. */
export type Posicional = {
	nombre: string;
	descripcion: string;
	/** Une todos los valores sueltos con espacios (el texto de una búsqueda). */
	varios?: boolean;
	requerido?: boolean;
};

export type Entrada = {
	/** El valor suelto ya unido (cadena vacía si no había). */
	pos: string;
	op: Record<string, string | number | boolean | string[] | undefined>;
};

/** Lo que entiende `analizar`: una tabla de parámetros. */
export type Definicion = readonly Parametro[];

const AYUDA = ["--help", "-h", "help", "ayuda"];

/** ¿Es la petición de ayuda? (`--help`, `-h`, `help`, `ayuda`) */
export function esAyuda(valor: string | undefined): boolean {
	return valor !== undefined && AYUDA.includes(valor);
}

/** El nombre de una opción, con guiones de la CLI pasados a guion bajo: `--copia-oculta` y `--copia_oculta` son la misma. */
export function nombreDeOpcion(texto: string): string {
	return texto.replace(/^-+/, "").replace(/-/g, "_");
}

const mencion = (p: Parametro) =>
	`--${p.nombre.replace(/_/g, "-")}${p.tipo === "bool" ? "" : ` <${p.tipo === "entero" ? "N" : "valor"}>`}`;

/** El rango de un entero, en palabras: «un entero entre 1 y 200» o «un entero de 0 en adelante». */
export function rangoDe(p: Parametro): string {
	const minimo = p.min ?? 0;
	return p.max === undefined ? `un entero de ${minimo} en adelante` : `un entero entre ${minimo} y ${p.max}`;
}

/** ¿El número cae dentro de lo que admite el parámetro? */
export function enteroValido(p: Parametro, numero: number): boolean {
	return Number.isInteger(numero) && numero >= (p.min ?? 0) && (p.max === undefined || numero <= p.max);
}

/** El fallo de un entero fuera de rango. `como` es el nombre del sitio donde se dio (`--limite` o `«limite»`). */
export function errorDeEntero(p: Parametro, como: string): Fallo {
	return new Fallo(`${como} tiene que ser ${rangoDe(p)}`, CODIGOS.uso);
}

/**
 * Lee las opciones de una orden. `def` dice cuáles hay y de qué tipo; `posicional` dice si hace falta un valor suelto.
 * Devuelve `{ pos, op }`. Un `-` suelto es el valor suelto (leer de la entrada estándar); `--` termina las opciones.
 */
export function analizar(
	tokens: readonly string[],
	def: Definicion,
	opciones: { uso?: string; posicional?: Posicional; globales?: Definicion } = {}
): Entrada {
	const todos = [...def, ...(opciones.globales ?? [])];
	const porNombre = new Map(todos.map((p) => [p.nombre, p]));
	const sueltos: string[] = [];
	const op: Entrada["op"] = {};

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i] as string;
		if (token === "--") {
			sueltos.push(...tokens.slice(i + 1));
			break;
		}
		if (!token.startsWith("--")) {
			sueltos.push(token);
			continue;
		}
		const igual = token.indexOf("=");
		const nombre = nombreDeOpcion(igual === -1 ? token : token.slice(0, igual));
		const parametro = porNombre.get(nombre);
		if (!parametro) {
			const validas = todos.map(mencion).join(", ");
			throw new Fallo(
				`opción desconocida --${nombre.replace(/_/g, "-")}. Opciones: ${validas}.${opciones.uso ? ` ${opciones.uso}` : ""}`,
				CODIGOS.uso
			);
		}
		if (parametro.tipo === "bool") {
			if (igual !== -1) throw new Fallo(`--${nombre.replace(/_/g, "-")} no lleva valor`, CODIGOS.uso);
			op[nombre] = true;
			continue;
		}
		const valor = igual === -1 ? tokens[++i] : token.slice(igual + 1);
		if (valor === undefined) throw new Fallo(`--${nombre.replace(/_/g, "-")} necesita un valor`, CODIGOS.uso);
		if (parametro.tipo === "entero") {
			const numero = Number(valor);
			if (!enteroValido(parametro, numero)) throw errorDeEntero(parametro, `--${nombre.replace(/_/g, "-")}`);
			op[nombre] = numero;
		} else if (parametro.tipo === "lista") {
			op[nombre] = [...((op[nombre] as string[] | undefined) ?? []), ...String(valor).split(",").map((v) => v.trim()).filter(Boolean)];
		} else {
			if (parametro.elecciones && !parametro.elecciones.includes(valor)) {
				throw new Fallo(
					`--${nombre.replace(/_/g, "-")} no admite «${valor}»: vale ${parametro.elecciones.join(", ")}`,
					CODIGOS.uso
				);
			}
			op[nombre] = valor;
		}
	}

	const posicional = opciones.posicional;
	const pos = posicional?.varios ? sueltos.join(" ").trim() : (sueltos.join(" ").trim() || "");
	if (posicional?.requerido && !pos) throw new Fallo(`falta ${posicional.descripcion}.${opciones.uso ? ` ${opciones.uso}` : ""}`, CODIGOS.uso);
	if (!posicional && sueltos.length) {
		throw new Fallo(`sobran valores sueltos: «${sueltos.join(" ")}».${opciones.uso ? ` ${opciones.uso}` : ""}`, CODIGOS.uso);
	}

	for (const parametro of todos) {
		if (!parametro.requerido) continue;
		const valor = op[parametro.nombre];
		if (valor === undefined || valor === "") {
			throw new Fallo(`falta ${mencion(parametro)}.${opciones.uso ? ` ${opciones.uso}` : ""}`, CODIGOS.uso);
		}
	}
	return { pos, op };
}

/** El texto de una opción, o `undefined` si no vino (o vino vacía). */
export function texto(op: Entrada["op"], nombre: string): string | undefined {
	const valor = op[nombre];
	return typeof valor === "string" && valor !== "" ? valor : undefined;
}

/** El número de una opción, o `undefined`. */
export function entero(op: Entrada["op"], nombre: string): number | undefined {
	const valor = op[nombre];
	return typeof valor === "number" ? valor : undefined;
}

/** La lista de una opción, o `undefined`. */
export function lista(op: Entrada["op"], nombre: string): string[] | undefined {
	const valor = op[nombre];
	return Array.isArray(valor) && valor.length ? valor : undefined;
}

/** Si una opción booleana vino. */
export function si(op: Entrada["op"], nombre: string): boolean {
	return op[nombre] === true;
}
