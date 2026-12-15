#!/bin/sh
# Pasa las pruebas en el simulador con firma ad-hoc, para probar de verdad el Llavero y el grupo de apps.
#
# Sin firmar (`guion/pruebas.sh`) no hay derecho al Llavero ni al grupo de apps: la app se repliega a un Llavero en memoria
# (`LlaveroConRespaldo`) y la extensión dice que no puede recibir. Con este guion se firma ad-hoc con
# `Entitlements/AteneaArchivos-adhoc.entitlements`. Nada de certificados ni de TestFlight.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17e}
DERIVADO=${DERIVADO:-$AQUI/build-firmado}

"$AQUI/guion/generar-proyecto.sh"

echo "== Pruebas firmadas ad-hoc en el simulador ($DESTINO_IOS) =="
xcodebuild -project "$AQUI/AteneaArchivos.xcodeproj" -scheme AteneaArchivos \
    -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" \
    CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=YES \
    CODE_SIGN_IDENTITY="-" CODE_SIGN_STYLE=Manual \
    CODE_SIGN_ENTITLEMENTS="$AQUI/Entitlements/AteneaArchivos-adhoc.entitlements" \
    -skip-testing:AteneaArchivosUITests test

echo "Pruebas firmadas pasadas."
