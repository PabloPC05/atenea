// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Comprueba el módulo de NixOS de verdad: evalúa el sistema entero (el `toplevel`, que es lo que evalúa `nixos-rebuild`),
// mira `serviceConfig` pieza por pieza, lee la configuración que genera (el `puerta.json` de la puerta y el `config.toml`
// de la memoria) y comprueba que el módulo **rechaza** lo que tiene que rechazar.
//
// Lo que se mira es lo que leen los cuatro servidores de verdad: las variables del correo (`ATENEA_CORREO_*`), las de los
// archivos (`ATENEA_ARCHIVOS_*`), las de la puerta (`ATENEA_CONFIG`, `ATENEA_ORIGEN`, `ATENEA_CONFIAR_PROXY`) y la tabla
// `[atenea]` de la memoria; y una clave por app (`claveCorreoArchivo`, `claveArchivosArchivo`, `claveMemoriaArchivo`),
// nunca la `ATENEA_CLAVE_COMPARTIDA_ARCHIVO` genérica que ninguno lee.
//
// Los paquetes son falsos pero traen su binario (`bin/atenea-<pieza>`): así una ruta equivocada se nota en vez de quedar
// tapada por un paquete que no trae ese ejecutable.
//
//   ./pruebas/nix-eval.sh
//
// Necesita red la primera vez (nix descarga nixpkgs). No construye el sistema: solo lo evalúa y construye los cuatro
// paquetes falsos. No hace falta ninguna pieza de Atenea.

import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RAIZ = new URL("../", import.meta.url).pathname;
const PIEZAS = ["puerta", "correo", "archivos", "memoria"];
const PUERTOS = { puerta: "8790", correo: "8791", archivos: "8792", memoria: "8781" };
const DOMINIO = "atenea.ejemplo.com";
const DATOS = { puerta: "atenea-puerta", correo: "atenea-correo", archivos: "atenea-archivos", memoria: "cli-memoria" };

const temporales = [];
const fallos = [];
const mirar = (condicion, queja) => {
	if (!condicion) fallos.push(queja);
};

function temporal(nombre, contenido) {
	const carpeta = mkdtempSync(join(tmpdir(), "atenea-nix-"));
	temporales.push(carpeta);
	const ruta = join(carpeta, nombre);
	writeFileSync(ruta, contenido, { mode: 0o600 });
	return ruta;
}

/** `a = 1` → `{ a = 1; }`, que es lo que espera Nix. */
const comoConjunto = (argumentos) => (argumentos ? `{ ${argumentos.replace(/;\s*$/, "")}; }` : "{}");

/** La última línea útil de un fallo de nix (donde va el motivo de verdad). */
const motivo = (error) => {
	const salida = `${error.stdout ?? ""}${error.stderr ?? ""}`.trim();
	return salida.split("\n").filter((linea) => linea.trim() !== "").at(-1) ?? String(error.message ?? error);
};

const claveCorreo = temporal("clave-correo", "clave-de-prueba-del-correo\n");
const claveArchivos = temporal("clave-archivos", "clave-de-prueba-de-archivos\n");
const claveMemoria = temporal("clave-memoria", "clave-de-prueba-de-la-memoria\n");
const CLAVES = { correo: claveCorreo, archivos: claveArchivos, memoria: claveMemoria };

/** El entorno de nix, con las tres claves de la prueba. */
const entorno = {
	...process.env,
	ATENEA_PRUEBA_CLAVE_CORREO: claveCorreo,
	ATENEA_PRUEBA_CLAVE_ARCHIVOS: claveArchivos,
	ATENEA_PRUEBA_CLAVE_MEMORIA: claveMemoria
};

/** Una evaluación del sistema con los parámetros que se digan (JSON). */
function evaluar(que, argumentos = "") {
	const expr = `(import ./pruebas/sistema.nix ${comoConjunto(argumentos)}).${que}`;
	return JSON.parse(
		execFileSync("nix", ["eval", "--impure", "--json", "--expr", expr], {
			cwd: RAIZ,
			env: entorno,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"]
		})
	);
}

/** Construye algo del sistema de mentira (`paquetes`). */
function construir(que, argumentos = "") {
	const expr = `(import ./pruebas/sistema.nix ${comoConjunto(argumentos)}).${que}`;
	execFileSync("nix", ["build", "--impure", "--no-link", "--expr", expr], {
		cwd: RAIZ,
		env: entorno,
		stdio: ["ignore", "pipe", "pipe"]
	});
}

/** Una evaluación que **tiene** que fallar, y por el motivo que se diga. */
function evaluarQueFalla(descripcion, argumentos, patron) {
	const expr = `(import ./pruebas/sistema.nix ${comoConjunto(argumentos)}).resumen`;
	try {
		execFileSync("nix", ["eval", "--impure", "--json", "--expr", expr], {
			cwd: RAIZ,
			env: entorno,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"]
		});
		fallos.push(`${descripcion}: tenía que fallar y evaluó sin queja`);
	} catch (error) {
		mirar(patron.test(`${error.stdout ?? ""}${error.stderr ?? ""}`), `${descripcion}: falló, pero no por lo que tenía que fallar (${patron}): ${motivo(error)}`);
	}
}

let resumen = null;

function principal() {
	// 1. Los paquetes falsos se construyen de verdad.
	construir("paquetes");

	// 2. El sistema entero evalúa (esto es lo que rompía un usuario con dos puntos) y deja lo que el contrato pide.
	resumen = evaluar("resumen");

	mirar(/^\/nix\/store\/.+\.drv$/.test(resumen.toplevel), `el sistema no da un toplevel: ${resumen.toplevel}`);
	for (const pieza of PIEZAS) {
		mirar(resumen.servicios.includes(`atenea-${pieza}`), `falta el servicio atenea-${pieza}`);
		mirar(resumen.usuarios.includes(`atenea-${pieza}`), `falta el usuario atenea-${pieza}`);
		const gecos = resumen.descripciones[`atenea-${pieza}`] ?? "";
		mirar(!/[:]/.test(gecos), `el GECOS de atenea-${pieza} no puede llevar dos puntos: «${gecos}»`);
		mirar(/^Atenea /.test(gecos), `descripción rara del usuario atenea-${pieza}: «${gecos}»`);
	}

	const servicio = (pieza) => resumen.piezas[pieza] ?? {};

	/** Las credenciales que le tocan a una pieza: su clave y, en la puerta, las tres (y la .p8 si hay avisos). */
	const credencialesEsperadas = (pieza, { apns } = {}) =>
		pieza === "puerta"
			? [
					`clave-correo:${claveCorreo}`,
					`clave-archivos:${claveArchivos}`,
					`clave-memoria:${claveMemoria}`,
					...(apns ? [`apns-clave:${apns}`] : [])
				]
			: [`clave-${pieza}:${CLAVES[pieza]}`];

	for (const pieza of PIEZAS) {
		const datos = servicio(pieza);
		const donde = `atenea-${pieza}`;
		mirar(datos.usuario === donde, `${donde}: corre como ${datos.usuario}`);
		mirar(datos.grupo === donde, `${donde}: grupo ${datos.grupo}`);
		mirar(datos.carpeta === DATOS[pieza], `${donde}: carpeta de datos «${datos.carpeta}» y tiene que ser ${DATOS[pieza]}`);
		mirar(datos.modoCarpeta === "0700", `${donde}: la carpeta queda en ${datos.modoCarpeta}`);
		mirar(
			JSON.stringify(datos.credenciales) === JSON.stringify(credencialesEsperadas(pieza)),
			`${donde}: credenciales ${JSON.stringify(datos.credenciales)}`
		);
		mirar(datos.protectSystem === "strict", `${donde}: ProtectSystem ${datos.protectSystem}`);
		mirar(datos.protectHome === true, `${donde}: falta ProtectHome`);
		mirar(datos.noNewPrivileges === true, `${donde}: falta NoNewPrivileges`);
		mirar(datos.capabilityBoundingSet === "", `${donde}: CapabilityBoundingSet «${datos.capabilityBoundingSet}»`);

		// El binario al que apunta el servicio tiene que existir de verdad.
		const binario = resumen.binarios[pieza] ?? "";
		mirar(binario.endsWith(`/bin/atenea-${pieza}`), `${donde}: el binario es ${binario}`);
		mirar(!binario.includes("hello"), `${donde}: el binario apunta a un paquete que no trae atenea-${pieza}`);
		try {
			accessSync(binario, constants.X_OK);
		} catch {
			fallos.push(`${donde}: el binario ${binario} no existe o no se puede ejecutar`);
		}

		// Nada de la instalación vieja: ni la clave compartida genérica ni las variables que ningún servidor lee. La puerta sí
		// lee ATENEA_PUERTO/ATENEA_DATOS/ATENEA_ESCUCHA (son suyas, de `puerta/src/config.ts`); las tres apps, no.
		mirar(!("ATENEA_CLAVE_COMPARTIDA_ARCHIVO" in (datos.entorno ?? {})), `${donde}: sigue con ATENEA_CLAVE_COMPARTIDA_ARCHIVO, que ninguno de los cuatro lee`);
		const inventadas = pieza === "puerta" ? ["ATENEA_URL_PUBLICA"] : ["ATENEA_PUERTO", "ATENEA_DATOS", "ATENEA_ESCUCHA", "ATENEA_URL_PUBLICA"];
		for (const inventada of inventadas) {
			mirar(!(inventada in (datos.entorno ?? {})), `${donde}: «${inventada}» no la lee su servidor`);
		}
	}

	// La puerta: su configuración, su origen y el proxy.
	const puerta = servicio("puerta");
	mirar(puerta.entorno?.ATENEA_CONFIG?.startsWith("/nix/store/"), `la puerta no lleva su puerta.json (ATENEA_CONFIG: ${puerta.entorno?.ATENEA_CONFIG})`);
	mirar(puerta.entorno?.ATENEA_ORIGEN === `https://${DOMINIO}`, `ATENEA_ORIGEN ${puerta.entorno?.ATENEA_ORIGEN}`);
	// Con un solo dominio, la API es la misma y la página de la puerta está en `/`: todo como antes (v0.7).
	mirar(puerta.entorno?.ATENEA_ORIGEN_API === `https://${DOMINIO}`, `ATENEA_ORIGEN_API ${puerta.entorno?.ATENEA_ORIGEN_API}`);
	mirar(puerta.entorno?.ATENEA_RUTA_PUERTA === "/", `ATENEA_RUTA_PUERTA ${puerta.entorno?.ATENEA_RUTA_PUERTA}`);
	mirar(puerta.entorno?.ATENEA_CONFIAR_PROXY === "1", "la puerta no confía en el proxy (ATENEA_CONFIAR_PROXY)");
	mirar(puerta.entorno?.ATENEA_ESCUCHA === "127.0.0.1", `la puerta: ATENEA_ESCUCHA ${puerta.entorno?.ATENEA_ESCUCHA}`);
	mirar(puerta.entorno?.ATENEA_PUERTO === PUERTOS.puerta, `la puerta: ATENEA_PUERTO ${puerta.entorno?.ATENEA_PUERTO}`);
	mirar(puerta.entorno?.ATENEA_DATOS === "/var/lib/atenea-puerta", `la puerta: ATENEA_DATOS ${puerta.entorno?.ATENEA_DATOS}`);
	mirar(puerta.entorno?.ATENEA_APNS_CLAVE === undefined, "sin avisos, la puerta no puede llevar ATENEA_APNS_CLAVE");

	// El `puerta.json`: las tres apps, cada una con su clave en la carpeta de credenciales de la puerta.
	const json = resumen.configuracionPuerta ?? {};
	const apps = Array.isArray(json.apps) ? json.apps : [];
	mirar(apps.length === 3, `el puerta.json tiene ${apps.length} apps y van tres`);
	for (const pieza of ["correo", "archivos", "memoria"]) {
		const app = apps.find((candidata) => candidata.nombre === pieza);
		mirar(Boolean(app), `el puerta.json no tiene la app «${pieza}»`);
		if (!app) continue;
		mirar(app.url === `http://127.0.0.1:${PUERTOS[pieza]}`, `el puerta.json apunta a ${pieza} en «${app.url}»`);
		mirar(
			app.claveArchivo === `/run/credentials/atenea-puerta.service/clave-${pieza}`,
			`el puerta.json: la clave de ${pieza} está en «${app.claveArchivo}»`
		);
	}
	const rutas = (pieza) =>
		(apps.find((candidata) => candidata.nombre === pieza)?.rutasPublicas ?? []).map((ruta) =>
			typeof ruta === "string" ? { ruta, metodos: ["GET", "HEAD"] } : ruta
		);
	mirar(rutas("correo").some((ruta) => ruta.ruta === "/api/v1/correo/oauth/volver"), "el puerta.json: falta la vuelta del OAuth del correo");
	mirar(
		rutas("correo").find((ruta) => ruta.ruta === "/api/v1/correo/oauth/volver")?.origen === "web",
		"el puerta.json: la vuelta del OAuth va por el origen de la web (v0.7)"
	);
	mirar(rutas("archivos").every((ruta) => (ruta.origen ?? "api") === "api"), "el puerta.json: los enlaces de archivos van por la API");
	const compartido = rutas("archivos").find((ruta) => ruta.ruta === "/api/v1/archivos/compartido/*");
	mirar(Boolean(compartido), "el puerta.json: falta /api/v1/archivos/compartido/*");
	if (compartido) {
		for (const metodo of ["GET", "HEAD", "PUT"]) mirar((compartido.metodos ?? []).includes(metodo), `el puerta.json: el enlace de archivos no admite ${metodo}`);
	}
	// La web de archivos sirve los mismos enlaces por su prefijo, como `puerta/puerta.ejemplo.json`.
	mirar(
		rutas("archivos").some((ruta) => ruta.ruta === "/archivos/compartido/*"),
		"el puerta.json: falta /archivos/compartido/* (los enlaces por la web de archivos)"
	);
	mirar(rutas("memoria").length === 0, "el puerta.json: la memoria no tiene rutas públicas");
	mirar(json.avisos === undefined, "sin .p8, el puerta.json no puede llevar el bloque «avisos»");

	// El correo y los archivos: sus variables, con las rutas de sus datos y su clave.
	const correo = servicio("correo");
	mirar(correo.entorno?.ATENEA_CORREO_DATOS === "/var/lib/atenea-correo", `correo: ATENEA_CORREO_DATOS ${correo.entorno?.ATENEA_CORREO_DATOS}`);
	mirar(correo.entorno?.ATENEA_CORREO_HOST === "127.0.0.1", `correo: ATENEA_CORREO_HOST ${correo.entorno?.ATENEA_CORREO_HOST}`);
	mirar(correo.entorno?.ATENEA_CORREO_PUERTO === PUERTOS.correo, `correo: ATENEA_CORREO_PUERTO ${correo.entorno?.ATENEA_CORREO_PUERTO}`);
	mirar(correo.entorno?.ATENEA_CLAVE_PUERTA === "%d/clave-correo", `correo: ATENEA_CLAVE_PUERTA ${correo.entorno?.ATENEA_CLAVE_PUERTA}`);
	mirar(correo.entorno?.ATENEA_URL === `https://${DOMINIO}`, `correo: ATENEA_URL ${correo.entorno?.ATENEA_URL}`);

	const archivos = servicio("archivos");
	mirar(archivos.entorno?.ATENEA_ARCHIVOS_RAIZ === "/var/lib/atenea-archivos/archivos", `archivos: ATENEA_ARCHIVOS_RAIZ ${archivos.entorno?.ATENEA_ARCHIVOS_RAIZ}`);
	mirar(archivos.entorno?.ATENEA_ARCHIVOS_INDICE === "/var/lib/atenea-archivos/indice/index.sqlite", `archivos: ATENEA_ARCHIVOS_INDICE ${archivos.entorno?.ATENEA_ARCHIVOS_INDICE}`);
	mirar(archivos.entorno?.ATENEA_ARCHIVOS_ESCUCHA === "127.0.0.1", `archivos: ATENEA_ARCHIVOS_ESCUCHA ${archivos.entorno?.ATENEA_ARCHIVOS_ESCUCHA}`);
	mirar(archivos.entorno?.ATENEA_ARCHIVOS_PUERTO === PUERTOS.archivos, `archivos: ATENEA_ARCHIVOS_PUERTO ${archivos.entorno?.ATENEA_ARCHIVOS_PUERTO}`);
	mirar(
		archivos.entorno?.ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO === "%d/clave-archivos",
		`archivos: ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO ${archivos.entorno?.ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO}`
	);
	mirar(archivos.entorno?.ATENEA_ARCHIVOS_URL_PUBLICA === `https://${DOMINIO}`, `archivos: ATENEA_ARCHIVOS_URL_PUBLICA ${archivos.entorno?.ATENEA_ARCHIVOS_URL_PUBLICA}`);

	// La memoria: su config.toml con [atenea] y el arranque con `serve --config`.
	const memoria = servicio("memoria");
	mirar(memoria.entorno?.HOME === "/var/lib/cli-memoria", `memoria: HOME ${memoria.entorno?.HOME}`);
	mirar(/ serve --config \/nix\/store\/.+\.toml$/.test(memoria.arranque), `memoria: el arranque es «${memoria.arranque}»`);
	const toml = resumen.configuracionMemoria ?? "";
	mirar(/^data_dir = "\/var\/lib\/cli-memoria"$/m.test(toml), `memoria: el config.toml no lleva data_dir (${toml})`);
	mirar(/^\[listen\]$/m.test(toml), "memoria: el config.toml no lleva [listen]");
	mirar(/^\[atenea\]$/m.test(toml), "memoria: el config.toml no lleva [atenea] (sin ella no arranca su escucha)");
	mirar(
		/^key_file = "\/run\/credentials\/atenea-memoria\.service\/clave-memoria"$/m.test(toml),
		"memoria: atenea.key_file no apunta a su credencial"
	);
	mirar(new RegExp(`^port = ${PUERTOS.memoria}$`, "m").test(toml), `memoria: atenea.port no es ${PUERTOS.memoria}`);

	mirar(JSON.stringify(resumen.cortafuegos) === JSON.stringify([]), `con abrirPuerto = false el cortafuegos tiene ${JSON.stringify(resumen.cortafuegos)}`);

	// 3. Lo que se puede cambiar, se cambia: el cortafuegos, el escucha y las piezas apagadas.
	const conPuerto = evaluar("resumen", "abrirPuerto = true");
	mirar(JSON.stringify(conPuerto.cortafuegos) === JSON.stringify([8790]), `con abrirPuerto = true el cortafuegos es ${JSON.stringify(conPuerto.cortafuegos)}`);

	const conEscucha = evaluar("resumen", 'escucha = "10.0.0.5"');
	mirar(conEscucha.piezas.correo?.entorno?.ATENEA_CORREO_HOST === "10.0.0.5", "correo: ATENEA_CORREO_HOST no sigue a la opción escucha");
	mirar(conEscucha.piezas.archivos?.entorno?.ATENEA_ARCHIVOS_ESCUCHA === "10.0.0.5", "archivos: ATENEA_ARCHIVOS_ESCUCHA no sigue a la opción escucha");
	mirar(conEscucha.piezas.puerta?.entorno?.ATENEA_ESCUCHA === "10.0.0.5", "puerta: ATENEA_ESCUCHA no sigue a la opción escucha");
	mirar(/^address = "10\.0\.0\.5"$/m.test(conEscucha.configuracionMemoria ?? ""), "memoria: atenea.address no sigue a la opción escucha");

	const sinCorreo = evaluar("resumen", 'piezas = [ "puerta" "archivos" "memoria" ]');
	mirar(sinCorreo.piezas.correo === null, "con el correo apagado no puede haber servicio de correo");
	mirar(!sinCorreo.servicios.includes("atenea-correo"), "con el correo apagado sigue el servicio atenea-correo");
	mirar(sinCorreo.usuarios.includes("atenea-archivos"), "los demás usuarios siguen");
	mirar(
		(sinCorreo.configuracionPuerta?.apps ?? []).every((app) => app.nombre !== "correo"),
		"con el correo apagado la puerta no debería tener esa app"
	);
	mirar(
		JSON.stringify(sinCorreo.piezas.puerta?.credenciales) === JSON.stringify([`clave-archivos:${claveArchivos}`, `clave-memoria:${claveMemoria}`]),
		`con el correo apagado la puerta no debe tener su clave: ${JSON.stringify(sinCorreo.piezas.puerta?.credenciales)}`
	);

	// 3 bis. La web y la API en dos dominios (contrato v0.7): la puerta con los dos orígenes y la ruta de su página, el
	// correo con el de la web (ahí vuelve el OAuth) y los archivos con el de la API (sus enlaces).
	const dosDominios = evaluar("resumen", 'dominio = "panel.ejemplo.com"; dominioApi = "nube.ejemplo.com"; rutaPuerta = "/atenea/"');
	mirar(dosDominios.piezas.puerta?.entorno?.ATENEA_ORIGEN === "https://panel.ejemplo.com", `dos dominios: ATENEA_ORIGEN ${dosDominios.piezas.puerta?.entorno?.ATENEA_ORIGEN}`);
	mirar(dosDominios.piezas.puerta?.entorno?.ATENEA_ORIGEN_API === "https://nube.ejemplo.com", `dos dominios: ATENEA_ORIGEN_API ${dosDominios.piezas.puerta?.entorno?.ATENEA_ORIGEN_API}`);
	mirar(dosDominios.piezas.puerta?.entorno?.ATENEA_RUTA_PUERTA === "/atenea/", `dos dominios: ATENEA_RUTA_PUERTA ${dosDominios.piezas.puerta?.entorno?.ATENEA_RUTA_PUERTA}`);
	mirar(dosDominios.piezas.correo?.entorno?.ATENEA_URL === "https://panel.ejemplo.com", `dos dominios: el correo vuelve del OAuth por ${dosDominios.piezas.correo?.entorno?.ATENEA_URL}`);
	mirar(
		dosDominios.piezas.archivos?.entorno?.ATENEA_ARCHIVOS_URL_PUBLICA === "https://nube.ejemplo.com",
		`dos dominios: los enlaces de archivos van por ${dosDominios.piezas.archivos?.entorno?.ATENEA_ARCHIVOS_URL_PUBLICA}`
	);
	mirar(/^\/nix\/store\/.+\.drv$/.test(dosDominios.toplevel), "dos dominios: el sistema no evalúa entero");

	// 4. La .p8 de APNs: credencial de la puerta y de nadie más.
	const apns = temporal("apns-clave.p8", "-----CLAVE DE MENTIRA-----\n");
	const conApns = evaluar("resumen", `apns = "${apns}"`);
	mirar(
		JSON.stringify(conApns.piezas.puerta?.credenciales) === JSON.stringify(credencialesEsperadas("puerta", { apns })),
		`la puerta no recibe la .p8 como credencial: ${JSON.stringify(conApns.piezas.puerta?.credenciales)}`
	);
	mirar(conApns.piezas.puerta?.entorno?.ATENEA_APNS_CLAVE === "/run/credentials/atenea-puerta.service/apns-clave", "la puerta no recibe la ruta de la .p8");
	mirar(JSON.stringify(conApns.piezas.correo?.credenciales) === JSON.stringify(credencialesEsperadas("correo")), "las apps no tienen que recibir la .p8");

	// El bloque `avisos` del puerta.json: sin él la puerta no arranca (pide equipo, keyId y tema).
	const avisos = conApns.configuracionPuerta?.avisos;
	mirar(Boolean(avisos), "con la .p8, el puerta.json tiene que llevar el bloque «avisos»");
	if (avisos) {
		mirar(
			avisos.claveArchivo === "/run/credentials/atenea-puerta.service/apns-clave",
			`avisos.claveArchivo «${avisos.claveArchivo}» no es la credencial de la puerta`
		);
		mirar(avisos.equipo === "EQUIPO1234", `avisos.equipo «${avisos.equipo}»`);
		mirar(avisos.keyId === "CLAVE12345", `avisos.keyId «${avisos.keyId}»`);
		mirar(avisos.tema === "com.ejemplo.atenea", `avisos.tema «${avisos.tema}»`);
		mirar(avisos.entorno === "produccion", `avisos.entorno «${avisos.entorno}»`);
	}
	const conDesarrollo = evaluar("resumen", `apns = "${apns}"; apnsEntorno = "desarrollo"`);
	mirar(conDesarrollo.configuracionPuerta?.avisos?.entorno === "desarrollo", "avisos.entorno no sigue a la opción");

	// 5. Lo que el módulo tiene que rechazar: sin dominio, sin una de las claves, con la .p8 que no está y sin ninguna pieza.
	evaluarQueFalla("sin dominio", "dominio = null", /services\.atenea\.dominio/);
	evaluarQueFalla("sin la clave del correo", 'claveCorreo = "/no/existe/clave-correo"', /clave compartida|no existe/);
	evaluarQueFalla("sin la clave de los archivos", 'claveArchivos = "/no/existe/clave-archivos"', /clave compartida|no existe/);
	evaluarQueFalla("sin la clave de la memoria", 'claveMemoria = "/no/existe/clave-memoria"', /clave compartida|no existe/);
	evaluarQueFalla("sin la .p8 que se pide", 'apns = "/no/existe/apns.p8"', /apns\.claveArchivo|no existe/);
	evaluarQueFalla("con la .p8 pero sin equipo", `apns = "${apns}"; apnsEquipo = ""`, /equipo|avisos/);
	evaluarQueFalla("con la .p8 pero sin keyId", `apns = "${apns}"; apnsKeyId = ""`, /keyId|avisos/);
	evaluarQueFalla("con la .p8 pero sin tema", `apns = "${apns}"; apnsTema = ""`, /tema|avisos/);
	evaluarQueFalla("sin ninguna pieza", "piezas = [ ]", /ninguna pieza/);
}

try {
	principal();
} catch (error) {
	fallos.push(`no pude comprobar el módulo: ${motivo(error)}`);
}

for (const carpeta of temporales) rmSync(carpeta, { recursive: true, force: true });

if (fallos.length) {
	console.error("el módulo de NixOS no deja lo que tiene que dejar:");
	for (const fallo of fallos) console.error(`  - ${fallo}`);
	process.exit(1);
}

console.log("el módulo de NixOS evalúa (el sistema entero) y deja lo que tiene que dejar:");
console.log(`  sistema: ${resumen.toplevel} (lo que evalúa nixos-rebuild)`);
console.log(`  servicios: ${resumen.servicios.join(", ")}`);
console.log(`  usuarios: ${resumen.usuarios.join(", ")} (GECOS sin dos puntos)`);
console.log(`  puertos: ${resumen.puertos.join(", ")} · escucha ${resumen.escucha} · datos en /var/lib/atenea-<pieza> (la memoria, /var/lib/cli-memoria)`);
console.log(`  binarios: ${PIEZAS.map((pieza) => `atenea-${pieza}`).join(", ")} (existen y son ejecutables)`);
console.log("  credenciales: una clave por app (clave-correo, clave-archivos, clave-memoria); la puerta, las tres; apns-clave solo en la puerta");
console.log("  variables de verdad: ATENEA_CORREO_*, ATENEA_ARCHIVOS_*, ATENEA_CONFIG/ATENEA_ORIGEN/ATENEA_CONFIAR_PROXY y [atenea] en el config.toml");
console.log("  con dos dominios (v0.7): la puerta con ATENEA_ORIGEN_API y ATENEA_RUTA_PUERTA, el correo por la web, los archivos por la API");
console.log("  cortafuegos: cerrado (abrirPuerto = false); con abrirPuerto = true, 8790");
console.log("  avisos: el bloque «avisos» del puerta.json (equipo, keyId, tema y entorno) cuando hay .p8");
console.log("  y rechaza: sin dominio, sin alguna de las tres claves, con una .p8 que no está, con la .p8 sin equipo/keyId/tema y sin ninguna pieza");
