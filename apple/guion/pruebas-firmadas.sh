#!/bin/sh
# Pasa las pruebas de la app en el simulador con firma ad-hoc, para poder probar de verdad el Llavero.
#
# `guion/pruebas.sh` compila sin firmar (`CODE_SIGNING_ALLOWED=NO`), que es lo que se puede hacer en cualquier máquina y lo que
# conviene en el CI. Pero un binario sin firmar no tiene derecho al Llavero: emparejar falla en el último paso (`errSecAdd`). La app
# se repliega a un Llavero en memoria para que se pueda probar igual (`LlaveroConRespaldo`), y con este guion se firma ad-hoc con
# `Entitlements/AteneaCorreo-adhoc.entitlements` para usar el Llavero de verdad. Nada de certificados ni de TestFlight.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17}
DERIVADO=${DERIVADO:-$AQUI/build-firmado}

"$AQUI/guion/generar-proyecto.sh"

echo "== Pruebas firmadas ad-hoc en el simulador ($DESTINO_IOS) =="
xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreo \
    -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" \
    CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=YES \
    CODE_SIGN_IDENTITY="-" CODE_SIGN_STYLE=Manual \
    CODE_SIGN_ENTITLEMENTS="$AQUI/Entitlements/AteneaCorreo-adhoc.entitlements" \
    -skip-testing:AteneaCorreoUITests test

echo "Pruebas firmadas pasadas."
