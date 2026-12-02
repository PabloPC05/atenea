// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Cómo se cuenta lo que devuelve la puerta: una línea por elemento, fechas cortas y nada de tablas. Lo usan el comando y
// el MCP (el texto que se le da al modelo es este mismo).

/**
 * Los IDs del contrato (§6): `f_` documentos (8 caracteres base32 detrás) y `c_` correo (12); cualquier otra cosa es una
 * nota. Las longitudes se comprueban para no mandar a la app equivocada una nota que se llame `f_2026`.
 */
export type TipoId = "documento" | "correo" | "nota";

export function tipoDeId(texto: string): TipoId {
	const limpio = texto.trim();
	if (/^f_[a-z0-9]{8}$/.test(limpio)) return "documento";
	if (/^c_[a-z0-9]{12}$/.test(limpio)) return "correo";
	return "nota";
}

/** La parte de la puerta que atiende un ID: `/api/v1/archivos`, `/api/v1/correo` o `/api/v1/memoria`. */
export function parteDeId(id: string): "archivos" | "correo" | "memoria" {
	const tipo = tipoDeId(id);
	return tipo === "documento" ? "archivos" : tipo === "correo" ? "correo" : "memoria";
}

/** `2026-12-01T14:05:00Z` → `2026-12-01` (contrato §5: ISO 8601 con zona). */
export function fechaCorta(valor: unknown): string {
	const texto = typeof valor === "string" ? valor.trim() : "";
	if (!texto) return "";
	const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(texto);
	if (iso) {
		// Un `2026-99-99` o un `2026-02-30` no es una fecha: se deja el texto tal cual. Recortarlo con `new Date` sería
		// peor que no recortar, porque JavaScript arrastra el día (`2026-02-30` → `2026-03-02`) y se inventaría uno.
		const corta = `${iso[1]}-${iso[2]}-${iso[3]}`;
		const fecha = new Date(`${corta}T00:00:00Z`);
		if (Number.isNaN(fecha.getTime()) || fecha.toISOString().slice(0, 10) !== corta) return texto;
		return corta;
	}
	const fecha = new Date(texto);
	if (Number.isNaN(fecha.getTime())) return texto;
	return fecha.toISOString().slice(0, 10);
}

/** Una línea: espacios y saltos a uno, recortado a `max` caracteres con «…». */
export function enUnaLinea(valor: unknown, max = 160): string {
	const texto = String(valor ?? "")
		.replace(/\s+/g, " ")
		.trim();
	return texto.length > max ? `${texto.slice(0, max - 1)}…` : texto;
}

/** Un elemento tal y como lo devuelve la puerta (§7 y `resolver`). */
export type Elemento = {
	id?: string;
	tipo?: string;
	titulo?: string;
	resumen?: string;
	fecha?: string;
	ruta_web?: string;
	[key: string]: unknown;
};

/**
 * La ficha de un elemento: `id · fecha · tipo · título`, sin los campos que falten. El correo llama `asunto` al título
 * (contrato §7 y la API de correo); aquí se aceptan los dos.
 */
export function ficha(elemento: Elemento): string {
	const id = String(elemento.id ?? "").trim();
	const tipo = String(elemento.tipo ?? (id ? tipoDeId(id) : "")).trim();
	const titulo = elemento.titulo ?? elemento.asunto;
	const campos = [id, fechaCorta(elemento.fecha), tipo, enUnaLinea(titulo, 120)].filter((campo) => campo !== "");
	return campos.join(" · ");
}

/** La línea de un elemento en un listado: la ficha y, si cabe, el resumen. */
export function lineaElemento(elemento: Elemento): string {
	const resumen = enUnaLinea(elemento.resumen, 80);
	const base = ficha(elemento);
	return resumen ? `${base} — ${resumen}` : base;
}

/**
 * Las líneas de un listado: `resultados`, `correos`, `elementos`, `notas` o `usos`, lo que traiga. Son los nombres que usan
 * las apps de verdad (correo lista `correos`, archivos `elementos`, memoria `notas`, y `usos`, las citas).
 */
export function lineasDeLista(datos: unknown): string[] {
	const objeto = datos as { resultados?: unknown; correos?: unknown; elementos?: unknown; notas?: unknown; usos?: unknown } | undefined;
	const lista =
		(Array.isArray(objeto?.resultados) && objeto.resultados) ||
		(Array.isArray(objeto?.correos) && objeto.correos) ||
		(Array.isArray(objeto?.elementos) && objeto.elementos) ||
		(Array.isArray(objeto?.notas) && objeto.notas) ||
		(Array.isArray(objeto?.usos) && objeto.usos) ||
		(Array.isArray(datos) && datos) ||
		[];
	return lista.map((elemento) => lineaElemento(elemento as Elemento));
}

/** Un valor suelto como texto recortado; vacío si no hay o no es una cadena. */
export function textoSimple(valor: unknown): string {
	return typeof valor === "string" ? valor.trim() : "";
}

/** El texto de un elemento resuelto, si lo trae (`texto`, `cuerpo` o `contenido`). */
export function contenidoDe(elemento: Record<string, unknown> | undefined): string {
	for (const clave of ["texto", "cuerpo", "contenido"]) {
		const valor = elemento?.[clave];
		if (typeof valor === "string" && valor.trim() !== "") return valor;
	}
	return "";
}
