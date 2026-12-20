#!/bin/sh
# Lo que comparten los guiones de las pruebas reales de Archivos: arrancar y parar **solo** los procesos que se lanzan aquí, por su
# PID.
#
# Nada de `pkill`, `killall` ni `pgrep -f`: cada componente guarda su PID en `trabajo/pids/<nombre>.pid` y solo se para ese. Si el PID
# ya no es del proceso que se lanzó (porque se recicló), no se toca.
set -eu

AQUI=$(cd "$(dirname "$0")" && pwd)
# La puerta sale de este mismo repo (en el monorepo, `puerta/` en la raíz; por defecto, el commit actual). Solo se lee (`git archive`).
if [ -z "${ATENEA_REPO:-}" ]; then
    ATENEA_REPO=$(cd "$AQUI/../../../.." && pwd)
fi
ATENEA_RAMA_PUERTA=${ATENEA_RAMA_PUERTA:-HEAD}
# El servidor de Archivos es el de este mismo repo, en apps/archivos/servidor.
if [ -z "${SERVIDOR_ARCHIVOS:-}" ]; then
    SERVIDOR_ARCHIVOS=$(cd "$AQUI/../../servidor" && pwd)
fi
TRABAJO=${ATENEA_TRABAJO:-$AQUI/trabajo}
PIDS="$TRABAJO/pids"
NODE=${NODE:-/opt/homebrew/bin/node}
# Los puertos de estas pruebas: 8890-8899, para no chocar con nada más de la máquina.
PUERTO_PUERTA=${PUERTO_PUERTA:-8890}
PUERTO_ARCHIVOS=${PUERTO_ARCHIVOS:-8891}
PUERTO_CONTROL=${PUERTO_CONTROL:-8899}
PUERTA_FUENTE="$TRABAJO/puerta-fuente"

export AQUI ATENEA_REPO ATENEA_RAMA_PUERTA SERVIDOR_ARCHIVOS TRABAJO PIDS NODE PUERTO_PUERTA PUERTO_ARCHIVOS PUERTO_CONTROL \
    PUERTA_FUENTE

decir() { printf '%s\n' "$*"; }
morir() { printf '%s\n' "$*" >&2; exit 1; }

# `arrancar <nombre> <orden...>`: lanza en segundo plano, guarda el PID y deja el registro en `trabajo/registros/<nombre>.log`.
arrancar() {
    nombre=$1
    shift
    mkdir -p "$PIDS" "$TRABAJO/registros"
    if [ -f "$PIDS/$nombre.pid" ] && kill -0 "$(cat "$PIDS/$nombre.pid")" 2>/dev/null; then
        morir "Ya hay un «${nombre}» vivo con el PID $(cat "$PIDS/$nombre.pid"): para todo con ./parar.sh antes de arrancar."
    fi
    # `exec` dentro del subshell: el PID guardado es el del proceso de verdad, no el de un envoltorio.
    ( exec "$@" >>"$TRABAJO/registros/$nombre.log" 2>&1 ) &
    echo $! >"$PIDS/$nombre.pid"
}

# `parar <nombre>`: solo el PID guardado, y solo si sigue siendo un `node` (lo que se lanzó aquí); primero TERM y, si no se va, KILL.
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
    orden=$(ps -o comm= -p "$pid" 2>/dev/null || true)
    case "$orden" in
        *node*) ;;
        *) decir "El PID $pid de «${nombre}» ya no es de un node ($orden): no lo toco." ; return 0 ;;
    esac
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

# `esperar_url <nombre> <url> [intentos]`: espera a que conteste 2xx/3xx/4xx, hasta 30 s por defecto.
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
    decir "«${nombre}» no ha contestado en $url (último código: $codigo). Mira trabajo/registros/$nombre.log." >&2
    return 1
}

# `puerto_libre <puerto>`: si hay alguien escuchando, se dice y se para (trabajan otros agentes en este Mac).
puerto_libre() {
    puerto=$1
    if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$puerto" -sTCP:LISTEN >/dev/null 2>&1; then
        morir "El puerto $puerto ya está ocupado por otro proceso: no es mío y no lo toco. Para las pruebas reales hace falta libre."
    fi
}

# El testigo del control (32 bytes al azar, 0600): lo piden todas sus rutas menos /listo.
preparar_testigo() {
    mkdir -p "$TRABAJO"
    chmod 700 "$TRABAJO"
    if [ ! -f "$TRABAJO/testigo" ]; then
        "$NODE" -e 'const {randomBytes}=require("node:crypto");process.stdout.write(randomBytes(32).toString("base64url")+"\n")' >"$TRABAJO/testigo"
        chmod 600 "$TRABAJO/testigo"
    fi
}

# La clave que comparten la puerta y el servidor de Archivos (contrato §4.4): un fichero 0600, la misma para los dos.
preparar_clave() {
    mkdir -p "$TRABAJO/claves"
    chmod 700 "$TRABAJO/claves"
    if [ ! -f "$TRABAJO/claves/archivos.clave" ]; then
        "$NODE" -e 'const {randomBytes}=require("node:crypto");process.stdout.write(randomBytes(48).toString("base64url")+"\n")' >"$TRABAJO/claves/archivos.clave"
        chmod 600 "$TRABAJO/claves/archivos.clave"
    fi
}
