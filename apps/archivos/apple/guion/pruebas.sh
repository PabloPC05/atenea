#!/bin/sh
# Pasa las pruebas de la app de Archivos en el simulador del iPhone, sin firmar y sin servidores (contra el juguete).
#
# La prueba de interfaz (`AteneaArchivosUITests`) se salta aquí: empareja contra una puerta de verdad y vive en
# `guion/pruebas-reales.sh`. Las de integración real se saltan solas sin sus variables.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17e}
DERIVADO=${DERIVADO:-$AQUI/DerivedData}
JOBS=${JOBS:-2}

"$AQUI/guion/generar-proyecto.sh"

echo "== Pruebas en el simulador ($DESTINO_IOS) =="
xcodebuild -project "$AQUI/AteneaArchivos.xcodeproj" -scheme AteneaArchivos \
    -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO/ios" -jobs "$JOBS" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
    -skip-testing:AteneaArchivosUITests test

echo "Pruebas pasadas."
