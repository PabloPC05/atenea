#!/bin/sh
# Capturas de diseño de todas las pantallas, en claro, en oscuro y con la letra más grande, contra la puerta y Archivos de verdad.
#
#   pruebas-reales/arrancar.sh --limpio && node pruebas-reales/muestras.mjs
#   ./guion/capturas.sh /ruta/de/salida        # deja salida/claro, salida/oscuro y salida/letra-grande
#   pruebas-reales/parar.sh
#
# Solo cambia el aspecto y el tamaño de letra del simulador (con `simctl ui`), y al acabar los deja como estaban de fábrica.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
SALIDA=${1:?"Di dónde dejar las capturas: guion/capturas.sh /ruta"}
mkdir -p "$SALIDA"
SALIDA=$(cd "$SALIDA" && pwd)
TRABAJO=${ATENEA_TRABAJO:-$AQUI/pruebas-reales/trabajo}
NOMBRE_SIMULADOR=${NOMBRE_SIMULADOR:-iPhone 17e}
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=$NOMBRE_SIMULADOR}
DERIVADO=${DERIVADO:-$AQUI/DerivedData}
NODE=${NODE:-/opt/homebrew/bin/node}
MODOS=${MODOS:-claro oscuro letra-grande}

[ -f "$TRABAJO/estado.json" ] || { echo "Arranca antes los servidores: pruebas-reales/arrancar.sh" >&2; exit 1; }
leer() { "$NODE" -e 'const f=require("node:fs");process.stdout.write(String(JSON.parse(f.readFileSync(process.argv[1],"utf8"))[process.argv[2]]))' "$TRABAJO/estado.json" "$1"; }
TEST_RUNNER_ATENEA_REAL_SERVIDOR=$(leer servidor)
TEST_RUNNER_ATENEA_REAL_CONTROL=$(leer control)
TEST_RUNNER_ATENEA_REAL_TESTIGO=$(cat "$TRABAJO/testigo")
export TEST_RUNNER_ATENEA_REAL_SERVIDOR TEST_RUNNER_ATENEA_REAL_CONTROL TEST_RUNNER_ATENEA_REAL_TESTIGO

UDID=$(xcrun simctl list devices available | sed -n "s/^ *$NOMBRE_SIMULADOR (\([0-9A-F-]*\)).*/\1/p" | head -1)
[ -n "$UDID" ] || { echo "No encuentro el simulador «$NOMBRE_SIMULADOR»." >&2; exit 1; }
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" >/dev/null

restaurar() {
    xcrun simctl ui "$UDID" appearance light 2>/dev/null || true
    xcrun simctl ui "$UDID" content_size large 2>/dev/null || true
}
trap restaurar EXIT

"$AQUI/guion/generar-proyecto.sh"
xcodebuild -project "$AQUI/AteneaArchivos.xcodeproj" -scheme AteneaArchivos -destination "$DESTINO_IOS" \
    -derivedDataPath "$DERIVADO" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO -quiet build-for-testing

for modo in $MODOS; do
    case "$modo" in
        claro) aspecto=light; letra=large ;;
        oscuro) aspecto=dark; letra=large ;;
        letra-grande) aspecto=light; letra=accessibility-extra-large ;;
        *) echo "No conozco el modo «$modo»." >&2; exit 1 ;;
    esac
    echo "== Capturas: $modo =="
    xcrun simctl ui "$UDID" appearance "$aspecto"
    xcrun simctl ui "$UDID" content_size "$letra"
    rm -rf "${SALIDA:?}/$modo"
    # Cada pasada empieza de cero (sin emparejar y sin copia), para que las capturas sean siempre las mismas.
    xcrun simctl uninstall "$UDID" org.atenea.archivos 2>/dev/null || true
    TEST_RUNNER_ATENEA_CAPTURAS="$SALIDA/$modo" xcodebuild -project "$AQUI/AteneaArchivos.xcodeproj" -scheme AteneaArchivos \
        -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO -quiet \
        -only-testing:AteneaArchivosUITests/CapturasUITests test-without-building || echo "(alguna captura de $modo ha fallado: mira arriba)"
    ls "$SALIDA/$modo" 2>/dev/null | wc -l | xargs echo "  capturas:"
done
