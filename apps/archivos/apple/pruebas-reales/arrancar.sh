#!/bin/sh
# Arranca todo lo de verdad, en 127.0.0.1: el servidor de Archivos de este repo, la puerta de este mismo repo (en el monorepo,
# `puerta/` en la raíz) y el control de las pruebas.
#
#   ./arrancar.sh            # arranca (si ya había datos, los reutiliza)
#   ./arrancar.sh --limpio   # borra los datos de antes (la puerta compilada se queda: compilarla es lo caro)
set -eu
. "$(dirname "$0")/comun.sh"

LIMPIAR=0
case "${1:-}" in
    --limpio) LIMPIAR=1 ;;
    '') ;;
    *) morir "No conozco «$1»: es --limpio o nada." ;;
esac

git -C "$ATENEA_REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1 \
    || morir "No encuentro un repo git con la puerta en $ATENEA_REPO: dilo con ATENEA_REPO=/ruta/al/clon/de/atenea."
[ -d "$ATENEA_REPO/puerta" ] || morir "No encuentro la puerta en $ATENEA_REPO/puerta: dilo con ATENEA_REPO=/ruta/al/clon/de/atenea."
[ -f "$SERVIDOR_ARCHIVOS/src/principal.mjs" ] || morir "No encuentro el servidor de Archivos en $SERVIDOR_ARCHIVOS (dilo con SERVIDOR_ARCHIVOS=...)."

if [ "$LIMPIAR" = 1 ]; then
    parar control; parar puerta; parar archivos
    rm -rf "$TRABAJO/datos" "$TRABAJO/claves" "$TRABAJO/pids" "$TRABAJO/registros" "$TRABAJO/control.json" \
        "$TRABAJO/estado.json" "$TRABAJO/puerta.json" "$TRABAJO/testigo"
    decir "Borrados los datos de trabajo/ (la puerta compilada se queda)."
fi

mkdir -p "$TRABAJO/datos/puerta" "$TRABAJO/datos/archivos/raiz" "$TRABAJO/datos/archivos/indice" "$PIDS" "$TRABAJO/registros"
chmod 700 "$TRABAJO" "$TRABAJO/datos" "$TRABAJO/datos/puerta" "$TRABAJO/datos/archivos"
preparar_testigo
preparar_clave

# La puerta: se saca del repo con `git archive` (sin tocar su copia de trabajo) y se compila una vez.
if [ ! -f "$PUERTA_FUENTE/puerta/dist/main.js" ]; then
    decir "Sacando la puerta de $ATENEA_RAMA_PUERTA y compilándola (una vez)…"
    rm -rf "$PUERTA_FUENTE"
    ARCHIVO_PUERTA="$TRABAJO/puerta-fuente.tar"
    git -C "$ATENEA_REPO" archive --output="$ARCHIVO_PUERTA" "$ATENEA_RAMA_PUERTA" \
        package.json package-lock.json tsconfig.base.json paquetes puerta \
        || { rm -f "$ARCHIVO_PUERTA"; morir "No he podido sacar la puerta de $ATENEA_REPO ($ATENEA_RAMA_PUERTA)."; }
    mkdir -p "$PUERTA_FUENTE"
    tar -x -f "$ARCHIVO_PUERTA" -C "$PUERTA_FUENTE" \
        || { rm -rf "$PUERTA_FUENTE" "$ARCHIVO_PUERTA"; morir "No he podido descomprimir la puerta de $ATENEA_REPO ($ATENEA_RAMA_PUERTA)."; }
    rm -f "$ARCHIVO_PUERTA"
    (cd "$PUERTA_FUENTE" && npm ci --no-audit --no-fund >/dev/null) || morir "No he podido instalar lo de la puerta."
    (cd "$PUERTA_FUENTE" && npm run build >/dev/null) || morir "No he podido compilar la puerta."
fi

# La configuración de la puerta: el origen de las passkeys es el de juguete del contrato; se escucha en 127.0.0.1 sin TLS (las apps
# aceptan http solo en 127.0.0.1). La ruta pública de los enlaces de Archivos, como en `puerta.ejemplo.json`.
"$NODE" -e '
const fs = require("node:fs");
const [ruta, datos, clave, puerta, archivos] = process.argv.slice(1);
const config = {
  escucha: "127.0.0.1",
  puerto: Number(puerta),
  datos,
  origen: "https://atenea.ejemplo.com",
  rpId: "atenea.ejemplo.com",
  rpNombre: "Atenea (pruebas de Archivos)",
  sesionDias: 1,
  codigoArranqueMinutos: 30,
  emparejamientoMinutos: 5,
  recuperacionMinutos: 15,
  plazoAppMs: 15000,
  tamanoMaximo: 26214400,
  apps: [
    {
      nombre: "archivos",
      url: `http://127.0.0.1:${archivos}`,
      claveArchivo: clave,
      plazoMs: 15000,
      tamanoMaximo: 26214400,
      rutasPublicas: [
        { ruta: "/api/v1/archivos/compartido/*", metodos: ["GET", "HEAD", "PUT"] },
        "/archivos/compartido/*"
      ]
    }
  ]
};
fs.writeFileSync(ruta, JSON.stringify(config, null, 2) + "\n");
' "$TRABAJO/puerta.json" "$TRABAJO/datos/puerta" "$TRABAJO/claves/archivos.clave" "$PUERTO_PUERTA" "$PUERTO_ARCHIVOS"

puerto_libre "$PUERTO_PUERTA"
puerto_libre "$PUERTO_ARCHIVOS"
puerto_libre "$PUERTO_CONTROL"

# 1. El servidor de Archivos, con su clave compartida y sus datos en trabajo/. El escaneo, cada 2 s: lo que siembra el control se ve
#    enseguida. Trozos de 16 MB, como en producción.
ATENEA_ARCHIVOS_RAIZ="$TRABAJO/datos/archivos/raiz"
ATENEA_ARCHIVOS_INDICE="$TRABAJO/datos/archivos/indice/index.sqlite"
ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO="$TRABAJO/claves/archivos.clave"
ATENEA_ARCHIVOS_ESCUCHA=127.0.0.1
ATENEA_ARCHIVOS_PUERTO="$PUERTO_ARCHIVOS"
ATENEA_ARCHIVOS_URL_PUBLICA="http://127.0.0.1:$PUERTO_PUERTA"
ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS=2
ATENEA_ARCHIVOS_ESPERA_HASH_SEGUNDOS=0
export ATENEA_ARCHIVOS_RAIZ ATENEA_ARCHIVOS_INDICE ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO ATENEA_ARCHIVOS_ESCUCHA \
    ATENEA_ARCHIVOS_PUERTO ATENEA_ARCHIVOS_URL_PUBLICA ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS ATENEA_ARCHIVOS_ESPERA_HASH_SEGUNDOS
arrancar archivos "$NODE" --disable-warning=ExperimentalWarning "$SERVIDOR_ARCHIVOS/src/principal.mjs"
esperar_url archivos "http://127.0.0.1:$PUERTO_ARCHIVOS/salud" || exit 1
decir "El servidor de Archivos escucha en http://127.0.0.1:$PUERTO_ARCHIVOS."

# 2. La puerta.
"$AQUI/arrancar-puerta.sh"

# 3. El control: la sesión del dueño (passkey de software), los archivos sembrados y los códigos de emparejamiento que piden las
#    pruebas. Se queda escuchando en 127.0.0.1:$PUERTO_CONTROL.
ATENEA_CONTROL_PUERTO="$PUERTO_CONTROL"
ATENEA_TRABAJO="$TRABAJO"
export ATENEA_CONTROL_PUERTO ATENEA_TRABAJO ATENEA_ARCHIVOS_RAIZ
arrancar control "$NODE" "$AQUI/control.mjs"
esperar_url control "http://127.0.0.1:$PUERTO_CONTROL/listo" 300 || exit 1

decir ""
decir "Todo arriba. Lo que las pruebas necesitan está en trabajo/estado.json:"
cat "$TRABAJO/estado.json"
