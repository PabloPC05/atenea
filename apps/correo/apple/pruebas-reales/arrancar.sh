#!/bin/sh
# Arranca todo lo de verdad, en 127.0.0.1: los juguetes (IMAP y SMTP), el servidor de Correo y la puerta, y deja el control.
#
#   ./arrancar.sh            # arranca (si ya había datos, los reutiliza)
#   ./arrancar.sh --limpio   # borra trabajo/ antes: datos, copia y cuentas nuevas
#
# En el monorepo, la puerta es la de este mismo repo (`puerta/`, en la raíz) y el servidor es `apps/correo/servidor`: no se tocan,
# solo se compilan y se arrancan desde aquí. Se puede cambiar con `ATENEA_REPO` (raíz de la puerta) y `ATENEA_CORREO_REPO` (carpeta
# con `servidor/`), o con `ATENEA_SERVIDORES` si apunta a clones `atenea/` y `atenea-correo/`.
set -eu
. "$(dirname "$0")/comun.sh"

LIMPIAR=0
case "${1:-}" in
    --limpio) LIMPIAR=1 ;;
    '') ;;
    *) morir "No conozco «$1»: es --limpio o nada." ;;
esac

[ -d "$PUERTA_REPO/puerta" ] || morir "No encuentro la puerta en $PUERTA_REPO/puerta. En el monorepo es la raíz; di otra con ATENEA_REPO=... (o ATENEA_PUERTA_REPO=...)."
[ -f "$CORREO_REPO/servidor/servidor.mjs" ] || morir "No encuentro el servidor de Correo en $CORREO_REPO/servidor/servidor.mjs. Di otra con ATENEA_CORREO_REPO=... (o ATENEA_SERVIDORES=...)."

if [ "$LIMPIAR" = 1 ]; then
    parar control; parar puerta; parar correo; parar juguetes
    rm -rf "$TRABAJO"
    decir "Borrado trabajo/."
fi

mkdir -p "$TRABAJO/datos/puerta" "$TRABAJO/datos/correo" "$PIDS" "$TRABAJO/registros"
chmod 700 "$TRABAJO" "$TRABAJO/datos" "$TRABAJO/datos/puerta" "$TRABAJO/datos/correo"
preparar_testigo
preparar_clave

# La puerta, compilada (solo si falta: compilar es lo caro y ya está hecho casi siempre).
if [ ! -f "$PUERTA_REPO/puerta/dist/main.js" ]; then
    decir "Compilando la puerta (una vez)…"
    if [ ! -d "$PUERTA_REPO/node_modules" ]; then
        (cd "$PUERTA_REPO" && npm install --no-audit --no-fund) || morir "No he podido instalar lo de la puerta."
    fi
    (cd "$PUERTA_REPO" && npm run build) || morir "No he podido compilar la puerta."
fi

# La configuración de la puerta: el origen de las passkeys es el de juguete del contrato; se escucha en 127.0.0.1 sin TLS, que es lo
# que hay en las pruebas (las apps aceptan http en 127.0.0.1 a propósito).
"$NODE" -e '
const fs = require("node:fs");
const [ruta, datos, clave, puerta, correo] = process.argv.slice(1);
const config = {
  escucha: "127.0.0.1",
  puerto: Number(puerta),
  datos,
  origen: "https://atenea.ejemplo.com",
  rpId: "atenea.ejemplo.com",
  rpNombre: "Atenea (pruebas reales)",
  sesionDias: 1,
  codigoArranqueMinutos: 30,
  emparejamientoMinutos: 5,
  recuperacionMinutos: 15,
  plazoAppMs: 5000,
  tamanoMaximo: 26214400,
  apps: [
    {
      nombre: "correo",
      url: `http://127.0.0.1:${correo}`,
      claveArchivo: clave,
      plazoMs: 5000,
      tamanoMaximo: 26214400,
      rutasPublicas: ["/api/v1/correo/oauth/volver"]
    }
  ]
};
fs.writeFileSync(ruta, JSON.stringify(config, null, 2) + "\n");
' "$TRABAJO/puerta.json" "$TRABAJO/datos/puerta" "$TRABAJO/claves/correo.clave" "$PUERTO_PUERTA" "$PUERTO_CORREO"

puerto_libre "$PUERTO_PUERTA"
puerto_libre "$PUERTO_CORREO"
puerto_libre "$PUERTO_INSPECTOR"
puerto_libre "$PUERTO_CONTROL"

# 1. Los juguetes: IMAP y SMTP en puertos que da el sistema, y el inspector en el suyo.
ATENEA_SERVIDORES="$SERVIDORES"
ATENEA_PUERTA_REPO="$PUERTA_REPO"
ATENEA_CORREO_REPO="$CORREO_REPO"
ATENEA_TRABAJO="$TRABAJO"
PUERTO_INSPECTOR="$PUERTO_INSPECTOR"
export ATENEA_SERVIDORES ATENEA_PUERTA_REPO ATENEA_CORREO_REPO ATENEA_TRABAJO PUERTO_INSPECTOR
arrancar juguetes "$NODE" "$AQUI/juguetes.mjs"
esperar_url juguetes "http://127.0.0.1:$PUERTO_INSPECTOR/salud" || exit 1
PUERTO_IMAP=$("$NODE" -e 'const f=require("node:fs");process.stdout.write(String(JSON.parse(f.readFileSync(process.argv[1],"utf8")).imap))' "$TRABAJO/juguetes.json")
PUERTO_SMTP=$("$NODE" -e 'const f=require("node:fs");process.stdout.write(String(JSON.parse(f.readFileSync(process.argv[1],"utf8")).smtp))' "$TRABAJO/juguetes.json")
decir "Juguetes: IMAP en $PUERTO_IMAP, SMTP en $PUERTO_SMTP."

# 2. El servidor del correo, con su clave compartida y la copia en trabajo/.
ATENEA_CORREO_DATOS="$TRABAJO/datos/correo"
ATENEA_CLAVE_PUERTA="$TRABAJO/claves/correo.clave"
ATENEA_CORREO_HOST=127.0.0.1
ATENEA_CORREO_PUERTO="$PUERTO_CORREO"
ATENEA_CORREO_RETENCION=8
ATENEA_CORREO_CADA_IMAP=300000
ATENEA_CORREO_IDLE=0
ATENEA_URL="http://127.0.0.1:$PUERTO_PUERTA"
export ATENEA_CORREO_DATOS ATENEA_CLAVE_PUERTA ATENEA_CORREO_HOST ATENEA_CORREO_PUERTO ATENEA_CORREO_RETENCION \
    ATENEA_CORREO_CADA_IMAP ATENEA_CORREO_IDLE ATENEA_URL
arrancar correo "$NODE" "$CORREO_REPO/servidor/servidor.mjs"
esperar_url correo "http://127.0.0.1:$PUERTO_CORREO/salud" || exit 1
decir "El servidor de Correo escucha en http://127.0.0.1:$PUERTO_CORREO."

# 3. La puerta.
"$AQUI/arrancar-puerta.sh"

# 4. El control: la sesión del dueño (passkey de software), el alta de las dos cuentas, la primera sincronización y los códigos de
#    emparejamiento que piden las pruebas. Se queda escuchando en 127.0.0.1:$PUERTO_CONTROL.
ATENEA_CONTROL_PUERTO="$PUERTO_CONTROL"
PUERTO_IMAP="$PUERTO_IMAP"
PUERTO_SMTP="$PUERTO_SMTP"
export ATENEA_CONTROL_PUERTO PUERTO_IMAP PUERTO_SMTP
arrancar control "$NODE" "$AQUI/control.mjs"
esperar_url control "http://127.0.0.1:$PUERTO_CONTROL/listo" 300 || exit 1

decir ""
decir "Todo arriba. Lo que las pruebas necesitan está en trabajo/estado.json:"
cat "$TRABAJO/estado.json"
