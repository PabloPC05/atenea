#!/bin/sh
# Pasa todas las pruebas contra los servidores de verdad: las de AteneaKit contra la puerta y las de la app contra la puerta y el
# correo, en el Mac y en el simulador del iPhone.
#
# Antes hay que arrancarlos (y dejarlos vivos):
#
#   pruebas-reales/arrancar.sh
#   ./guion/pruebas-reales.sh          # todo
#   ./guion/pruebas-reales.sh ateneakit   # solo el paquete
#
# Cuando se acabe: pruebas-reales/parar.sh
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
TRABAJO=${ATENEA_TRABAJO:-$AQUI/pruebas-reales/trabajo}
ATENEAKIT=${ATENEAKIT_RUTA:-$AQUI/../../../apple/AteneaKit}
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17}
DERIVADO=${DERIVADO:-$AQUI/build}
NODE=${NODE:-/opt/homebrew/bin/node}
QUE=${1:-todo}

[ -f "$TRABAJO/estado.json" ] || {
    echo "No hay trabajo/estado.json: arranca los servidores con pruebas-reales/arrancar.sh" >&2
    exit 1
}
curl -s -m 2 -o /dev/null "http://127.0.0.1:8799/listo" || {
    echo "El control de las pruebas reales no contesta en 127.0.0.1:8799: arranca con pruebas-reales/arrancar.sh" >&2
    exit 1
}

SERVIDOR=$("$NODE" -e 'const f=require("node:fs");process.stdout.write(JSON.parse(f.readFileSync(process.argv[1],"utf8")).servidor)' "$TRABAJO/estado.json")
CONTROL=$("$NODE" -e 'const f=require("node:fs");process.stdout.write(JSON.parse(f.readFileSync(process.argv[1],"utf8")).control)' "$TRABAJO/estado.json")
TESTIGO=$(cat "$TRABAJO/testigo")

ATENEA_REAL_SERVIDOR="$SERVIDOR"
ATENEA_REAL_CONTROL="$CONTROL"
ATENEA_REAL_TESTIGO="$TESTIGO"
export ATENEA_REAL_SERVIDOR ATENEA_REAL_CONTROL ATENEA_REAL_TESTIGO
TEST_RUNNER_ATENEA_REAL_SERVIDOR="$SERVIDOR"
TEST_RUNNER_ATENEA_REAL_CONTROL="$CONTROL"
TEST_RUNNER_ATENEA_REAL_TESTIGO="$TESTIGO"
export TEST_RUNNER_ATENEA_REAL_SERVIDOR TEST_RUNNER_ATENEA_REAL_CONTROL TEST_RUNNER_ATENEA_REAL_TESTIGO

if [ "$QUE" = "todo" ] || [ "$QUE" = "ateneakit" ]; then
    if [ ! -f "$ATENEAKIT/Package.swift" ]; then
        echo "No encuentro AteneaKit en $ATENEAKIT (falta Package.swift)" >&2
        echo "Di dónde está con ATENEAKIT_RUTA=/ruta/a/atenea/apple/AteneaKit" >&2
        exit 1
    fi
    echo "== AteneaKit contra la puerta de verdad =="
    (cd "$ATENEAKIT" && swift test)
fi

if [ "$QUE" = "todo" ] || [ "$QUE" = "app" ]; then
    "$AQUI/guion/generar-proyecto.sh"
    echo "== La app contra los dos servidores, en el Mac =="
    xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreoMac \
        -destination 'platform=macOS' -derivedDataPath "$DERIVADO" \
        CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
        -skip-testing:AteneaCorreoMacUITests test
    echo "== La app contra los dos servidores, en el simulador ($DESTINO_IOS) =="
    xcodebuild -project "$AQUI/AteneaCorreo.xcodeproj" -scheme AteneaCorreo \
        -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" \
        CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO test
fi

echo "Pruebas reales pasadas. Para parar los servidores: pruebas-reales/parar.sh"
