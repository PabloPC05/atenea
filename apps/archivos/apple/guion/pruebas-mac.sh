#!/bin/sh
# Pasa las pruebas de la app de Archivos en el Mac sin abrir ventanas ni firmar (contra el juguete).
#
# El destino de pruebas compila las fuentes de la app en el propio paquete y no tiene TEST_HOST: xctest las ejecuta sin lanzar
# la app ni crear ventanas. Las pruebas de integración real no se incluyen aquí.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
DERIVADO=${DERIVADO:-$AQUI/DerivedData}
JOBS=${JOBS:-2}

"$AQUI/guion/generar-proyecto.sh"

echo "== Pruebas en el Mac =="
xcodebuild -project "$AQUI/AteneaArchivos.xcodeproj" -scheme AteneaArchivosMac \
    -destination "platform=macOS" -derivedDataPath "$DERIVADO/mac" -jobs "$JOBS" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO test

echo "Pruebas del Mac pasadas."
