#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# Crea los secretos de la instalación en ./secretos (o en $ATENEA_SECRETOS). No pisa lo que ya está.
#
#   ./generar-secretos.sh
#
# Lo que crea:
#   clave-compartida   la clave con la que la puerta firma lo que manda a las apps (contrato §4.4)
#
# Lo que NO crea (son tuyas, cada instalación las suyas):
#   apns-clave.p8      la clave de APNs, si quieres avisos al iPhone (contrato §8)

set -euo pipefail
cd "$(dirname "$0")"

carpeta="${ATENEA_SECRETOS:-./secretos}"
# El `umask` va antes del `mkdir`: si no, la carpeta nace en 0755 y cualquiera la puede listar y atravesar.
umask 077
mkdir -p "$carpeta"
chmod 700 "$carpeta"

archivo="$carpeta/clave-compartida"
if [ -s "$archivo" ]; then
	echo "ya estaba: $archivo (no lo toco)"
else
	if command -v openssl >/dev/null 2>&1; then
		openssl rand -hex 32 >"$archivo"
	elif command -v node >/dev/null 2>&1; then
		node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex") + "\n")' >"$archivo"
	else
		echo "hace falta openssl o node para generar la clave" >&2
		exit 1
	fi
	echo "hecho: $archivo (32 bytes al azar, en hexadecimal)"
fi
chmod 600 "$archivo"

if [ -f "$carpeta/apns-clave.p8" ]; then
	chmod 600 "$carpeta/apns-clave.p8"
	echo "apns-clave.p8 estaba: permisos 600"
else
	echo "sin avisos al iPhone: si los quieres, deja la clave .p8 de APNs en $carpeta/apns-clave.p8"
fi
