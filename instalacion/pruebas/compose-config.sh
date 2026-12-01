#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# Comprueba el docker-compose.yml: que `docker compose config` lo da por bueno, que deja lo que el contrato pide (la puerta
# es lo único publicado y solo en 127.0.0.1, las apps en la red interna, cada una sale por su red, los datos en volúmenes,
# la clave compartida solo como secreto, sin privilegios y cada pieza con el Dockerfile de su repo) y que la comprobación
# **no es ciega**: se le meten a ese mismo compose las mutaciones de la auditoría y tiene que verlas todas.
#
#   ./pruebas/compose-config.sh
#
# No construye ninguna imagen ni levanta nada: solo resuelve el compose. No necesita red. La clave compartida no se toca: se
# usa una de mentira en una carpeta temporal (esta prueba no escribe en secretos/).
#
# `env -u LD_LIBRARY_PATH`: en algunas máquinas (NixOS con un `LD_LIBRARY_PATH` heredado) node no arranca con él.

set -euo pipefail
cd "$(dirname "$0")/.."

temporal=$(mktemp -d)
limpiar() { rm -rf "$temporal"; }
trap limpiar EXIT

umask 077
printf 'clave-de-prueba\n' >"$temporal/clave-compartida"
dominio=$(sed -n 's/^ATENEA_DOMINIO=//p' .env.ejemplo | head -1)

fallar() { echo "  ✖ $*" >&2; exit 1; }

# 1. El compose resuelto (con una carpeta de secretos que sí tiene la clave).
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
