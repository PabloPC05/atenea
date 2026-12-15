#!/bin/sh
# Pasa las pruebas de la app contra la puerta y el servidor de Archivos de verdad, en el simulador del iPhone (las de integración y
# la de interfaz).
#
# Antes hay que arrancarlos (y dejarlos vivos):
#
#   pruebas-reales/arrancar.sh --limpio
#   ./guion/pruebas-reales.sh
#   pruebas-reales/parar.sh
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
TRABAJO=${ATENEA_TRABAJO:-$AQUI/pruebas-reales/trabajo}
DESTINO_IOS=${DESTINO_IOS:-platform=iOS Simulator,name=iPhone 17e}
DERIVADO=${DERIVADO:-$AQUI/DerivedData}
NODE=${NODE:-/opt/homebrew/bin/node}
PUERTO_CONTROL=${PUERTO_CONTROL:-8899}

[ -f "$TRABAJO/estado.json" ] || {
    echo "No hay trabajo/estado.json: arranca los servidores con pruebas-reales/arrancar.sh" >&2
    exit 1
}
curl -s -m 2 -o /dev/null "http://127.0.0.1:$PUERTO_CONTROL/listo" || {
    echo "El control de las pruebas reales no contesta en 127.0.0.1:$PUERTO_CONTROL: arranca con pruebas-reales/arrancar.sh" >&2
    exit 1
}

leer() { "$NODE" -e 'const f=require("node:fs");process.stdout.write(String(JSON.parse(f.readFileSync(process.argv[1],"utf8"))[process.argv[2]]))' "$TRABAJO/estado.json" "$1"; }
SERVIDOR=$(leer servidor)
CONTROL=$(leer control)
TESTIGO=$(cat "$TRABAJO/testigo")

# En el proceso de las pruebas (unitarias) y en el de la de interfaz (`TEST_RUNNER_`).
ATENEA_REAL_SERVIDOR="$SERVIDOR"
ATENEA_REAL_CONTROL="$CONTROL"
ATENEA_REAL_TESTIGO="$TESTIGO"
TEST_RUNNER_ATENEA_REAL_SERVIDOR="$SERVIDOR"
TEST_RUNNER_ATENEA_REAL_CONTROL="$CONTROL"
TEST_RUNNER_ATENEA_REAL_TESTIGO="$TESTIGO"
export ATENEA_REAL_SERVIDOR ATENEA_REAL_CONTROL ATENEA_REAL_TESTIGO \
    TEST_RUNNER_ATENEA_REAL_SERVIDOR TEST_RUNNER_ATENEA_REAL_CONTROL TEST_RUNNER_ATENEA_REAL_TESTIGO

"$AQUI/guion/generar-proyecto.sh"
echo "== La app contra la puerta y Archivos de verdad, en el simulador ($DESTINO_IOS) =="
xcodebuild -project "$AQUI/AteneaArchivos.xcodeproj" -scheme AteneaArchivos \
    -destination "$DESTINO_IOS" -derivedDataPath "$DERIVADO" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO "$@" test

echo "Pruebas reales pasadas. Para parar los servidores: pruebas-reales/parar.sh"
