// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// De la tabla de capacidades a herramientas de MCP: el mismo nombre, la misma descripción, el mismo permiso y un esquema
// JSON sacado de los mismos parámetros que lee el comando. Nada se declara dos veces.

import { ACCIONES, type Accion, type Permiso } from "../../src/capacidades.ts";
import { enteroValido, errorDeEntero, type Entrada } from "../../src/opciones.ts";
import { CODIGOS, Fallo } from "../../src/errores.ts";

export type Herramienta = {
	nombre: string;
	/** Un nombre corto y legible para quien ve la lista (`Correo: enviar`). */
	titulo: string;
	descripcion: string;
	esquema: { type: "object"; properties: Record<string, unknown>; required: string[] };
	/** Lo que un cliente puede saber sin llamar: si solo lee, si destruye, si sale fuera (anotaciones de MCP). */
	anotaciones: {
		readOnlyHint: boolean;
		destructiveHint: boolean;
		idempotentHint: boolean;
		openWorldHint: boolean;
	};
	accion: Accion;
};

const NUMERO_MAXIMO = 200;

/**
 * Las descripciones de la tabla se escriben pensando en la línea de órdenes (`--texto`, «- para la entrada estándar»), que
 * un agente no tiene: aquí se dicen como parámetros de la herramienta. Lo que la tabla no puede saber del MCP va en `AYUDAS`.
 */
export function paraAgente(texto: string): string {
	return texto
		.replace(/\s*\(- para (?:leerlo de )?la entrada estándar\)/g, "")
		.replace(/\s*\(se puede repetir o separar por comas\)/g, " (una lista)")
		.replace(/--([a-z][a-z0-9]*(?:-[a-z0-9]+)*)/g, (_todo, nombre: string) => nombre.replaceAll("-", "_"));
}

/**
 * Lo que un agente necesita saber de una herramienta y que la tabla del comando no dice (va al final de la descripción).
 * Cada pista sale de un tropiezo de verdad con la memoria, Correo o Archivos.
 */
const AYUDAS: Record<string, string> = {
	atenea_buscar:
		"Devuelve ids (c_… de correo, f_… de documento, ruta de nota) que valen para atenea_leer, atenea_citar y atenea_usos. Sigue con la herramienta de leer del tipo que toque.",
	atenea_leer: "Detecta el tipo por el id. Para un correo o un documento, la ficha incluye la cita lista para pegar en una nota.",
	atenea_correo_enviar:
		"El resultado trae «estado»: si no es «enviado» (retenido o dudoso), el correo todavía no ha salido o no se sabe, y el aviso lo explica.",
	atenea_correo_borrar: "Va a la papelera de la cuenta; no se pierde.",
	atenea_archivos_subir:
		"«archivo» es una ruta de un archivo de la máquina donde corre este servidor MCP (no el contenido). Lo grande se sube por trozos solo.",
	atenea_archivos_carpeta: "La carpeta de arriba tiene que existir: para Facturas/2026 hay que crear antes Facturas.",
	atenea_archivos_compartir: "Devuelve la URL pública (campo «url»): quien la tenga puede bajar el documento hasta que caduque o se agoten los usos.",
	atenea_archivos_vaciar_papelera: "No se puede deshacer: borra para siempre todo lo que hay en la papelera y sus copias.",
	atenea_memoria_crear:
		"El texto es la nota entera y **tiene que empezar por un frontmatter** con name y description (---\\nname: Título\\ndescription: una línea\\n---\\n# Título…); sin él la memoria la rechaza. La ruta es de la forma carpeta/nombre.md y la carpeta tiene que estar permitida por la memoria. Para citar un documento o correo, pega la cita que da atenea_citar.",
	atenea_memoria_escribir: "Reemplaza el texto entero (frontmatter incluido). Si la nota cambió desde que la leíste, falla con «conflicto»: léela otra vez y reintenta.",
	atenea_memoria_leer: "La ficha trae «hash»: es el que hay que pasar a escribir, anexar, editar o borrar para no pisar un cambio ajeno."
};

/**
 * Descripciones de parámetros que, dichas para la línea de órdenes, quedan cortas para un agente («a quién», «el texto»): se
 * dicen aquí con lo que hace falta saber (qué formato, de dónde sale). La clave es `herramienta.parametro`.
 */
const PARAMETROS: Record<string, string> = {
	"atenea_correo_enviar.para": "direcciones de correo de los destinatarios, una lista de al menos una",
	"atenea_correo_enviar.texto": "el cuerpo del mensaje, en texto plano",
	"atenea_correo_responder.texto": "el cuerpo de la respuesta, en texto plano (el asunto y el destinatario se sacan del correo)",
	"atenea_correo_reenviar.para": "direcciones de correo a las que reenviarlo, una lista de al menos una",
	"atenea_correo_listar.carpeta": "la carpeta, con su nombre en la cuenta (por ejemplo INBOX, Sent, Trash); por defecto, la bandeja de entrada",
	"atenea_correo_mover.a": "la carpeta de destino, con su nombre en la cuenta (por ejemplo Archive)",
	"atenea_memoria_crear.nota": "la ruta de la nota nueva, carpeta/nombre.md (por ejemplo proyectos/atenea.md)",
	"atenea_memoria_crear.texto": "la nota entera en Markdown, con su frontmatter (name y description) al principio",
	"atenea_memoria_escribir.texto": "la nota entera en Markdown, con su frontmatter (name y description) al principio",
	"atenea_memoria_crear.archivo": "en vez de «texto»: la ruta de un archivo Markdown de la máquina donde corre este servidor MCP",
	"atenea_memoria_escribir.archivo": "en vez de «texto»: la ruta de un archivo Markdown de la máquina donde corre este servidor MCP",
	"atenea_memoria_anexar.texto": "lo que se añade al final de la nota",
	"atenea_memoria_editar.de": "el texto exacto que hay que quitar (tiene que estar en la nota)",
	"atenea_memoria_editar.a": "lo que queda en su lugar",
	"atenea_memoria_escribir.hash": "el «hash» que dio atenea_memoria_leer: si la nota cambió después, falla con «conflicto»; si falta, se usa la versión de ahora",
	"atenea_memoria_anexar.hash": "el «hash» que dio atenea_memoria_leer: si la nota cambió después, falla con «conflicto»; si falta, se usa la versión de ahora",
	"atenea_memoria_editar.hash": "el «hash» que dio atenea_memoria_leer: si la nota cambió después, falla con «conflicto»; si falta, se usa la versión de ahora",
	"atenea_memoria_mover.hash": "el «hash» que dio atenea_memoria_leer: si la nota cambió después, falla con «conflicto»; si falta, se usa la versión de ahora",
	"atenea_memoria_borrar.hash": "el «hash» que dio atenea_memoria_leer: si la nota cambió después, falla con «conflicto»; si falta, se usa la versión de ahora"
};

/** Qué cambia una herramienta de escritura sin poder deshacerse (a efectos de las anotaciones). */
const DESTRUCTIVAS = new Set(["atenea_correo_borrar", "atenea_archivos_borrar", "atenea_archivos_vaciar_papelera", "atenea_memoria_borrar", "atenea_memoria_escribir", "atenea_memoria_editar"]);
/** Las que dejan algo fuera de la instalación: correo que sale, un enlace público. */
const HACIA_FUERA = new Set(["atenea_correo_enviar", "atenea_correo_responder", "atenea_correo_reenviar", "atenea_archivos_compartir"]);

/** «correo enviar» → «Correo: enviar»; «buscar» → «Buscar». */
function tituloDe(clave: string): string {
	const [primera = "", ...resto] = clave.split(" ");
	const mayuscula = primera.charAt(0).toUpperCase() + primera.slice(1);
	return resto.length ? `${mayuscula}: ${resto.join(" ")}` : mayuscula;
}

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
		properties[accion.posicional.nombre] = { type: "string", description: paraAgente(accion.posicional.descripcion) };
		if (accion.posicional.requerido) required.push(accion.posicional.nombre);
	}
	for (const parametro of accion.parametros) {
		if (parametro.soloCli) continue;
		properties[parametro.nombre] = {
			...tipoJson(parametro.tipo),
			description: PARAMETROS[`${accion.herramienta}.${parametro.nombre}`] ?? paraAgente(parametro.descripcion),
			...(parametro.elecciones ? (parametro.tipo === "lista" ? {} : { enum: parametro.elecciones }) : {}),
			...(parametro.tipo === "entero" ? { minimum: parametro.min ?? 0, maximum: parametro.max ?? NUMERO_MAXIMO } : {})
		};
		if (parametro.requerido) required.push(parametro.nombre);
	}
	if (accion.escritura) {
		properties.clave_idempotencia = {
			type: "string",
			description: "una cadena tuya, la misma si reintentas: repetir la escritura con ella no repite el efecto (24 h)"
		};
		properties.simular = { type: "boolean", description: "enseña la petición que haría y no hace nada" };
	}
	if (accion.confirma) {
		// No es «required» a propósito: con `simular: true` no hace falta (y un esquema que lo exigiera obligaría a mentir).
		properties.confirmar = {
			type: "boolean",
			description: `pon true para hacerlo de verdad (${accion.confirma}); sin él no se hace nada. No hace falta con simular`
		};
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
		.map((accion) => deAccion(accion));
}

/** Una capacidad de la tabla, como herramienta de MCP. */
function deAccion(accion: Accion): Herramienta {
	const soloLee = accion.permiso === "leer" || accion.permiso === "ninguno";
	const ayuda = AYUDAS[accion.herramienta];
	const descripcion = [
		`${paraAgente(accion.resumen)} (permiso: ${accion.permiso})`,
		accion.confirma ? `Hace falta «confirmar: true»: ${accion.confirma}.` : "",
		ayuda ?? ""
	]
		.filter(Boolean)
		.join(" ");
	return {
		nombre: accion.herramienta,
		titulo: tituloDe(accion.clave),
		descripcion,
		esquema: esquemaDe(accion),
		anotaciones: {
			readOnlyHint: soloLee,
			destructiveHint: !soloLee && DESTRUCTIVAS.has(accion.herramienta),
			// Una lectura se repite sin efecto; una escritura solo si se le da `clave_idempotencia`, así que no se promete.
			idempotentHint: soloLee,
			openWorldHint: HACIA_FUERA.has(accion.herramienta) || accion.herramienta === "atenea_salud"
		},
		accion
	};
}

/**
 * Las herramientas que escriben en el disco de la máquina donde corre el servidor MCP (`atenea_archivos_bajar` deja el
 * archivo ahí). Como leer archivos locales, por HTTP están apagadas salvo `ATENEA_MCP_ARCHIVOS_LOCALES=1`: quien llama puede
 * no ser de esta máquina, y no debe poder escribir en ella.
 */
export const TOCAN_EL_DISCO: ReadonlySet<string> = new Set(["atenea_archivos_bajar"]);

/** La herramienta por su nombre (`atenea_correo_enviar`). */
export function herramientaPorNombre(nombre: string): Herramienta | undefined {
	return herramientas(undefined).find((herramienta) => herramienta.nombre === nombre);
}

/**
 * Los argumentos de MCP a la entrada que entiende la tabla (`pos` y `op`), validando lo que hace falta.
 * Lanza Fallo de uso (código 2) si falta algo o no encaja.
 */
export function entradaDe(accion: Accion, argumentos: Record<string, unknown>, opciones: { archivosLocales?: boolean } = {}): Entrada {
	const op: Entrada["op"] = {};
	let pos = "";
	const archivosLocales = opciones.archivosLocales ?? true;
	const sinArchivos = (nombre: string) =>
		new Fallo(
			`«${nombre}» lee un archivo de la máquina donde corre el servidor MCP, y esta conexión no tiene permiso para eso (por HTTP va apagado; se enciende con ATENEA_MCP_ARCHIVOS_LOCALES=1)${nombre === "archivo" && accion.parametros.some((parametro) => parametro.nombre === "texto") ? ": manda el contenido en «texto»" : ""}`,
			CODIGOS.uso
		);
	// En la línea de órdenes, «-» es «lee la entrada estándar»; aquí la entrada estándar es el propio protocolo y leerla se
	// comería los mensajes del cliente. Nunca se pasa.
	const sinEntradaEstandar = (nombre: string) =>
		new Fallo(`«${nombre}» no admite «-»: un servidor MCP no tiene entrada estándar que leer. Pon el contenido tal cual`, CODIGOS.uso);

	if (TOCAN_EL_DISCO.has(accion.herramienta) && !archivosLocales) {
		throw new Fallo(
			`«${accion.clave}» escribe un archivo en la máquina donde corre el servidor MCP, y esta conexión no tiene permiso para eso (por HTTP va apagado; se enciende con ATENEA_MCP_ARCHIVOS_LOCALES=1). Para leer el documento sin bajarlo, usa atenea_leer`,
			CODIGOS.uso
		);
	}
	if (accion.posicional) {
		const valor = argumentos[accion.posicional.nombre];
		if (Array.isArray(valor)) pos = valor.map((trozo) => String(trozo)).join(" ").trim();
		else if (typeof valor === "string" || typeof valor === "number") pos = String(valor).trim();
		if (pos === "-" && accion.posicional.nombre === "archivo") throw sinEntradaEstandar(accion.posicional.nombre);
		if (pos && accion.posicional.nombre === "archivo" && !archivosLocales) throw sinArchivos("archivo");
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
			if (texto === "-" && (parametro.nombre === "texto" || parametro.nombre === "archivo")) throw sinEntradaEstandar(parametro.nombre);
			if (parametro.nombre === "archivo" && !archivosLocales) throw sinArchivos("archivo");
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
