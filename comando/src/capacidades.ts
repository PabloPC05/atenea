// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Las capacidades de Atenea, en una sola tabla: qué órdenes hay, qué permiso pide cada una, qué petición hace a la puerta
// y cómo se cuenta lo que vuelve. De aquí salen el comando (`atenea`) y las herramientas del servidor MCP: se añade una
// orden en un sitio y aparece en los dos, con los mismos permisos y las mismas comprobaciones.
//
// Rutas: el contrato (§3) dice que la puerta reparte por prefijo `/api/v1/<app>/…` y que cada app sabe resolver sus IDs
// (§6) y buscar (§7). Lo que el contrato no fija (listados, escrituras, `agentes/yo`) está inventado aquí y se explica en
// el README para que las apps lo implementen igual.

import { readFileSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import type { Cliente, Peticion } from "./cliente.ts";
import { CODIGOS, Fallo } from "./errores.ts";
import { entero, lista, si, texto, type Entrada, type Parametro } from "./opciones.ts";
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
};

export type PeticionDeAccion = {
	metodo: Peticion["metodo"];
	ruta: string;
	consulta?: Record<string, string | number | undefined>;
	cuerpo?: (entrada: Entrada, contexto: Contexto) => unknown;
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
	peticiones: (entrada: Entrada) => PeticionDeAccion[];
	/** Traduce lo que volvió a datos y líneas. */
	formatear: (respuestas: Respuesta[], entrada: Entrada) => Resultado;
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

/** La lista de elementos de una respuesta (`resultados`, `mensajes`, `notas` o un array suelto). */
function elementos(datos: unknown): Elemento[] {
	const objeto = comoObjeto(datos);
	for (const clave of ["resultados", "mensajes", "notas", "usos"] as const) {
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

/** Tope de lo que se sube en una petición: el cuerpo va en base64 y se monta entero en memoria antes de mandarlo. */
export const MAXIMO_SUBIDA = 32 * 1024 * 1024;

/** El trozo con el que se lee la entrada estándar: así una de 2 GiB se corta sin meterla en memoria. */
const TROZO_DE_LECTURA = 64 * 1024;

/** El fallo de una subida que pasa del tope, el mismo para el archivo y para la entrada estándar. */
function demasiadoGrande(nombre: string): Fallo {
	return new Fallo(
		`${nombre} pasa de ${MAXIMO_SUBIDA / (1024 * 1024)} MiB: el comando sube el archivo en una sola petición y no lo mando (la app puede tener un tope menor)`,
		CODIGOS.uso
	);
}

/**
 * La entrada estándar en crudo, por trozos: un binario se sube tal cual (leerlo como texto rompería cualquier byte que no
 * sea UTF-8) y se deja de leer en cuanto pasa del tope, sin esperar a que se cierre la entrada.
 */
function leerEntradaEstandarBinaria(nombre: string): Buffer {
	const trozos: Buffer[] = [];
	const trozo = Buffer.allocUnsafe(TROZO_DE_LECTURA);
	let total = 0;
	for (;;) {
		let leidos: number;
		try {
			leidos = readSync(0, trozo, 0, trozo.byteLength, null);
		} catch (error) {
			const codigo = (error as NodeJS.ErrnoException).code;
			// macOS dice `EOF` al final; una terminal sin datos todavía dice `EAGAIN` y hay que darle un momento.
			if (codigo === "EOF") break;
			if (codigo === "EAGAIN") {
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
				continue;
			}
			return Buffer.alloc(0);
		}
		if (leidos === 0) break;
		total += leidos;
		if (total > MAXIMO_SUBIDA) throw demasiadoGrande(nombre);
		trozos.push(Buffer.from(trozo.subarray(0, leidos)));
	}
	return Buffer.concat(trozos);
}

/** Un archivo, sin traerlo a memoria cuando su tamaño ya dice que pasa del tope. */
function leerArchivoConTope(ruta: string, nombre: string): Buffer {
	let tamano: number;
	try {
		tamano = statSync(ruta).size;
	} catch (error) {
		throw new Fallo(`no pude leer ${ruta} (${(error as NodeJS.ErrnoException).code ?? "error"})`, CODIGOS.uso);
	}
	if (tamano > MAXIMO_SUBIDA) throw demasiadoGrande(nombre);
	const contenido = readFileSync(ruta);
	// Pudo crecer entre el `stat` y la lectura: se mira otra vez y no se manda nada.
	if (contenido.byteLength > MAXIMO_SUBIDA) throw demasiadoGrande(nombre);
	return contenido;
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

// --- la tabla ---------------------------------------------------------------------------------

export const ACCIONES: Record<string, Accion> = {};
function registrar(accion: Accion): void {
	ACCIONES[accion.clave] = accion;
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
		LIMITE
	],
	peticiones: (entrada) => {
		const limite = entero(entrada.op, "limite");
		const partes = lista(entrada.op, "en");
		if (!partes) {
			return [{ metodo: "GET", ruta: "/api/v1/buscar", consulta: { q: entrada.pos, limite } }];
		}
		const raras = partes.filter((parte) => !PARTES.includes(parte as Parte));
		if (raras.length) {
			throw new Fallo(`--en no conoce «${raras.join("», «")}»: las partes son ${PARTES.join(", ")}`, CODIGOS.uso);
		}
		return [...new Set(partes)].map((parte) => ({
			metodo: "GET" as const,
			ruta: `/api/v1/${parte}/buscar`,
			consulta: { q: entrada.pos, limite }
		}));
	},
	formatear: (respuestas, entrada) => {
		const pedidas = lista(entrada.op, "en");
		const partesPedidas = pedidas ? [...new Set(pedidas)] : undefined;
		if (!partesPedidas) {
			const datos = datosDe(respuestas);
			const encontrados = elementos(datos);
			return { datos, lineas: encontrados.map(lineaElemento) };
		}
		const totales: { parte: string; ok: boolean; total: number; error?: string }[] = [];
		const acumulados: Elemento[] = [];
		const avisos: string[] = [];
		let primeroFallado: Fallo | undefined;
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
			acumulados.push(...encontrados.map((elemento) => ({ app: parte, ...elemento })));
		});
		const contestaron = totales.filter((total) => total.ok).length;
		const datos = { consulta: entrada.pos, total: acumulados.length, resultados: acumulados, partes: totales };
		if (contestaron === 0) {
			return { datos, lineas: [], avisos, codigo: primeroFallado?.codigo ?? CODIGOS.fallo };
		}
		if (acumulados.length === 0 && contestaron < totales.length) {
			return { datos, lineas: [], avisos };
		}
		return { datos, lineas: acumulados.map(lineaElemento), avisos };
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
		if (tipo === "documento") return [{ metodo: "GET", ruta: ruta(`/api/v1/archivos/resolver`, id) }];
		if (tipo === "correo") return [{ metodo: "GET", ruta: ruta(`/api/v1/correo/resolver`, id) }];
		return [{ metodo: "GET", ruta: ruta(`/api/v1/memoria/notas`, id) }];
	},
	formatear: (respuestas, entrada) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const cuerpo = contenidoDe(elemento);
		const lineas: string[] = [];
		if (!si(entrada.op, "solo_texto")) {
			lineas.push(ficha(elemento as Elemento));
			if (cuerpo) lineas.push("");
		}
		if (cuerpo) lineas.push(...cuerpo.replace(/\n+$/, "").split("\n"));
		else if (!si(entrada.op, "solo_texto")) lineas.push("(este elemento no trae texto: míralo con --json)");
		return { datos, lineas };
	}
});

registrar({
	clave: "usos",
	herramienta: "atenea_usos",
	resumen: "Qué notas de la memoria citan un documento o un correo.",
	permiso: "leer",
	posicional: { nombre: "elemento", descripcion: "un f_… o un c_…", requerido: true },
	parametros: [],
	peticiones: (entrada) => {
		const id = entrada.pos;
		if (tipoDeId(id) === "nota") {
			throw new Fallo(
				`«${id}» no es un documento ni un correo: usos dice qué notas citan un f_… o un c_…`,
				CODIGOS.uso
			);
		}
		return [{ metodo: "GET", ruta: ruta(`/api/v1/${parteDeId(id)}/usos`, id) }];
	},
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const notas = elementos(datos).map((uso) => {
			const nota = String((uso as { nota?: unknown }).nota ?? uso.ruta ?? uso.id ?? "");
			return { id: nota, titulo: uso.titulo };
		});
		return { datos, lineas: notas.map(lineaElemento) };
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
		if (tipo === "documento") return [{ metodo: "GET", ruta: ruta(`/api/v1/archivos/resolver`, id) }];
		if (tipo === "correo") return [{ metodo: "GET", ruta: ruta(`/api/v1/correo/resolver`, id) }];
		// Una nota se cita por su nombre, pero solo si existe: si no, el 404 de la puerta (código 6).
		return [{ metodo: "GET", ruta: ruta(`/api/v1/memoria/notas`, id) }];
	},
	formatear: (respuestas, entrada) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const tipo = tipoDeId(entrada.pos);
		let cita: string;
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
		return { datos: { cita, elemento: datos }, lineas: [cita] };
	}
});

registrar({
	clave: "permisos",
	herramienta: "atenea_permisos",
	resumen: "Quién es esta clave de agente y qué permisos tiene (contesta a cualquier clave válida).",
	permiso: "ninguno",
	parametros: [],
	peticiones: () => [{ metodo: "GET", ruta: "/api/v1/agentes/yo" }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const objeto = comoObjeto(datos);
		const quien = [objeto.id ? `agente:${objeto.id}` : "", textoSimple(objeto.nombre)].filter(Boolean).join(" · ");
		const permisos = Array.isArray(objeto.permisos)
			? objeto.permisos.length
				? objeto.permisos.join(",")
				: "(ninguno)"
			: "(la puerta no los dice)";
		return { datos, lineas: [`${quien || "agente"} · permisos: ${permisos}`] };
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

const CORREO = "/api/v1/correo";

registrar({
	clave: "correo listar",
	grupo: "correo",
	herramienta: "atenea_correo_listar",
	resumen: "Los mensajes de una carpeta, del más nuevo al más viejo.",
	permiso: "leer",
	parametros: [
		{ nombre: "carpeta", tipo: "texto", descripcion: "qué carpeta (por defecto, la bandeja de entrada)" },
		LIMITE,
		DESPUES
	],
	peticiones: (entrada) => [
		{
			metodo: "GET",
			ruta: `${CORREO}/mensajes`,
			consulta: { carpeta: texto(entrada.op, "carpeta"), limite: entero(entrada.op, "limite"), despues: texto(entrada.op, "despues") }
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return { datos, lineas: elementos(datos).map(lineaElemento) };
	}
});

registrar({
	clave: "correo leer",
	grupo: "correo",
	herramienta: "atenea_correo_leer",
	resumen: "Un correo entero por su c_…",
	permiso: "leer",
	posicional: { nombre: "correo", descripcion: "el c_… del mensaje", requerido: true },
	parametros: [{ nombre: "solo_texto", tipo: "bool", descripcion: "solo el cuerpo", soloCli: true }],
	peticiones: (entrada) => [{ metodo: "GET", ruta: ruta(`${CORREO}/resolver`, entrada.pos) }],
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
		{ nombre: "copia", tipo: "lista", descripcion: "copia (cc)" },
		{ nombre: "copia_oculta", tipo: "lista", descripcion: "copia oculta (bcc)" }
	],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: `${CORREO}/mensajes`,
			cuerpo: (entrada: Entrada, contexto: Contexto) => ({
				para: lista(entrada.op, "para"),
				asunto: texto(entrada.op, "asunto") ?? "",
				texto: textoDeEntrada(entrada, contexto),
				...(lista(entrada.op, "copia") ? { copia: lista(entrada.op, "copia") } : {}),
				...(lista(entrada.op, "copia_oculta") ? { copia_oculta: lista(entrada.op, "copia_oculta") } : {})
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
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: ruta(`${CORREO}/mensajes`, entrada.pos, "responder"),
			cuerpo: (entrada: Entrada, contexto: Contexto) => ({ texto: textoDeEntrada(entrada, contexto) })
		}
	],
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
		{ nombre: "texto", tipo: "texto", descripcion: "unas palabras antes del correo" }
	],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: ruta(`${CORREO}/mensajes`, entrada.pos, "reenviar"),
			cuerpo: () => ({ para: lista(entrada.op, "para"), ...(texto(entrada.op, "texto") ? { texto: texto(entrada.op, "texto") } : {}) })
		}
	],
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
	posicional: { nombre: "correo", descripcion: "el c_… del mensaje", requerido: true },
	parametros: [
		{ nombre: "leido", tipo: "bool", descripcion: "marcarlo como leído" },
		{ nombre: "no_leido", tipo: "bool", descripcion: "marcarlo como no leído" },
		{ nombre: "destacado", tipo: "bool", descripcion: "destacarlo" },
		{ nombre: "no_destacado", tipo: "bool", descripcion: "quitarlo de destacados" }
	],
	peticiones: (entrada) => {
		const cuerpo: Record<string, boolean> = {};
		if (si(entrada.op, "leido")) cuerpo.leido = true;
		if (si(entrada.op, "no_leido")) cuerpo.leido = false;
		if (si(entrada.op, "destacado")) cuerpo.destacado = true;
		if (si(entrada.op, "no_destacado")) cuerpo.destacado = false;
		if (Object.keys(cuerpo).length === 0) {
			throw new Fallo("di qué marcar: --leido, --no-leido, --destacado o --no-destacado", CODIGOS.uso);
		}
		return [{ metodo: "PATCH", ruta: ruta(`${CORREO}/mensajes`, entrada.pos), cuerpo: () => cuerpo }];
	},
	formatear: (respuestas) => confirmacion(respuestas, "marcado")
});

registrar({
	clave: "correo mover",
	grupo: "correo",
	herramienta: "atenea_correo_mover",
	resumen: "Mueve un correo a otra carpeta.",
	permiso: "gestionar",
	escritura: true,
	participio: "movido",
	posicional: { nombre: "correo", descripcion: "el c_… del mensaje", requerido: true },
	parametros: [{ nombre: "a", tipo: "texto", descripcion: "la carpeta de destino", requerido: true }],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: ruta(`${CORREO}/mensajes`, entrada.pos, "mover"),
			cuerpo: () => ({ carpeta: texto(entrada.op, "a") })
		}
	],
	formatear: (respuestas, entrada) =>
		confirmacion(respuestas, "movido", ` → ${texto(entrada.op, "a") ?? ""}`)
});

registrar({
	clave: "correo borrar",
	grupo: "correo",
	herramienta: "atenea_correo_borrar",
	resumen: "Borra un correo.",
	permiso: "gestionar",
	escritura: true,
	participio: "borrado",
	confirma: "borra el correo de verdad",
	posicional: { nombre: "correo", descripcion: "el c_… del mensaje", requerido: true },
	parametros: [],
	peticiones: (entrada) => [{ metodo: "DELETE", ruta: ruta(`${CORREO}/mensajes`, entrada.pos) }],
	formatear: (respuestas) => confirmacion(respuestas, "borrado")
});

// --- archivos ----------------------------------------------------------------------------------

const ARCHIVOS = "/api/v1/archivos";

registrar({
	clave: "archivos listar",
	grupo: "archivos",
	herramienta: "atenea_archivos_listar",
	resumen: "Los documentos de una carpeta.",
	permiso: "leer",
	parametros: [
		{ nombre: "carpeta", tipo: "texto", descripcion: "qué carpeta (por defecto, la raíz)" },
		LIMITE,
		DESPUES
	],
	peticiones: (entrada) => [
		{
			metodo: "GET",
			ruta: `${ARCHIVOS}/documentos`,
			consulta: { carpeta: texto(entrada.op, "carpeta"), limite: entero(entrada.op, "limite"), despues: texto(entrada.op, "despues") }
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return { datos, lineas: elementos(datos).map(lineaElemento) };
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
		return [{ metodo: "GET", ruta: ruta(`${ARCHIVOS}/resolver`, entrada.pos) }];
	},
	formatear: (respuestas, entrada) => {
		const datos = datosDe(respuestas);
		const elemento = comoObjeto(datos);
		const cuerpo = contenidoDe(elemento);
		const lineas = si(entrada.op, "solo_texto")
			? (cuerpo || "(sin texto)").split("\n")
			: [ficha(elemento as Elemento), "", ...(cuerpo || "(sin texto)").replace(/\n+$/, "").split("\n")];
		return { datos, lineas };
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
	peticiones: (entrada) => [{ metodo: "GET", ruta: `${ARCHIVOS}/documentos`, consulta: { ruta: entrada.pos, limite: 1 } }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const primero = elementos(datos)[0];
		if (!primero?.id) throw new Fallo("la puerta no conoce ningún documento en esa ruta", CODIGOS.no_encontrado);
		return { datos, lineas: [String(primero.id)] };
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
	peticiones: (entrada) => [{ metodo: "GET", ruta: ruta(`${ARCHIVOS}/resolver`, entrada.pos) }],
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
	resumen: "Sube un archivo a una carpeta.",
	permiso: "gestionar",
	escritura: true,
	participio: "subido",
	posicional: { nombre: "archivo", descripcion: "el archivo que subir (- para la entrada estándar)", requerido: true },
	parametros: [
		{ nombre: "a", tipo: "texto", descripcion: "la carpeta de destino", requerido: true },
		{ nombre: "nombre", tipo: "texto", descripcion: "el nombre en el servidor (por defecto, el del archivo)" }
	],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: `${ARCHIVOS}/documentos`,
			cuerpo: (entrada: Entrada, contexto: Contexto) => {
				const cual = entrada.pos;
				const nombre = texto(entrada.op, "nombre") ?? (cual === "-" ? "" : basename(cual));
				if (!nombre) throw new Fallo("con - hace falta --nombre: no sé cómo llamar al archivo", CODIGOS.uso);
				if (contexto.simular) {
					let tamano = "la entrada estándar";
					if (cual !== "-") {
						try {
							tamano = `${statSync(cual).size} bytes`;
						} catch {
							throw new Fallo(`no pude leer ${cual}`, CODIGOS.uso);
						}
					}
					return { carpeta: texto(entrada.op, "a"), nombre, contenido: `<${tamano}>` };
				}
				const contenido = cual === "-" ? leerEntradaEstandarBinaria(nombre) : leerArchivoConTope(cual, nombre);
				return { carpeta: texto(entrada.op, "a"), nombre, contenido_base64: contenido.toString("base64") };
			}
		}
	],
	formatear: (respuestas) => confirmacion(respuestas, "subido")
});

registrar({
	clave: "archivos mover",
	grupo: "archivos",
	herramienta: "atenea_archivos_mover",
	resumen: "Mueve un documento a otra carpeta (el ID no cambia).",
	permiso: "gestionar",
	escritura: true,
	participio: "movido",
	posicional: { nombre: "documento", descripcion: "el f_… del documento", requerido: true },
	parametros: [{ nombre: "a", tipo: "texto", descripcion: "la carpeta de destino", requerido: true }],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: ruta(`${ARCHIVOS}/documentos`, entrada.pos, "mover"),
			cuerpo: () => ({ carpeta: texto(entrada.op, "a") })
		}
	],
	formatear: (respuestas, entrada) => confirmacion(respuestas, "movido", ` → ${texto(entrada.op, "a") ?? ""}`)
});

registrar({
	clave: "archivos borrar",
	grupo: "archivos",
	herramienta: "atenea_archivos_borrar",
	resumen: "Manda un documento a la papelera.",
	permiso: "gestionar",
	escritura: true,
	participio: "borrado",
	confirma: "manda el documento a la papelera",
	posicional: { nombre: "documento", descripcion: "el f_… del documento", requerido: true },
	parametros: [],
	peticiones: (entrada) => [{ metodo: "DELETE", ruta: ruta(`${ARCHIVOS}/documentos`, entrada.pos) }],
	formatear: (respuestas) => confirmacion(respuestas, "borrado")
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
	parametros: [{ nombre: "horas", tipo: "entero", descripcion: "cuántas horas vale el enlace (por defecto, lo que diga la app)" }],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: ruta(`${ARCHIVOS}/documentos`, entrada.pos, "compartir"),
			cuerpo: () => (entero(entrada.op, "horas") !== undefined ? { horas: entero(entrada.op, "horas") } : {})
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const objeto = comoObjeto(datos);
		const enlace = textoSimple(objeto.enlace) || textoSimple(objeto.url);
		const caduca = fechaCorta(objeto.caduca);
		return {
			datos,
			lineas: [`compartido${enlace ? ` · ${enlace}` : ""}${caduca ? ` · caduca ${caduca}` : ""}`]
		};
	}
});

registrar({
	clave: "archivos carpetas",
	grupo: "archivos",
	herramienta: "atenea_archivos_carpetas",
	resumen: "Las carpetas de archivos.",
	permiso: "leer",
	parametros: [],
	peticiones: () => [{ metodo: "GET", ruta: `${ARCHIVOS}/carpetas` }],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		const carpetas = elementos(datos).map((carpeta) => ({ id: String(carpeta.ruta ?? carpeta.id ?? ""), titulo: carpeta.titulo }));
		return { datos, lineas: carpetas.map((carpeta) => (carpeta.titulo ? `${carpeta.id} — ${enUnaLinea(carpeta.titulo, 80)}` : carpeta.id)) };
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
	peticiones: (entrada) => [{ metodo: "POST", ruta: `${ARCHIVOS}/carpetas`, cuerpo: () => ({ ruta: entrada.pos }) }],
	formatear: (respuestas, entrada) => confirmacion(respuestas, "creada", entrada.pos ? ` · ${entrada.pos}` : "")
});

// --- memoria -----------------------------------------------------------------------------------

const MEMORIA = "/api/v1/memoria";

registrar({
	clave: "memoria listar",
	grupo: "memoria",
	herramienta: "atenea_memoria_listar",
	resumen: "Las notas de la memoria.",
	permiso: "leer",
	parametros: [LIMITE, DESPUES],
	peticiones: (entrada) => [
		{
			metodo: "GET",
			ruta: `${MEMORIA}/notas`,
			consulta: { limite: entero(entrada.op, "limite"), despues: texto(entrada.op, "despues") }
		}
	],
	formatear: (respuestas) => {
		const datos = datosDe(respuestas);
		return { datos, lineas: elementos(datos).map(lineaElemento) };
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
		return { datos, lineas: elementos(datos).map(lineaElemento) };
	}
});

registrar({
	clave: "memoria escribir",
	grupo: "memoria",
	herramienta: "atenea_memoria_escribir",
	resumen: "Escribe una nota (la crea o la reemplaza).",
	permiso: "gestionar",
	escritura: true,
	participio: "escrita",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [TEXTO, ARCHIVO],
	peticiones: (entrada) => [
		{
			metodo: "PUT",
			ruta: ruta(`${MEMORIA}/notas`, entrada.pos),
			cuerpo: (entrada: Entrada, contexto: Contexto) => ({ texto: textoDeEntrada(entrada, contexto) })
		}
	],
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
	parametros: [{ ...TEXTO, requerido: true }],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: ruta(`${MEMORIA}/notas`, entrada.pos, "anexos"),
			cuerpo: (entrada: Entrada, contexto: Contexto) => ({ texto: textoDeEntrada(entrada, contexto) })
		}
	],
	formatear: (respuestas, entrada) => confirmacion(respuestas, "anexado", entrada.pos ? ` · ${entrada.pos}` : "")
});

registrar({
	clave: "memoria mover",
	grupo: "memoria",
	herramienta: "atenea_memoria_mover",
	resumen: "Cambia de sitio una nota.",
	permiso: "gestionar",
	escritura: true,
	participio: "movido",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [{ nombre: "a", tipo: "texto", descripcion: "la ruta nueva", requerido: true }],
	peticiones: (entrada) => [
		{
			metodo: "POST",
			ruta: ruta(`${MEMORIA}/notas`, entrada.pos, "mover"),
			cuerpo: () => ({ a: texto(entrada.op, "a") })
		}
	],
	formatear: (respuestas, entrada) => confirmacion(respuestas, "movido", ` → ${texto(entrada.op, "a") ?? ""}`)
});

registrar({
	clave: "memoria borrar",
	grupo: "memoria",
	herramienta: "atenea_memoria_borrar",
	resumen: "Borra una nota.",
	permiso: "gestionar",
	escritura: true,
	participio: "borrada",
	confirma: "borra la nota de verdad",
	posicional: { nombre: "nota", descripcion: "la ruta de la nota", requerido: true },
	parametros: [],
	peticiones: (entrada) => [{ metodo: "DELETE", ruta: ruta(`${MEMORIA}/notas`, entrada.pos) }],
	formatear: (respuestas, entrada) => confirmacion(respuestas, "borrada", entrada.pos ? ` · ${entrada.pos}` : "")
});

/** La línea de una escritura que salió bien: «enviado · c_…» con el ID que devolvió la puerta, si lo devolvió. */
function confirmacion(respuestas: Respuesta[], participio: string, extra = ""): Resultado {
	const datos = datosDe(respuestas);
	const objeto = comoObjeto(datos);
	const id = textoSimple(objeto.id);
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
	const peticiones = accion.peticiones(entrada);

	if (contexto.simular) {
		const vistas = peticiones.map((peticion) => ({
			metodo: peticion.metodo,
			url: urlDe(cliente, peticion),
			...(peticion.cuerpo ? { cuerpo: peticion.cuerpo(entrada, contexto) } : {})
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
					...(accion.escritura && contexto.claveIdempotencia ? { claveIdempotencia: contexto.claveIdempotencia } : {})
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
