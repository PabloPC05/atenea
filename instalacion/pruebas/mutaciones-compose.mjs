// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// El compose de verdad, estropeado a propósito: cada mutación es uno de los fallos que la auditoría encontró en la prueba
// anterior (que los daba todos por buenos). Si `comprobar()` no ve alguna, la prueba del compose no vale para nada.
//
// Se usa desde `pruebas/compose-config.sh`, con el compose ya resuelto y la comprobación de verdad en verde.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { comprobar } from "./comprobar-compose.mjs";

/** Un clon profundo del compose resuelto, para estropear una copia sin tocar la buena. */
const copia = (datos) => JSON.parse(JSON.stringify(datos));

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
		nombre: "con la clave compartida en el entorno",
		que: "el correo con ATENEA_CLAVE_COMPARTIDA en claro",
		mutar: (datos) => {
			datos.services.correo.environment.ATENEA_CLAVE_COMPARTIDA = "la-clave-en-crudo";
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
		nombre: "con el secreto apuntando a otro sitio",
		que: "secrets.clave_compartida.file → /tmp/otro/clave-compartida",
		mutar: (datos) => {
			datos.secrets.clave_compartida.file = "/tmp/otro/clave-compartida";
		}
	},
	{
		nombre: "sin el archivo de la clave",
		que: "la carpeta de secretos apunta a donde no hay nada",
		mutar: () => {},
		opciones: { secretos: "/no/existe/atenea" }
	},
	{
		nombre: "con el puerto de una app distinto del que usa la puerta",
		que: "el correo en el 9999",
		mutar: (datos) => {
			datos.services.correo.environment.ATENEA_PUERTO = "9999";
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
		que: "la puerta con ATENEA_APNS_CLAVE_ARCHIVO",
		mutar: (datos) => {
			datos.services.puerta.environment.ATENEA_APNS_CLAVE_ARCHIVO = "/run/secretos/apns-clave.p8";
		}
	},
	{
		nombre: "sin el dominio en la puerta",
		que: "ATENEA_DOMINIO vacío",
		mutar: (datos) => {
			delete datos.services.puerta.environment.ATENEA_DOMINIO;
		}
	},
	{
		nombre: "con el escucha en 127.0.0.1 dentro del contenedor",
		que: "archivos escuchando solo en su loopback (la puerta no lo alcanzaría)",
		mutar: (datos) => {
			datos.services.archivos.environment.ATENEA_ESCUCHA = "127.0.0.1";
		}
	},
	// Los cinco vecinos de lo de arriba que la comprobación no miraba (los vio la comprobación del PR, no la auditoría).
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
	for (const mutacion of MUTACIONES) {
		const mutado = copia(datos);
		mutacion.mutar(mutado);
		const resultado = comprobar(mutado, { ...opciones, ...(mutacion.opciones ?? {}) });
		if (resultado.fallos.length === 0) ciegas.push(`${mutacion.nombre} (${mutacion.que})`);
	}
	return { ciegas, mutaciones: MUTACIONES.length };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const datos = JSON.parse(readFileSync(0, "utf8"));
	const secretos = process.argv.find((arg) => arg.startsWith("--secretos="))?.slice("--secretos=".length);
	const dominio = process.argv.find((arg) => arg.startsWith("--dominio="))?.slice("--dominio=".length);
	const { ciegas, mutaciones } = probar(datos, { secretos, dominio });
	if (ciegas.length) {
		console.error("la comprobación del compose no ve estos fallos (no valdría de nada):");
		for (const ciega of ciegas) console.error(`  - ${ciega}`);
		process.exit(1);
	}
	console.log(
		`la comprobación del compose rechaza las ${mutaciones} mutaciones (privilegios, capacidades, espacios de nombres, montajes, root, salidas, clave en claro, Dockerfiles, puertos, healthchecks)`
	);
}
