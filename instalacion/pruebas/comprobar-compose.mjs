// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Comprueba lo que deja el docker-compose.yml de verdad (`docker compose config --format json`) contra los cuatro
// servidores reales: que cada pieza se construye con el Dockerfile de su repo, que cada una lee **sus** variables (las de
// `atenea-correo`, `atenea-archivos` y `atenea-memoria`, y las de `puerta/src/config.ts`) y no las genéricas que ninguno
// mira, que cada app tiene su propia clave compartida, que la puerta monta su `puerta.json` con las tres apps y la memoria
// su `config.toml` con la tabla `[atenea]`, que solo la puerta se publica y solo en 127.0.0.1, que las apps viven en la
// red interna y no salen a internet, y que los contenedores no van con privilegios de más.
//
// Se usa desde `pruebas/compose-config.sh` (con el compose resuelto) y desde `pruebas/mutaciones-compose.mjs` (que le mete
// fallos a ese mismo compose y comprueba que esta comprobación los ve: si no los viera, no valdría para nada).

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const PIEZAS = ["puerta", "correo", "archivos", "memoria"];

/** El puerto con el que cada servidor escucha a la puerta (contrato §3). */
export const PUERTOS = { puerta: 8790, correo: 8791, archivos: 8792, memoria: 8781 };

/** Dónde publica cada repo su Dockerfile (lo que el compose tiene que apuntar). */
export const DOCKERFILES = {
	puerta: "puerta/Dockerfile",
	correo: "Dockerfile",
	archivos: "servidor/Dockerfile",
	memoria: "Dockerfile"
};

/** La carpeta de datos de cada pieza, dentro de su contenedor. */
export const DATOS = {
	puerta: "/var/lib/atenea-puerta",
	correo: "/var/lib/atenea-correo",
	archivos: "/var/lib/atenea-archivos",
	memoria: "/var/lib/cli-memoria"
};

/** El secreto (y el archivo) de la clave compartida de cada app. La puerta los recibe los tres. */
export const CLAVES = { correo: "clave_correo", archivos: "clave_archivos", memoria: "clave_memoria" };

/** La red de salida de cada pieza que la necesita (contrato §3: solo la puerta publica; el correo habla con IMAP/SMTP). */
export const SALIDAS = { puerta: "salida-puerta", correo: "salida-correo" };

/**
 * Las variables que lee cada servidor de verdad. Las de la puerta, de `puerta/src/config.ts`; las del correo, de
 * `servidor/servidor.mjs`; las de archivos, de `servidor/src/config.mjs`; la memoria no se configura por variables (su
 * `config.toml` es el que manda), solo `HOME`.
 */
export const ENTORNO = {
	puerta: [
		"ATENEA_CONFIG",
		"ATENEA_PUERTO",
		"ATENEA_ESCUCHA",
		"ATENEA_DATOS",
		"ATENEA_ORIGEN",
		"ATENEA_ORIGEN_API",
		"ATENEA_RUTA_PUERTA",
		"ATENEA_CONFIAR_PROXY"
	],
	correo: ["ATENEA_CORREO_PUERTO", "ATENEA_CORREO_HOST", "ATENEA_CORREO_DATOS", "ATENEA_CLAVE_PUERTA", "ATENEA_URL"],
	archivos: [
		"ATENEA_ARCHIVOS_PUERTO",
		"ATENEA_ARCHIVOS_ESCUCHA",
		"ATENEA_ARCHIVOS_RAIZ",
		"ATENEA_ARCHIVOS_INDICE",
		"ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO",
		"ATENEA_ARCHIVOS_URL_PUBLICA",
		"ATENEA_ARCHIVOS_MAX_TROZO_MB"
	],
	memoria: ["HOME"]
};

/** Los nombres de variables de la instalación vieja que ninguno de los cuatro servidores lee. */
const VARIABLES_INVENTADAS = [
	"ATENEA_CLAVE_COMPARTIDA",
	"ATENEA_CLAVE_COMPARTIDA_ARCHIVO",
	"ATENEA_CONFIA_EN_PROXY",
	"ATENEA_CORREO_URL",
	"ATENEA_ARCHIVOS_URL",
	"ATENEA_MEMORIA_URL",
	"ATENEA_URL_PUBLICA",
	"ATENEA_DATOS_APP"
];

/** Los nombres de variables que serían un secreto en claro. */
const NOMBRE_DE_SECRETO = /CLAVE|SECRETO|TOKEN|CONTRASE|PASSWORD|PASSWD/i;

const entorno = (servicio) => servicio?.environment ?? {};
const redes = (servicio) => Object.keys(servicio?.networks ?? {});
const volumenes = (servicio) => servicio?.volumes ?? [];
const fuentes = (servicio) => (servicio?.secrets ?? []).map((secreto) => secreto.source ?? secreto);

/** El `puerta.json` que monta la puerta y el `memoria.toml` que monta la memoria, leídos del disco. */
function leerMontaje(servicio, destino) {
	const montaje = volumenes(servicio).find((volumen) => (volumen.target ?? volumen) === destino);
	if (!montaje) return undefined;
	const origen = montaje.source ?? (typeof montaje === "string" ? montaje.split(":")[0] : undefined);
	return origen ? { ruta: origen, contenido: readFileSync(origen, "utf8") } : { ruta: "", contenido: "" };
}

/** Los `[seccion]` y `clave = valor` de un TOML sencillo (el de la memoria), sin dependencias. */
function leerToml(texto) {
	const secciones = {};
	let actual = secciones;
	for (const linea of texto.split("\n")) {
		const limpia = linea.replace(/#.*$/, "").trim();
		if (!limpia) continue;
		const tabla = /^\[([^\]]+)\]$/.exec(limpia);
		if (tabla) {
			actual = secciones[tabla[1]] ??= {};
			continue;
		}
		const par = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(limpia);
		if (par) actual[par[1]] = par[2].replace(/^"(.*)"$/, "$1");
	}
	return secciones;
}

/**
 * Lo que tiene que cumplir el compose ya resuelto.
 * `opciones.secretos` es la carpeta donde están las claves (para comprobar la ruta exacta y que los archivos están);
 * `opciones.dominio` es el dominio que se espera (el de `.env.ejemplo`); `opciones.apns` es el compose con la .p8.
 */
export function comprobar(datos, opciones = {}) {
	const fallos = [];
	const mirar = (condicion, queja) => {
		if (!condicion) fallos.push(queja);
	};
	const servicios = datos.services ?? {};
	const secretos = opciones.secretos ?? resolve("secretos");
	const dominio = opciones.dominio ?? servicios.puerta?.environment?.ATENEA_DOMINIO ?? "";
	// El de la API y la ruta de la página de la puerta (contrato v0.7): sin decirlos, los de un solo dominio.
	const dominioApi = opciones.dominioApi || dominio;
	const rutaPuerta = opciones.rutaPuerta || "/";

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

		// Sus variables y no otras: las que lee su servidor, ni una de la instalación vieja que nadie mira.
		for (const clave of ENTORNO[pieza]) mirar(env[clave] !== undefined, `${pieza}: falta ${clave}`);
		for (const clave of Object.keys(env)) {
			mirar(
				!VARIABLES_INVENTADAS.includes(clave),
				`${pieza}: «${clave}» no la lee ninguno de los cuatro servidores (la puerta lee ATENEA_CONFIG, ATENEA_ORIGEN y ATENEA_CONFIAR_PROXY)`
			);
			mirar(ENTORNO[pieza].includes(clave), `${pieza}: «${clave}» no es una variable de su servidor`);
			mirar(
				!(NOMBRE_DE_SECRETO.test(clave) && !/ARCHIVO$|_FILE$|PUERTA$|FIRMA_ARCHIVO$/.test(clave)),
				`${pieza}: «${clave}» parece un secreto en una variable del entorno; tiene que ir en un archivo (contrato §9)`
			);
			mirar(String(env[clave]).length < 65 || !/^[0-9a-f]{64}$/i.test(String(env[clave])), `${pieza}: «${clave}» lleva una clave en claro`);
		}

		// Cada app tiene su clave, y la puerta las tres; ninguna se llama «compartida» (contrato §4.4).
		const suyos = fuentes(servicio);
		mirar(!suyos.includes("clave_compartida"), `${pieza}: sigue con la clave única «clave_compartida»`);
		if (pieza === "puerta") {
			for (const clave of Object.values(CLAVES)) mirar(suyos.includes(clave), `puerta: falta el secreto ${clave}: firma con la clave de cada app`);
		} else {
			mirar(suyos.length === 1 && suyos[0] === CLAVES[pieza], `${pieza}: tiene que recibir solo su clave (${CLAVES[pieza]}), y recibe ${suyos.join(", ") || "ninguna"}`);
		}

		// Los datos, en su volumen: el único montaje de escritura.
		const montajes = volumenes(servicio);
		mirar(
			montajes.some((volumen) => volumen.type === "volume" && volumen.target === DATOS[pieza]),
			`${pieza}: los datos van a ${DATOS[pieza]} en un volumen (van a ${JSON.stringify(montajes.map((m) => m.target ?? m))})`
		);
		for (const montaje of montajes) {
			const destino = montaje.target ?? montaje;
			const esDatos = montaje.type === "volume" && destino === DATOS[pieza];
			// La configuración (el `puerta.json` y el `config.toml` de la memoria) va de solo lectura y en su ruta exacta.
			const esConfiguracion =
				(pieza === "puerta" && destino === "/etc/atenea/puerta.json") ||
				(pieza === "memoria" && destino === "/etc/cli-memoria/config.toml");
			mirar(esDatos || (esConfiguracion && montaje.read_only === true), `${pieza}: monta ${destino} (${montaje.type ?? "?"}): solo su volumen de datos y, si acaso, su configuración de solo lectura`);
		}

		// Donde escucha de verdad cada servidor.
		if (pieza === "puerta") mirar(env.ATENEA_ESCUCHA === "0.0.0.0", `puerta: dentro del contenedor tiene que escuchar en 0.0.0.0 (es ${env.ATENEA_ESCUCHA})`);
		if (pieza === "correo") mirar(env.ATENEA_CORREO_HOST === "0.0.0.0", `correo: ATENEA_CORREO_HOST ${env.ATENEA_CORREO_HOST}`);
		if (pieza === "archivos") mirar(env.ATENEA_ARCHIVOS_ESCUCHA === "0.0.0.0", `archivos: ATENEA_ARCHIVOS_ESCUCHA ${env.ATENEA_ARCHIVOS_ESCUCHA}`);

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

	// La puerta: el archivo, el origen, el proxy y los puertos que apunta cada app (contrato §9).
	const envPuerta = entorno(puerta);
	mirar(envPuerta.ATENEA_CONFIG === "/etc/atenea/puerta.json", `la puerta no lee su configuración de /etc/atenea/puerta.json (${envPuerta.ATENEA_CONFIG})`);
	mirar(envPuerta.ATENEA_ORIGEN === `https://${dominio}`, `la puerta no lleva el origen (ATENEA_ORIGEN: ${envPuerta.ATENEA_ORIGEN})`);
	mirar(envPuerta.ATENEA_ORIGEN_API === `https://${dominioApi}`, `la puerta: el origen de la API es «${envPuerta.ATENEA_ORIGEN_API}» y tiene que ser https://${dominioApi}`);
	mirar(envPuerta.ATENEA_RUTA_PUERTA === rutaPuerta, `la puerta: ATENEA_RUTA_PUERTA «${envPuerta.ATENEA_RUTA_PUERTA}» y tiene que ser ${rutaPuerta}`);
	mirar(envPuerta.ATENEA_CONFIAR_PROXY === "1", "la puerta tiene que confiar en el proxy de delante (ATENEA_CONFIAR_PROXY)");
	mirar(envPuerta.ATENEA_PUERTO === String(PUERTOS.puerta), `la puerta: ATENEA_PUERTO ${envPuerta.ATENEA_PUERTO}`);
	mirar(envPuerta.ATENEA_DATOS === DATOS.puerta, `la puerta: ATENEA_DATOS ${envPuerta.ATENEA_DATOS}`);
	const despuesDe = Object.keys(puerta.depends_on ?? {});
	mirar(
		["correo", "archivos", "memoria"].every((pieza) => despuesDe.includes(pieza)),
		`la puerta tiene que arrancar después de las apps (depends_on: ${despuesDe.join(", ")})`
	);

	// El `puerta.json`: las tres apps, cada una con su URL, su `claveArchivo` y sus rutas públicas (contrato §3 y §4.4).
	const configuracion = leerMontaje(puerta, "/etc/atenea/puerta.json");
	mirar(Boolean(configuracion), "la puerta no monta su puerta.json");
	if (configuracion) {
		mirar(existsSync(configuracion.ruta), `no está el puerta.json en ${configuracion.ruta}`);
		let json;
		try {
			json = JSON.parse(configuracion.contenido);
		} catch (error) {
			mirar(false, `el puerta.json no es JSON válido: ${error.message}`);
		}
		const apps = Array.isArray(json?.apps) ? json.apps : [];
		mirar(apps.length === 3, `el puerta.json tiene ${apps.length} apps: van las tres (correo, archivos y memoria)`);
		for (const pieza of ["correo", "archivos", "memoria"]) {
			const app = apps.find((candidata) => candidata?.nombre === pieza);
			mirar(Boolean(app), `el puerta.json no tiene la app «${pieza}»`);
			if (!app) continue;
			mirar(app.url === `http://${pieza}:${PUERTOS[pieza]}`, `el puerta.json apunta a ${pieza} en «${app.url}» y es http://${pieza}:${PUERTOS[pieza]}`);
			mirar(app.claveArchivo === `/run/secrets/${CLAVES[pieza]}`, `el puerta.json: la clave de ${pieza} es «${app.claveArchivo}» y tiene que ser /run/secrets/${CLAVES[pieza]}`);
		}
		const rutas = (pieza) => (apps.find((candidata) => candidata?.nombre === pieza)?.rutasPublicas ?? []).map((ruta) => (typeof ruta === "string" ? { ruta, metodos: ["GET", "HEAD"] } : ruta));
		const vuelta = rutas("correo").find((ruta) => ruta.ruta === "/api/v1/correo/oauth/volver");
		mirar(Boolean(vuelta), "el puerta.json: falta la vuelta del OAuth del correo (/api/v1/correo/oauth/volver)");
		// Con dos dominios, la vuelta la abre el navegador del dueño desde la web (v0.7); los enlaces compartidos, por la API.
		mirar(vuelta?.origen === "web", "el puerta.json: la vuelta del OAuth va por el origen de la web («origen»: «web»)");
		mirar(
			rutas("archivos").every((ruta) => (ruta.origen ?? "api") === "api"),
			"el puerta.json: los enlaces compartidos de archivos van por la API, que no tiene la cookie"
		);
		const compartido = rutas("archivos").find((ruta) => ruta.ruta === "/api/v1/archivos/compartido/*");
		mirar(Boolean(compartido), "el puerta.json: falta /api/v1/archivos/compartido/*");
		if (compartido) {
			for (const metodo of ["GET", "HEAD", "PUT"]) {
				mirar((compartido.metodos ?? []).includes(metodo), `el puerta.json: el enlace de archivos tiene que admitir ${metodo}`);
			}
		}
		// La web de archivos sirve los mismos enlaces por su prefijo (como `puerta/puerta.ejemplo.json`).
		mirar(
			rutas("archivos").some((ruta) => ruta.ruta === "/archivos/compartido/*"),
			"el puerta.json: falta /archivos/compartido/* (los enlaces por la web de archivos)"
		);
		mirar(rutas("memoria").length === 0, "el puerta.json: la memoria no tiene rutas públicas (no tiene web)");
	}

	// Las apps: cada una con sus variables y su puerto, y con las URLs públicas de verdad.
	mirar(entorno(servicios.correo).ATENEA_CORREO_PUERTO === String(PUERTOS.correo), `correo: ATENEA_CORREO_PUERTO ${entorno(servicios.correo).ATENEA_CORREO_PUERTO}`);
	mirar(entorno(servicios.correo).ATENEA_CORREO_DATOS === DATOS.correo, `correo: ATENEA_CORREO_DATOS ${entorno(servicios.correo).ATENEA_CORREO_DATOS}`);
	mirar(entorno(servicios.correo).ATENEA_CLAVE_PUERTA === "/run/secrets/clave_correo", `correo: ATENEA_CLAVE_PUERTA ${entorno(servicios.correo).ATENEA_CLAVE_PUERTA}`);
	mirar(entorno(servicios.correo).ATENEA_URL === `https://${dominio}`, `correo: ATENEA_URL ${entorno(servicios.correo).ATENEA_URL}`);

	const envArchivos = entorno(servicios.archivos);
	mirar(envArchivos.ATENEA_ARCHIVOS_PUERTO === String(PUERTOS.archivos), `archivos: ATENEA_ARCHIVOS_PUERTO ${envArchivos.ATENEA_ARCHIVOS_PUERTO}`);
	mirar(envArchivos.ATENEA_ARCHIVOS_RAIZ === `${DATOS.archivos}/archivos`, `archivos: ATENEA_ARCHIVOS_RAIZ ${envArchivos.ATENEA_ARCHIVOS_RAIZ}`);
	mirar(envArchivos.ATENEA_ARCHIVOS_INDICE === `${DATOS.archivos}/indice/index.sqlite`, `archivos: ATENEA_ARCHIVOS_INDICE ${envArchivos.ATENEA_ARCHIVOS_INDICE}`);
	mirar(envArchivos.ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO === "/run/secrets/clave_archivos", `archivos: ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO ${envArchivos.ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO}`);
	mirar(envArchivos.ATENEA_ARCHIVOS_URL_PUBLICA === `https://${dominioApi}`, `archivos: ATENEA_ARCHIVOS_URL_PUBLICA ${envArchivos.ATENEA_ARCHIVOS_URL_PUBLICA} (los enlaces van por la API, https://${dominioApi})`);
	// El tope de la puerta son 25 MB (contrato §5): un trozo mayor no pasaría nunca por ella.
	const trozo = Number(envArchivos.ATENEA_ARCHIVOS_MAX_TROZO_MB);
	mirar(Number.isFinite(trozo) && trozo > 0 && trozo <= 25, `archivos: ATENEA_ARCHIVOS_MAX_TROZO_MB ${envArchivos.ATENEA_ARCHIVOS_MAX_TROZO_MB} (tiene que caber en los 25 MB de la puerta)`);

	// La memoria: su `config.toml` con `[atenea]` (sin esa tabla no arranca la escucha de Atenea).
	const toml = leerMontaje(servicios.memoria, "/etc/cli-memoria/config.toml");
	mirar(Boolean(toml), "la memoria no monta su /etc/cli-memoria/config.toml");
	if (toml) {
		mirar(existsSync(toml.ruta), `no está el config.toml de la memoria en ${toml.ruta}`);
		const doc = leerToml(toml.contenido);
		mirar(doc.data_dir === DATOS.memoria, `memoria: data_dir «${doc.data_dir}» y tiene que ser ${DATOS.memoria}`);
		mirar(Boolean(doc.listen?.address) && Boolean(doc.listen?.port), "memoria: falta la tabla [listen] (address y port)");
		mirar(Boolean(doc.atenea), "memoria: falta la tabla [atenea]: sin ella no arranca la escucha de Atenea");
		if (doc.atenea) {
			mirar(doc.atenea.key_file === "/run/secrets/clave_memoria", `memoria: atenea.key_file «${doc.atenea.key_file}» y es /run/secrets/clave_memoria`);
			mirar(doc.atenea.address === "0.0.0.0", `memoria: atenea.address «${doc.atenea.address}» (la puerta está en otro contenedor)`);
			mirar(doc.atenea.port === String(PUERTOS.memoria), `memoria: atenea.port «${doc.atenea.port}» y es ${PUERTOS.memoria}`);
		}
	}

	// Los archivos de las claves: las tres, cada una en su sitio y con lo suyo dentro (el compose no avisa de que falten).
	const claves = [];
	for (const [pieza, nombre] of Object.entries(CLAVES)) {
		const ruta = datos.secrets?.[nombre]?.file;
		mirar(ruta === join(secretos, nombre.replace("_", "-")), `el secreto ${nombre} apunta a «${ruta}» y tiene que ser «${join(secretos, nombre.replace("_", "-"))}»`);
		if (ruta) mirar(existsSync(ruta), `no está la clave ${nombre} en ${ruta}: ejecuta ./generar-secretos.sh`);
		if (ruta && existsSync(ruta)) {
			const contenido = readFileSync(ruta, "utf8").trim();
			mirar(contenido.length >= 32, `la clave ${nombre} es demasiado corta (${contenido.length} caracteres)`);
			mirar(!JSON.stringify(datos.services ?? {}).includes(contenido), `la clave ${nombre} aparece escrita en el compose (tiene que ir solo en el archivo del secreto)`);
			claves.push(contenido);
		}
	}
	mirar(new Set(claves).size === claves.length, "las tres claves tienen que ser distintas: una por app (contrato §4.4)");

	// Los avisos de APNs: en el compose base, ni la variable ni el montaje; en el de APNs, los dos y solo el archivo.
	mirar(envPuerta.ATENEA_APNS_CLAVE === undefined && envPuerta.ATENEA_APNS_CLAVE_ARCHIVO === undefined, "el compose base no puede pedir la .p8 de APNs: sin ella la puerta no arrancaría");
	mirar(!volumenes(puerta).some((montaje) => (montaje.target ?? montaje).startsWith("/run/secretos")), "el compose base no monta la carpeta de secretos");
	if (opciones.apns) {
		const envApns = entorno(opciones.apns.services?.puerta);
		const montajes = volumenes(opciones.apns.services?.puerta)
			.map((volumen) => volumen.target ?? volumen)
			.filter((destino) => destino.startsWith("/run/secretos"));
		mirar(envApns.ATENEA_APNS_CLAVE === "/run/secretos/apns-clave.p8", "el compose de APNs no le pasa la ruta de la .p8 a la puerta (ATENEA_APNS_CLAVE)");
		mirar(JSON.stringify(montajes) === JSON.stringify(["/run/secretos/apns-clave.p8"]), `el de APNs monta ${JSON.stringify(montajes)}: solo la .p8`);
		const deSecretos = volumenes(opciones.apns.services?.puerta)
			.map((volumen) => volumen.source ?? "")
			.filter((fuente) => fuente.includes("secretos"));
		mirar(deSecretos.every((fuente) => fuente.endsWith("apns-clave.p8")), `el de APNs monta más cosas de las que debe (${deSecretos.join(", ")})`);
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
		dominioApi: process.argv.find((arg) => arg.startsWith("--dominio-api="))?.slice("--dominio-api=".length),
		rutaPuerta: process.argv.find((arg) => arg.startsWith("--ruta-puerta="))?.slice("--ruta-puerta=".length),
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
	console.log("  cada app con sus variables (ATENEA_CORREO_*, ATENEA_ARCHIVOS_*, el config.toml de la memoria)");
	console.log("  una clave por app (clave_correo, clave_archivos, clave_memoria), solo como secreto de Docker");
	console.log("  la puerta con su puerta.json (tres apps, claveArchivo y rutasPublicas) y ATENEA_CONFIAR_PROXY");
	console.log("  sin privilegios: sin capacidades (ni añadidas), sin espacios de nombres del anfitrión, de solo lectura,");
	console.log("  con su volumen de datos, su configuración de solo lectura, /tmp en tmpfs y healthcheck");
}
