// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Comprueba lo que deja el docker-compose.yml de verdad (`docker compose config --format json`): que solo la puerta se
// publica y solo en 127.0.0.1, que las apps viven en la red interna y no salen a internet, que cada pieza se construye con
// el Dockerfile de su repo, que la clave compartida viaja como secreto y nunca en una variable, que los contenedores no van
// con privilegios de más (ni capacidades añadidas, ni espacios de nombres del anfitrión, ni montajes que no sean su volumen)
// y que los puertos de cada app coinciden con los que la puerta les da.
//
// Se usa desde `pruebas/compose-config.sh` (con el compose resuelto) y desde `pruebas/mutaciones-compose.mjs` (que le mete
// fallos a ese mismo compose y comprueba que esta comprobación los ve: si no los viera, no valdría para nada).

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const PIEZAS = ["puerta", "correo", "archivos", "memoria"];
export const PUERTOS = { puerta: 8790, correo: 8791, archivos: 8792, memoria: 8781 };

/** Dónde publica cada repo su Dockerfile (lo que el compose tiene que apuntar). */
export const DOCKERFILES = {
	puerta: "puerta/Dockerfile",
	correo: "servidor/Dockerfile",
	archivos: "servidor/Dockerfile",
	memoria: "Dockerfile"
};

/** La red de salida de cada pieza que la necesita (contrato §3: solo la puerta publica; el correo habla con IMAP/SMTP). */
export const SALIDAS = { puerta: "salida-puerta", correo: "salida-correo" };

/** Los nombres de variables que serían un secreto en claro. */
const NOMBRE_DE_SECRETO = /CLAVE|SECRETO|TOKEN|CONTRASE|PASSWORD|PASSWD/i;

const entorno = (servicio) => servicio?.environment ?? {};
const redes = (servicio) => Object.keys(servicio?.networks ?? {});
const volumenes = (servicio) => (servicio?.volumes ?? []).map((volumen) => volumen.target ?? volumen);

/**
 * Lo que tiene que cumplir el compose ya resuelto.
 * `opciones.secretos` es la carpeta donde está la clave (para comprobar la ruta exacta y que el archivo está);
 * `opciones.dominio` es el dominio que se espera (el de `.env.ejemplo`); `opciones.apns` es el compose con la .p8.
 */
export function comprobar(datos, opciones = {}) {
	const fallos = [];
	const mirar = (condicion, queja) => {
		if (!condicion) fallos.push(queja);
	};
	const servicios = datos.services ?? {};
	const secretos = opciones.secretos ?? resolve("secretos");
	const dominio = opciones.dominio ?? entorno(servicios.puerta).ATENEA_DOMINIO ?? "";

	// El dominio: el que diga el .env (no uno fijado aquí), y con forma de dominio.
	mirar(typeof dominio === "string" && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(dominio), `el dominio no parece un dominio: «${dominio}»`);
	mirar(!/^https?:|\/$/.test(dominio ?? ""), `el dominio no lleva esquema ni barra final: «${dominio}»`);

	for (const pieza of PIEZAS) {
		const servicio = servicios[pieza];
		mirar(Boolean(servicio), `falta el servicio ${pieza}`);
		if (!servicio) continue;
		const env = entorno(servicio);

		// Se construye desde su repo, con el Dockerfile que publica (no uno inventado aquí).
		mirar(Boolean(servicio.build?.context), `${pieza}: se tiene que construir desde su repo`);
		mirar(
			servicio.build?.dockerfile === DOCKERFILES[pieza],
			`${pieza}: su Dockerfile es «${servicio.build?.dockerfile}» y tiene que ser «${DOCKERFILES[pieza]}»`
		);
		const contexto = resolve(servicio.build?.context ?? ".");
		const esperado = pieza === "puerta" ? resolve("..") : resolve(`../../atenea-${pieza}`);
		mirar(contexto === esperado, `${pieza}: el contexto es ${contexto} y tiene que ser ${esperado}`);

		// La clave compartida, como secreto y nunca en el entorno (contrato §9).
		const nombresDeSecreto = (servicio.secrets ?? []).map((secreto) => secreto.source ?? secreto);
		mirar(nombresDeSecreto.includes("clave_compartida"), `${pieza}: falta la clave compartida como secreto`);
		mirar(env.ATENEA_CLAVE_COMPARTIDA_ARCHIVO === "/run/secrets/clave_compartida", `${pieza}: tiene que leer la clave del archivo del secreto`);
		for (const [nombre, valor] of Object.entries(env)) {
			mirar(
				!(NOMBRE_DE_SECRETO.test(nombre) && !/_ARCHIVO$/.test(nombre)),
				`${pieza}: «${nombre}» parece un secreto en una variable del entorno; tiene que ir en un archivo (contrato §9)`
			);
			mirar(String(valor).length < 65 || !/^[0-9a-f]{64}$/i.test(String(valor)), `${pieza}: «${nombre}» lleva una clave en claro`);
		}

		// Datos en su volumen y convenciones del contrato.
		mirar(volumenes(servicio).includes(`/var/lib/atenea-${pieza}`), `${pieza}: los datos van a /var/lib/atenea-${pieza} (van a ${volumenes(servicio).join(", ")})`);
		// Y nada más: el único montaje es ese volumen, y es un volumen de Docker. Un `bind` del anfitrión
		// (/var/run/docker.sock, /etc, la carpeta de alguien) es la puerta de atrás, y `read_only` no lo tapa.
		for (const montaje of servicio.volumes ?? []) {
			mirar(
				montaje.type === "volume" && montaje.target === `/var/lib/atenea-${pieza}`,
				`${pieza}: monta ${montaje.target ?? montaje} (${montaje.type ?? "?"}) y solo le toca el volumen de sus datos (/var/lib/atenea-${pieza})`
			);
		}
		mirar(env.ATENEA_PUERTO === String(PUERTOS[pieza]), `${pieza}: ATENEA_PUERTO ${env.ATENEA_PUERTO} (tiene que ser ${PUERTOS[pieza]})`);
		mirar(env.ATENEA_ESCUCHA === "0.0.0.0", `${pieza}: dentro del contenedor tiene que escuchar en 0.0.0.0 (es ${env.ATENEA_ESCUCHA})`);
		mirar(env.ATENEA_DATOS === `/var/lib/atenea-${pieza}`, `${pieza}: ATENEA_DATOS ${env.ATENEA_DATOS}`);
		mirar(env.ATENEA_URL_PUBLICA === `https://${dominio}`, `${pieza}: ATENEA_URL_PUBLICA ${env.ATENEA_URL_PUBLICA}`);
		mirar(servicio.restart === "unless-stopped", `${pieza}: tiene que reiniciarse solo`);

		// Nada de privilegios de más: como root con las capacidades por defecto, no.
		mirar(servicio.privileged !== true, `${pieza}: no puede ir en modo privilegiado`);
		mirar(servicio.read_only === true, `${pieza}: el sistema de archivos tiene que ser de solo lectura`);
		mirar((servicio.cap_drop ?? []).includes("ALL"), `${pieza}: falta cap_drop: [ALL]`);
		// `cap_drop: [ALL]` no vale de nada si después se añade una capacidad, y los espacios de nombres del anfitrión (o
		// su red) se saltan lo demás: sin capacidades, sin ganarlas y sin compartir nada de eso.
		mirar((servicio.cap_add ?? []).length === 0, `${pieza}: no puede añadir capacidades (cap_add: ${(servicio.cap_add ?? []).join(", ")})`);
		for (const espacio of ["pid", "ipc", "uts", "network_mode"]) {
			mirar(servicio[espacio] === undefined, `${pieza}: no puede compartir el espacio de nombres del anfitrión (${espacio}: ${servicio[espacio]})`);
		}
		mirar((servicio.security_opt ?? []).some((opcion) => opcion.startsWith("no-new-privileges")), `${pieza}: falta no-new-privileges`);
		mirar((servicio.tmpfs ?? []).some((montaje) => montaje === "/tmp" || montaje.startsWith("/tmp:")), `${pieza}: /tmp tiene que ser un tmpfs (el resto es de solo lectura)`);
		mirar(!servicio.user || !/^(0|root)(:|$)/.test(servicio.user), `${pieza}: no puede correr como root («${servicio.user}»)`);
		mirar(Boolean(servicio.healthcheck?.test), `${pieza}: falta el healthcheck (si no, docker compose ps dice «hecho» con la app en bucle)`);

		// Redes: todas en la interna; solo la puerta y el correo salen, y cada una por su red.
		mirar(redes(servicio).includes("interna"), `${pieza}: falta en la red interna`);
		const salidas = redes(servicio).filter((red) => red !== "interna");
		if (SALIDAS[pieza]) mirar(salidas.includes(SALIDAS[pieza]), `${pieza}: necesita su red de salida (${SALIDAS[pieza]})`);
		else mirar(salidas.length === 0, `${pieza}: no necesita salir a internet (está en ${salidas.join(", ")})`);
	}

	// Lo único que se ve desde fuera: la puerta, y solo en 127.0.0.1.
	const puerta = servicios.puerta ?? {};
	const publicados = (puerta.ports ?? []).map((puerto) => `${puerto.host_ip}:${puerto.published}:${puerto.target}`);
	mirar(publicados.length === 1, `la puerta publica ${publicados.length} puertos: ${publicados.join(", ")}`);
	mirar(publicados[0] === "127.0.0.1:8790:8790", `la puerta tiene que publicar solo 127.0.0.1:8790 (publica ${publicados.join(", ")})`);
	for (const pieza of PIEZAS.filter((una) => una !== "puerta")) {
		mirar((servicios[pieza]?.ports ?? []).length === 0, `${pieza}: no puede publicar puertos`);
	}

	mirar(datos.networks?.interna?.internal === true, "la red interna tiene que ser interna (las apps no salen ni entran por ella)");

	// Cada red de salida, con un solo servicio: un fallo en uno no da pie a saltar al otro.
	const ocupadas = {};
	for (const pieza of PIEZAS) for (const red of redes(servicios[pieza])) if (red !== "interna") (ocupadas[red] ??= []).push(pieza);
	for (const [red, quienes] of Object.entries(ocupadas)) {
		mirar(quienes.length === 1, `la red de salida «${red}» la comparten ${quienes.join(" y ")} (movimiento lateral)`);
	}

	// La puerta apunta a las apps por el puerto que cada una dice tener.
	const envPuerta = entorno(puerta);
	for (const pieza of ["correo", "archivos", "memoria"]) {
		const url = envPuerta[`ATENEA_${pieza.toUpperCase()}_URL`];
		const esperada = `http://${pieza}:${PUERTOS[pieza]}`;
		mirar(url === esperada, `la puerta apunta a ${pieza} en «${url}» y su contenedor dice ${PUERTOS[pieza]} (tiene que ser ${esperada})`);
	}
	mirar(envPuerta.ATENEA_DOMINIO === dominio, `la puerta no lleva el dominio (${envPuerta.ATENEA_DOMINIO})`);
	mirar(envPuerta.ATENEA_CONFIA_EN_PROXY === "1", "la puerta tiene que confiar en el proxy de delante (ATENEA_CONFIA_EN_PROXY)");
	const despuesDe = Object.keys(puerta.depends_on ?? {});
	mirar(
		["correo", "archivos", "memoria"].every((pieza) => despuesDe.includes(pieza)),
		`la puerta tiene que arrancar después de las apps (depends_on: ${despuesDe.join(", ")})`
	);

	// El secreto: ruta exacta, y el archivo tiene que estar (el compose no avisa de que falte).
	const rutaClave = datos.secrets?.clave_compartida?.file;
	mirar(rutaClave === join(secretos, "clave-compartida"), `el secreto apunta a «${rutaClave}» y tiene que ser «${join(secretos, "clave-compartida")}»`);
	if (rutaClave) mirar(existsSync(rutaClave), `no está la clave compartida en ${rutaClave}: ejecuta ./generar-secretos.sh`);
	if (rutaClave && existsSync(rutaClave)) {
		const clave = readFileSync(rutaClave, "utf8").trim();
		const texto = JSON.stringify(datos.services ?? {});
		mirar(clave === "" || !texto.includes(clave), "la clave compartida aparece escrita en el compose (tiene que ir solo en el archivo del secreto)");
	}

	// Los avisos de APNs: en el compose base, ni la variable ni el montaje; en el de APNs, los dos y solo el archivo.
	mirar(envPuerta.ATENEA_APNS_CLAVE_ARCHIVO === undefined, "el compose base no puede pedir la .p8 de APNs: sin ella la puerta no arrancaría");
	mirar(!volumenes(puerta).some((destino) => destino.startsWith("/run/secretos")), "el compose base no monta la carpeta de secretos");
	if (opciones.apns) {
		const envApns = entorno(opciones.apns.services?.puerta);
		// Del compose con la .p8 solo se miran los montajes de /run/secretos (los datos del volumen están en los dos).
		const montajes = (opciones.apns.services?.puerta?.volumes ?? [])
			.map((volumen) => (volumen.target ?? volumen))
			.filter((destino) => destino.startsWith("/run/secretos"));
		mirar(envApns.ATENEA_APNS_CLAVE_ARCHIVO === "/run/secretos/apns-clave.p8", "el compose de APNs no le pasa la ruta de la .p8 a la puerta");
		mirar(JSON.stringify(montajes) === JSON.stringify(["/run/secretos/apns-clave.p8"]), `el de APNs monta ${JSON.stringify(montajes)}: solo la .p8`);
		const fuentes = (opciones.apns.services?.puerta?.volumes ?? [])
			.map((volumen) => volumen.source ?? "")
			.filter((fuente) => fuente.includes("secretos"));
		mirar(fuentes.every((fuente) => fuente.endsWith("apns-clave.p8")), `el de APNs monta más cosas de las que debe (${fuentes.join(", ")})`);
	}

	return { fallos, publicados, dominios: { dominio } };
}

// Como programa: lee el compose resuelto por la entrada estándar y (si se dice) el de APNs.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const datos = JSON.parse(readFileSync(0, "utf8"));
	const apns = process.argv.includes("--apns") ? JSON.parse(readFileSync(process.argv[process.argv.indexOf("--apns") + 1], "utf8")) : undefined;
	const { fallos, publicados } = comprobar(datos, {
		secretos: process.argv.find((arg) => arg.startsWith("--secretos="))?.slice("--secretos=".length),
		dominio: process.argv.find((arg) => arg.startsWith("--dominio="))?.slice("--dominio=".length),
		apns
	});
	if (fallos.length) {
		console.error("el docker-compose.yml no deja lo que tiene que dejar:");
		for (const fallo of fallos) console.error(`  - ${fallo}`);
		process.exit(1);
	}
	console.log("el docker-compose.yml es válido y deja lo que tiene que dejar:");
	console.log(`  servicios: ${PIEZAS.join(", ")} (cada uno con el Dockerfile de su repo)`);
	console.log(`  publicado: ${publicados.join(", ")} (lo único que se ve desde fuera)`);
	console.log("  red interna para las apps; cada salida con su servicio (puerta y correo)");
	console.log("  datos en /var/lib/atenea-<pieza>; la clave compartida, solo como secreto de Docker");
	console.log("  sin privilegios: sin capacidades (ni añadidas), sin espacios de nombres del anfitrión, de solo lectura,");
	console.log("  con su único volumen de datos, /tmp en tmpfs y healthcheck");
}
