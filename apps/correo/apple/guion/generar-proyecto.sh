#!/bin/sh
# Genera el proyecto de Xcode de la app de Correo (iPhone y Mac) a partir de `proyecto.yml`.
#
# El paquete AteneaKit se toma del monorepo (`../../../apple/AteneaKit` desde la carpeta `apple/` de la app); si está en otro sitio, se
# dice con `ATENEAKIT_RUTA`. El proyecto generado no se guarda en git: se rehace cada vez, para que la compilación se pueda reproducir.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
RAIZ=$(cd "$AQUI/../../.." && pwd)
RUTA=${ATENEAKIT_RUTA:-$RAIZ/apple/AteneaKit}

if [ ! -f "$RUTA/Package.swift" ]; then
    echo "No encuentro AteneaKit en $RUTA (falta Package.swift)" >&2
    echo "Di dónde está con ATENEAKIT_RUTA=/ruta/a/atenea/apple/AteneaKit" >&2
    exit 1
fi
RUTA=$(cd "$RUTA" && pwd)
if ! command -v xcodegen >/dev/null 2>&1; then
    echo "No encuentro xcodegen en el PATH: instálalo para generar el proyecto." >&2
    exit 1
fi
mkdir -p "$AQUI/Generado"

# Sustituye el marcador sin que importen espacios (ni `&`, `|` o `\`) en la ruta.
RUTA_NUEVA="$RUTA" awk '
    BEGIN { viejo = "__ATENEAKIT__"; nuevo = ENVIRON["RUTA_NUEVA"]; largo = length(viejo) }
    {
        while ((i = index($0, viejo)) > 0) {
            $0 = substr($0, 1, i - 1) nuevo substr($0, i + largo)
        }
        print
    }
' "$AQUI/proyecto.yml" > "$AQUI/proyecto-generado.yml"
cd "$AQUI"
xcodegen generate --spec proyecto-generado.yml --quiet
echo "Proyecto generado: AteneaCorreo.xcodeproj (AteneaKit en $RUTA)"
