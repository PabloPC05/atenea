// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El compose de verdad, estropeado a propósito: cada mutación es uno de los fallos que la auditoría encontró (variables que
// ningún servidor lee, una sola clave para todo, sin `puerta.json`, sin la tabla `[atenea]` de la memoria, el Dockerfile del
// correo en el sitio viejo…). Si `comprobar()` no ve alguna, la prueba del compose no vale para nada.
//
// Se usa desde `pruebas/compose-config.sh`, con el compose ya resuelto y la comprobación de verdad en verde.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { comprobar } from "./comprobar-compose.mjs";

/** Un clon profundo del compose resuelto, para estropear una copia sin tocar la buena. */
const copia = (datos) => JSON.parse(JSON.stringify(datos));

/** El montaje de la configuración de una pieza, si lo tiene. */
const montaje = (datos, pieza, destino) =>
	(datos.services[pieza].volumes ?? []).find((volumen) => (volumen.target ?? volumen) === destino);

/** Cada mutación: qué se estropea y por qué `comprobar` tiene que verlo. */
const MUTACIONES = [
	{
		nombre: "un contenedor en modo privilegiado",
		que: "archivos con privileged: true",
		mutar: (datos) => {
			datos.services.archivos.privileged = true;
		}
	},
	{
		nombre: "un contenedor como root",
		que: "memoria con user: 0:0",
		mutar: (datos) => {
			datos.services.memoria.user = "0:0";
		}
	},
	{
		nombre: "sin cap_drop",
		que: "el correo con las capacidades por defecto",
		mutar: (datos) => {
			delete datos.services.correo.cap_drop;
		}
	},
	{
		nombre: "con el sistema de archivos escribible",
		que: "la puerta sin read_only",
		mutar: (datos) => {
			datos.services.puerta.read_only = false;
		}
	},
	{
		nombre: "con una tercera pieza en la red de salida",
		que: "archivos en salida-puerta",
		mutar: (datos) => {
			datos.services.archivos.networks["salida-puerta"] = null;
		}
	},
	{
		nombre: "con una clave en el entorno",
		que: "el correo con ATENEA_CLAVE_CORREO en claro",
		mutar: (datos) => {
			datos.services.correo.environment.ATENEA_CLAVE_CORREO = "la-clave-en-crudo";
		}
	},
	{
		nombre: "con una clave metida en otra variable cualquiera",
		que: "la memoria con CLAVE=…",
		mutar: (datos) => {
			datos.services.memoria.environment.CLAVE = "a".repeat(64);
		}
	},
	{
		nombre: "con el secreto de una app apuntando a otro sitio",
		que: "secrets.clave_correo.file → /tmp/otro/clave-correo",
		mutar: (datos) => {
			datos.secrets.clave_correo.file = "/tmp/otro/clave-correo";
		}
	},
	{
		nombre: "sin los archivos de las claves",
		que: "la carpeta de secretos apunta a donde no hay nada",
		mutar: () => {},
		opciones: { secretos: "/no/existe/atenea" }
	},
	{
		nombre: "con la clave única de la instalación vieja",
		que: "una sola clave_compartida para las cuatro piezas",
		mutar: (datos) => {
			datos.secrets = { clave_compartida: { file: datos.secrets.clave_correo.file } };
			for (const pieza of ["puerta", "correo", "archivos", "memoria"]) datos.services[pieza].secrets = [{ source: "clave_compartida" }];
		}
	},
	{
		nombre: "con la puerta sin las claves de las apps",
		que: "la puerta solo con clave_correo",
		mutar: (datos) => {
			datos.services.puerta.secrets = [{ source: "clave_correo" }];
		}
	},
	{
		nombre: "con el enlace de archivos solo por la API",
		que: "el puerta.json sin /archivos/compartido/* (los enlaces por la web de archivos)",
		mutarArchivo: (datos, carpeta) => {
			const montaje = datos.services.puerta.volumes.find((volumen) => (volumen.target ?? volumen) === "/etc/atenea/puerta.json");
			const json = JSON.parse(readFileSync(montaje.source, "utf8"));
			const archivos = json.apps.find((app) => app.nombre === "archivos");
			archivos.rutasPublicas = archivos.rutasPublicas.filter(
				(ruta) => (typeof ruta === "string" ? ruta : ruta.ruta) !== "/archivos/compartido/*"
			);
			montaje.source = join(carpeta, "puerta.json");
			writeFileSync(montaje.source, JSON.stringify(json));
		}
	},
	{
		nombre: "con el puerto de una app distinto del que usa la puerta",
		que: "el correo en el 9999",
		mutar: (datos) => {
			datos.services.correo.environment.ATENEA_CORREO_PUERTO = "9999";
		}
	},
	{
		nombre: "con las variables genéricas que nadie lee",
		que: "el correo con ATENEA_PUERTO/ATENEA_DATOS en vez de las suyas",
		mutar: (datos) => {
			datos.services.correo.environment.ATENEA_PUERTO = "8791";
			datos.services.correo.environment.ATENEA_DATOS = "/var/lib/atenea-correo";
		}
	},
	{
		nombre: "con el proxy viejo en la puerta",
		que: "ATENEA_CONFIA_EN_PROXY en vez de ATENEA_CONFIAR_PROXY",
		mutar: (datos) => {
			delete datos.services.puerta.environment.ATENEA_CONFIAR_PROXY;
			datos.services.puerta.environment.ATENEA_CONFIA_EN_PROXY = "1";
		}
	},
	{
		nombre: "con las URLs de las apps en la puerta",
		que: "ATENEA_CORREO_URL en el entorno (la puerta las lee del puerta.json)",
		mutar: (datos) => {
			datos.services.puerta.environment.ATENEA_CORREO_URL = "http://correo:8791";
		}
	},
	{
		nombre: "sin el puerta.json montado",
		que: "la puerta sin /etc/atenea/puerta.json",
		mutar: (datos) => {
			datos.services.puerta.volumes = datos.services.puerta.volumes.filter(
				(volumen) => (volumen.target ?? volumen) !== "/etc/atenea/puerta.json"
			);
		}
	},
	{
		nombre: "con el puerta.json montado en otro sitio",
		que: "la puerta con su configuración en /etc/atenea/otra.json",
		mutar: (datos) => {
			montaje(datos, "puerta", "/etc/atenea/puerta.json").target = "/etc/atenea/otra.json";
		}
	},
	{
		nombre: "con el puerta.json escribible",
		que: "el puerta.json montado sin read_only",
		mutar: (datos) => {
			montaje(datos, "puerta", "/etc/atenea/puerta.json").read_only = false;
		}
	},
	{
		nombre: "con la memoria sin su config.toml",
		que: "la memoria sin /etc/cli-memoria/config.toml (sin [atenea] no arranca su escucha)",
		mutar: (datos) => {
			datos.services.memoria.volumes = datos.services.memoria.volumes.filter(
				(volumen) => (volumen.target ?? volumen) !== "/etc/cli-memoria/config.toml"
			);
		}
	},
	{
		nombre: "con el config.toml de la memoria en otro sitio",
		que: "la memoria con su configuración en /etc/cli-memoria/otro.toml",
		mutar: (datos) => {
			montaje(datos, "memoria", "/etc/cli-memoria/config.toml").target = "/etc/cli-memoria/otro.toml";
		}
	},
	{
		nombre: "con el tope de trozo de los archivos por encima de la puerta",
		que: "ATENEA_ARCHIVOS_MAX_TROZO_MB=64 (la puerta corta en 25 MB)",
		mutar: (datos) => {
			datos.services.archivos.environment.ATENEA_ARCHIVOS_MAX_TROZO_MB = "64";
		}
	},
	{
		nombre: "con la puerta publicada en todas las interfaces",
		que: "0.0.0.0:8790",
		mutar: (datos) => {
			datos.services.puerta.ports[0].host_ip = "0.0.0.0";
		}
	},
	{
		nombre: "con una app que publica su puerto",
		que: "memoria publicada en 8781",
		mutar: (datos) => {
			datos.services.memoria.ports = [{ mode: "ingress", target: 8781, published: "8781", protocol: "tcp" }];
		}
	},
	{
		nombre: "con un Dockerfile que no es el de su repo",
		que: "la puerta con un Dockerfile en la raíz",
		mutar: (datos) => {
			datos.services.puerta.build.dockerfile = "Dockerfile";
		}
	},
	{
		nombre: "con el Dockerfile del correo donde no está",
		que: "el correo con servidor/Dockerfile (su Dockerfile está en la raíz)",
		mutar: (datos) => {
			datos.services.correo.build.dockerfile = "servidor/Dockerfile";
		}
	},
	{
		nombre: "con el contexto del repo donde no está",
		que: "el correo como ../atenea-correo",
		mutar: (datos) => {
			datos.services.correo.build.context = new URL("../atenea-correo", pathToFileURL(`${process.cwd()}/`)).pathname;
		}
	},
	{
		nombre: "sin healthcheck",
		que: "la memoria sin healthcheck",
		mutar: (datos) => {
			delete datos.services.memoria.healthcheck;
		}
	},
	{
		nombre: "sin arrancar después de las apps",
		que: "la puerta sin depends_on",
		mutar: (datos) => {
			delete datos.services.puerta.depends_on;
		}
	},
	{
		nombre: "con la red interna abierta",
		que: "interna sin internal: true",
		mutar: (datos) => {
			datos.networks.interna.internal = false;
		}
	},
	{
		nombre: "con la .p8 en el compose base",
		que: "la puerta con ATENEA_APNS_CLAVE",
		mutar: (datos) => {
			datos.services.puerta.environment.ATENEA_APNS_CLAVE = "/run/secretos/apns-clave.p8";
		}
	},
	{
		nombre: "sin el origen de la API en la puerta",
		que: "ATENEA_ORIGEN_API vacío (contrato v0.7)",
		mutar: (datos) => {
			delete datos.services.puerta.environment.ATENEA_ORIGEN_API;
		}
	},
	{
		nombre: "con la API en un dominio que no es el suyo",
		que: "ATENEA_ORIGEN_API en otro dominio",
		mutar: (datos) => {
			datos.services.puerta.environment.ATENEA_ORIGEN_API = "https://otro.ejemplo.com";
		}
	},
	{
		nombre: "con la página de la puerta en otra ruta",
		que: "ATENEA_RUTA_PUERTA que no es la que se pidió",
		mutar: (datos) => {
			datos.services.puerta.environment.ATENEA_RUTA_PUERTA = "/otra/";
		}
	},
	{
		nombre: "con la vuelta del OAuth por la API",
		que: "el puerta.json con la vuelta del OAuth sin «origen»: «web»",
		mutarArchivo: (datos, carpeta) => {
			const montaje = datos.services.puerta.volumes.find((volumen) => (volumen.target ?? volumen) === "/etc/atenea/puerta.json");
			const json = JSON.parse(readFileSync(montaje.source, "utf8"));
			const correo = json.apps.find((app) => app.nombre === "correo");
			correo.rutasPublicas = ["/api/v1/correo/oauth/volver"];
			montaje.source = join(carpeta, "puerta.json");
			writeFileSync(montaje.source, JSON.stringify(json));
		}
	},
	{
		nombre: "con los enlaces compartidos por la web",
		que: "el puerta.json con /archivos/compartido/* en el origen de la web (donde está la cookie)",
		mutarArchivo: (datos, carpeta) => {
			const montaje = datos.services.puerta.volumes.find((volumen) => (volumen.target ?? volumen) === "/etc/atenea/puerta.json");
			const json = JSON.parse(readFileSync(montaje.source, "utf8"));
			const archivos = json.apps.find((app) => app.nombre === "archivos");
			archivos.rutasPublicas = archivos.rutasPublicas.map((ruta) =>
				typeof ruta === "string" ? { ruta, origen: "web" } : { ...ruta, origen: "web" }
			);
			montaje.source = join(carpeta, "puerta.json");
			writeFileSync(montaje.source, JSON.stringify(json));
		}
	},
	{
		nombre: "con los enlaces de archivos en el dominio de la web",
		que: "ATENEA_ARCHIVOS_URL_PUBLICA con el dominio de la web y no el de la API",
		soloConDosDominios: true,
		mutar: (datos) => {
			const origen = datos.services.puerta.environment.ATENEA_ORIGEN;
			datos.services.archivos.environment.ATENEA_ARCHIVOS_URL_PUBLICA = origen;
		}
	},
	{
		nombre: "con la vuelta del OAuth del correo en el dominio de la API",
		que: "ATENEA_URL del correo con el dominio de la API",
		soloConDosDominios: true,
		mutar: (datos) => {
			datos.services.correo.environment.ATENEA_URL = datos.services.puerta.environment.ATENEA_ORIGEN_API;
		}
	},
	{
		nombre: "sin el origen en la puerta",
		que: "ATENEA_ORIGEN vacío",
		mutar: (datos) => {
			delete datos.services.puerta.environment.ATENEA_ORIGEN;
		}
	},
	{
		nombre: "con el escucha en 127.0.0.1 dentro del contenedor",
		que: "archivos escuchando solo en su loopback (la puerta no lo alcanzaría)",
		mutar: (datos) => {
			datos.services.archivos.environment.ATENEA_ARCHIVOS_ESCUCHA = "127.0.0.1";
		}
	},
	{
		nombre: "con el correo escuchando en su loopback",
		que: "ATENEA_CORREO_HOST=127.0.0.1",
		mutar: (datos) => {
			datos.services.correo.environment.ATENEA_CORREO_HOST = "127.0.0.1";
		}
	},
	{
		nombre: "con una capacidad de más",
		que: "archivos con cap_add: [SYS_ADMIN] (cap_drop: [ALL] no sirve de nada así)",
		mutar: (datos) => {
			datos.services.archivos.cap_add = ["SYS_ADMIN"];
		}
	},
	{
		nombre: "con el socket de Docker montado",
		que: "la puerta con /var/run/docker.sock (eso es el anfitrión entero)",
		mutar: (datos) => {
			datos.services.puerta.volumes.push({ type: "bind", source: "/var/run/docker.sock", target: "/var/run/docker.sock", bind: {} });
		}
	},
	{
		nombre: "con el PID del anfitrión",
		que: "el correo con pid: host",
		mutar: (datos) => {
			datos.services.correo.pid = "host";
		}
	},
	{
		nombre: "con el IPC del anfitrión",
		que: "la memoria con ipc: host",
		mutar: (datos) => {
			datos.services.memoria.ipc = "host";
		}
	},
	{
		nombre: "con /etc montado en una app",
		que: "archivos con /etc montado de solo lectura",
		mutar: (datos) => {
			datos.services.archivos.volumes.push({ type: "bind", source: "/etc", target: "/etc", read_only: true, bind: {} });
		}
	}
];

/** Pasa el compose resuelto por todas las mutaciones y devuelve las que la comprobación no ha visto. */
export function probar(datos, opciones = {}) {
	const ciegas = [];
	const dosDominios = Boolean(opciones.dominioApi) && opciones.dominioApi !== opciones.dominio;
	const aplicables = MUTACIONES.filter((mutacion) => dosDominios || !mutacion.soloConDosDominios);
	for (const mutacion of aplicables) {
		const mutado = copia(datos);
		mutacion.mutar?.(mutado);
		let carpeta;
		if (mutacion.mutarArchivo) {
			carpeta = mkdtempSync(join(tmpdir(), "atenea-mutacion-"));
			mutacion.mutarArchivo(mutado, carpeta);
		}
		const resultado = comprobar(mutado, { ...opciones, ...(mutacion.opciones ?? {}) });
		if (carpeta) rmSync(carpeta, { recursive: true, force: true });
		if (resultado.fallos.length === 0) ciegas.push(`${mutacion.nombre} (${mutacion.que})`);
	}
	return { ciegas, mutaciones: aplicables.length };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const datos = JSON.parse(readFileSync(0, "utf8"));
	const secretos = process.argv.find((arg) => arg.startsWith("--secretos="))?.slice("--secretos=".length);
	const dominio = process.argv.find((arg) => arg.startsWith("--dominio="))?.slice("--dominio=".length);
	const dominioApi = process.argv.find((arg) => arg.startsWith("--dominio-api="))?.slice("--dominio-api=".length);
	const rutaPuerta = process.argv.find((arg) => arg.startsWith("--ruta-puerta="))?.slice("--ruta-puerta=".length);
	const { ciegas, mutaciones } = probar(datos, { secretos, dominio, dominioApi, rutaPuerta });
	if (ciegas.length) {
		console.error("la comprobación del compose no ve estos fallos (no valdría de nada):");
		for (const ciega of ciegas) console.error(`  - ${ciega}`);
		process.exit(1);
	}
	console.log(
		`la comprobación del compose rechaza las ${mutaciones} mutaciones (privilegios, capacidades, espacios de nombres, montajes, root, salidas, claves en claro, claves por app, variables inventadas, puerta.json, config.toml, Dockerfiles, puertos, healthchecks)`
	);
}
