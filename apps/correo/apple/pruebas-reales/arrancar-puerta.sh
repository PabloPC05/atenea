#!/bin/sh
# Arranca solo la puerta de verdad (la del clon de `servidores/atenea`), con la configuración de `trabajo/puerta.json`.
#
# Lo usa `arrancar.sh` y también el control (`POST /puerta/arrancar`), que es como las pruebas se quedan sin conexión y vuelven.
set -eu
. "$(dirname "$0")/comun.sh"

[ -f "$TRABAJO/puerta.json" ] || morir "Falta trabajo/puerta.json: arranca todo con ./arrancar.sh la primera vez."
[ -f "$SERVIDORES/atenea/puerta/dist/main.js" ] || morir "La puerta no está compilada en $SERVIDORES/atenea/puerta/dist (npm install && npm run build)."

if [ -f "$PIDS/puerta.pid" ] && kill -0 "$(cat "$PIDS/puerta.pid")" 2>/dev/null; then
    decir "La puerta ya estaba viva (PID $(cat "$PIDS/puerta.pid"))."
    exit 0
fi
puerto_libre "$PUERTO_PUERTA"

ATENEA_CONFIG="$TRABAJO/puerta.json"
export ATENEA_CONFIG
arrancar puerta "$NODE" "$SERVIDORES/atenea/puerta/dist/main.js"
esperar_url puerta "http://127.0.0.1:$PUERTO_PUERTA/salud" || exit 1
decir "La puerta escucha en http://127.0.0.1:$PUERTO_PUERTA (PID $(cat "$PIDS/puerta.pid"))."
