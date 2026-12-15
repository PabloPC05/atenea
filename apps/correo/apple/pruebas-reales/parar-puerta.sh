#!/bin/sh
# Para solo la puerta (el PID de `trabajo/pids/puerta.pid`). Nada de matar por nombre.
set -eu
. "$(dirname "$0")/comun.sh"
parar puerta
