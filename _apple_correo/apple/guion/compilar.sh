#!/bin/sh
# Compila la app de Correo para el simulador de iPhone y para el Mac, sin firmar (nada de certificados ni de TestFlight).
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17}
DERIVADO=${DERIVADO:-$AQUI/build}

"$AQUI/guion/generar-proyecto.sh"

echo "== Compilando para el iPhone ($DESTINO_IOS) =="
xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreo \
    -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build

echo "== Compilando para el Mac =="
xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreoMac \
    -destination "platform=macOS" -derivedDataPath "$DERIVADO" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build

echo "Compilado."
