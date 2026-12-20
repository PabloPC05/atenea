#!/bin/sh
# Lo que comparten los guiones de las pruebas reales: arrancar y parar **solo** los procesos que se lanzan aquí, por su PID.
#
# Nada de `pkill`, `killall` ni `pgrep -f` (regla del encargo): cada componente guarda su PID en `trabajo/pids/<nombre>.pid` y solo se
# para ese. Si el PID ya no es del proceso que se lanzó (porque se recicló), no se toca: se avisa.
set -eu

AQUI=$(cd "$(dirname "$0")" && pwd)
# Por defecto, el monorepo: la puerta en la raíz (puerta/) y el servidor de Correo en apps/correo/servidor. Se puede cambiar con
# ATENEA_REPO (raíz del repo de la puerta) y ATENEA_CORREO_REPO (carpeta que contiene servidor/). Por compatibilidad,
# ATENEA_SERVIDORES sigue valiendo si apunta a una carpeta con clones `atenea/` y `atenea-correo/` (o al propio monorepo).
if [ -z "${ATENEA_REPO:-}" ]; then
    RAIZ_REPO=$(cd "$AQUI/../../../.." && pwd)
else
    RAIZ_REPO=$ATENEA_REPO
fi
if [ -n "${ATENEA_SERVIDORES:-}" ]; then
    SERVIDORES=$ATENEA_SERVIDORES
    if [ -d "$SERVIDORES/atenea/puerta" ] || [ -d "$SERVIDORES/atenea-correo" ]; then
        PUERTA_REPO=${ATENEA_PUERTA_REPO:-$SERVIDORES/atenea}
        CORREO_REPO=${ATENEA_CORREO_REPO:-$SERVIDORES/atenea-correo}
    else
        PUERTA_REPO=${ATENEA_PUERTA_REPO:-$SERVIDORES}
        CORREO_REPO=${ATENEA_CORREO_REPO:-$SERVIDORES/apps/correo}
    fi
else
    SERVIDORES=$RAIZ_REPO
    PUERTA_REPO=${ATENEA_PUERTA_REPO:-$RAIZ_REPO}
    CORREO_REPO=${ATENEA_CORREO_REPO:-$RAIZ_REPO/apps/correo}
fi
TRABAJO=${ATENEA_TRABAJO:-$AQUI/trabajo}
PIDS="$TRABAJO/pids"
NODE=${NODE:-/opt/homebrew/bin/node}
PUERTO_PUERTA=${PUERTO_PUERTA:-8790}
PUERTO_CORREO=${PUERTO_CORREO:-8791}
PUERTO_INSPECTOR=${PUERTO_INSPECTOR:-8798}
PUERTO_CONTROL=${PUERTO_CONTROL:-8799}

export AQUI RAIZ_REPO SERVIDORES PUERTA_REPO CORREO_REPO TRABAJO PIDS NODE PUERTO_PUERTA PUERTO_CORREO PUERTO_INSPECTOR PUERTO_CONTROL

decir() { printf '%s\n' "$*"; }
morir() { printf '%s\n' "$*" >&2; exit 1; }

# `arrancar <nombre> <orden...>`: lanza en segundo plano, guarda el PID y deja el registro en `trabajo/registros/<nombre>.log`.
arrancar() {
    nombre=$1
    shift
    mkdir -p "$PIDS" "$TRABAJO/registros"
    if [ -f "$PIDS/$nombre.pid" ] && kill -0 "$(cat "$PIDS/$nombre.pid")" 2>/dev/null; then
        morir "Ya hay un «$nombre» vivo con el PID $(cat "$PIDS/$nombre.pid"): para todo con ./parar.sh antes de arrancar."
    fi
    # `exec` dentro del subshell: el PID guardado es el del proceso de verdad, no el de un envoltorio (si no, pararlo no lo para).
    ( exec "$@" >>"$TRABAJO/registros/$nombre.log" 2>&1 ) &
    echo $! >"$PIDS/$nombre.pid"
}

# `parar <nombre>`: solo el PID guardado, primero con TERM y si no se va, con KILL.
parar() {
    nombre=$1
    archivo="$PIDS/$nombre.pid"
    [ -f "$archivo" ] || return 0
    pid=$(cat "$archivo" 2>/dev/null || true)
    rm -f "$archivo"
    case "$pid" in
        ''|*[!0-9]*) return 0 ;;
    esac
    kill -0 "$pid" 2>/dev/null || return 0
    kill -TERM "$pid" 2>/dev/null || true
    espera=0
    while kill -0 "$pid" 2>/dev/null && [ "$espera" -lt 100 ]; do
        espera=$((espera + 1))
        sleep 0.1
    done
    if kill -0 "$pid" 2>/dev/null; then
        kill -KILL "$pid" 2>/dev/null || true
    fi
    decir "Parado: $nombre (PID $pid)."
}

# `esperar_url <nombre> <url> [intentos]`: espera a que conteste 2xx/3xx, hasta 30 s por defecto.
esperar_url() {
    nombre=$1
    url=$2
    intentos=${3:-150}
    i=0
    while [ "$i" -lt "$intentos" ]; do
        codigo=$(curl -s -o /dev/null -m 1 -w '%{http_code}' "$url" 2>/dev/null || echo 000)
        case "$codigo" in
            2*|3*) return 0 ;;
        esac
        i=$((i + 1))
        sleep 0.2
    done
    decir "«$nombre» no ha contestado en $url (último código: $codigo). Mira trabajo/registros/$nombre.log." >&2
    return 1
}

# `puerto_libre <puerto>`: si hay alguien escuchando, se dice y se para (trabajan otros agentes en este Mac).
puerto_libre() {
    puerto=$1
    if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$puerto" -sTCP:LISTEN >/dev/null 2>&1; then
        morir "El puerto $puerto ya está ocupado por otro proceso: no es mío y no lo toco. Para las pruebas reales hace falta libre."
    fi
}

# El testigo de los procesos de prueba (el inspector y el control lo piden): 32 bytes al azar, en un fichero 0600.
preparar_testigo() {
    mkdir -p "$TRABAJO"
    chmod 700 "$TRABAJO"
    if [ ! -f "$TRABAJO/testigo" ]; then
        "$NODE" -e 'const {randomBytes}=require("node:crypto");process.stdout.write(randomBytes(32).toString("base64url")+"\n")' >"$TRABAJO/testigo"
        chmod 600 "$TRABAJO/testigo"
    fi
}

# La clave que comparten la puerta y el servidor del correo (contrato §4.4): un fichero 0600 y la misma para los dos.
preparar_clave() {
    mkdir -p "$TRABAJO/claves"
    chmod 700 "$TRABAJO/claves"
    if [ ! -f "$TRABAJO/claves/correo.clave" ]; then
        "$NODE" -e 'const {randomBytes}=require("node:crypto");process.stdout.write(randomBytes(48).toString("base64url")+"\n")' >"$TRABAJO/claves/correo.clave"
        chmod 600 "$TRABAJO/claves/correo.clave"
    fi
}
