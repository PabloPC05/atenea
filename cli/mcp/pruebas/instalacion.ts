// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Una instalación de Atenea de verdad, en 127.0.0.1, para probar el MCP con un cliente real: la puerta, Correo, Archivos y
// la memoria, cada una arrancada como la arrancaría su paquete (Node y su entrada, con las claves compartidas en archivos
// 0600 y los puertos que pide el sistema, no los del contrato). Lo único que se imita es lo de fuera: el IMAP y el SMTP de
// juguete del propio repo de Correo. Nada contra servicios reales.
//
// Las piezas salen de una carpeta con sus cuatro clones ya construidos (`pruebas/preparar-piezas.sh`), que se da en
// `ATENEA_PIEZAS`. Sin ella, las pruebas que la necesitan se saltan.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const ORIGEN = "https://atenea.ejemplo.com";

/** La carpeta con los clones (`puerta`, `correo`, `archivos`, `memoria`), o `undefined` si no se ha dado. */
export function carpetaDePiezas(): string | undefined {
	const carpeta = process.env.ATENEA_PIEZAS;
	if (!carpeta) return undefined;
	for (const pieza of ["puerta", "correo", "archivos", "memoria"]) {
		if (!existsSync(join(carpeta, pieza))) return undefined;
	}
	return carpeta;
}

/** Un puerto libre de verdad: se le pide uno al sistema. */
export async function puertoLibre(): Promise<number> {
	const servidor = createServer();
	await new Promise<void>((resolver) => servidor.listen(0, "127.0.0.1", () => resolver()));
	const puerto = (servidor.address() as AddressInfo).port;
	await new Promise<void>((resolver) => servidor.close(() => resolver()));
	return puerto;
}

const esperar = (ms: number) => new Promise<void>((resolver) => setTimeout(resolver, ms));

type Proceso = { nombre: string; hijo: ChildProcess; registro: string };

function arrancarProceso(nombre: string, argumentos: string[], cwd: string, env: Record<string, string>, registro: string): Proceso {
	const ruta = join(registro, `${nombre}.log`);
	const descriptor = openSync(ruta, "a");
	const hijo = spawn(process.execPath, argumentos, {
		cwd,
		env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: registro, LANG: "C.UTF-8", ...env },
		stdio: ["ignore", descriptor, descriptor]
	});
	return { nombre, hijo, registro: ruta };
}

async function pararProceso(proceso: Proceso): Promise<void> {
	const { hijo } = proceso;
	if (hijo.exitCode !== null || hijo.signalCode !== null) return;
	hijo.kill("SIGTERM");
	const fin = Date.now() + 10_000;
	while (Date.now() < fin) {
		if (hijo.exitCode !== null || hijo.signalCode !== null) return;
		await esperar(100);
	}
	hijo.kill("SIGKILL");
}

async function esperarSalud(proceso: Proceso, url: string): Promise<void> {
	const fin = Date.now() + 60_000;
	for (;;) {
		if (proceso.hijo.exitCode !== null) {
			throw new Error(`«${proceso.nombre}» se paró: ${readFileSync(proceso.registro, "utf8").slice(-1500)}`);
		}
		try {
			const respuesta = await fetch(url, { signal: AbortSignal.timeout(2000) });
			if (respuesta.status === 200 || respuesta.status === 401) return;
		} catch {
			// todavía no
		}
		if (Date.now() > fin) throw new Error(`«${proceso.nombre}» no contestó en ${url}`);
		await esperar(250);
	}
}

/** Un mensaje de correo de juguete. */
export function mensajeDeJuguete(datos: { asunto: string; cuerpo: string; id: string; de?: string; para?: string; html?: boolean }): string {
	const cabeceras = [
		"MIME-Version: 1.0",
		`Content-Type: ${datos.html ? "text/html" : "text/plain"}; charset="utf-8"`,
		`From: ${datos.de ?? "Ana <ana@ejemplo.com>"}`,
		`To: ${datos.para ?? "ana@ejemplo.com"}`,
		`Subject: ${datos.asunto}`,
		`Date: ${new Date().toUTCString()}`,
		`Message-ID: <${datos.id}>`
	];
	return `${cabeceras.join("\r\n")}\r\n\r\n${datos.cuerpo}\r\n`;
}

export type Agente = { id: string; clave: string; permisos: string };

type JuguetesDeCorreo = {
	imap: { puerto: number; nuevo: (datos: { cuenta: string; carpeta: string; fuente: string; flags?: string[] }) => number; cerrar: () => Promise<void> };
	smtp: { puerto: number; recibidos: Array<{ de: string; para: string[]; fuente: string }>; cerrar: () => Promise<void> };
};

export type Instalacion = {
	/** La puerta, en `http://127.0.0.1:<puerto>`. */
	url: string;
	temporal: string;
	juguetes: JuguetesDeCorreo;
	/** Un agente nuevo con estos permisos, emparejado como lo haría el dueño: código de un solo uso desde su sesión. */
	crearAgente: (nombre: string, permisos: string[]) => Promise<Agente>;
	/** El dueño revoca un dispositivo (vale en la petición siguiente). */
	revocar: (id: string) => Promise<void>;
	/** Cambia los permisos de un agente: no existe en la puerta, así que se revoca y se empareja otro. */
	registroDe: (pieza: "puerta" | "correo" | "archivos" | "memoria") => string;
	parar: () => Promise<void>;
};

/** Levanta las cuatro piezas con sus juguetes de fuera y deja al dueño con la sesión abierta. */
export async function levantarInstalacion(piezas: string): Promise<Instalacion> {
	const temporal = mkdtempSync(join(tmpdir(), "atenea-mcp-real-"));
	const claves = join(temporal, "claves");
	const datos = join(temporal, "datos");
	const registro = join(temporal, "registro");
	for (const carpeta of [claves, datos, registro]) mkdirSync(carpeta, { recursive: true });

	const puertos = {
		puerta: await puertoLibre(),
		correo: await puertoLibre(),
		archivos: await puertoLibre(),
		memoria: await puertoLibre(),
		memoriaMcp: await puertoLibre()
	};
	const clave = (nombre: string): string => {
		const ruta = join(claves, `${nombre}.clave`);
		writeFileSync(ruta, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
		chmodSync(ruta, 0o600);
		return ruta;
	};
	const rutaClave = { correo: clave("correo"), archivos: clave("archivos"), memoria: clave("memoria") };

	// Los juguetes de fuera: los del propio repo de Correo.
	const importar = async (nombre: string) => import(pathToFileURL(join(piezas, "correo", "servidor", "prueba", nombre)).href);
	const imapModulo = await importar("imap-juguete.mjs");
	const smtpModulo = await importar("smtp-juguete.mjs");
	const contrasena = "contrasena-de-juguete";
	const imap = await imapModulo.levantarImapJuguete({
		cuentas: [
			{
				usuario: "ana@ejemplo.com",
				contrasena,
				carpetas: {
					INBOX: {
						uidValidez: 1,
						mensajes: [
							{
								fuente: mensajeDeJuguete({ asunto: "La tasa de la matrícula", cuerpo: "Hola: te paso la tasa de la matrícula del curso. Un saludo.", id: "tasa-0001@ejemplo.com" }),
								flags: []
							},
							{
								fuente: mensajeDeJuguete({ asunto: "Quedamos el viernes", cuerpo: "¿Quedamos el viernes para estudiar?", id: "viernes-0001@ejemplo.com", de: "Luis <luis@ejemplo.com>" }),
								flags: []
							},
							{
								fuente: mensajeDeJuguete({ asunto: "Cena del grupo", cuerpo: "¿Quién se apunta a la cena del grupo?", id: "grupo-0001@ejemplo.com", de: "Marta <marta@ejemplo.com>", para: "ana@ejemplo.com, pedro@ejemplo.com" }),
								flags: []
							},
							{
								fuente: mensajeDeJuguete({ asunto: "El presupuesto del trimestre", cuerpo: "<html><body><p>El presupuesto va en el adjunto.</p></body></html>", id: "presupuesto-0001@ejemplo.com", html: true }),
								flags: []
							}
						]
					},
					Sent: { uidValidez: 1, mensajes: [] },
					Drafts: { uidValidez: 1, mensajes: [] },
					Trash: { uidValidez: 1, mensajes: [] },
					Archive: { uidValidez: 1, mensajes: [] }
				}
			}
		]
	});
	const smtp = await smtpModulo.levantarSmtpJuguete({ usuarios: { [`ana@ejemplo.com:${contrasena}`]: true } });

	// Correo: sus datos, el catálogo de cuentas y el secreto de la cuenta.
	const datosCorreo = join(datos, "correo");
	mkdirSync(join(datosCorreo, "secretos"), { recursive: true, mode: 0o700 });
	writeFileSync(join(datosCorreo, "secretos", "cuenta-ana.clave"), contrasena, { mode: 0o600 });
	const catalogo = join(datosCorreo, "cuentas.json");
	writeFileSync(
		catalogo,
		JSON.stringify({
			version: 1,
			cuentas: [
				{
					id: "aaaa0001",
					correo: "ana@ejemplo.com",
					tipo: "imap",
					nombre: "Ana (IMAP de juguete)",
					remitentes: [{ name: "Ana", address: "ana@ejemplo.com" }],
					config: {
						imap: { host: "127.0.0.1", puerto: imap.puerto, tls: false, usuario: "ana@ejemplo.com", clave: { fichero: "cuenta-ana.clave" } },
						smtp: { host: "127.0.0.1", puerto: smtp.puerto, tls: false, exigirTls: false }
					}
				}
			]
		}),
		{ mode: 0o600 }
	);

	// Archivos.
	const datosArchivos = join(datos, "archivos");
	mkdirSync(join(datosArchivos, "archivos"), { recursive: true });
	mkdirSync(join(datosArchivos, "indice"), { recursive: true });

	// La memoria: un repo de notas de juguete y su config con la escucha de Atenea.
	const datosMemoria = join(datos, "memoria");
	const repo = join(datosMemoria, "repo");
	mkdirSync(repo, { recursive: true });
	await sembrarNotas(repo);
	const configMemoria = join(datosMemoria, "config.toml");
	writeFileSync(
		configMemoria,
		[
			`data_dir = "${datosMemoria}"`,
			'branch = "main"',
			'author_domain = "ejemplo.com"',
			'log_level = "info"',
			"",
			"[listen]",
			'address = "127.0.0.1"',
			`port = ${puertos.memoriaMcp}`,
			"",
			"[atenea]",
			`key_file = "${rutaClave.memoria}"`,
			'address = "127.0.0.1"',
			`port = ${puertos.memoria}`,
			""
		].join("\n")
	);

	// La puerta.
	const datosPuerta = join(datos, "puerta");
	mkdirSync(datosPuerta, { recursive: true });
	const configPuerta = join(datosPuerta, "puerta.json");
	writeFileSync(
		configPuerta,
		JSON.stringify({
			escucha: "127.0.0.1",
			puerto: puertos.puerta,
			datos: datosPuerta,
			origen: ORIGEN,
			apps: [
				{ nombre: "correo", url: `http://127.0.0.1:${puertos.correo}`, claveArchivo: rutaClave.correo },
				{ nombre: "archivos", url: `http://127.0.0.1:${puertos.archivos}`, claveArchivo: rutaClave.archivos, rutasPublicas: ["/api/v1/archivos/compartido/*", "/archivos/compartido/*"] },
				{ nombre: "memoria", url: `http://127.0.0.1:${puertos.memoria}`, claveArchivo: rutaClave.memoria }
			]
		})
	);

	const procesos: Proceso[] = [];
	const parar = async () => {
		for (const proceso of [...procesos].reverse()) await pararProceso(proceso);
		await imap.cerrar().catch(() => {});
		await smtp.cerrar().catch(() => {});
		rmSync(temporal, { recursive: true, force: true });
	};
	try {
		procesos.push(arrancarProceso("memoria", ["bin/cli-memoria.mjs", "serve", "--config", configMemoria], join(piezas, "memoria"), {}, registro));
		procesos.push(
			arrancarProceso("correo", ["servidor.mjs"], join(piezas, "correo", "servidor"), {
				ATENEA_CORREO_DATOS: datosCorreo,
				ATENEA_CORREO_CUENTAS: catalogo,
				ATENEA_CLAVE_PUERTA: rutaClave.correo,
				ATENEA_CORREO_PUERTO: String(puertos.correo),
				ATENEA_CORREO_HOST: "127.0.0.1",
				ATENEA_URL: ORIGEN,
				ATENEA_CORREO_CADA_IMAP: "1000",
				ATENEA_CORREO_RETENCION: "0"
			}, registro)
		);
		procesos.push(
			arrancarProceso("archivos", ["--disable-warning=ExperimentalWarning", "src/principal.mjs"], join(piezas, "archivos", "servidor"), {
				ATENEA_ARCHIVOS_RAIZ: join(datosArchivos, "archivos"),
				ATENEA_ARCHIVOS_INDICE: join(datosArchivos, "indice", "index.sqlite"),
				ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO: rutaClave.archivos,
				ATENEA_ARCHIVOS_PUERTO: String(puertos.archivos),
				ATENEA_ARCHIVOS_ESCUCHA: "127.0.0.1",
				ATENEA_ARCHIVOS_URL_PUBLICA: ORIGEN
			}, registro)
		);
		procesos.push(arrancarProceso("puerta", ["puerta/dist/main.js"], join(piezas, "puerta"), { ATENEA_CONFIG: configPuerta }, registro));

		const porNombre = (nombre: string) => procesos.find((proceso) => proceso.nombre === nombre) as Proceso;
		await esperarSalud(porNombre("memoria"), `http://127.0.0.1:${puertos.memoria}/salud`);
		await esperarSalud(porNombre("correo"), `http://127.0.0.1:${puertos.correo}/salud`);
		await esperarSalud(porNombre("archivos"), `http://127.0.0.1:${puertos.archivos}/salud`);
		await esperarSalud(porNombre("puerta"), `http://127.0.0.1:${puertos.puerta}/salud`);

		const url = `http://127.0.0.1:${puertos.puerta}`;
		const dueno = await registrarDueno(url, join(piezas, "puerta"), readFileSync(porNombre("puerta").registro, "utf8"));
		const cabecerasDueno = { cookie: dueno.cookie, "sec-fetch-site": "same-origin", "content-type": "application/json" };

		return {
			url,
			temporal,
			juguetes: { imap, smtp } as JuguetesDeCorreo,
			async crearAgente(nombre, permisos) {
				const pareja = await fetch(`${url}/api/v1/dispositivos/parejas`, {
					method: "POST",
					headers: cabecerasDueno,
					body: JSON.stringify({ tipo: "agente", permisos })
				});
				if (pareja.status !== 201) throw new Error(`no pude crear la pareja: ${await pareja.text()}`);
				const { codigo } = (await pareja.json()) as { codigo: string };
				const emparejado = await fetch(`${url}/api/v1/dispositivos/emparejar`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ codigo, nombre })
				});
				if (emparejado.status !== 200 && emparejado.status !== 201) throw new Error(`no pude emparejar: ${await emparejado.text()}`);
				const cuerpo = (await emparejado.json()) as { clave: string; dispositivo?: { id: string }; id?: string; permisos?: string | string[] };
				return { id: cuerpo.dispositivo?.id ?? cuerpo.id ?? "", clave: cuerpo.clave, permisos: permisos.join(",") };
			},
			async revocar(id) {
				const respuesta = await fetch(`${url}/api/v1/dispositivos/${id}`, { method: "DELETE", headers: cabecerasDueno });
				if (!respuesta.ok) throw new Error(`no pude revocar: ${respuesta.status} ${await respuesta.text()}`);
			},
			registroDe: (pieza) => readFileSync(porNombre(pieza).registro, "utf8"),
			parar
		};
	} catch (error) {
		await parar();
		throw error;
	}
}

/** El dueño con su passkey de juguete, por el camino de verdad: el código del primer arranque, las opciones y la atestación. */
async function registrarDueno(url: string, carpetaPuerta: string, registroPuerta: string): Promise<{ cookie: string }> {
	const codigo = /([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})/.exec(registroPuerta)?.[1];
	if (!codigo) throw new Error(`la puerta no dijo el código del primer arranque:\n${registroPuerta.slice(-600)}`);
	// El autenticador de juguete de las pruebas de la puerta (compilado con ella): hace lo que haría un navegador.
	const modulo = await import(pathToFileURL(join(carpetaPuerta, "puerta", "dist", "pruebas", "autenticador.js")).href);
	const autenticador = modulo.crearAutenticador({ rpId: "atenea.ejemplo.com", origen: ORIGEN });
	const opciones = await fetch(`${url}/auth/registro/opciones`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ codigo })
	});
	if (opciones.status !== 200) throw new Error(`la puerta no dio opciones de registro: ${await opciones.text()}`);
	const { opciones: opcionesWebauthn, desafio } = (await opciones.json()) as { opciones: Record<string, unknown>; desafio: string };
	const verificacion = await fetch(`${url}/auth/registro/verificar`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ desafio, codigo, credencial: autenticador.registrar(opcionesWebauthn) })
	});
	if (verificacion.status !== 200) throw new Error(`la puerta no registró la passkey: ${await verificacion.text()}`);
	const puesta = verificacion.headers.getSetCookie().find((cookie) => cookie.startsWith("atenea_sesion="));
	if (!puesta) throw new Error("no vino la cookie de sesión");
	return { cookie: puesta.split(";")[0] as string };
}

/** La memoria necesita un repo de notas que ya exista: uno de juguete, con `memory.toml` y cuatro notas. */
async function sembrarNotas(repo: string): Promise<void> {
	const { execFileSync } = await import("node:child_process");
	const git = (...argumentos: string[]) => execFileSync("git", argumentos, { cwd: repo, stdio: "pipe" });
	git("init", "--quiet", "--initial-branch=main");
	git("config", "user.name", "Semilla");
	git("config", "user.email", "semilla@ejemplo.com");
	const archivos: Record<string, string> = {
		"memory.toml": '[folders]\nallowed = ["yo", "personas", "temas", "proyectos", "archivo"]\narchive = "archivo"\nindex_full = ["yo"]\n\n[notes]\nsuperseded_field = "sustituida_por"\n',
		"yo/yo.md": "---\nname: Yo\ndescription: Quién soy y lo que llevo\n---\n# Yo\n\nPersona de ejemplo de la instalación de juguete. La tasa de la matrícula la miro en la nota de la universidad.\n",
		"temas/universidad.md": "---\nname: Universidad\ndescription: La carrera y la tasa de la matrícula\n---\n# Universidad\n\nLa tasa de la matrícula del curso se paga en octubre.\n",
		"proyectos/atenea.md": "---\nname: Atenea\ndescription: Lo que llevo de la suite\n---\n# Atenea\n\nLa memoria es una capa invisible: los agentes la escriben cuando se les pide.\n",
		"personas/ana.md": "---\nname: Ana\ndescription: Amiga de la facultad\n---\n# Ana\n\nNos escribimos por correo; la tasa de la matrícula la comentamos en una nota.\n"
	};
	for (const [ruta, contenido] of Object.entries(archivos)) {
		const absoluta = join(repo, ...ruta.split("/"));
		mkdirSync(join(absoluta, ".."), { recursive: true });
		writeFileSync(absoluta, contenido);
	}
	git("add", "-A");
	git("commit", "--quiet", "-m", "Notas de juguete");
}
