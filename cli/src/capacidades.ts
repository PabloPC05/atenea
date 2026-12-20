// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Las capacidades de Atenea, en una sola tabla: qué órdenes hay, qué permiso pide cada una, qué petición hace a la puerta
// y cómo se cuenta lo que vuelve. De aquí salen el comando (`atenea`) y las herramientas del servidor MCP: se añade una
// orden en un sitio y aparece en los dos, con los mismos permisos y las mismas comprobaciones.
//
// Rutas: las **de verdad**, las que publican los cuatro servidores (no una propuesta): la puerta reparte por prefijo
// `/api/v1/<app>/…` (contrato §3), y cada app tiene su API documentada en su repo:
//   correo     docs/API.md         (GET /correos, POST /enviar, /marcar, /mover…)
//   archivos   docs/API.md         (GET /archivos, /leer, /id, /ruta; POST /subir, /mover, /papelera, /compartir…)
//   memoria    docs/API-ATENEA.md  (GET|POST /notas, PUT /notas/<ruta>, POST /notas/mover…)
// La puerta, además de repartir, junta la búsqueda (`/api/v1/buscar`) y dice quién llama
// (`/api/v1/dispositivos/quien`, contrato §4.3). Lo que cada una espera está en el README, con las rutas y la forma de la
// respuesta.

import { readFileSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { permisosDe, type Cliente, type Peticion } from "./cliente.ts";
import { CODIGOS, Fallo } from "./errores.ts";
import { entero, lista, si, texto, type Entrada, type Parametro } from "./opciones.ts";
import { bajarDocumento } from "./bajada.ts";
import { RUTA_ARCHIVOS, TROZO_DE_SUBIDA, subirArchivo, trozosDe } from "./subida.ts";
import { contenidoDe, enUnaLinea, fechaCorta, ficha, lineaElemento, parteDeId, textoSimple, tipoDeId, type Elemento } from "./formato.ts";

/** Los permisos del contrato (§4.4): `gestionar` incluye los otros dos y `enviar` incluye `leer`. */
export type Permiso = "leer" | "enviar" | "gestionar";

/** Las partes de la suite que se pueden buscar por separado (buena parte de lo que hay detrás de la puerta). */
export const PARTES = ["correo", "archivos", "memoria"] as const;
export type Parte = (typeof PARTES)[number];

/** Lo que devuelve una orden: los datos para `--json`, las líneas de la salida compacta y los avisos de stderr. */
export type Resultado = {
	datos: unknown;
	lineas: string[];
	avisos?: string[];
	/** Código de salida; 0 si no se dice otra cosa. */
	codigo?: number;
};

/** Lo que pasó con cada petición lanzada (una, o varias si la orden busca en varias partes). */
export type Respuesta = { ok: true; datos: unknown } | { ok: false; error: Fallo };

export type Contexto = {
	/** `--simular`: se enseña la petición y no se manda nada. */
	simular?: boolean;
	/** `--clave-idempotencia`: la clave que hace que repetir no repita el efecto (contrato §5). */
	claveIdempotencia?: string;
	/**
	 * Pide algo a la puerta **antes** de construir la petición final, cuando la orden lo necesita para escribir: el `hash`
	 * de una nota, o lo que la app saca con `preparar` para contestar a un correo. Sin esto (en `--simular`) no se lee nada.
	 */
	pedir?: (peticion: PeticionDeAccion) => Promise<unknown>;
};

export type PeticionDeAccion = {
	metodo: Peticion["metodo"];
	ruta: string;
	consulta?: Record<string, string | number | undefined>;
	cuerpo?: (entrada: Entrada, contexto: Contexto) => unknown;
	/** La `Idempotency-Key` de este paso, si no es la de `--clave-idempotencia` tal cual (las subidas por trozos la derivan). */
	claveIdempotencia?: string;
};

export type Accion = {
	/** El nombre en la CLI: `buscar`, `leer`, `correo enviar`. */
	clave: string;
	/** El grupo de la CLI (no lo tienen las órdenes sueltas). */
	grupo?: Parte;
	/** El nombre de la herramienta en el MCP. */
	herramienta: string;
	/** Una línea para `--help` y para la descripción de la herramienta. */
	resumen: string;
	permiso: Permiso | "ninguno";
	/** Se puede llamar sin clave (solo `salud`). */
	sinClave?: boolean;
	posicional?: { nombre: string; descripcion: string; varios?: boolean; requerido?: boolean };
	parametros: Parametro[];
	/** Si hay efectos fuera o es destructivo, la razón por la que hace falta `--si`. */
	confirma?: string;
	/** Escribe: lleva `Idempotency-Key` (contrato §5). */
	escritura?: boolean;
	/** Una línea de confirmación: el participio («enviado», «borrado»). */
	participio?: string;
	/** Las peticiones a la puerta. Una, o varias si la orden toca varias partes. Puede lanzar Fallo de uso. */
	peticiones: (entrada: Entrada, contexto: Contexto) => PeticionDeAccion[] | Promise<PeticionDeAccion[]>;
	/** Traduce lo que volvió a datos y líneas. */
	formatear: (respuestas: Respuesta[], entrada: Entrada) => Resultado;
	/**
	 * Para lo que no es «una petición y su respuesta»: una subida por trozos leyendo del disco, una bajada a disco. Si está,
	 * la orden se hace así y `peticiones` solo sirve para enseñar lo que haría con `--simular`.
	 */
	ejecutar?: (entrada: Entrada, cliente: Cliente, contexto: Contexto) => Promise<Resultado>;
};

// --- utilidades de las rutas ------------------------------------------------------------------

/**
 * Une segmentos a una ruta, escapando cada uno (las notas llevan `/` en su ruta y se respeta). Un segmento `.` o `..` es un
 * fallo de uso: `new URL` colapsa los `..` y la petición acabaría fuera de su prefijo, en una ruta que el comando no debe
 * tocar (contrato §3).
 */
function ruta(base: string, ...segmentos: string[]): string {
	const limpios = segmentos
		.filter((segmento) => segmento !== undefined && segmento !== "")
		.flatMap((segmento) => String(segmento).split("/"))
		.filter((segmento) => segmento !== "")
		.map((segmento) => {
			if (segmento === "." || segmento === "..") {
				throw new Fallo(`«${segmento}» no vale en una ruta: no me voy a salir de ${base}`, CODIGOS.uso);
			}
			// La puerta rechaza las rutas con separadores codificados (contrato §3, v0.2): un `%5C` que llegue allí es un
			// 400, así que se dice aquí y no se manda nada.
			if (segmento.includes("\\")) {
				throw new Fallo(`«${segmento}» no vale en una ruta: la puerta no admite barras invertidas (contrato §3)`, CODIGOS.uso);
			}
			return encodeURIComponent(segmento);
		});
	return [base.replace(/\/+$/, ""), ...limpios].join("/");
}

/** La primera respuesta; las órdenes de una sola petición ya lanzaron su fallo antes de llegar aquí. */
function datosDe(respuestas: Respuesta[]): unknown {
	const primera = respuestas[0];
	if (!primera) return undefined;
	if (!primera.ok) throw primera.error;
	return primera.datos;
}

/** El objeto de una respuesta, si es un objeto. */
function comoObjeto(datos: unknown): Record<string, unknown> {
	return datos !== null && typeof datos === "object" && !Array.isArray(datos) ? (datos as Record<string, unknown>) : {};
}

/**
 * La lista de elementos de una respuesta: `resultados` (contrato §7), `correos` (correo), `elementos` (archivos),
 * `notas` y `usos` (memoria), o un array suelto.
 */
function elementos(datos: unknown): Elemento[] {
	const objeto = comoObjeto(datos);
	for (const clave of ["resultados", "correos", "elementos", "entradas", "notas", "usos", "perfiles", "espacios"] as const) {
		const valor = objeto[clave];
		if (Array.isArray(valor)) return valor as Elemento[];
	}
	return Array.isArray(datos) ? (datos as Elemento[]) : [];
}

/** El texto de una opción de texto o de la entrada estándar si es `-`. */
export function textoDeEntrada(entrada: Entrada, contexto: Contexto = {}): string {
	const archivo = texto(entrada.op, "archivo");
	if (archivo) {
		if (contexto.simular) return `<${archivo}>`;
		try {
			return readFileSync(archivo, "utf8");
		} catch (error) {
			throw new Fallo(
				`no pude leer ${archivo} (${(error as NodeJS.ErrnoException).code ?? "error"})`,
				CODIGOS.uso
			);
		}
	}
	const valor = texto(entrada.op, "texto");
	if (valor === "-") {
		if (contexto.simular) return "<entrada estándar>";
		return leerEntradaEstandar();
	}
	if (valor === undefined) {
		throw new Fallo("falta --texto (- para la entrada estándar) o --archivo", CODIGOS.uso);
	}
	return valor;
}

function leerEntradaEstandar(): string {
	try {
		return readFileSync(0, "utf8");
	} catch {
		return "";
	}
}

/**
 * Si hay más páginas (`siguiente`, un cursor opaco: §5), un aviso por stderr con la opción que lo sigue. Va por stderr para
 * no mezclar un cursor con las líneas de resultados; con `--json`, el cursor ya está en la respuesta.
 */
function conSiguiente(datos: unknown, avisos: string[] = []): { avisos?: string[] } {
	const siguiente = comoObjeto(datos).siguiente;
	const todos = typeof siguiente === "string" && siguiente !== "" ? [...avisos, `hay más: repite con --despues ${siguiente}`] : avisos;
	return todos.length ? { avisos: todos } : {};
}

/** El parámetro de texto que llevan casi todas las escrituras. */
const TEXTO: Parametro = { nombre: "texto", tipo: "texto", descripcion: "el texto (- para leerlo de la entrada estándar)" };
const ARCHIVO: Parametro = { nombre: "archivo", tipo: "texto", descripcion: "un archivo de donde leer el texto" };
const LIMITE: Parametro = {
	nombre: "limite",
	tipo: "entero",
	min: 1,
	max: 200,
	descripcion: "cuántos como mucho (por defecto 50, máximo 200)"
};
const DESPUES: Parametro = { nombre: "despues", tipo: "texto", descripcion: "cursor opaco para seguir por donde iba" };
const MOTIVO: Parametro = { nombre: "motivo", tipo: "texto", descripcion: "el mensaje del commit (si falta, «Cambio desde Atenea»)" };
const HASH: Parametro = { nombre: "hash", tipo: "texto", descripcion: "el hash de la versión que leíste (si falta, se lee la nota antes)" };

// --- la tabla ---------------------------------------------------------------------------------

export const ACCIONES: Record<string, Accion> = {};
function registrar(accion: Accion): void {
	ACCIONES[accion.clave] = accion;
}

// --- las dos notas que se leen antes de escribir ----------------------------------------------

/** Una nota tal y como está: su `hash` (lo que hay que devolver para escribirla) y su texto. */
async function notaActual(nota: string, contexto: Contexto): Promise<{ hash?: string; texto?: string }> {
	if (!contexto.pedir) return {};
	const datos = comoObjeto(await contexto.pedir({ metodo: "GET", ruta: ruta(`${MEMORIA}/notas`, nota) }));
	return {
		...(typeof datos.hash === "string" ? { hash: datos.hash } : {}),
		...(typeof datos.texto === "string" ? { texto: datos.texto } : {})
	};
}

/** El `hash` de una escritura: `--hash` o el de la nota leída ahora mismo (la app contesta 409 si cambió). */
async function hashDeNota(nota: string, entrada: Entrada, contexto: Contexto): Promise<string | undefined> {
	const dado = texto(entrada.op, "hash");
	if (dado) return dado;
	return (await notaActual(nota, contexto)).hash;
}

/** En `--simular` no se ha leído la nota: se enseña de dónde saldría el `hash` en vez de mandarlo vacío. */
const HASH_SIMULADO = "<el de la nota, que se lee antes de escribir>";

// --- lo que hay que saber de un correo para contestarlo ---------------------------------------

/** Las direcciones de una lista de personas: acepta cadenas (`ana@ejemplo.com`) y objetos (`{ name, address }`). */
export function direcciones(valor: unknown): string[] {
	const lista = Array.isArray(valor) ? valor : typeof valor === "string" ? [valor] : [];
	const salida: string[] = [];
	for (const persona of lista) {
		const direccion =
			typeof persona === "string" ? persona : (persona as { address?: unknown; direccion?: unknown } | null)?.address ?? (persona as { direccion?: unknown } | null)?.direccion;
		if (typeof direccion === "string" && direccion.trim()) salida.push(direccion.trim());
	}
	return salida;
}

type Preparado = {
	/** Lo que se mete tal cual en el cuerpo de `responder`/`reenviar`: a quién, asunto y referencias. */
	campos: Record<string, unknown>;
	/** El original citado (`> …`) que da `preparar`. */
	citado: string;
	/** Quién lo escribió, para la cabecera del reenvío. */
	de: string;
	/** Los adjuntos del original (su ficha: de dónde salen los bytes lo dice `adjunto`). */
	adjuntos: { indice: number; nombre: string; tipo: string; tamano?: number }[];
};

/**
 * Lo que la app saca con `preparar` (POST, permiso `leer`): a quién, con qué asunto y con qué referencias se contesta o se
 * reenvía, y el original citado con sus adjuntos. Es lo que hace la web antes de llamar a `enviar`, y aquí igual. En
 * `--simular` no se pregunta nada.
 */
async function preparado(correo: string, modo: "responder" | "reenviar", contexto: Contexto): Promise<Preparado> {
	const vacio: Preparado = { campos: {}, citado: "", de: "", adjuntos: [] };
	if (!contexto.pedir) return vacio;
	const datos = comoObjeto(await contexto.pedir({ metodo: "POST", ruta: `${CORREO}/preparar`, cuerpo: () => ({ id: correo, modo }) }));
	const salida: Record<string, unknown> = {};
	// `preparar` da las personas como objetos (`{ name, address }`) y `responder`/`enviar` aceptan direcciones en cadena (y el
	// servidor, ya, las dos formas): se mandan siempre como cadenas, que valen con cualquier versión.
	const para = direcciones(datos.para);
	if (para.length) salida.para = para;
	if (typeof datos.asunto === "string") salida.asunto = datos.asunto;
	const cc = direcciones(datos.cc);
	if (cc.length) salida.cc = cc;
	if (typeof datos.enRespuestaA === "string") salida.en_respuesta_a = datos.enRespuestaA;
	if (Array.isArray(datos.referencias) && datos.referencias.length) salida.referencias = datos.referencias;
	const adjuntos = (Array.isArray(datos.adjuntos) ? datos.adjuntos : []).flatMap((ficha) => {
		const f = comoObjeto(ficha);
		if (typeof f.indice !== "number") return [];
		return [{ indice: f.indice, nombre: String(f.nombre ?? "adjunto"), tipo: String(f.tipo ?? "application/octet-stream"), ...(typeof f.tamano === "number" ? { tamano: f.tamano } : {}) }];
	});
	return {
		campos: salida,
		citado: typeof datos.citado === "string" ? datos.citado : "",
		de: typeof datos.deSugerido === "string" ? datos.deSugerido : "",
		adjuntos
	};
}

/**
 * Lo que pesan, como mucho, los adjuntos de un reenvío: van en base64 (un tercio más) dentro del cuerpo JSON, y Correo corta en
 * 20 MiB (la puerta, en 25). Más que esto no cabe: se dice, no se manda a medias.
 */
export const MAXIMO_ADJUNTOS_REENVIO = 12 * 1024 * 1024;

/** El texto de un reenvío: lo que se dice, y debajo el original (quién, asunto, adjuntos y el cuerpo citado), como lo hace una web. */
export function textoDeReenvio(dicho: string | undefined, original: Preparado, asuntoOriginal: string): string {
	const cabecera = ["---------- Mensaje reenviado ----------"];
	if (original.de) cabecera.push(`De: ${original.de}`);
	if (asuntoOriginal) cabecera.push(`Asunto: ${asuntoOriginal}`);
	if (original.adjuntos.length) cabecera.push(`Adjuntos: ${original.adjuntos.map((a) => a.nombre).join(", ")}`);
	return [dicho?.trim() ?? "", cabecera.join("\n") + "\n" + original.citado.replace(/^\n+/, "\n")].filter(Boolean).join("\n\n");
}

/** Los adjuntos del original con sus bytes (`{ nombre, tipo, base64 }`, lo que acepta `enviar`), sacados con la acción `adjunto`. */
async function adjuntosParaReenviar(correo: string, original: Preparado, contexto: Contexto): Promise<{ nombre: string; tipo: string; base64: string }[]> {
	if (!contexto.pedir || !original.adjuntos.length) return [];
	const total = original.adjuntos.reduce((suma, adjunto) => suma + (adjunto.tamano ?? 0), 0);
	if (total > MAXIMO_ADJUNTOS_REENVIO) {
		throw new Fallo(
			`los adjuntos del correo pesan ${Math.round(total / 1024 / 1024)} MiB y un reenvío admite hasta ${MAXIMO_ADJUNTOS_REENVIO / 1024 / 1024} MiB: no se envía a medias. Baja los adjuntos y mándalos aparte`,
			CODIGOS.uso
		);
	}
	const salida: { nombre: string; tipo: string; base64: string }[] = [];
	for (const ficha of original.adjuntos) {
		const datos = comoObjeto(await contexto.pedir({ metodo: "POST", ruta: `${CORREO}/adjunto`, cuerpo: () => ({ id: correo, indice: ficha.indice }) }));
		const base64 = typeof datos.base64 === "string" ? datos.base64 : typeof datos.texto === "string" ? Buffer.from(datos.texto, "utf8").toString("base64") : undefined;
		if (base64 === undefined) throw new Fallo(`no pude sacar el adjunto «${ficha.nombre}» para reenviarlo`, CODIGOS.fallo);
		salida.push({ nombre: String(datos.nombre ?? ficha.nombre), tipo: String(datos.tipo ?? ficha.tipo), base64 });
	}
	return salida;
}

// Búsqueda y lectura: lo que comparten todas las apps.

registrar({
	clave: "buscar",
	herramienta: "atenea_buscar",
	resumen: "Busca en el correo, los archivos y la memoria (o en las partes que digas).",
	permiso: "leer",
	posicional: { nombre: "texto", descripcion: "el texto que buscar", varios: true, requerido: true },
	parametros: [
		{ nombre: "en", tipo: "lista", descripcion: `en qué partes buscar: ${PARTES.join(", ")} (por defecto, todas a la vez)` },
		LIMITE,
		{
			nombre: "despues",
			tipo: "texto",
			descripcion:
				"el cursor de la página siguiente (el `siguiente` de la búsqueda anterior, que sale en --json y en un aviso). Sin --en vale el de la búsqueda juntada; con --en de una sola parte, el de esa parte"
		},
		{
			nombre: "subcadena",
			tipo: "bool",
			descripcion: "buscar el texto como subcadena (general, por dentro de las cabeceras y el cuerpo) en vez de por palabras; solo con --en correo"
		}
	],
	peticiones: (entrada) => {
		const limite = entero(entrada.op, "limite");
		const despues = texto(entrada.op, "despues");
		const subcadena = si(entrada.op, "subcadena");
		const partes = lista(entrada.op, "en");
		if (subcadena && (!partes || [...new Set(partes)].join(",") !== "correo")) {
			throw new Fallo("--subcadena solo vale en la búsqueda de correo: pásalo con «--en correo»", CODIGOS.uso);
		}
		if (!partes) {
			return [{ metodo: "GET", ruta: "/api/v1/buscar", consulta: { q: entrada.pos, limite, despues } }];
		}
		const raras = partes.filter((parte) => !PARTES.includes(parte as Parte));
		if (raras.length) {
			throw new Fallo(`--en no conoce «${raras.join("», «")}»: las partes son ${PARTES.join(", ")}`, CODIGOS.uso);
		}
		const unicas = [...new Set(partes)];
		// El cursor de la búsqueda juntada lleva dentro el de cada app: no sirve para una parte suelta ni para varias a mano.
		if (despues !== undefined && unicas.length > 1) {
			throw new Fallo(
				"--despues con --en de varias partes no tiene sentido: el cursor de la búsqueda juntada es de todas a la vez. Quita --en, o pon una sola parte con el cursor de esa parte",
				CODIGOS.uso
			);
		}
		return unicas.map((parte) => ({
			metodo: "GET" as const,
			ruta: `/api/v1/${parte}/buscar`,
			consulta: { q: entrada.pos, limite, despues, ...(subcadena ? { subcadena: "1" } : {}) }
		}));
	},
	formatear: (respuestas, entrada) => {
		const pedidas = lista(entrada.op, "en");
		const partesPedidas = pedidas ? [...new Set(pedidas)] : undefined;
		if (!partesPedidas) {
			// La puerta junta las tres: cada resultado lleva su `app` y las que no contestaron a tiempo, en `caidas` (§7).
			const datos = datosDe(respuestas);
			const caidas = comoObjeto(datos).caidas;
			const sinContestar = Array.isArray(caidas) ? caidas.map((app) => String(app)) : [];
			const avisos = sinContestar.length ? [`no contestaron a tiempo: ${sinContestar.join(", ")}`] : [];
			const hay = conSiguiente(datos, avisos);
			return { datos, lineas: elementos(datos).map(lineaElemento), ...(hay.avisos ? hay : {}) };
		}
		const totales: { parte: string; ok: boolean; total: number; error?: string }[] = [];
		const acumulados: Elemento[] = [];
		const avisos: string[] = [];
		let primeroFallado: Fallo | undefined;
		let siguiente: string | undefined;
		respuestas.forEach((respuesta, indice) => {
			const parte = partesPedidas[indice] ?? "?";
			if (!respuesta.ok) {
				primeroFallado ??= respuesta.error;
				totales.push({ parte, ok: false, total: 0, error: respuesta.error.message });
				avisos.push(`la parte «${parte}» no contestó: ${respuesta.error.message}`);
				return;
			}
			const encontrados = elementos(respuesta.datos);
			const total = Number(comoObjeto(respuesta.datos).total ?? encontrados.length);
			totales.push({ parte, ok: true, total });
			// Solo con una parte hay cursor que seguir: el de varias a mano no existe (el de la búsqueda juntada es otro).
			const suyo = comoObjeto(respuesta.datos).siguiente;
			if (respuestas.length === 1 && typeof suyo === "string" && suyo !== "") siguiente = suyo;
			acumulados.push(...encontrados.map((elemento) => ({ app: parte, ...elemento })));
		});
		const contestaron = totales.filter((total) => total.ok).length;
		const datos = {
			consulta: entrada.pos,
			total: acumulados.length,
			resultados: acumulados,
			partes: totales,
			...(siguiente ? { siguiente } : {})
		};
		if (contestaron === 0) {
			return { datos, lineas: [], avisos, codigo: primeroFallado?.codigo ?? CODIGOS.fallo };
		}
		if (acumulados.length === 0 && contestaron < totales.length) {
			return { datos, lineas: [], avisos };
		}
		return { datos, lineas: acumulados.map(lineaElemento), avisos: conSiguiente(datos, avisos).avisos ?? [] };
	}
});

registrar({
	clave: "leer",
	herramienta: "atenea_leer",
	resumen: "Lee un documento (f_…), un correo (c_…) o una nota por su nombre o ruta.",
	permiso: "leer",
	posicional: { nombre: "elemento", descripcion: "un f_…, un c_… o el nombre de una nota", requerido: true },
	parametros: [{ nombre: "solo_texto", tipo: "bool", descripcion: "sin la ficha del principio: solo el texto", soloCli: true }],
	peticiones: (entrada) => {
		const id = entrada.pos;
		const tipo = tipoDeId(id);
		// Un documento son dos cosas: su ficha (`resolver`) y su texto (`leer`); el texto lo saca la app de PDF, Word,
		// etc. y puede no haberlo (un escaneo: 422), que no es lo mismo que no existir.
		if (tipo === "documento") {
			return [
				{ metodo: "GET", ruta: ruta(`${ARCHIVOS}/resolver`, id) },
				{ metodo: "GET", ruta: `${ARCHIVOS}/leer`, consulta: { id } }
			];
		}
		// El correo entero (con su cuerpo) es `GET /correos/<id>`; `resolver` solo da la ficha para citar.
		if (tipo === "correo") return [{ metodo: "GET", ruta: ruta(`${CORREO}/correos`, id) }];
		return [{ metodo: "GET", ruta: ruta(`${MEMORIA}/notas`, id) }];
	},
	formatear: (respuestas, entrada) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const segunda = respuestas[1];
		let cuerpo = contenidoDe(elemento);
		let aviso: string | undefined;
		if (segunda) {
			if (segunda.ok) cuerpo = contenidoDe(comoObjeto(segunda.datos)) || cuerpo;
			else aviso = segunda.error.message;
		}
		const soloTexto = si(entrada.op, "solo_texto");
		const lineas: string[] = [];
		if (!soloTexto) lineas.push(ficha(elemento as Elemento));
		if (cuerpo) {
			if (!soloTexto) lineas.push("");
			lineas.push(...cuerpo.replace(/\n+$/, "").split("\n"));
		} else if (!soloTexto) {
			lineas.push(aviso ? `(sin texto: ${aviso})` : "(este elemento no trae texto: míralo con --json)");
		}
		const conTexto = segunda && cuerpo ? { ...elemento, texto: cuerpo } : datos;
		return { datos: conTexto, lineas, ...(aviso ? { avisos: [aviso] } : {}) };
	}
});

registrar({
	clave: "usos",
	herramienta: "atenea_usos",
	resumen: "Qué notas de la memoria citan un documento o un correo.",
	permiso: "leer",
	posicional: { nombre: "elemento", descripcion: "un f_… o un c_…", requerido: true },
	parametros: [],
	// Las citas las lleva la memoria (contrato §6): es ella la que sabe qué nota cita un `f_…` o un `c_…`.
	peticiones: (entrada) => {
		const id = entrada.pos;
		if (tipoDeId(id) === "nota") {
			throw new Fallo(
				`«${id}» no es un documento ni un correo: usos dice qué notas citan un f_… o un c_…`,
				CODIGOS.uso
			);
		}
		return [{ metodo: "GET", ruta: ruta(`${MEMORIA}/usos`, id) }];
	},
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const lineas = elementos(datos).map((uso) => {
			// El contrato (§6) llama `id` a la ruta de la nota; la memoria de hoy la da como `nota`. Se aceptan las dos (gana `id`).
			const nota = String(uso.id ?? (uso as { nota?: unknown }).nota ?? "");
			const linea = Number((uso as { linea?: unknown }).linea);
			const donde = Number.isFinite(linea) && linea > 0 ? `${nota} · línea ${linea}` : nota;
			const titulo = enUnaLinea(uso.titulo, 80);
			const cita = enUnaLinea((uso as { texto?: unknown }).texto, 100);
			return [donde, titulo, cita].filter((campo) => campo !== "").join(" — ");
		});
		return { datos, lineas };
	}
});

registrar({
	clave: "citar",
	herramienta: "atenea_citar",
	resumen: "La cita lista para pegar en la memoria: [doc: …], [correo: …] o [[nota]].",
	permiso: "leer",
	posicional: { nombre: "elemento", descripcion: "un f_…, un c_… o el nombre de una nota", requerido: true },
	parametros: [],
	peticiones: (entrada) => {
		const id = entrada.pos;
		const tipo = tipoDeId(id);
		if (tipo === "documento") return [{ metodo: "GET", ruta: ruta(`${ARCHIVOS}/resolver`, id) }];
		if (tipo === "correo") return [{ metodo: "GET", ruta: ruta(`${CORREO}/resolver`, id) }];
		// Una nota se cita por su nombre, pero solo si existe: si no, el 404 de la puerta (código 6).
		return [{ metodo: "GET", ruta: ruta(`${MEMORIA}/resolver`, id) }];
	},
	formatear: (respuestas, entrada) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const tipo = tipoDeId(entrada.pos);
		// Las tres apps devuelven la cita hecha (`cita`); si falta, se compone como dice el contrato §6.
		let cita = textoSimple(elemento.cita);
		if (!cita) {
			if (tipo === "documento") {
				const donde = textoSimple(elemento.ruta) || textoSimple(elemento.titulo) || entrada.pos;
				cita = `[doc: ${entrada.pos} · ${enUnaLinea(donde, 200)}]`;
			} else if (tipo === "correo") {
				const asunto = enUnaLinea(elemento.asunto ?? elemento.titulo, 120);
				const fecha = fechaCorta(elemento.fecha);
				cita = `[correo: ${entrada.pos} · ${fecha} · «${asunto}»]`;
			} else {
				const rutaNota = textoSimple(elemento.ruta) || entrada.pos;
				const nombre = rutaNota.replace(/\/+$/, "").split("/").pop()?.replace(/\.md$/i, "") ?? rutaNota;
				cita = `[[${nombre}]]`;
			}
		}
		return { datos: { cita, elemento: datos }, lineas: [cita] };
	}
});

registrar({
	clave: "permisos",
	herramienta: "atenea_permisos",
	resumen: "Quién es esta clave de agente y qué permisos tiene (contesta a cualquier clave válida).",
	permiso: "ninguno",
	parametros: [],
	// La puerta dice quién llama en `/api/v1/dispositivos/quien` (contrato §4.3, v0.6): `{sujeto, tipo, nombre, permisos}`.
	// `sujeto` es `agente:<id>`, `dispositivo:<id>` o `sesion:<id>`; si la puerta no lo da, se compone con el tipo y el id.
	peticiones: () => [{ metodo: "GET", ruta: "/api/v1/dispositivos/quien" }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const objeto = comoObjeto(datos);
		const permisos = permisosDe(objeto.permisos);
		const id = textoSimple(objeto.id);
		const tipo = textoSimple(objeto.tipo);
		const quien = [textoSimple(objeto.sujeto) || (id ? `${tipo || "dispositivo"}:${id}` : ""), textoSimple(objeto.nombre)]
			.filter(Boolean)
			.join(" · ");
		const lista = permisos === undefined ? "(la puerta no los dice)" : permisos.length ? permisos.join(",") : "(ninguno)";
		return { datos, lineas: [`${quien || "la clave"} · permisos: ${lista}`] };
	}
});

registrar({
	clave: "salud",
	herramienta: "atenea_salud",
	resumen: "Pregunta a la puerta si está en pie (no hace falta clave).",
	permiso: "ninguno",
	sinClave: true,
	parametros: [],
	peticiones: () => [{ metodo: "GET", ruta: "/salud" }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const objeto = comoObjeto(datos);
		const estado = textoSimple(objeto.estado) || "bien";
		const version = textoSimple(objeto.version);
		return { datos, lineas: [`${estado}${version ? ` · versión ${version}` : ""}`] };
	}
});

// --- correo ------------------------------------------------------------------------------------
// La API del correo (docs/API.md de `atenea-correo`): la lista es `GET /correos`, el correo entero
// `GET /correos/<id>`, y las acciones son `POST /<accion>` con los mismos nombres del prototipo.

const CORREO = "/api/v1/correo";

registrar({
	clave: "correo listar",
	grupo: "correo",
	herramienta: "atenea_correo_listar",
	resumen: "Los correos de una carpeta, del más nuevo al más viejo.",
	permiso: "leer",
	parametros: [
		{ nombre: "carpeta", tipo: "texto", descripcion: "qué carpeta (por defecto, la bandeja de entrada)" },
		LIMITE,
		DESPUES
	],
	peticiones: (entrada) => [
		{
			metodo: "GET",
			ruta: `${CORREO}/correos`,
			consulta: { carpeta: texto(entrada.op, "carpeta"), limite: entero(entrada.op, "limite"), despues: texto(entrada.op, "despues") }
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return { datos, lineas: elementos(datos).map(lineaElemento), ...conSiguiente(datos) };
	}
});

registrar({
	clave: "correo leer",
	grupo: "correo",
	herramienta: "atenea_correo_leer",
	resumen: "Un correo entero por su c_…",
	permiso: "leer",
	posicional: { nombre: "correo", descripcion: "el c_… del correo", requerido: true },
	parametros: [{ nombre: "solo_texto", tipo: "bool", descripcion: "solo el cuerpo", soloCli: true }],
	peticiones: (entrada) => [{ metodo: "GET", ruta: ruta(`${CORREO}/correos`, entrada.pos) }],
	formatear: (respuestas, entrada) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const cuerpo = contenidoDe(elemento);
		const lineas = si(entrada.op, "solo_texto")
			? (cuerpo || "(sin texto)").split("\n")
			: [ficha(elemento as Elemento), "", ...(cuerpo || "(sin texto: míralo con --json)").replace(/\n+$/, "").split("\n")];
		return { datos, lineas };
	}
});

registrar({
	clave: "correo enviar",
	grupo: "correo",
	herramienta: "atenea_correo_enviar",
	resumen: "Manda un correo nuevo.",
	permiso: "enviar",
	escritura: true,
	participio: "enviado",
	confirma: "manda un correo de verdad, a gente de verdad",
	parametros: [
		{ nombre: "para", tipo: "lista", descripcion: "a quién (se puede repetir o separar por comas)", requerido: true },
		{ nombre: "asunto", tipo: "texto", descripcion: "el asunto" },
		{ ...TEXTO, requerido: true },
		{ nombre: "cc", tipo: "lista", descripcion: "copia (cc)" },
		{ nombre: "cco", tipo: "lista", descripcion: "copia oculta (cco)" }
	],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: `${CORREO}/enviar`,
			cuerpo: (entrada: Entrada, contexto: Contexto) => ({
				para: lista(entrada.op, "para"),
				asunto: texto(entrada.op, "asunto") ?? "",
				texto: textoDeEntrada(entrada, contexto),
				...(lista(entrada.op, "cc") ? { cc: lista(entrada.op, "cc") } : {}),
				...(lista(entrada.op, "cco") ? { cco: lista(entrada.op, "cco") } : {})
			})
		}
	],
	formatear: (respuestas) => confirmacion(respuestas, "enviado")
});

registrar({
	clave: "correo responder",
	grupo: "correo",
	herramienta: "atenea_correo_responder",
	resumen: "Responde a un correo.",
	permiso: "enviar",
	escritura: true,
	participio: "respondido",
	confirma: "manda la respuesta de verdad",
	posicional: { nombre: "correo", descripcion: "el c_… al que responder", requerido: true },
	parametros: [{ ...TEXTO, requerido: true }],
	peticiones: async (entrada, contexto) => {
		// `responder` es `enviar` con lo que saca `preparar` (a quién, con qué asunto y con qué referencias): igual que
		// hace la web. En `--simular` no se pregunta y solo se enseña lo que ya se sabe.
		const original = (await preparado(entrada.pos, "responder", contexto)).campos;
		return [
			{
				metodo: "POST",
				ruta: `${CORREO}/responder`,
				cuerpo: (entrada: Entrada, contexto: Contexto) => ({
					id: entrada.pos,
					...original,
					texto: textoDeEntrada(entrada, contexto)
				})
			}
		];
	},
	formatear: (respuestas) => confirmacion(respuestas, "respondido")
});

registrar({
	clave: "correo reenviar",
	grupo: "correo",
	herramienta: "atenea_correo_reenviar",
	resumen: "Reenvía un correo a otra persona.",
	permiso: "enviar",
	escritura: true,
	participio: "reenviado",
	confirma: "manda el correo a otra gente",
	posicional: { nombre: "correo", descripcion: "el c_… a reenviar", requerido: true },
	parametros: [
		{ nombre: "para", tipo: "lista", descripcion: "a quién", requerido: true },
		{ nombre: "texto", tipo: "texto", descripcion: "unas palabras antes del correo (el correo original va debajo, con sus adjuntos)" }
	],
	peticiones: async (entrada, contexto) => {
		const original = await preparado(entrada.pos, "reenviar", contexto);
		// El original va **dentro** del cuerpo (Correo arma el texto solo con `texto` y no mira `citado`), con sus adjuntos.
		const adjuntos = await adjuntosParaReenviar(entrada.pos, original, contexto);
		const asunto = typeof original.campos.asunto === "string" ? original.campos.asunto : "";
		return [
			{
				metodo: "POST",
				ruta: `${CORREO}/reenviar`,
				cuerpo: (entrada: Entrada) => ({
					id: entrada.pos,
					...original.campos,
					para: lista(entrada.op, "para"),
					texto: contexto.pedir
						? textoDeReenvio(texto(entrada.op, "texto"), original, asunto.replace(/^rv:\s*/i, ""))
						: [texto(entrada.op, "texto"), "<el correo original y sus adjuntos, que se leen antes de reenviar>"].filter(Boolean).join("\n\n"),
					...(adjuntos.length ? { adjuntos } : {})
				})
			}
		];
	},
	formatear: (respuestas) => confirmacion(respuestas, "reenviado")
});

registrar({
	clave: "correo marcar",
	grupo: "correo",
	herramienta: "atenea_correo_marcar",
	resumen: "Marca un correo como leído o destacado (o al revés).",
	permiso: "gestionar",
	escritura: true,
	participio: "marcado",
	posicional: { nombre: "correo", descripcion: "el c_… del correo", requerido: true },
	parametros: [
		{ nombre: "leido", tipo: "bool", descripcion: "marcarlo como leído" },
		{ nombre: "no_leido", tipo: "bool", descripcion: "marcarlo como no leído" },
		{ nombre: "destacado", tipo: "bool", descripcion: "destacarlo" },
		{ nombre: "no_destacado", tipo: "bool", descripcion: "quitarlo de destacados" }
	],
	peticiones: (entrada) => {
		const cuerpo: Record<string, unknown> = { ids: [entrada.pos] };
		if (si(entrada.op, "leido")) cuerpo.leido = true;
		if (si(entrada.op, "no_leido")) cuerpo.leido = false;
		if (si(entrada.op, "destacado")) cuerpo.destacado = true;
		if (si(entrada.op, "no_destacado")) cuerpo.destacado = false;
		if (cuerpo.leido === undefined && cuerpo.destacado === undefined) {
			throw new Fallo("di qué marcar: --leido, --no-leido, --destacado o --no-destacado", CODIGOS.uso);
		}
		return [{ metodo: "POST", ruta: `${CORREO}/marcar`, cuerpo: () => cuerpo }];
	},
	formatear: (respuestas, entrada) => confirmacion(respuestas, "marcado", "", entrada)
});

registrar({
	clave: "correo mover",
	grupo: "correo",
	herramienta: "atenea_correo_mover",
	resumen: "Mueve un correo a otra carpeta.",
	permiso: "gestionar",
	escritura: true,
	participio: "movido",
	posicional: { nombre: "correo", descripcion: "el c_… del correo", requerido: true },
	parametros: [{ nombre: "a", tipo: "texto", descripcion: "la carpeta de destino", requerido: true }],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: `${CORREO}/mover`,
			cuerpo: () => ({ ids: [entrada.pos], destino: texto(entrada.op, "a") })
		}
	],
	formatear: (respuestas, entrada) =>
		confirmacion(respuestas, "movido", ` → ${texto(entrada.op, "a") ?? ""}`, entrada)
});

registrar({
	clave: "correo borrar",
	grupo: "correo",
	herramienta: "atenea_correo_borrar",
	resumen: "Manda un correo a la papelera (el buzón del proveedor no se toca hasta que se vacíe).",
	permiso: "gestionar",
	escritura: true,
	participio: "borrado",
	confirma: "manda el correo a la papelera",
	posicional: { nombre: "correo", descripcion: "el c_… del correo", requerido: true },
	parametros: [],
	// El correo no se borra: se mueve a la Papelera (es lo que hace la API, y lo que espera el proveedor).
	peticiones: (entrada) => [
		{ metodo: "POST", ruta: `${CORREO}/mover`, cuerpo: () => ({ ids: [entrada.pos], destino: "papelera" }) }
	],
	formatear: (respuestas, entrada) => confirmacion(respuestas, "borrado", "", entrada)
});

// --- archivos ----------------------------------------------------------------------------------
// La API de archivos (docs/API.md de `atenea-archivos`): `GET /archivos` lista una carpeta, `GET /leer` da el texto,
// `GET /id` y `GET /ruta` van de la ruta al ID y al revés, y lo que escribe va por `POST` (`/subir` en crudo).

const ARCHIVOS = "/api/v1/archivos";

/** Del posicional de `archivos espacio …`: el id del espacio y, si no se dio con opción, el resto (una ruta). */
function espacioYResto(entrada: Entrada): { espacio: string; resto: string } {
	const partes = entrada.pos.trim().split(/\s+/).filter(Boolean);
	const espacio = partes[0] ?? "";
	if (!espacio) throw new Fallo("falta el id del espacio", CODIGOS.uso);
	return { espacio, resto: partes.slice(1).join(" ") };
}

const ID_ESPACIO = { nombre: "espacio", tipo: "texto" as const, descripcion: "el id del espacio", requerido: true };

registrar({
	clave: "archivos espacios",
	grupo: "archivos",
	herramienta: "atenea_archivos_espacios",
	resumen: "Los espacios de trabajo configurados (con la bóveda principal).",
	permiso: "leer",
	parametros: [],
	peticiones: () => [{ metodo: "GET", ruta: `${ARCHIVOS}/espacios` }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const lista = Array.isArray(comoObjeto(datos).espacios) ? (comoObjeto(datos).espacios as Record<string, unknown>[]) : [];
		return {
			datos,
			lineas: lista.map((espacio) => {
				const id = textoSimple(espacio.id);
				const nombre = textoSimple(espacio.nombre);
				const marcas = [espacio.soloLectura === true ? "solo lectura" : "", espacio.indexarIds === false ? "sin IDs" : ""].filter(Boolean);
				return [id, nombre, ...marcas].filter(Boolean).join(" · ");
			})
		};
	}
});

registrar({
	clave: "archivos espacio listar",
	grupo: "archivos",
	herramienta: "atenea_archivos_espacio_listar",
	resumen: "Lista una carpeta de un espacio de trabajo.",
	permiso: "leer",
	posicional: { nombre: "espacio", descripcion: "el id del espacio (y la ruta si no se pasa --ruta)", varios: true, requerido: true },
	parametros: [{ nombre: "ruta", tipo: "texto", descripcion: "la ruta dentro del espacio (por defecto, la raíz)" }],
	peticiones: (entrada) => {
		const { espacio, resto } = espacioYResto(entrada);
		const ruta = texto(entrada.op, "ruta") ?? resto;
		return [{ metodo: "GET", ruta: `${ARCHIVOS}/espacios/${encodeURIComponent(espacio)}/listar`, consulta: { ruta } }];
	},
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const entradas = elementos(datos);
		return {
			datos,
			lineas: entradas.map((entrada) => {
				const tipo = textoSimple(entrada.tipo) || "archivo";
				const ruta = textoSimple(entrada.ruta);
				const tamano = typeof entrada.tamano === "number" ? ` · ${entrada.tamano} bytes` : "";
				return `${tipo} · ${ruta}${tamano}`;
			})
		};
	}
});

registrar({
	clave: "archivos espacio descargar",
	grupo: "archivos",
	herramienta: "atenea_archivos_espacio_descargar",
	resumen: "Baja un archivo de un espacio de trabajo a este equipo.",
	permiso: "leer",
	posicional: { nombre: "espacio", descripcion: "el id del espacio (y la ruta si no se pasa --ruta)", varios: true, requerido: true },
	parametros: [
		{ nombre: "ruta", tipo: "texto", descripcion: "la ruta del archivo dentro del espacio" },
		{ nombre: "a", tipo: "texto", descripcion: "dónde dejarlo: un archivo o una carpeta" },
		{ nombre: "sobrescribir", tipo: "bool", descripcion: "si ya hay un archivo con ese nombre, lo cambia" }
	],
	peticiones: (entrada) => {
		const { espacio, resto } = espacioYResto(entrada);
		const ruta = texto(entrada.op, "ruta") ?? resto;
		if (!ruta) throw new Fallo("di qué archivo bajar: --ruta <ruta> o como valor suelto", CODIGOS.uso);
		return [{ metodo: "GET", ruta: `${ARCHIVOS}/espacios/${encodeURIComponent(espacio)}/descargar`, consulta: { ruta } }];
	},
	ejecutar: async (entrada, cliente) => {
		const { espacio, resto } = espacioYResto(entrada);
		const ruta = texto(entrada.op, "ruta") ?? resto;
		if (!ruta) throw new Fallo("di qué archivo bajar: --ruta <ruta> o como valor suelto", CODIGOS.uso);
		const hecho = await bajarDocumento(cliente, {
			ruta: `${ARCHIVOS}/espacios/${encodeURIComponent(espacio)}/descargar`,
			consulta: { ruta },
			destino: texto(entrada.op, "a"),
			sobrescribir: si(entrada.op, "sobrescribir")
		});
		return { datos: { espacio, ...hecho }, lineas: [`bajado · ${ruta} → ${hecho.ruta} · ${hecho.bytes} bytes · sha256 ${hecho.sha256}`] };
	},
	formatear: (respuestas) => ({ datos: datosDe(respuestas), lineas: [] })
});

registrar({
	clave: "archivos espacio subir",
	grupo: "archivos",
	herramienta: "atenea_archivos_espacio_subir",
	resumen: "Sube un archivo a un espacio de trabajo (a una ruta exacta).",
	permiso: "gestionar",
	escritura: true,
	participio: "subido",
	posicional: { nombre: "espacio", descripcion: "el id del espacio (y el archivo local si no se pasa --archivo)", varios: true, requerido: true },
	parametros: [
		{ nombre: "ruta", tipo: "texto", descripcion: "la ruta de destino dentro del espacio" },
		{ nombre: "archivo", tipo: "texto", descripcion: "el archivo local que subir (- para la entrada estándar)" },
		{ nombre: "a", tipo: "texto", descripcion: "carpeta de destino, como alternativa a --ruta" },
		{ nombre: "nombre", tipo: "texto", descripcion: "el nombre en el espacio (por defecto, el del archivo)" }
	],
	peticiones: (entrada) => {
		const { espacio, resto } = espacioYResto(entrada);
		const archivo = texto(entrada.op, "archivo") ?? resto;
		const nombre = texto(entrada.op, "nombre") ?? (archivo ? basename(archivo) : "");
		const ruta = texto(entrada.op, "ruta") ?? [texto(entrada.op, "a"), nombre].filter(Boolean).join("/");
		if (!ruta) throw new Fallo("di la ruta de destino con --ruta (o --a y --nombre)", CODIGOS.uso);
		return [
			{
				metodo: "PUT",
				ruta: `${ARCHIVOS}/espacios/${encodeURIComponent(espacio)}/subir`,
				consulta: { ruta },
				cuerpo: () => ({ contenido: `<${archivo ?? "archivo"}>` })
			}
		];
	},
	ejecutar: async (entrada, cliente, contexto) => {
		const { espacio, resto } = espacioYResto(entrada);
		const archivo = texto(entrada.op, "archivo") ?? resto;
		if (!archivo) throw new Fallo("di qué archivo subir: --archivo <archivo> o como valor suelto", CODIGOS.uso);
		const nombre = texto(entrada.op, "nombre") ?? (archivo === "-" ? "" : basename(archivo));
		const ruta = texto(entrada.op, "ruta") ?? [texto(entrada.op, "a"), nombre].filter(Boolean).join("/");
		if (!ruta) throw new Fallo("di la ruta de destino con --ruta (o --a y --nombre)", CODIGOS.uso);
		let contenido: Buffer;
		try {
			contenido = archivo === "-" ? readFileSync(0) : readFileSync(archivo);
		} catch (error) {
			throw new Fallo(`no pude leer ${archivo} (${(error as NodeJS.ErrnoException).code ?? "error"})`, CODIGOS.uso);
		}
		const datos = await cliente.pedir({
			metodo: "PUT",
			ruta: `${ARCHIVOS}/espacios/${encodeURIComponent(espacio)}/subir`,
			consulta: { ruta },
			cuerpo: contenido,
			...(contexto.claveIdempotencia ? { claveIdempotencia: contexto.claveIdempotencia } : {})
		});
		return confirmacion([{ ok: true, datos }], "subido", ` · ${ruta}`);
	},
	formatear: (respuestas) => confirmacion(respuestas, "subido")
});


registrar({
	clave: "archivos espacio carpeta",
	grupo: "archivos",
	herramienta: "atenea_archivos_espacio_carpeta",
	resumen: "Crea una carpeta dentro de un espacio de trabajo.",
	permiso: "gestionar",
	escritura: true,
	participio: "creada",
	posicional: { nombre: "espacio", descripcion: "el id del espacio y la ruta de la carpeta", varios: true, requerido: true },
	parametros: [{ nombre: "ruta", tipo: "texto", descripcion: "la ruta de la carpeta a crear" }],
	peticiones: (entrada) => {
		const { espacio, resto } = espacioYResto(entrada);
		const ruta = texto(entrada.op, "ruta") ?? resto;
		if (!ruta) throw new Fallo("di qué carpeta crear: --ruta <ruta> o como valor suelto", CODIGOS.uso);
		return [{ metodo: "POST", ruta: `${ARCHIVOS}/espacios/${encodeURIComponent(espacio)}/carpeta`, cuerpo: () => ({ ruta }) }];
	},
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const ruta = textoSimple(comoObjeto(datos).ruta);
		return { datos, lineas: [`creada${ruta ? ` · ${ruta}` : ""}`] };
	}
});

registrar({
	clave: "archivos espacio manifiesto",
	grupo: "archivos",
	herramienta: "atenea_archivos_espacio_manifiesto",
	resumen: "El inventario ligero de un espacio (con las reglas ignorar del dispositivo si se indica).",
	permiso: "leer",
	posicional: { nombre: "espacio", descripcion: "el id del espacio", varios: true, requerido: true },
	parametros: [
		{ nombre: "desde", tipo: "entero", min: 0, descripcion: "solo lo modificado desde ese instante (ms epoch)" },
		{ nombre: "dispositivo", tipo: "texto", descripcion: "el dispositivo cuyo perfil de sincronización aplicar" }
	],
	peticiones: (entrada) => {
		const { espacio } = espacioYResto(entrada);
		return [
			{
				metodo: "GET",
				ruta: `${ARCHIVOS}/espacios/${encodeURIComponent(espacio)}/manifiesto`,
				consulta: { desde: entero(entrada.op, "desde"), dispositivo: texto(entrada.op, "dispositivo") }
			}
		];
	},
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return {
			datos,
			lineas: elementos(datos).map((entrada) => {
				const tipo = textoSimple(entrada.tipo) || "archivo";
				return `${tipo} · ${textoSimple(entrada.ruta)}`;
			})
		};
	}
});

registrar({
	clave: "archivos sync-perfil",
	grupo: "archivos",
	herramienta: "atenea_archivos_sync_perfil",
	resumen: "Consulta o configura el perfil de sincronización selectiva de un dispositivo.",
	permiso: "leer",
	escritura: true,
	posicional: { nombre: "dispositivo", descripcion: "el id del dispositivo (opcional; o con --dispositivo)", varios: true },
	parametros: [
		{ nombre: "dispositivo", tipo: "texto", descripcion: "el id del dispositivo" },
		{ nombre: "espacio", tipo: "texto", descripcion: "el id del espacio que sincroniza" },
		{ nombre: "ignorar", tipo: "lista", descripcion: "patrones glob a ignorar (se puede repetir o separar por comas)" },
		{ nombre: "activo", tipo: "bool", descripcion: "marca el espacio como activo" },
		{ nombre: "no_activo", tipo: "bool", descripcion: "marca el espacio como inactivo" },
		{ nombre: "solo_lectura", tipo: "bool", descripcion: "marca el perfil como de solo lectura" }
	],
	peticiones: (entrada) => {
		const dispositivo = texto(entrada.op, "dispositivo") ?? entrada.pos.trim();
		const espacio = texto(entrada.op, "espacio");
		const escribir = espacio !== undefined || lista(entrada.op, "ignorar") !== undefined || entrada.op.activo === true || si(entrada.op, "no_activo") || si(entrada.op, "solo_lectura");
		if (escribir) {
			if (!dispositivo) throw new Fallo("di de qué dispositivo es el perfil: --dispositivo <id>", CODIGOS.uso);
			const cuerpo: Record<string, unknown> = {};
			if (espacio !== undefined) cuerpo.espacio = espacio;
			const ignorar = lista(entrada.op, "ignorar");
			if (ignorar !== undefined) cuerpo.ignorar = ignorar;
			if (si(entrada.op, "no_activo")) cuerpo.activo = false;
			else if (si(entrada.op, "activo")) cuerpo.activo = true;
			if (si(entrada.op, "solo_lectura")) cuerpo.solo_lectura = true;
			if (!espacio) throw new Fallo("di qué espacio: --espacio <id>", CODIGOS.uso);
			return [{ metodo: "PUT", ruta: `${ARCHIVOS}/sync/perfiles/${encodeURIComponent(dispositivo)}`, cuerpo: () => cuerpo }];
		}
		return [{ metodo: "GET", ruta: `${ARCHIVOS}/sync/perfiles`, consulta: dispositivo ? { dispositivo } : {} }];
	},
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const perfiles = Array.isArray(comoObjeto(datos).perfiles) ? (comoObjeto(datos).perfiles as Record<string, unknown>[]) : [];
		return {
			datos,
			lineas: perfiles.map((perfil) => {
				const ignorar = Array.isArray(perfil.ignorar) ? (perfil.ignorar as string[]) : [];
				return [
					textoSimple(perfil.dispositivo_id),
					textoSimple(perfil.espacio_id),
					perfil.activo === false ? "inactivo" : "activo",
					...ignorar.length ? [`ignora ${ignorar.join(", ")}`] : []
				].filter(Boolean).join(" · ");
			})
		};
	}
});


registrar({
	clave: "archivos recientes",
	grupo: "archivos",
	herramienta: "atenea_archivos_recientes",
	resumen: "Lo último que se ha tocado en cualquier carpeta, del más reciente al más antiguo.",
	permiso: "leer",
	parametros: [LIMITE, DESPUES],
	peticiones: (entrada) => [
		{
			metodo: "GET",
			ruta: `${ARCHIVOS}/recientes`,
			consulta: { limite: entero(entrada.op, "limite"), despues: texto(entrada.op, "despues") }
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return { datos, lineas: elementos(datos).map(lineaElemento), ...conSiguiente(datos) };
	}
});

registrar({
	clave: "archivos listar",
	grupo: "archivos",
	herramienta: "atenea_archivos_listar",
	resumen: "Lo que hay en una carpeta: sus carpetas y sus documentos.",
	permiso: "leer",
	parametros: [
		{ nombre: "carpeta", tipo: "texto", descripcion: "qué carpeta (por defecto, la raíz)" },
		LIMITE,
		DESPUES
	],
	peticiones: (entrada) => [
		{
			metodo: "GET",
			ruta: `${ARCHIVOS}/archivos`,
			consulta: { carpeta: texto(entrada.op, "carpeta"), limite: entero(entrada.op, "limite"), despues: texto(entrada.op, "despues") }
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return { datos, lineas: elementos(datos).map(lineaElemento), ...conSiguiente(datos) };
	}
});

registrar({
	clave: "archivos leer",
	grupo: "archivos",
	herramienta: "atenea_archivos_leer",
	resumen: "Un documento por su f_… (su ficha y, si es texto, su contenido).",
	permiso: "leer",
	posicional: { nombre: "documento", descripcion: "el f_… del documento", requerido: true },
	parametros: [{ nombre: "solo_texto", tipo: "bool", descripcion: "solo el contenido", soloCli: true }],
	peticiones: (entrada) => {
		if (tipoDeId(entrada.pos) !== "documento") {
			throw new Fallo(`«${entrada.pos}» no es un documento: hace falta un f_…`, CODIGOS.uso);
		}
		// `/resolver/<id>` da solo los metadatos; el texto lo saca `/leer?id=`, y puede no haberlo (un escaneo: 422).
		return [
			{ metodo: "GET", ruta: ruta(`${ARCHIVOS}/resolver`, entrada.pos) },
			{ metodo: "GET", ruta: `${ARCHIVOS}/leer`, consulta: { id: entrada.pos } }
		];
	},
	formatear: (respuestas, entrada) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const segunda = respuestas[1];
		let cuerpo = contenidoDe(elemento);
		let aviso: string | undefined;
		if (segunda) {
			if (segunda.ok) cuerpo = contenidoDe(comoObjeto(segunda.datos)) || cuerpo;
			else aviso = segunda.error.message;
		}
		const soloTexto = si(entrada.op, "solo_texto");
		const lineas: string[] = [];
		if (!soloTexto) lineas.push(ficha(elemento as Elemento));
		if (cuerpo) {
			if (!soloTexto) lineas.push("");
			lineas.push(...cuerpo.replace(/\n+$/, "").split("\n"));
		} else if (!soloTexto) {
			lineas.push(aviso ? `(sin texto: ${aviso})` : "(sin texto: míralo con --json)");
		}
		const conTexto = cuerpo ? { ...elemento, texto: cuerpo } : datos;
		return { datos: conTexto, lineas, ...(aviso ? { avisos: [aviso] } : {}) };
	}
});

registrar({
	clave: "archivos id",
	grupo: "archivos",
	herramienta: "atenea_archivos_id",
	resumen: "El f_… de un documento por su ruta (el ID no cambia aunque se mueva).",
	permiso: "leer",
	posicional: { nombre: "ruta", descripcion: "la ruta del documento, por ejemplo Carpeta/archivo.pdf", requerido: true },
	parametros: [],
	peticiones: (entrada) => [{ metodo: "GET", ruta: `${ARCHIVOS}/id`, consulta: { ruta: entrada.pos } }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const id = textoSimple(comoObjeto(datos).id);
		if (!id) throw new Fallo("la puerta no dice el ID de ese documento", CODIGOS.no_encontrado);
		return { datos, lineas: [id] };
	}
});

registrar({
	clave: "archivos ruta",
	grupo: "archivos",
	herramienta: "atenea_archivos_ruta",
	resumen: "La ruta de un documento por su f_…",
	permiso: "leer",
	posicional: { nombre: "documento", descripcion: "el f_… del documento", requerido: true },
	parametros: [],
	peticiones: (entrada) => [{ metodo: "GET", ruta: `${ARCHIVOS}/ruta`, consulta: { id: entrada.pos } }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const donde = textoSimple(elemento.ruta) || textoSimple(elemento.titulo);
		if (!donde) throw new Fallo("la puerta no dice la ruta de ese documento", CODIGOS.no_encontrado);
		return { datos, lineas: [donde] };
	}
});

registrar({
	clave: "archivos subir",
	grupo: "archivos",
	herramienta: "atenea_archivos_subir",
	resumen: "Sube un archivo a una carpeta, del tamaño que sea (por trozos si pasa de 8 MiB).",
	permiso: "gestionar",
	escritura: true,
	participio: "subido",
	posicional: { nombre: "archivo", descripcion: "el archivo que subir (- para la entrada estándar)", requerido: true },
	parametros: [
		{ nombre: "a", tipo: "texto", descripcion: "la carpeta de destino", requerido: true },
		{ nombre: "nombre", tipo: "texto", descripcion: "el nombre en el servidor (por defecto, el del archivo)" }
	],
	// Lo que enseña `--simular`. Hasta 8 MiB, `POST /subir?carpeta=&nombre=` con los bytes en el cuerpo (no JSON ni base64:
	// la app los escribe según llegan); por encima, por trozos de 8 MiB (contrato §5: la puerta corta el cuerpo en 25 MiB).
	peticiones: (entrada) => {
		const carpeta = texto(entrada.op, "a");
		const nombre = nombreDeSubida(entrada);
		const cual = entrada.pos;
		let bytes: number | undefined;
		if (cual !== "-") {
			try {
				bytes = statSync(cual).size;
			} catch {
				throw new Fallo(`no pude leer ${cual}`, CODIGOS.uso);
			}
		}
		if (bytes === undefined || bytes <= TROZO_DE_SUBIDA) {
			const tamano = bytes === undefined ? "la entrada estándar (por trozos si pasa de 8 MiB)" : `${bytes} bytes`;
			return [{ metodo: "POST", ruta: `${RUTA_ARCHIVOS}/subir`, consulta: { carpeta, nombre }, cuerpo: () => ({ carpeta, nombre, contenido: `<${tamano}>` }) }];
		}
		const desdes = trozosDe(bytes);
		const por = "<id de la subida>";
		return [
			{ metodo: "POST", ruta: `${RUTA_ARCHIVOS}/subidas`, cuerpo: () => ({ carpeta, nombre, bytes }) },
			...desdes.map(
				(desde): PeticionDeAccion => ({
					metodo: "PUT",
					ruta: `${RUTA_ARCHIVOS}/subidas/${por}/trozos`,
					consulta: { desde },
					cuerpo: () => ({ contenido: `<${Math.min(TROZO_DE_SUBIDA, bytes - desde)} bytes>` })
				})
			),
			{ metodo: "POST", ruta: `${RUTA_ARCHIVOS}/subidas/${por}/cerrar`, cuerpo: () => ({}) }
		];
	},
	ejecutar: async (entrada, cliente, contexto) => {
		const respuesta = await subirArchivo(cliente, {
			origen: entrada.pos,
			carpeta: texto(entrada.op, "a"),
			nombre: nombreDeSubida(entrada),
			claveIdempotencia: contexto.claveIdempotencia
		});
		return confirmacion([{ ok: true, datos: respuesta }], "subido");
	},
	formatear: (respuestas) => confirmacion(respuestas, "subido")
});

registrar({
	clave: "archivos bajar",
	grupo: "archivos",
	herramienta: "atenea_archivos_bajar",
	resumen: "Baja un documento a un archivo de este equipo, según llega: no se junta en memoria, así que no hay tope de tamaño.",
	permiso: "leer",
	posicional: { nombre: "documento", descripcion: "el f_… del documento", requerido: true },
	parametros: [
		{ nombre: "a", tipo: "texto", descripcion: "dónde dejarlo: un archivo o una carpeta (por defecto, la carpeta actual, con el nombre que tiene)" },
		{ nombre: "sobrescribir", tipo: "bool", descripcion: "si ya hay un archivo con ese nombre, lo cambia (por defecto no toca nada y falla)" }
	],
	peticiones: (entrada) => {
		if (tipoDeId(entrada.pos) !== "documento") {
			throw new Fallo(`«${entrada.pos}» no es un documento: hace falta un f_…`, CODIGOS.uso);
		}
		return [{ metodo: "GET", ruta: `${ARCHIVOS}/descargar`, consulta: { id: entrada.pos } }];
	},
	ejecutar: async (entrada, cliente) => {
		if (tipoDeId(entrada.pos) !== "documento") {
			throw new Fallo(`«${entrada.pos}» no es un documento: hace falta un f_…`, CODIGOS.uso);
		}
		const hecho = await bajarDocumento(cliente, {
			ruta: `${ARCHIVOS}/descargar`,
			consulta: { id: entrada.pos },
			destino: texto(entrada.op, "a"),
			sobrescribir: si(entrada.op, "sobrescribir")
		});
		const datos = { id: entrada.pos, ...hecho };
		return { datos, lineas: [`bajado · ${entrada.pos} → ${hecho.ruta} · ${hecho.bytes} bytes · sha256 ${hecho.sha256}`] };
	},
	formatear: (respuestas) => ({ datos: datosDe(respuestas), lineas: [] })
});

/** El nombre con el que se sube: `--nombre` o el del archivo (con `-` hace falta decirlo). */
function nombreDeSubida(entrada: Entrada): string {
	const cual = entrada.pos;
	const nombre = texto(entrada.op, "nombre") ?? (cual === "-" ? "" : basename(cual));
	if (!nombre) throw new Fallo("con - hace falta --nombre: no sé cómo llamar al archivo", CODIGOS.uso);
	return nombre;
}

registrar({
	clave: "archivos mover",
	grupo: "archivos",
	herramienta: "atenea_archivos_mover",
	resumen: "Mueve o renombra un documento (el ID no cambia).",
	permiso: "gestionar",
	escritura: true,
	participio: "movido",
	posicional: { nombre: "documento", descripcion: "el f_… del documento", requerido: true },
	parametros: [
		{ nombre: "a", tipo: "texto", descripcion: "la carpeta de destino" },
		{ nombre: "nombre", tipo: "texto", descripcion: "el nombre nuevo" }
	],
	peticiones: (entrada) => {
		const carpeta = texto(entrada.op, "a");
		const nombre = texto(entrada.op, "nombre");
		if (carpeta === undefined && nombre === undefined) {
			throw new Fallo("di a dónde: --a <carpeta>, --nombre <nombre nuevo> o los dos", CODIGOS.uso);
		}
		return [
			{
				metodo: "POST",
				ruta: `${ARCHIVOS}/mover`,
				cuerpo: () => ({ id: entrada.pos, ...(carpeta !== undefined ? { carpeta } : {}), ...(nombre !== undefined ? { nombre } : {}) })
			}
		];
	},
	formatear: (respuestas, entrada) => {
		const donde = [texto(entrada.op, "a"), texto(entrada.op, "nombre")].filter(Boolean).join("/");
		return confirmacion(respuestas, "movido", donde ? ` → ${donde}` : "", entrada);
	}
});

registrar({
	clave: "archivos borrar",
	grupo: "archivos",
	herramienta: "atenea_archivos_borrar",
	resumen: "Manda un documento a la papelera (30 días, recuperable).",
	permiso: "gestionar",
	escritura: true,
	participio: "borrado",
	confirma: "manda el documento a la papelera",
	posicional: { nombre: "documento", descripcion: "el f_… del documento", requerido: true },
	parametros: [],
	peticiones: (entrada) => [{ metodo: "POST", ruta: `${ARCHIVOS}/papelera`, cuerpo: () => ({ id: entrada.pos }) }],
	formatear: (respuestas, entrada) => confirmacion(respuestas, "borrado", "", entrada)
});

registrar({
	clave: "archivos vaciar-papelera",
	grupo: "archivos",
	herramienta: "atenea_archivos_vaciar_papelera",
	resumen: "Vacía la papelera: borra definitivamente todo lo que hay en ella.",
	permiso: "gestionar",
	escritura: true,
	participio: "vaciada",
	confirma: "borra para siempre todo lo que hay en la papelera",
	parametros: [],
	peticiones: () => [{ metodo: "DELETE", ruta: `${ARCHIVOS}/papelera` }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const cuantos = Number(comoObjeto(datos).eliminados);
		const n = Number.isFinite(cuantos) ? cuantos : 0;
		return { datos, lineas: [`vaciada · ${n} ${n === 1 ? "elemento eliminado" : "elementos eliminados"}`] };
	}
});

registrar({
	clave: "archivos compartir",
	grupo: "archivos",
	herramienta: "atenea_archivos_compartir",
	resumen: "Crea un enlace público para un documento.",
	permiso: "enviar",
	escritura: true,
	participio: "compartido",
	confirma: "deja el documento al alcance de quien tenga el enlace",
	posicional: { nombre: "documento", descripcion: "el f_… del documento", requerido: true },
	parametros: [
		{ nombre: "caduca", tipo: "entero", min: 60, max: 2_592_000, descripcion: "cuántos **segundos** vale el enlace (por defecto, 7 días; mínimo 1 minuto, máximo 30 días)" },
		{ nombre: "usos", tipo: "entero", min: 1, max: 1000, descripcion: "cuántas veces se puede usar (por defecto 1)" }
	],
	peticiones: (entrada) => {
		const caduca = entero(entrada.op, "caduca");
		const usos = entero(entrada.op, "usos");
		return [
			{
				metodo: "POST",
				ruta: `${ARCHIVOS}/compartir`,
				cuerpo: () => ({
					id: entrada.pos,
					...(caduca !== undefined ? { caduca } : {}),
					...(usos !== undefined ? { usos } : {})
				})
			}
		];
	},
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const objeto = comoObjeto(datos);
		const enlace = textoSimple(objeto.url) || textoSimple(objeto.enlace);
		const caduca = fechaCorta(objeto.caduca);
		const usos = objeto.usos === undefined ? "" : ` · ${objeto.usos} uso(s)`;
		return {
			datos,
			lineas: [`compartido${enlace ? ` · ${enlace}` : ""}${caduca ? ` · caduca ${caduca}` : ""}${usos}`]
		};
	}
});

registrar({
	clave: "archivos carpetas",
	grupo: "archivos",
	herramienta: "atenea_archivos_carpetas",
	resumen: "Las carpetas que hay dentro de una carpeta.",
	permiso: "leer",
	posicional: { nombre: "carpeta", descripcion: "la carpeta de la que listar las suyas (por defecto, la raíz)" },
	parametros: [LIMITE],
	// La API no tiene un listado de carpetas: se piden las de una carpeta y se quedan las que son carpeta (`tipo`).
	peticiones: (entrada) => [
		{
			metodo: "GET",
			ruta: `${ARCHIVOS}/archivos`,
			consulta: { carpeta: entrada.pos, limite: entero(entrada.op, "limite") ?? 200 }
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const carpetas = elementos(datos).filter((elemento) => elemento.tipo === "carpeta");
		const datosDeCarpetas = { ...comoObjeto(datos), elementos: carpetas };
		return {
			datos: datosDeCarpetas,
			lineas: carpetas.map((carpeta) => String(carpeta.ruta ?? carpeta.titulo ?? ""))
		};
	}
});

registrar({
	clave: "archivos carpeta",
	grupo: "archivos",
	herramienta: "atenea_archivos_carpeta",
	resumen: "Crea una carpeta.",
	permiso: "gestionar",
	escritura: true,
	participio: "creada",
	posicional: { nombre: "ruta", descripcion: "la carpeta que crear, por ejemplo Facturas/2026", requerido: true },
	parametros: [],
	// `POST /carpetas` con la carpeta padre y el nombre: `Facturas/2026` es `2026` dentro de `Facturas`.
	peticiones: (entrada) => {
		const limpia = entrada.pos.replace(/\/+$/, "");
		const carpeta = dirname(limpia);
		const nombre = basename(limpia);
		if (!nombre || nombre === "." || nombre === "/") {
			throw new Fallo(`«${entrada.pos}» no es una carpeta que crear`, CODIGOS.uso);
		}
		return [
			{
				metodo: "POST",
				ruta: `${ARCHIVOS}/carpetas`,
				cuerpo: () => ({ carpeta: carpeta === "." ? "" : carpeta, nombre })
			}
		];
	},
	formatear: (respuestas, entrada) => confirmacion(respuestas, "creada", entrada.pos ? ` · ${entrada.pos}` : "")
});

// --- memoria -----------------------------------------------------------------------------------
// La API de la memoria (docs/API-ATENEA.md de `atenea-memoria`): leer es `GET /notas/<ruta>`; escribir exige el `hash` de
// la versión que se leyó, así que el comando la lee antes (o se lo dan con `--hash`).

const MEMORIA = "/api/v1/memoria";

registrar({
	clave: "memoria listar",
	grupo: "memoria",
	herramienta: "atenea_memoria_listar",
	resumen: "Las notas de la memoria.",
	permiso: "leer",
	parametros: [
		{ nombre: "carpeta", tipo: "texto", descripcion: "solo las de esta carpeta" },
		LIMITE,
		DESPUES
	],
	peticiones: (entrada) => [
		{
			metodo: "GET",
			ruta: `${MEMORIA}/notas`,
			consulta: { carpeta: texto(entrada.op, "carpeta"), limite: entero(entrada.op, "limite"), despues: texto(entrada.op, "despues") }
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return { datos, lineas: elementos(datos).map(lineaElemento), ...conSiguiente(datos) };
	}
});

registrar({
	clave: "memoria leer",
	grupo: "memoria",
	herramienta: "atenea_memoria_leer",
	resumen: "Una nota por su ruta.",
	permiso: "leer",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [{ nombre: "solo_texto", tipo: "bool", descripcion: "solo el texto", soloCli: true }],
	peticiones: (entrada) => [{ metodo: "GET", ruta: ruta(`${MEMORIA}/notas`, entrada.pos) }],
	formatear: (respuestas, entrada) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const cuerpo = contenidoDe(elemento);
		const lineas = si(entrada.op, "solo_texto")
			? (cuerpo || "(vacía)").split("\n")
			: [ficha(elemento as Elemento), "", ...(cuerpo || "(vacía)").replace(/\n+$/, "").split("\n")];
		return { datos, lineas };
	}
});

registrar({
	clave: "memoria buscar",
	grupo: "memoria",
	herramienta: "atenea_memoria_buscar",
	resumen: "Busca dentro de las notas.",
	permiso: "leer",
	posicional: { nombre: "texto", descripcion: "el texto que buscar", varios: true, requerido: true },
	parametros: [LIMITE],
	peticiones: (entrada) => [
		{ metodo: "GET", ruta: `${MEMORIA}/buscar`, consulta: { q: entrada.pos, limite: entero(entrada.op, "limite") } }
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return { datos, lineas: elementos(datos).map(lineaElemento), ...conSiguiente(datos) };
	}
});

registrar({
	clave: "memoria crear",
	grupo: "memoria",
	herramienta: "atenea_memoria_crear",
	resumen: "Crea una nota nueva (si ya existe, hay que escribirla).",
	permiso: "gestionar",
	escritura: true,
	participio: "creada",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [TEXTO, ARCHIVO, MOTIVO],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: `${MEMORIA}/notas`,
			cuerpo: (entrada: Entrada, contexto: Contexto) => ({
				ruta: entrada.pos,
				contenido: textoDeEntrada(entrada, contexto),
				...(texto(entrada.op, "motivo") ? { motivo: texto(entrada.op, "motivo") } : {})
			})
		}
	],
	formatear: (respuestas, entrada) => confirmacion(respuestas, "creada", entrada.pos ? ` · ${entrada.pos}` : "")
});

registrar({
	clave: "memoria escribir",
	grupo: "memoria",
	herramienta: "atenea_memoria_escribir",
	resumen: "Reemplaza una nota entera, sobre la versión que se leyó.",
	permiso: "gestionar",
	escritura: true,
	participio: "escrita",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [TEXTO, ARCHIVO, HASH, MOTIVO],
	peticiones: async (entrada, contexto) => {
		const contenido = textoDeEntrada(entrada, contexto);
		const hash = await hashDeNota(entrada.pos, entrada, contexto);
		return [
			{
				metodo: "PUT",
				ruta: ruta(`${MEMORIA}/notas`, entrada.pos),
				cuerpo: () => ({
					contenido,
					hash: hash ?? HASH_SIMULADO,
					...(texto(entrada.op, "motivo") ? { motivo: texto(entrada.op, "motivo") } : {})
				})
			}
		];
	},
	formatear: (respuestas, entrada) => confirmacion(respuestas, "escrita", entrada.pos ? ` · ${entrada.pos}` : "")
});

registrar({
	clave: "memoria anexar",
	grupo: "memoria",
	herramienta: "atenea_memoria_anexar",
	resumen: "Añade texto al final de una nota.",
	permiso: "gestionar",
	escritura: true,
	participio: "anexado",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [{ ...TEXTO, requerido: true }, HASH, MOTIVO],
	peticiones: async (entrada, contexto) => {
		const anexo = textoDeEntrada(entrada, contexto);
		// No hay un «añadir al final» en la API: se lee la nota y se escribe entera con el anexo detrás, con su `hash`.
		const actual = await notaActual(entrada.pos, contexto);
		if (!contexto.simular && actual.texto === undefined) {
			throw new Fallo(`no pude leer «${entrada.pos}» para añadir al final`, CODIGOS.no_encontrado);
		}
		const previo = actual.texto ?? "";
		const contenido = contexto.simular ? "<la nota entera y el anexo detrás>" : `${previo}${previo.endsWith("\n") || !previo ? "" : "\n"}${anexo}`;
		const hash = texto(entrada.op, "hash") ?? actual.hash;
		return [
			{
				metodo: "PUT",
				ruta: ruta(`${MEMORIA}/notas`, entrada.pos),
				cuerpo: () => ({
					contenido,
					hash: hash ?? HASH_SIMULADO,
					...(texto(entrada.op, "motivo") ? { motivo: texto(entrada.op, "motivo") } : {})
				})
			}
		];
	},
	formatear: (respuestas, entrada) => confirmacion(respuestas, "anexado", entrada.pos ? ` · ${entrada.pos}` : "")
});

registrar({
	clave: "memoria editar",
	grupo: "memoria",
	herramienta: "atenea_memoria_editar",
	resumen: "Cambia trozos exactos de una nota (no hace falta reescribirla entera).",
	permiso: "gestionar",
	escritura: true,
	participio: "editada",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [
		{ nombre: "de", tipo: "texto", descripcion: "el texto que hay que quitar", requerido: true },
		{ nombre: "a", tipo: "texto", descripcion: "el texto que queda en su lugar", requerido: true },
		{ nombre: "todas", tipo: "bool", descripcion: "cambiar todas las apariciones, no solo la primera" },
		HASH,
		MOTIVO
	],
	peticiones: (entrada) => {
		const de = texto(entrada.op, "de") ?? "";
		const a = texto(entrada.op, "a") ?? "";
		const edicion: Record<string, unknown> = { de, a };
		if (si(entrada.op, "todas")) edicion.todas = true;
		return [
			{
				metodo: "POST",
				ruta: ruta(`${MEMORIA}/notas`, entrada.pos, "editar"),
				cuerpo: () => ({
					ediciones: [edicion],
					...(texto(entrada.op, "hash") ? { hash: texto(entrada.op, "hash") } : {}),
					...(texto(entrada.op, "motivo") ? { motivo: texto(entrada.op, "motivo") } : {})
				})
			}
		];
	},
	formatear: (respuestas, entrada) => confirmacion(respuestas, "editada", entrada.pos ? ` · ${entrada.pos}` : "")
});

registrar({
	clave: "memoria mover",
	grupo: "memoria",
	herramienta: "atenea_memoria_mover",
	resumen: "Cambia de sitio una nota (los enlaces se reescriben solos).",
	permiso: "gestionar",
	escritura: true,
	participio: "movido",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [{ nombre: "a", tipo: "texto", descripcion: "la ruta nueva", requerido: true }, HASH, MOTIVO],
	peticiones: async (entrada, contexto) => {
		const hash = await hashDeNota(entrada.pos, entrada, contexto);
		return [
			{
				metodo: "POST",
				ruta: `${MEMORIA}/notas/mover`,
				cuerpo: () => ({
					de: entrada.pos,
					a: texto(entrada.op, "a"),
					hash: hash ?? HASH_SIMULADO,
					...(texto(entrada.op, "motivo") ? { motivo: texto(entrada.op, "motivo") } : {})
				})
			}
		];
	},
	formatear: (respuestas, entrada) => confirmacion(respuestas, "movido", ` → ${texto(entrada.op, "a") ?? ""}`)
});

registrar({
	clave: "memoria borrar",
	grupo: "memoria",
	herramienta: "atenea_memoria_borrar",
	resumen: "Borra una nota (solo si nada más enlaza a ella).",
	permiso: "gestionar",
	escritura: true,
	participio: "borrada",
	confirma: "borra la nota de verdad",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [HASH, MOTIVO],
	peticiones: async (entrada, contexto) => {
		const hash = await hashDeNota(entrada.pos, entrada, contexto);
		return [
			{
				metodo: "DELETE",
				ruta: ruta(`${MEMORIA}/notas`, entrada.pos),
				consulta: {
					hash: hash ?? (contexto.simular ? HASH_SIMULADO : undefined),
					motivo: texto(entrada.op, "motivo")
				}
			}
		];
	},
	formatear: (respuestas, entrada) => confirmacion(respuestas, "borrada", entrada.pos ? ` · ${entrada.pos}` : "")
});

/** La línea de una escritura que salió bien: «enviado · c_…» con el ID que devolvió la puerta, si lo devolvió. */
function confirmacion(respuestas: Respuesta[], participio: string, extra = "", entrada?: Entrada): Resultado {
	const datos = datosDe(respuestas);
	const objeto = comoObjeto(datos);
	// Al enviar, la puerta da el `id` del envío y el `id_c` del correo: el que sirve para citarlo es el `c_…`. Y cuando la
	// respuesta es una lista de hechos (`mover`, `marcar`), el ID es el que se pidió.
	const id = textoSimple(objeto.id_c) || textoSimple(objeto.id) || entrada?.pos || "";
	return { datos, lineas: [`${participio}${id ? ` · ${id}` : ""}${extra}`] };
}

/** Las órdenes de un grupo (`correo`, `archivos`, `memoria`), en el orden en que se escribieron. */
export function accionesDe(grupo: Parte): Accion[] {
	return Object.values(ACCIONES).filter((accion) => accion.grupo === grupo);
}

/** La orden suelta o de grupo por su clave (`correo enviar`). */
export function accionPorClave(clave: string): Accion | undefined {
	return ACCIONES[clave];
}

/**
 * Ejecuta una orden: construye sus peticiones, las manda (en paralelo si son varias) y formatea lo que vuelve.
 * Con `simular` no se manda nada: se devuelven las peticiones tal y como se harían.
 */
export async function ejecutarAccion(
	accion: Accion,
	cliente: Cliente,
	entrada: Entrada,
	contexto: Contexto = {}
): Promise<Resultado> {
	// El constructor de la petición puede necesitar leer algo antes (`hash` de una nota, `preparar` de un correo): se le
	// da el cliente, pero no en simulacro, donde no se manda nada.
	const conCliente: Contexto = {
		...contexto,
		...(contexto.simular
			? {}
			: {
					pedir: (peticion: PeticionDeAccion) =>
						cliente.pedir({
							metodo: peticion.metodo,
							ruta: peticion.ruta,
							...(peticion.consulta ? { consulta: peticion.consulta } : {}),
							...(peticion.cuerpo ? { cuerpo: peticion.cuerpo(entrada, contexto) } : {}),
							...(peticion.claveIdempotencia ? { claveIdempotencia: peticion.claveIdempotencia } : {})
						})
				})
	};
	// Lo que no es «una petición y su respuesta» (subir por trozos, bajar a disco) se hace por su cuenta.
	if (accion.ejecutar && !contexto.simular) {
		try {
			return await accion.ejecutar(entrada, cliente, contexto);
		} catch (error) {
			if (error instanceof Fallo && error.codigo === CODIGOS.permiso && accion.permiso !== "ninguno") {
				throw new Fallo(`${error.message} (esta orden necesita el permiso «${accion.permiso}»)`, error.codigo, error.detalle);
			}
			throw error;
		}
	}
	const peticiones = await accion.peticiones(entrada, conCliente);

	if (contexto.simular) {
		const vistas = peticiones.map((peticion) => ({
			metodo: peticion.metodo,
			url: urlDe(cliente, peticion),
			...(peticion.cuerpo ? { cuerpo: peticion.cuerpo(entrada, conCliente) } : {})
		}));
		const datos = { simulado: true, permiso: accion.permiso, peticiones: vistas };
		return { datos, lineas: [JSON.stringify(datos, null, 2)] };
	}

	const respuestas: Respuesta[] = await Promise.all(
		peticiones.map(async (peticion) => {
			try {
				const datos = await cliente.pedir({
					metodo: peticion.metodo,
					ruta: peticion.ruta,
					...(peticion.consulta ? { consulta: peticion.consulta } : {}),
					...(peticion.cuerpo ? { cuerpo: peticion.cuerpo(entrada, contexto) } : {}),
					...(peticion.claveIdempotencia
						? { claveIdempotencia: peticion.claveIdempotencia }
						: accion.escritura && contexto.claveIdempotencia
							? { claveIdempotencia: contexto.claveIdempotencia }
							: {})
				});
				return { ok: true as const, datos };
			} catch (error) {
				if (!(error instanceof Fallo)) throw error;
				return { ok: false as const, error };
			}
		})
	);

	// Una sola petición y falló: el fallo sale tal cual (con su código de salida y el mensaje de la puerta). Si fue un 403,
	// se añade el permiso que pedía la orden: es lo que el agente necesita para arreglarlo.
	const unica = respuestas[0];
	if (respuestas.length === 1 && unica && !unica.ok) {
		if (unica.error.codigo === CODIGOS.permiso && accion.permiso !== "ninguno") {
			throw new Fallo(`${unica.error.message} (esta orden necesita el permiso «${accion.permiso}»)`, unica.error.codigo, unica.error.detalle);
		}
		throw unica.error;
	}

	const resultado = accion.formatear(respuestas, entrada);
	// Un 403 se explica con el permiso que pedía la orden: es lo que el agente necesita para arreglarlo.
	if (resultado.codigo === CODIGOS.permiso && accion.permiso !== "ninguno") {
		resultado.avisos = [...(resultado.avisos ?? []), `esta orden necesita el permiso «${accion.permiso}»`];
	}
	return resultado;
}

/** La dirección completa de una petición, para `--simular` (sin la clave, que no se enseña nunca). */
function urlDe(cliente: Cliente, peticion: PeticionDeAccion): string {
	const consulta = new URLSearchParams();
	for (const [nombre, valor] of Object.entries(peticion.consulta ?? {})) {
		if (valor === undefined || valor === "") continue;
		consulta.set(nombre, String(valor));
	}
	const texto = consulta.toString();
	// `new URL` normaliza igual que el cliente: lo que enseña el simulacro es lo que se enviaría.
	return new URL(`${cliente.config.url}${peticion.ruta}${texto ? `?${texto}` : ""}`).toString();
}
