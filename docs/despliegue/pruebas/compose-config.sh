#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# Comprueba el docker-compose.yml: que `docker compose config` lo da por bueno, que deja lo que el contrato pide (la puerta
# es lo único publicado y solo en 127.0.0.1, las apps en la red interna, cada una sale por su red, los datos en volúmenes,
# la clave compartida solo como secreto, sin privilegios y cada pieza con el Dockerfile de su repo) y que la comprobación
# **no es ciega**: se le meten a ese mismo compose las mutaciones de la auditoría y tiene que verlas todas. Además, que dónde
# se publica la puerta en el servidor (`ATENEA_PUBLICAR_EN`) no es dónde escucha por dentro (`ATENEA_ESCUCHA`).
#
#   ./pruebas/compose-config.sh
#
# No construye ninguna imagen ni levanta nada: solo resuelve el compose. No necesita red. Las claves no se tocan: se usan
# tres de mentira en una carpeta temporal (esta prueba no escribe en secretos/).
#
# `env -u LD_LIBRARY_PATH`: en algunas máquinas (NixOS con un `LD_LIBRARY_PATH` heredado) node no arranca con él.

set -euo pipefail
cd "$(dirname "$0")/.."

temporal=$(mktemp -d)
limpiar() { rm -rf "$temporal"; }
trap limpiar EXIT

# Las tres claves, con el guion de verdad.
env -u LD_LIBRARY_PATH ATENEA_SECRETOS="$temporal" bash generar-secretos.sh >/dev/null
dominio=$(sed -n 's/^ATENEA_DOMINIO=//p' .env.ejemplo | head -1)

fallar() { echo "  ✖ $*" >&2; exit 1; }

# Los permisos: la carpeta en 0700 y cada clave en 0644. Con 0600 el contenedor, que corre con otro usuario que el tuyo, no
# la puede leer (EACCES y la puerta en bucle de reinicio); con la carpeta abierta, la leería cualquiera de la máquina.
[ "$(stat -c %a "$temporal")" = 700 ] || fallar "la carpeta de secretos tiene que quedar en 0700, y quedó en $(stat -c %a "$temporal")"
for clave in clave-correo clave-archivos clave-memoria; do
	[ "$(stat -c %a "$temporal/$clave")" = 644 ] || fallar "$clave tiene que quedar en 0644 (la leen los contenedores), y quedó en $(stat -c %a "$temporal/$clave")"
done
[ "$(sort -u "$temporal"/clave-* | wc -l)" = 3 ] || fallar "las tres claves tienen que ser distintas"
echo "los secretos: carpeta 0700, claves 0644 y distintas"

# Con las claves en 0644, que no entren en una imagen: el `.dockerignore` de la raíz (viene de `fase-1`, con la puerta) tiene que
# dejar fuera el `.env` y las claves. Si el archivo no está en esta rama, se avisa (no falla: lo trae esa otra rama).
if [ -f ../.dockerignore ]; then
	for fuera in instalacion/.env 'instalacion/secretos/clave-*' instalacion/secretos/apns-clave.p8; do
		grep -qxF "$fuera" ../.dockerignore || fallar "el .dockerignore de la raíz no excluye $fuera: las claves (0644) podrían entrar en una imagen"
	done
	echo "el .dockerignore deja fuera el .env y las claves"
else
	echo "  ⚠ no hay .dockerignore en la raíz (viene con la rama fase-1): hay que dejarle fuera instalacion/.env, instalacion/secretos/clave-* y apns-clave.p8" >&2
fi

# 1. El compose resuelto (con una carpeta de secretos que sí tiene las tres claves).
if ! ATENEA_SECRETOS="$temporal" docker compose --env-file .env.ejemplo config --format json >"$temporal/compose.json"; then
	fallar "docker compose config no da el docker-compose.yml por bueno"
fi

# 2. Lo que deja, y que la comprobación no sea ciega.
env -u LD_LIBRARY_PATH node pruebas/comprobar-compose.mjs --secretos="$temporal" --dominio="$dominio" <"$temporal/compose.json" ||
	fallar "el compose no deja lo que el contrato pide"
env -u LD_LIBRARY_PATH node pruebas/mutaciones-compose.mjs --secretos="$temporal" --dominio="$dominio" <"$temporal/compose.json" ||
	fallar "la comprobación no ve las mutaciones: no vale para nada"

# 3. Con la .p8 de APNs, aparte: la variable y el montaje de un solo archivo, y nada de eso en el compose base.
printf -- '-----CLAVE DE MENTIRA-----\n' >"$temporal/apns-clave.p8"
if ! ATENEA_SECRETOS="$temporal" docker compose --env-file .env.ejemplo -f docker-compose.yml -f docker-compose.apns.yml config --format json >"$temporal/apns.json"; then
	fallar "el compose con docker-compose.apns.yml no es válido"
fi
env -u LD_LIBRARY_PATH node pruebas/comprobar-compose.mjs --secretos="$temporal" --dominio="$dominio" --apns "$temporal/apns.json" <"$temporal/compose.json" >/dev/null ||
	fallar "el compose de APNs no deja lo que tiene que dejar"
echo "con docker-compose.apns.yml: la puerta recibe la .p8 por un solo archivo montado de solo lectura"

# 4. Sin dominio no hay nada que hacer (el compose falla en seco, no con uno de ejemplo).
if env -u ATENEA_DOMINIO docker compose --env-file /dev/null config --quiet >/dev/null 2>&1; then
	fallar "sin ATENEA_DOMINIO el compose tendría que fallar, y pasó"
fi
echo "sin ATENEA_DOMINIO: el compose falla en seco (no hay dominio de ejemplo escondido)"

# 5. Publicar en el servidor y escuchar dentro del contenedor son dos cosas (y dos variables): una en `0.0.0.0` sin querer
# pondría la puerta en HTTP plano en todas las interfaces.
publicado_en() {
	env -u LD_LIBRARY_PATH node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).services.puerta.ports[0].host_ip)' "$1"
}
ATENEA_SECRETOS="$temporal" ATENEA_PUBLICAR_EN=10.11.12.13 docker compose --env-file .env.ejemplo config --format json >"$temporal/publica.json"
[ "$(publicado_en "$temporal/publica.json")" = "10.11.12.13" ] ||
	fallar "ATENEA_PUBLICAR_EN no manda en dónde se publica la puerta (sale $(publicado_en "$temporal/publica.json"))"
ATENEA_SECRETOS="$temporal" ATENEA_ESCUCHA=0.0.0.0 docker compose --env-file .env.ejemplo config --format json >"$temporal/escucha.json"
[ "$(publicado_en "$temporal/escucha.json")" = "127.0.0.1" ] ||
	fallar "ATENEA_ESCUCHA publica la puerta en todas las interfaces (sale $(publicado_en "$temporal/escucha.json")): son dos variables distintas"
echo "ATENEA_PUBLICAR_EN manda en la dirección publicada; ATENEA_ESCUCHA (0.0.0.0, dentro del contenedor) no publica nada"

# 6. La web y la API en dos dominios (contrato v0.7): el de la web para la puerta y el OAuth del correo, el de la API para
# la puerta y los enlaces de archivos, y la página de la puerta en su ruta. Con las mutaciones de antes y las de dos
# dominios (los enlaces de archivos en el de la web, la vuelta del OAuth en el de la API).
ATENEA_SECRETOS="$temporal" ATENEA_DOMINIO_API=nube.ejemplo.com ATENEA_RUTA_PUERTA=/atenea/ \
	docker compose --env-file .env.ejemplo config --format json >"$temporal/dos.json"
env -u LD_LIBRARY_PATH node pruebas/comprobar-compose.mjs --secretos="$temporal" --dominio="$dominio" \
	--dominio-api=nube.ejemplo.com --ruta-puerta=/atenea/ <"$temporal/dos.json" >/dev/null ||
	fallar "con dos dominios, el compose no deja lo que tiene que dejar"
env -u LD_LIBRARY_PATH node pruebas/mutaciones-compose.mjs --secretos="$temporal" --dominio="$dominio" \
	--dominio-api=nube.ejemplo.com --ruta-puerta=/atenea/ <"$temporal/dos.json" ||
	fallar "con dos dominios, la comprobación no ve las mutaciones"
# Y al revés: el compose de un dominio no pasa por uno de dos (la comprobación mira el dominio de la API de verdad).
if env -u LD_LIBRARY_PATH node pruebas/comprobar-compose.mjs --secretos="$temporal" --dominio="$dominio" \
	--dominio-api=nube.ejemplo.com --ruta-puerta=/atenea/ <"$temporal/compose.json" >/dev/null 2>&1; then
	fallar "el compose de un solo dominio pasa la comprobación de dos: no está mirando el de la API"
fi
echo "con ATENEA_DOMINIO_API y ATENEA_RUTA_PUERTA: la API y los enlaces de archivos por un dominio, la web y el OAuth por el otro"
