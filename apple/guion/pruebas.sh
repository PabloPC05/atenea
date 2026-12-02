#!/bin/sh
# Pasa las pruebas de la app de Correo: las del Mac y las del simulador del iPhone, sin firmar.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17}
DERIVADO=${DERIVADO:-$AQUI/build}

# Los objetivos de interfaz (`AteneaCorreoUITests`, `AteneaCorreoMacUITests`) se saltan aquí a propósito: la prueba del iPhone
# empareja contra una puerta de verdad y por eso vive en `guion/pruebas-reales.sh`, y la del Mac necesita una sesión gráfica que
# en esta máquina no hay. Así este guion se puede pasar en cualquier sitio, sin servidores y sin sesión.

"$AQUI/guion/generar-proyecto.sh"

echo "== Pruebas en el Mac =="
xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreoMac \
    -destination "platform=macOS" -derivedDataPath "$DERIVADO" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
    -skip-testing:AteneaCorreoMacUITests test

echo "== Pruebas en el simulador ($DESTINO_IOS) =="
xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreo \
    -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
    -skip-testing:AteneaCorreoUITests test

echo "Pruebas pasadas."
