#!/bin/sh
# Para todo lo que arrancó `arrancar.sh`, por su PID y en orden inverso (el control, la puerta, el correo y los juguetes).
#
#   ./parar.sh            # para los procesos y deja los datos
#   ./parar.sh --limpio   # además borra trabajo/ (datos, copia, claves y registros)
set -eu
. "$(dirname "$0")/comun.sh"

LIMPIAR=0
case "${1:-}" in
    --limpio) LIMPIAR=1 ;;
    '') ;;
    *) morir "No conozco «$1»: es --limpio o nada." ;;
esac

parar control
parar puerta
parar correo
parar juguetes

if [ "$LIMPIAR" = 1 ]; then
    rm -rf "$TRABAJO"
    decir "Borrado trabajo/."
else
    decir "Parado. Los datos se quedan en trabajo/."
fi
