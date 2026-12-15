#!/bin/sh
# Compila la app de Archivos (y su extensión de compartir) para el simulador del iPhone, sin firmar.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17e}
DERIVADO=${DERIVADO:-$AQUI/DerivedData}

"$AQUI/guion/generar-proyecto.sh"

echo "== Compilando para el iPhone ($DESTINO_IOS) =="
xcodebuild -project "$AQUI/AteneaArchivos.xcodeproj" -scheme AteneaArchivos \
    -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build

echo "Compilado."
