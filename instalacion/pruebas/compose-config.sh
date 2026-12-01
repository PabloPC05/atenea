#!/usr/bin/env bash
# Comprueba que el docker-compose.yml es válido (`docker compose config`) y que deja lo que el contrato pide: la puerta es
# lo único con puerto publicado y solo en 127.0.0.1, las apps no tienen puerto, los datos van a /var/lib/atenea-<pieza> y
# la clave compartida entra como secreto.
#
#   ./pruebas/compose-config.sh

set -euo pipefail
cd "$(dirname "$0")/.."

docker compose --env-file .env.ejemplo config --format json | node -e '
const datos = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const fallos = [];
const mirar = (condicion, queja) => { if (!condicion) fallos.push(queja); };
const piezas = ["puerta", "correo", "archivos", "memoria"];

for (const pieza of piezas) {
	const servicio = datos.services?.[pieza];
	mirar(Boolean(servicio), `falta el servicio ${pieza}`);
	if (!servicio) continue;
	mirar(Boolean(servicio.build?.context), `${pieza}: se tiene que construir desde su repo`);
	mirar(servicio.secrets?.some((secreto) => (secreto.source ?? secreto) === "clave_compartida"), `${pieza}: falta la clave compartida`);
	const volumenes = (servicio.volumes ?? []).map((volumen) => volumen.target ?? volumen);
	mirar(volumenes.includes(`/var/lib/atenea-${pieza}`), `${pieza}: los datos tienen que ir a /var/lib/atenea-${pieza} (van a ${volumenes.join(", ")})`);
	mirar(servicio.restart === "unless-stopped", `${pieza}: tiene que reiniciarse solo`);
	if (pieza !== "puerta") mirar((servicio.ports ?? []).length === 0, `${pieza}: no puede publicar puertos`);
}

const puerta = datos.services?.puerta ?? {};
const publicados = (puerta.ports ?? []).map((puerto) => `${puerto.host_ip}:${puerto.published}:${puerto.target}`);
mirar(publicados.length === 1, `la puerta publica ${publicados.length} puertos: ${publicados.join(", ")}`);
mirar(publicados[0] === "127.0.0.1:8790:8790", `la puerta tiene que publicar solo 127.0.0.1:8790 (publica ${publicados.join(", ")})`);
mirar(puerta.healthcheck?.test, "la puerta tiene que tener healthcheck");
mirar(puerta.environment?.ATENEA_DOMINIO === "atenea.ejemplo.com", `ATENEA_DOMINIO: ${puerta.environment?.ATENEA_DOMINIO}`);
mirar(puerta.environment?.ATENEA_CORREO_URL === "http://correo:8791", `ATENEA_CORREO_URL: ${puerta.environment?.ATENEA_CORREO_URL}`);
mirar(puerta.environment?.ATENEA_ARCHIVOS_URL === "http://archivos:8792", `ATENEA_ARCHIVOS_URL: ${puerta.environment?.ATENEA_ARCHIVOS_URL}`);
mirar(puerta.environment?.ATENEA_MEMORIA_URL === "http://memoria:8781", `ATENEA_MEMORIA_URL: ${puerta.environment?.ATENEA_MEMORIA_URL}`);
mirar(puerta.environment?.ATENEA_CLAVE_COMPARTIDA_ARCHIVO === "/run/secrets/clave_compartida", "la puerta tiene que leer la clave del archivo del secreto");

mirar(datos.networks?.interna?.internal === true, "la red interna tiene que ser interna (las apps no salen ni entran por ella)");
const enInterna = (pieza) => Object.keys(datos.services?.[pieza]?.networks ?? {}).includes("interna");
for (const pieza of piezas) mirar(enInterna(pieza), `${pieza}: falta en la red interna`);
mirar(Object.keys(datos.services?.correo?.networks ?? {}).includes("salida"), "el correo necesita salida para IMAP y SMTP");
mirar(Object.keys(datos.services?.puerta?.networks ?? {}).includes("salida"), "la puerta necesita salida para los avisos de APNs");
mirar(!Object.keys(datos.services?.memoria?.networks ?? {}).includes("salida"), "la memoria no necesita salir a internet");

const nombres = Object.values(datos.volumes ?? {}).map((volumen) => volumen.name ?? "");
for (const pieza of piezas) mirar(Boolean(datos.volumes?.[`datos-${pieza}`]), `falta el volumen datos-${pieza} (hay: ${nombres.join(", ")})`);
mirar(datos.secrets?.clave_compartida?.file?.endsWith("/secretos/clave-compartida"), `secreto: ${JSON.stringify(datos.secrets)}`);

if (fallos.length) {
	console.error("el docker-compose.yml no deja lo que tiene que dejar:");
	for (const fallo of fallos) console.error(`  - ${fallo}`);
	process.exit(1);
}
console.log("el docker-compose.yml es válido y deja lo que tiene que dejar:");
console.log(`  servicios: ${piezas.join(", ")}`);
console.log(`  publicado: ${publicados.join(", ")} (lo único que se ve desde fuera)`);
console.log("  red interna para las apps; salida solo para la puerta y el correo");
console.log("  datos en /var/lib/atenea-<pieza>; clave compartida como secreto de Docker");
'
