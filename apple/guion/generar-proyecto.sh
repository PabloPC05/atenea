#!/bin/sh
# Genera el proyecto de Xcode de la app de Archivos (iPhone y su extensión) a partir de `proyecto.yml`.
#
# El paquete AteneaKit se toma del repo `atenea` de al lado (`../atenea/apple/AteneaKit`); si está en otro sitio, se dice con
# `ATENEAKIT_RUTA`. El proyecto generado no va en git: se rehace cada vez.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
RUTA=${ATENEAKIT_RUTA:-$AQUI/../../atenea/apple/AteneaKit}

if [ ! -f "$RUTA/Package.swift" ]; then
    echo "No encuentro AteneaKit en $RUTA" >&2
    echo "Di dónde está con ATENEAKIT_RUTA=/ruta/a/atenea/apple/AteneaKit" >&2
    exit 1
fi

RUTA=$(cd "$RUTA" && pwd)
mkdir -p "$AQUI/Generado"

sed "s|__ATENEAKIT__|$RUTA|" "$AQUI/proyecto.yml" > "$AQUI/proyecto-generado.yml"
cd "$AQUI"
xcodegen generate --spec proyecto-generado.yml --quiet
echo "Proyecto generado: AteneaArchivos.xcodeproj (AteneaKit en $RUTA)"
