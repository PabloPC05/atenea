#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
#
# Trae y construye las cuatro piezas para `pruebas/real.test.ts`: la puerta, Correo, Archivos y la memoria, cada una en su
# rama, clonada en una carpeta tuya. Después:
#
#   ATENEA_PIEZAS=<la carpeta> npm test
#
# Uso: pruebas/preparar-piezas.sh <carpeta> [rama-de-la-puerta] [rama-de-correo] [rama-de-archivos] [rama-de-la-memoria]
# Las ramas por defecto son las del código de la fase 1; los repos se buscan junto al `origin` de este (o en ATENEA_REPOS). Hace falta red solo para clonar y para `npm install`; en las pruebas
# no se toca ningún servicio de verdad.
set -eu

carpeta="${1:?uso: preparar-piezas.sh <carpeta> [rama-puerta] [rama-correo] [rama-archivos] [rama-memoria]}"
rama_puerta="${2:-fase-1}"
rama_correo="${3:-fase-1-web}"
rama_archivos="${4:-fase-1-web}"
rama_memoria="${5:-fase-1}"
mkdir -p "$carpeta"

# Los otros repos viven junto a este: la base sale de su `origin` (o de ATENEA_REPOS, si están en otro sitio).
base="${ATENEA_REPOS:-$(git -C "$(dirname "$0")" remote get-url origin | sed 's|/[^/]*$||')}"

clonar() { # nombre repo rama
	if [ -d "$carpeta/$1/.git" ]; then
		echo "· $1: ya está clonado en $carpeta/$1"
	else
		git clone --quiet --branch "$3" "$base/$2.git" "$carpeta/$1"
	fi
	echo "· $1: $(git -C "$carpeta/$1" rev-parse --short HEAD) ($3)"
}

clonar puerta atenea "$rama_puerta"
clonar correo atenea-correo "$rama_correo"
clonar archivos atenea-archivos "$rama_archivos"
clonar memoria atenea-memoria "$rama_memoria"

# Correo y Archivos no tienen dependencias: solo se arrancan. La puerta y la memoria se construyen (una cada vez).
(cd "$carpeta/puerta" && npm install --no-audit --no-fund >/dev/null && npm run build >/dev/null)
(cd "$carpeta/memoria" && npm install --no-audit --no-fund >/dev/null && npm run build >/dev/null)
echo "listo: ATENEA_PIEZAS=$carpeta npm test"
