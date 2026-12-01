// SPDX-License-Identifier: AGPL-3.0-only
// Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
// Comprueba el módulo de NixOS de verdad: evalúa el sistema entero (el `toplevel`, que es lo que evalúa `nixos-rebuild`),
// mira `serviceConfig` pieza por pieza, lee los guiones de arranque ya construidos (que es donde se les pasa la credencial a
// las apps) y comprueba que el módulo **rechaza** lo que tiene que rechazar.
//
// Los paquetes son falsos pero traen su binario (`bin/atenea-<pieza>`): así una ruta equivocada se nota en vez de quedar
// tapada por un paquete que no trae ese ejecutable.
//
//   ./pruebas/nix-eval.sh
//
// Necesita red la primera vez (nix descarga nixpkgs). No construye el sistema: solo lo evalúa y construye cuatro guiones de
// arranque de dos líneas. No hace falta ninguna pieza de Atenea.

import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RAIZ = new URL("../", import.meta.url).pathname;
const PIEZAS = ["puerta", "correo", "archivos", "memoria"];
const PUERTOS = { puerta: "8790", correo: "8791", archivos: "8792", memoria: "8781" };
const DOMINIO = "atenea.ejemplo.com";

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

const clave = temporal("clave-compartida", "clave-de-prueba\n");

/** Una evaluación del sistema con los parámetros que se digan (JSON). */
function evaluar(que, argumentos = "") {
	const expr = `(import ./pruebas/sistema.nix ${comoConjunto(argumentos)}).${que}`;
	return JSON.parse(
		execFileSync("nix", ["eval", "--impure", "--json", "--expr", expr], {
			cwd: RAIZ,
			env: { ...process.env, ATENEA_PRUEBA_CLAVE: clave },
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"]
		})
	);
}

/** Construye algo del sistema de mentira (`paquetes`, `arranques`) para poder mirarlo en el almacén. */
function construir(que, argumentos = "") {
	const expr = `(import ./pruebas/sistema.nix ${comoConjunto(argumentos)}).${que}`;
	execFileSync("nix", ["build", "--impure", "--no-link", "--expr", expr], {
		cwd: RAIZ,
		env: { ...process.env, ATENEA_PRUEBA_CLAVE: clave },
		stdio: ["ignore", "pipe", "pipe"]
	});
}

/** Una evaluación que **tiene** que fallar, y por el motivo que se diga. */
function evaluarQueFalla(descripcion, argumentos, patron) {
	const expr = `(import ./pruebas/sistema.nix ${comoConjunto(argumentos)}).resumen`;
	try {
		execFileSync("nix", ["eval", "--impure", "--json", "--expr", expr], {
			cwd: RAIZ,
			env: { ...process.env, ATENEA_PRUEBA_CLAVE: clave },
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
	// 1. Los paquetes y los guiones de arranque se construyen de verdad.
	construir("paquetes");
	construir("arranques");

	// 2. El sistema entero evalúa (esto es lo que rompía un usuario con dos puntos) y deja lo que el contrato pide.
	resumen = evaluar("resumen");
	const arranques = evaluar("arranques");

	mirar(/^\/nix\/store\/.+\.drv$/.test(resumen.toplevel), `el sistema no da un toplevel: ${resumen.toplevel}`);
	for (const pieza of PIEZAS) {
		mirar(resumen.servicios.includes(`atenea-${pieza}`), `falta el servicio atenea-${pieza}`);
		mirar(resumen.usuarios.includes(`atenea-${pieza}`), `falta el usuario atenea-${pieza}`);
		const gecos = resumen.descripciones[`atenea-${pieza}`] ?? "";
		mirar(!/[:]/.test(gecos), `el GECOS de atenea-${pieza} no puede llevar dos puntos: «${gecos}»`);
		mirar(/^Atenea /.test(gecos), `descripción rara del usuario atenea-${pieza}: «${gecos}»`);
	}

	const servicio = (pieza) => resumen.piezas[pieza] ?? {};

	for (const pieza of PIEZAS) {
		const datos = servicio(pieza);
		const donde = `atenea-${pieza}`;
		mirar(datos.usuario === donde, `${donde}: corre como ${datos.usuario}`);
		mirar(datos.grupo === donde, `${donde}: grupo ${datos.grupo}`);
		mirar(datos.carpeta === donde, `${donde}: carpeta de datos ${datos.carpeta}`);
		mirar(datos.modoCarpeta === "0700", `${donde}: la carpeta queda en ${datos.modoCarpeta}`);
		mirar(
			JSON.stringify(datos.credenciales) === JSON.stringify([`clave-compartida:${clave}`]),
			`${donde}: credenciales ${JSON.stringify(datos.credenciales)}`
		);
		mirar(datos.protectSystem === "strict", `${donde}: ProtectSystem ${datos.protectSystem}`);
		mirar(datos.protectHome === true, `${donde}: falta ProtectHome`);
		mirar(datos.noNewPrivileges === true, `${donde}: falta NoNewPrivileges`);
		mirar(datos.capabilityBoundingSet === "", `${donde}: CapabilityBoundingSet «${datos.capabilityBoundingSet}»`);
		mirar(datos.entorno?.ATENEA_PUERTO === PUERTOS[pieza], `${donde}: ATENEA_PUERTO ${datos.entorno?.ATENEA_PUERTO}`);
		mirar(datos.entorno?.ATENEA_ESCUCHA === "127.0.0.1", `${donde}: ATENEA_ESCUCHA ${datos.entorno?.ATENEA_ESCUCHA}`);
		mirar(datos.entorno?.ATENEA_DATOS === `/var/lib/${donde}`, `${donde}: ATENEA_DATOS ${datos.entorno?.ATENEA_DATOS}`);
		mirar(datos.entorno?.ATENEA_URL_PUBLICA === `https://${DOMINIO}`, `${donde}: ATENEA_URL_PUBLICA ${datos.entorno?.ATENEA_URL_PUBLICA}`);

		// El binario al que apunta el servicio tiene que existir de verdad (con `pkgs.hello` no existía y la prueba no lo veía).
		const binario = resumen.binarios[pieza] ?? "";
		mirar(binario.endsWith(`/bin/atenea-${pieza}`), `${donde}: el binario es ${binario}`);
		mirar(!binario.includes("hello"), `${donde}: el binario apunta a un paquete que no trae atenea-${pieza}`);
		try {
			accessSync(binario, constants.X_OK);
		} catch {
			fallos.push(`${donde}: el binario ${binario} no existe o no se puede ejecutar`);
		}

		// El guion de arranque: la credencial llega como ruta (con el aviso de systemd) y lanza el binario de la pieza.
		const script = readFileSync(`${arranques}/${pieza}`, "utf8");
		mirar(
			script.includes('export ATENEA_CLAVE_COMPARTIDA_ARCHIVO="${CREDENTIALS_DIRECTORY:?'),
			`${donde}: el arranque no pasa la clave compartida como ruta de la credencial`
		);
		mirar(script.includes('/clave-compartida"'), `${donde}: la credencial no se llama clave-compartida`);
		mirar(script.includes(`exec ${binario}`), `${donde}: el arranque no lanza ${binario}`);
		mirar(!/clave-de-prueba/.test(script), `${donde}: la clave no puede acabar dentro del guion de arranque`);
	}

	// La puerta, además: su dominio, el proxy y las direcciones de las apps encendidas.
	const puerta = servicio("puerta");
	mirar(puerta.entorno?.ATENEA_DOMINIO === DOMINIO, `ATENEA_DOMINIO ${puerta.entorno?.ATENEA_DOMINIO}`);
	mirar(puerta.entorno?.ATENEA_CONFIA_EN_PROXY === "1", "la puerta no confía en el proxy");
	for (const pieza of ["correo", "archivos", "memoria"]) {
		const url = `http://127.0.0.1:${PUERTOS[pieza]}`;
		mirar(puerta.entorno?.[`ATENEA_${pieza.toUpperCase()}_URL`] === url, `la puerta no apunta a ${pieza} (${url})`);
	}

	mirar(JSON.stringify(resumen.cortafuegos) === JSON.stringify([]), `con abrirPuerto = false el cortafuegos tiene ${JSON.stringify(resumen.cortafuegos)}`);

	// 3. Lo que se puede cambiar, se cambia: el cortafuegos, el escucha y las piezas apagadas.
	const conPuerto = evaluar("resumen", "abrirPuerto = true");
	mirar(JSON.stringify(conPuerto.cortafuegos) === JSON.stringify([8790]), `con abrirPuerto = true el cortafuegos es ${JSON.stringify(conPuerto.cortafuegos)}`);

	const conEscucha = evaluar("resumen", 'escucha = "10.0.0.5"');
	for (const pieza of PIEZAS) {
		mirar(conEscucha.piezas[pieza]?.entorno?.ATENEA_ESCUCHA === "10.0.0.5", `${pieza}: ATENEA_ESCUCHA no sigue a la opción escucha`);
	}

	const sinCorreo = evaluar("resumen", 'piezas = [ "puerta" "archivos" "memoria" ]');
	mirar(sinCorreo.piezas.correo === null, "con el correo apagado no puede haber servicio de correo");
	mirar(!sinCorreo.servicios.includes("atenea-correo"), "con el correo apagado sigue el servicio atenea-correo");
	mirar(sinCorreo.usuarios.includes("atenea-archivos"), "los demás usuarios siguen");
	mirar(sinCorreo.piezas.puerta?.entorno?.ATENEA_CORREO_URL === undefined, "con el correo apagado la puerta no debería apuntar a él");
	mirar(
		sinCorreo.piezas.puerta?.entorno?.ATENEA_ARCHIVOS_URL === "http://127.0.0.1:8792",
		"con los archivos encendidos, la puerta sí apunta a ellos"
	);

	// 4. La .p8 de APNs: credencial de la puerta y de nadie más.
	const apns = temporal("apns-clave.p8", "-----CLAVE DE MENTIRA-----\n");
	const conApns = evaluar("resumen", `apns = "${apns}"`);
	mirar(
		JSON.stringify(conApns.piezas.puerta?.credenciales) === JSON.stringify([`clave-compartida:${clave}`, `apns-clave:${apns}`]),
		`la puerta no recibe la .p8 como credencial: ${JSON.stringify(conApns.piezas.puerta?.credenciales)}`
	);
	mirar(JSON.stringify(conApns.piezas.correo?.credenciales) === JSON.stringify([`clave-compartida:${clave}`]), "las apps no tienen que recibir la .p8");
	construir("arranques", `apns = "${apns}"`);
	const guionConApns = readFileSync(`${evaluar("arranques", `apns = "${apns}"`)}/puerta`, "utf8");
	mirar(guionConApns.includes('export ATENEA_APNS_CLAVE_ARCHIVO="${CREDENTIALS_DIRECTORY:?'), "la puerta no recibe la ruta de la .p8 como credencial");
	mirar(!guionConApns.includes(apns), "la ruta de la .p8 no puede ir suelta en el guion de arranque");

	// 5. Lo que el módulo tiene que rechazar: sin dominio, sin la clave, con la .p8 que no está y sin ninguna pieza.
	evaluarQueFalla("sin dominio", "dominio = null", /services\.atenea\.dominio/);
	evaluarQueFalla("sin el archivo de la clave", 'claveCompartida = "/no/existe/clave"', /claveCompartidaArchivo|no existe/);
	evaluarQueFalla("sin la .p8 que se pide", 'apns = "/no/existe/apns.p8"', /apns\.claveArchivo|no existe/);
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
console.log(`  puertos: ${resumen.puertos.join(", ")} · escucha ${resumen.escucha} · datos en /var/lib/atenea-<pieza>`);
console.log(`  binarios: ${PIEZAS.map((pieza) => `atenea-${pieza}`).join(", ")} (existen y son ejecutables)`);
console.log("  credenciales: clave-compartida en las cuatro; apns-clave solo en la puerta");
console.log("  cortafuegos: cerrado (abrirPuerto = false); con abrirPuerto = true, 8790");
console.log("  y rechaza: sin dominio, sin el archivo de la clave, con una .p8 que no está y sin ninguna pieza");
