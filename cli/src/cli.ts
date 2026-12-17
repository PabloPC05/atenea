// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// La entrada del comando `atenea`: lee la línea de órdenes, busca la orden en la tabla de capacidades, comprueba lo que
// toca (permiso declarado, `--si`, configuración) y la ejecuta contra la puerta. Aquí no hay ninguna petición HTTP: eso
// está en capacidades.ts y cliente.ts, que es lo que también usa el servidor MCP.

import { CODIGOS, Fallo } from "./errores.ts";
import { cargarConfiguracion } from "./configuracion.ts";
import { Cliente, sinPermisos } from "./cliente.ts";
import { analizar, esAyuda, si, texto, type Definicion, type Parametro } from "./opciones.ts";
import { ACCIONES, PARTES, accionesDe, ejecutarAccion, type Accion, type Parte, type Resultado } from "./capacidades.ts";

export const VERSION = "0.1.0";

/** Opciones que valen en cualquier orden (las de la CLI; el MCP tiene las suyas). */
const GLOBALES: Definicion = [
	{ nombre: "json", tipo: "bool", descripcion: "la respuesta entera en JSON, para máquinas" },
	{ nombre: "simular", tipo: "bool", descripcion: "enseña la petición que haría y no manda nada" },
	{ nombre: "si", tipo: "bool", descripcion: "confirma lo destructivo o lo que tiene efectos fuera" },
	{ nombre: "clave_idempotencia", tipo: "texto", descripcion: "clave para repetir una escritura sin repetir el efecto" }
];

/** Nombres en inglés que los modelos prueban antes que el español. Solo valen si la orden existe de verdad. */
const SINONIMOS: Record<string, string> = {
	search: "buscar",
	find: "buscar",
	read: "leer",
	show: "leer",
	cat: "leer",
	uses: "usos",
	cite: "citar",
	list: "listar",
	ls: "listar",
	send: "enviar",
	reply: "responder",
	forward: "reenviar",
	mark: "marcar",
	move: "mover",
	delete: "borrar",
	write: "escribir",
	append: "anexar",
	share: "compartir",
	folders: "carpetas",
	folder: "carpeta",
	whoami: "permisos",
	health: "salud"
};

const SUELTAS = ["buscar", "leer", "usos", "citar", "permisos", "salud"] as const;

const mencion = (parametro: Parametro): string => {
	const nombre = `--${parametro.nombre.replace(/_/g, "-")}`;
	if (parametro.tipo === "bool") return nombre;
	return `${nombre} <${parametro.tipo === "entero" ? "N" : parametro.tipo === "lista" ? "a,b" : "valor"}>`;
};

/** La línea de uso de una orden: `atenea correo enviar <correo> --para <a,b> --texto <valor>`. */
function usoDe(accion: Accion): string {
	const partes = [`atenea ${accion.clave}`];
	if (accion.posicional) {
		partes.push(accion.posicional.varios ? `<${accion.posicional.nombre}…>` : `<${accion.posicional.nombre}>`);
	}
	for (const parametro of accion.parametros) if (parametro.requerido) partes.push(mencion(parametro));
	return partes.join(" ");
}

/** La ayuda de una orden: uso, resumen, qué permiso pide y sus opciones. */
function ayudaDeAccion(accion: Accion): string {
	const lineas = [
		`uso: ${usoDe(accion)}${accion.parametros.some((parametro) => !parametro.requerido) ? " [opciones]" : ""}`,
		`      ${accion.resumen}`,
		`      permiso: ${accion.permiso}${accion.confirma ? ` · hace falta --si (${accion.confirma})` : ""}${accion.escritura ? " · escritura" : ""}`
	];
	if (accion.posicional) lineas.push(`      ${accion.posicional.nombre}: ${accion.posicional.descripcion}`);
	for (const parametro of accion.parametros) lineas.push(`      ${mencion(parametro)}  ${parametro.descripcion}`);
	lineas.push("      --json  la respuesta entera en JSON");
	if (accion.escritura) lineas.push("      --simular  enseña la petición y no manda nada");
	return `${lineas.join("\n")}\n`;
}

const AYUDA = `atenea: el comando de Atenea para agentes y personas (versión ${VERSION}).

  Habla solo con la puerta, por HTTPS, con la clave de tu agente (contrato §4.3).

  atenea buscar <texto…> [--en ${PARTES.join(",")}] [--limite N] [--despues <cursor>] [--json]
      Busca en toda la suite a la vez (una petición a /api/v1/buscar) o en las partes que digas (una a cada
      /api/v1/<parte>/buscar, en paralelo; si una parte falla, el aviso va a stderr y siguen las demás).
      Si hay más páginas, el cursor sale por stderr («hay más: repite con --despues …») y en «siguiente» con --json.
  atenea leer <f_… | c_… | nota>
      Lee un documento, un correo o una nota. La primera línea es la ficha; debajo, el texto.
  atenea usos <f_… | c_…>
      Qué notas de la memoria citan ese documento o ese correo.
  atenea citar <f_… | c_… | nota>
      La cita lista para pegar: [doc: f_… · ruta], [correo: c_… · fecha · «asunto»] o [[nota]].
  atenea permisos
      Quién es esta clave y qué permisos tiene.
  atenea salud
      Si la puerta está en pie (no hace falta clave).

  atenea correo   <acción> […]   ${accionesDe("correo").map((accion) => accion.clave.replace("correo ", "")).join(", ")}
  atenea archivos <acción> […]   ${accionesDe("archivos").map((accion) => accion.clave.replace("archivos ", "")).join(", ")}
  atenea memoria  <acción> […]   ${accionesDe("memoria").map((accion) => accion.clave.replace("memoria ", "")).join(", ")}

  atenea <orden> --help    la ayuda de esa orden
  atenea --version

  Opciones de todas: --json · --simular (no manda nada) · --si (confirma) · --clave-idempotencia <k>
  Configuración: ATENEA_URL (obligatoria) · la clave en ATENEA_CLAVE o en ~/.config/atenea/clave (0600) ·
    ATENEA_CLAVE_ARCHIVO · ATENEA_CA (certificado de la instalación) · ATENEA_PLAZO (ms, por defecto 10000)
    ATENEA_PERMITIR_HTTP=1 para hablar sin TLS con una puerta de pruebas.
  Códigos de salida: 0 bien · 1 error de la puerta · 2 uso · 3 configuración · 4 clave no válida ·
    5 sin permiso · 6 no existe · 7 red o plazo · 8 falta --si · 9 demasiadas peticiones.
`;

/** La ayuda de un grupo: sus órdenes, cada una con su uso y su permiso. */
function ayudaDeGrupo(grupo: Parte): string {
	const lineas = [`atenea ${grupo} <acción> […]`, ""];
	for (const accion of accionesDe(grupo)) {
		lineas.push(`  ${usoDe(accion).replace(`atenea ${grupo} `, "")}`);
		lineas.push(`      ${accion.resumen} (permiso: ${accion.permiso})`);
	}
	lineas.push("", `  atenea ${grupo} <acción> --help    la ayuda de esa acción`);
	return `${lineas.join("\n")}\n`;
}

function nombresDeGrupo(grupo: Parte): string[] {
	return accionesDe(grupo).map((accion) => accion.clave.replace(`${grupo} `, ""));
}

/** Resuelve un nombre probando el alias en inglés, pero solo si la orden existe. */
function resolver(nombre: string, disponibles: readonly string[]): string | undefined {
	if (disponibles.includes(nombre)) return nombre;
	const alias = SINONIMOS[nombre.toLowerCase()];
	return alias && disponibles.includes(alias) ? alias : undefined;
}

type Resuelto =
	| { tipo: "general" }
	| { tipo: "version" }
	| { tipo: "grupo"; grupo: Parte }
	| { tipo: "accion"; accion: Accion; resto: string[] };

/** Qué orden pide `argv`, o un fallo de uso con lo que hay (código 2). */
function ordenDe(argv: string[]): Resuelto {
	const [primero, ...resto] = argv;
	if (primero === undefined || esAyuda(primero)) return { tipo: "general" };
	if (primero === "--version" || primero === "-v") return { tipo: "version" };

	if ((PARTES as readonly string[]).includes(primero)) {
		const grupo = primero as Parte;
		const [segundo, ...cola] = resto;
		if (segundo === undefined || esAyuda(segundo)) return { tipo: "grupo", grupo };
		// `atenea archivos espacio <id> listar|descargar|subir|manifiesto`: el subcomando puede ir detrás del id.
		if (grupo === "archivos" && segundo === "espacio") {
			const subcomandos = ["listar", "descargar", "subir", "manifiesto", "carpeta"] as const;
			const i = cola.findIndex((token) => (subcomandos as readonly string[]).includes(token));
			if (i >= 0) {
				const sub = cola[i] as string;
				const accion = ACCIONES[`archivos espacio ${sub}`] as Accion | undefined;
				if (accion) return { tipo: "accion", accion, resto: [...cola.slice(0, i), ...cola.slice(i + 1)] };
			}
		}
		const nombre = resolver(segundo, nombresDeGrupo(grupo));
		if (!nombre) {
			throw new Fallo(
				`no existe «${grupo} ${segundo}». Hay: ${nombresDeGrupo(grupo).join(", ")}. Mira atenea ${grupo} --help`,
				CODIGOS.uso
			);
		}
		return { tipo: "accion", accion: ACCIONES[`${grupo} ${nombre}`] as Accion, resto: cola };
	}

	const nombre = resolver(primero, SUELTAS);
	if (!nombre) {
		throw new Fallo(
			`no existe «${primero}». Hay: ${SUELTAS.join(", ")}; correo, archivos y memoria. Mira atenea --help`,
			CODIGOS.uso
		);
	}
	return { tipo: "accion", accion: ACCIONES[nombre] as Accion, resto };
}

/** Imprime lo que devolvió una orden: las líneas (una por elemento) o el JSON, y los avisos por stderr. */
function contar(resultado: Resultado, opciones: { json: boolean }, io: { salida: NodeJS.WritableStream; error: NodeJS.WritableStream }): void {
	if (opciones.json) {
		io.salida.write(`${JSON.stringify(resultado.datos ?? null, null, 2)}\n`);
	} else if (resultado.lineas.length) {
		io.salida.write(`${resultado.lineas.join("\n")}\n`);
	}
	for (const aviso of resultado.avisos ?? []) io.error.write(`atenea: ${aviso}\n`);
}

/** Corre el comando con esta entrada y salida. Devuelve el código de salida. */
export async function principal(
	argv: string[],
	io: { salida: NodeJS.WritableStream; error: NodeJS.WritableStream } = { salida: process.stdout, error: process.stderr }
): Promise<number> {
	const resuelto = ordenDe(argv);

	if (resuelto.tipo === "general") {
		io.salida.write(AYUDA);
		return CODIGOS.bien;
	}
	if (resuelto.tipo === "version") {
		io.salida.write(`atenea ${VERSION}\n`);
		return CODIGOS.bien;
	}
	if (resuelto.tipo === "grupo") {
		io.salida.write(ayudaDeGrupo(resuelto.grupo));
		return CODIGOS.bien;
	}

	const { accion, resto } = resuelto;
	if (resto.some((token) => token === "--help" || token === "-h")) {
		io.salida.write(ayudaDeAccion(accion));
		return CODIGOS.bien;
	}

	const entrada = analizar(resto, accion.parametros, {
		uso: `Mira atenea ${accion.clave} --help`,
		...(accion.posicional ? { posicional: accion.posicional } : {}),
		globales: GLOBALES
	});
	const simular = si(entrada.op, "simular");
	const json = si(entrada.op, "json");

	// Lo que tiene efectos fuera o es destructivo no se hace sin decirlo dos veces.
	if (accion.confirma && !simular && !si(entrada.op, "si")) {
		throw new Fallo(
			`no se hizo nada: «${accion.clave}» ${accion.confirma}. Repite con --si si es lo que quieres (o con --simular para verlo sin hacerlo)`,
			CODIGOS.sin_confirmar
		);
	}

	const cliente = new Cliente(cargarConfiguracion({ sinClave: accion.sinClave === true }));

	// Si la puerta dice qué permisos tiene la clave, se falla antes de molestar a la puerta con una petición que dirá 403.
	if (accion.permiso !== "ninguno" && !simular) {
		try {
			if (!(await cliente.puede(accion.permiso))) {
				throw new Fallo(
					`la clave no tiene el permiso «${accion.permiso}», que es el que pide «${accion.clave}». Pídeselo al dueño en la web, en el dispositivo de este agente`,
					CODIGOS.permiso
				);
			}
		} catch (error) {
			// Si la puerta no dice quién es la clave (404, un 500, un 429) o no contesta, manda la petición y contesta ella.
			if (!sinPermisos(error)) throw error;
		}
	}

	const claveIdempotencia = texto(entrada.op, "clave_idempotencia");
	const resultado = await ejecutarAccion(accion, cliente, entrada, {
		simular,
		...(claveIdempotencia ? { claveIdempotencia } : {})
	});
	contar(resultado, { json: json || simular }, io);
	return resultado.codigo ?? CODIGOS.bien;
}

/** Corre el comando y deja el código en `process.exitCode`; los fallos, en una línea por stderr. */
export async function ejecutarCli(argv: string[]): Promise<void> {
	try {
		process.exitCode = await principal(argv);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EPIPE") return;
		const fallo = error instanceof Fallo ? error : new Fallo((error as Error).message ?? "fallo", CODIGOS.fallo);
		process.stderr.write(`atenea: ${fallo.message}\n`);
		process.exitCode = fallo.codigo;
	}
}

// `| head` cierra la tubería antes de tiempo: se acaba sin ruido.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
	if (error.code === "EPIPE") process.exit(process.exitCode ?? 0);
	throw error;
});
