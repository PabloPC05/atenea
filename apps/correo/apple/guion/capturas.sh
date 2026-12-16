#!/bin/sh
# Las capturas del diseño: cada pantalla con el correo de muestra (el juguete), en claro y en oscuro, en el iPhone y en el Mac.
#
#   guion/capturas.sh <carpeta>
#
# En el Mac la ventana va casi transparente, sin ratón ni foco, para no molestar a quien lo usa; macOS no pinta así una ventana y
# la prueba del Mac se salta. Con nadie delante del Mac: CAPTURAS_MAC_A_LA_VISTA=1 (la ventana se ve un par de segundos por
# pantalla, sigue sin tocar el ratón ni el teclado). No hace falta ningún servidor.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17}
DERIVADO=${DERIVADO:-$AQUI/build}
CARPETA=${1:?"Di en qué carpeta dejar las capturas"}
mkdir -p "$CARPETA"
CARPETA=$(cd "$CARPETA" && pwd)

"$AQUI/guion/generar-proyecto.sh"

CAPTURAS_DIR="$CARPETA"
TEST_RUNNER_CAPTURAS_DIR="$CARPETA"
TEST_RUNNER_CAPTURAS_MAC_A_LA_VISTA="${CAPTURAS_MAC_A_LA_VISTA:-0}"
export CAPTURAS_DIR TEST_RUNNER_CAPTURAS_DIR TEST_RUNNER_CAPTURAS_MAC_A_LA_VISTA

if [ "${SOLO:-}" != "iphone" ]; then
    echo "== Capturas del Mac =="
    xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreoMac \
        -destination "platform=macOS" -derivedDataPath "$DERIVADO" \
        CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
        -only-testing:AteneaCorreoMacPruebas/CapturasPruebas test
fi

if [ "${SOLO:-}" != "mac" ]; then
    echo "== Capturas del iPhone ($DESTINO_IOS) =="
    xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreo \
        -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" \
        CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
        -only-testing:AteneaCorreoPruebas/CapturasPruebas test
fi

echo "Capturas en $CARPETA"
