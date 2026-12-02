// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// La puerta y Archivos **de verdad**, arrancados como los arrancaría su paquete (Node y su entrada, con su configuración y la
// clave compartida en un archivo 0600), en 127.0.0.1 y en puertos que da el sistema. Es lo que hace falta para probar el
// comando contra algo que no sea el juguete: el tope de 25 MiB de la puerta, los trozos de Archivos, su descarga en flujo.
//
// Hace falta tener las dos piezas ya clonadas y, la puerta, construida (`npm install && npm run build`):
//   ATENEA_PRUEBAS_PUERTA=<clon de atenea, rama fase-1>   ATENEA_PRUEBAS_ARCHIVOS=<clon de atenea-archivos, rama fase-1-web>
// Sin ellas, las pruebas que lo usan se saltan. Nada contra servicios reales; lo único que se toca es una carpeta temporal.

import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DIR_PUERTA = process.env.ATENEA_PRUEBAS_PUERTA;
export const DIR_ARCHIVOS = process.env.ATENEA_PRUEBAS_ARCHIVOS;

/** Por qué se saltan las pruebas de la puerta y Archivos de verdad (o `undefined` si se pueden hacer). */
export function motivoParaSaltar(): string | undefined {
	if (!DIR_PUERTA || !DIR_ARCHIVOS) return "faltan ATENEA_PRUEBAS_PUERTA y ATENEA_PRUEBAS_ARCHIVOS (los clones de la puerta y de Archivos)";
	if (!existsSync(join(DIR_PUERTA, "puerta", "dist", "main.js"))) return "la puerta no está construida (npm install && npm run build en su clon)";
	if (!existsSync(join(DIR_ARCHIVOS, "servidor", "src", "principal.mjs"))) return "no encuentro servidor/src/principal.mjs en el clon de Archivos";
	return undefined;
}

export type Real = {
	/** La dirección de la puerta, `http://127.0.0.1:<puerto>`. */
	url: string;
	claveGestionar: string;
	claveLeer: string;
	/** La carpeta que sirve Archivos (lo que hay en el «disco» del servidor). */
	raiz: string;
	/** Dónde dejó cada proceso su registro. */
	registro: string;
	carpeta: string;
	/** Los registros de los dos procesos, para decir por qué falló algo. */
	registros: () => string;
	/** Para solo la puerta (a mitad de una subida, por ejemplo) y la vuelve a arrancar en el mismo puerto: Archivos sigue en pie. */
	pararPuerta: () => Promise<void>;
	arrancarPuerta: () => Promise<void>;
	parar: () => Promise<void>;
};

async function puertoLibre(): Promise<number> {
	return new Promise((resolver, rechazar) => {
		const servidor = createServer();
		servidor.on("error", rechazar);
		servidor.listen(0, "127.0.0.1", () => {
			const { port } = servidor.address() as { port: number };
			servidor.close(() => resolver(port));
		});
	});
}

async function esperarSalud(url: string, nombre: string, hijo: ChildProcess, registro: () => string): Promise<void> {
	const fin = Date.now() + 30_000;
	while (Date.now() < fin) {
		if (hijo.exitCode !== null) throw new Error(`${nombre} se paró al arrancar (${hijo.exitCode}):\n${registro()}`);
		try {
			const respuesta = await fetch(`${url}/salud`);
			if (respuesta.ok) return;
		} catch {
			/* todavía no */
		}
		await new Promise((seguir) => setTimeout(seguir, 100));
	}
	throw new Error(`${nombre} no contestó en 30 s:\n${registro()}`);
}

export async function levantarReal(opciones: { maxSubidaMb?: number; tamanoMaximoPuerta?: number } = {}): Promise<Real> {
	const motivo = motivoParaSaltar();
	if (motivo) throw new Error(motivo);
	const carpeta = await mkdtemp(join(tmpdir(), "atenea-real-"));
	const claves = join(carpeta, "claves");
	const registro = join(carpeta, "registro");
	const raiz = join(carpeta, "datos", "archivos", "archivos");
	const datosPuerta = join(carpeta, "datos", "puerta");
	for (const dir of [claves, registro, raiz, join(carpeta, "datos", "archivos", "indice"), datosPuerta, join(carpeta, "web")]) mkdirSync(dir, { recursive: true });

	const claveCompartida = join(claves, "archivos.clave");
	writeFileSync(claveCompartida, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
	chmodSync(claveCompartida, 0o600);

	const puertoArchivos = await puertoLibre();
	const puertoPuerta = await puertoLibre();
	const hijos: ChildProcess[] = [];
	const arrancar = (nombre: string, args: string[], cwd: string, env: Record<string, string>): ChildProcess => {
		const salida = openSync(join(registro, `${nombre}.log`), "a");
		const hijo = spawn(process.execPath, args, {
			cwd,
			env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: carpeta, LANG: "C.UTF-8", ...env },
			stdio: ["ignore", salida, salida]
		});
		hijos.push(hijo);
		return hijo;
	};
	const registros = (): string =>
		["archivos", "puerta"].map((nombre) => `--- ${nombre} ---\n${existsSync(join(registro, `${nombre}.log`)) ? readFileSync(join(registro, `${nombre}.log`), "utf8") : ""}`).join("\n");

	const archivos = arrancar("archivos", ["--disable-warning=ExperimentalWarning", "src/principal.mjs"], join(DIR_ARCHIVOS as string, "servidor"), {
		ATENEA_ARCHIVOS_RAIZ: raiz,
		ATENEA_ARCHIVOS_INDICE: join(carpeta, "datos", "archivos", "indice", "index.sqlite"),
		ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO: claveCompartida,
		ATENEA_ARCHIVOS_PUERTO: String(puertoArchivos),
		ATENEA_ARCHIVOS_ESCUCHA: "127.0.0.1",
		ATENEA_ARCHIVOS_WEB: join(carpeta, "web"),
		ATENEA_ARCHIVOS_URL_PUBLICA: "https://atenea.ejemplo.com",
		...(opciones.maxSubidaMb ? { ATENEA_ARCHIVOS_MAX_SUBIDA_MB: String(opciones.maxSubidaMb) } : {})
	});

	const configPuerta = join(datosPuerta, "puerta.json");
	writeFileSync(
		configPuerta,
		JSON.stringify({
			escucha: "127.0.0.1",
			puerto: puertoPuerta,
			datos: datosPuerta,
			origen: "https://atenea.ejemplo.com",
			// El tope de cuerpo de la puerta, el de verdad por defecto (25 MiB): es lo que obliga a subir por trozos.
			...(opciones.tamanoMaximoPuerta ? { tamanoMaximo: opciones.tamanoMaximoPuerta } : {}),
			apps: [
				{
					nombre: "archivos",
					url: `http://127.0.0.1:${puertoArchivos}`,
					claveArchivo: claveCompartida,
					...(opciones.tamanoMaximoPuerta ? { tamanoMaximo: opciones.tamanoMaximoPuerta } : {}),
					rutasPublicas: [{ ruta: "/api/v1/archivos/compartido/*", metodos: ["GET", "HEAD", "PUT"] }]
				}
			]
		})
	);
	const lanzarPuerta = (): ChildProcess => arrancar("puerta", ["puerta/dist/main.js"], DIR_PUERTA as string, { ATENEA_CONFIG: configPuerta });
	let puerta = lanzarPuerta();

	const parar = async (): Promise<void> => {
		// Solo los PID que se lanzaron aquí.
		for (const hijo of hijos) if (hijo.exitCode === null) hijo.kill("SIGTERM");
		await new Promise((seguir) => setTimeout(seguir, 300));
		for (const hijo of hijos) if (hijo.exitCode === null) hijo.kill("SIGKILL");
		await rm(carpeta, { recursive: true, force: true });
	};

	const urlPuerta = `http://127.0.0.1:${puertoPuerta}`;
	const pararPuerta = async (): Promise<void> => {
		const actual = puerta;
		if (actual.exitCode === null) actual.kill("SIGKILL");
		while (actual.exitCode === null && actual.signalCode === null) await new Promise((seguir) => setTimeout(seguir, 20));
	};
	const arrancarPuerta = async (): Promise<void> => {
		puerta = lanzarPuerta();
		await esperarSalud(urlPuerta, "la puerta", puerta, registros);
	};

	try {
		await esperarSalud(`http://127.0.0.1:${puertoArchivos}`, "Archivos", archivos, registros);
		await esperarSalud(`http://127.0.0.1:${puertoPuerta}`, "la puerta", puerta, registros);
	} catch (error) {
		await parar();
		throw error;
	}

	// La puerta da las claves de los agentes al emparejar (passkeys y un código en la web); aquí se deja ya hecho en su base
	// lo que dejaría ese paso: dos agentes con la huella sha256 de su clave, que es lo único que guarda (contrato §4.2).
	const claveGestionar = randomBytes(32).toString("base64url");
	const claveLeer = randomBytes(32).toString("base64url");
	const base = new DatabaseSync(join(datosPuerta, "puerta.sqlite"));
	try {
		const insertar = base.prepare("INSERT INTO dispositivos (id, tipo, nombre, clave_sha256, permisos, creado_en) VALUES (?, 'agente', ?, ?, ?, ?)");
		insertar.run("real-gestionar", "Agente de pruebas", createHash("sha256").update(claveGestionar).digest("hex"), "leer,enviar,gestionar", Date.now());
		insertar.run("real-leer", "Agente que solo lee", createHash("sha256").update(claveLeer).digest("hex"), "leer", Date.now());
	} finally {
		base.close();
	}

	return { url: urlPuerta, claveGestionar, claveLeer, raiz, registro, carpeta, registros, pararPuerta, arrancarPuerta, parar };
}
