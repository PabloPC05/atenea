#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# Crea los secretos de la instalación en ./secretos (o en $ATENEA_SECRETOS). No pisa lo que ya está.
#
#   ./generar-secretos.sh
#
# Lo que crea (una clave por app, contrato §4.4: la puerta firma con la de cada app y ninguna sirve para otra):
#   clave-correo      la clave entre la puerta y `atenea-correo`      (Docker: /run/secrets/clave_correo)
#   clave-archivos    la clave entre la puerta y `atenea-archivos`    (Docker: /run/secrets/clave_archivos)
#   clave-memoria     la clave entre la puerta y `atenea-memoria`     (Docker: /run/secrets/clave_memoria)
#
# Permisos: la carpeta en 0700 (solo tú entras) y cada archivo en 0644. Los contenedores corren con su propio usuario (el 10001
# de la puerta y la memoria, el 1000 de `node` en el correo y los archivos), que no es el tuyo: un archivo en 0600 suyo no lo
# podrían leer (EACCES y la puerta en bucle de reinicio). Docker monta cada archivo tal cual, sin cambiarle dueño ni modo, y
# llega a él aunque tú no dejes pasar a nadie por la carpeta: quien no es tú no llega a leerlos desde la máquina.
#
# Lo que NO crea (son tuyas, cada instalación las suyas):
#   apns-clave.p8     la clave de APNs, si quieres avisos al iPhone (contrato §8)

set -euo pipefail
cd "$(dirname "$0")"

carpeta="${ATENEA_SECRETOS:-./secretos}"
# El `umask` va antes del `mkdir`: si no, la carpeta nace en 0755 y cualquiera la puede listar y atravesar.
umask 077
mkdir -p "$carpeta"
chmod 700 "$carpeta"

# Una clave de 32 bytes al azar, en hexadecimal, sin pisar la que ya esté.
crear_clave() {
	local nombre="$1" archivo="$carpeta/$1"
	if [ -s "$archivo" ]; then
		echo "ya estaba: $archivo (no lo toco)"
	else
		if command -v openssl >/dev/null 2>&1; then
			openssl rand -hex 32 >"$archivo"
		elif command -v node >/dev/null 2>&1; then
			node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex") + "\n")' >"$archivo"
		else
			echo "hace falta openssl o node para generar la clave $nombre" >&2
			exit 1
		fi
		echo "hecho: $archivo (32 bytes al azar, en hexadecimal)"
	fi
	chmod 644 "$archivo"
}

crear_clave clave-correo
crear_clave clave-archivos
crear_clave clave-memoria

if [ -f "$carpeta/apns-clave.p8" ]; then
	chmod 644 "$carpeta/apns-clave.p8"
	echo "apns-clave.p8 estaba: permisos 644 (la carpeta, 700: solo tú llegas a ella)"
else
	echo "sin avisos al iPhone: si los quieres, deja la clave .p8 de APNs en $carpeta/apns-clave.p8"
fi
