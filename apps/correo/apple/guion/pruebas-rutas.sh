#!/bin/sh
# Pruebas de rutas en Linux o macOS, sin Xcode ni compilar nada: el generador encuentra AteneaKit en el monorepo, respeta
# ATENEAKIT_RUTA (también con espacios y rutas relativas) y falla con diagnóstico si falta; el arnés de pruebas reales resuelve
# sus rutas del monorepo y sus overrides con espacios.
set -eu

AQUI=$(cd "$(dirname "$0")/.." && pwd)
RAIZ=$(cd "$AQUI/../../.." && pwd)
GENERADOR="$AQUI/guion/generar-proyecto.sh"
GENERADO="$AQUI/proyecto-generado.yml"
COMUN="$AQUI/pruebas-reales/comun.sh"
ARRANCAR="$AQUI/pruebas-reales/arrancar.sh"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/atenea-rutas.XXXXXX")
RESPALDO=0
TENIA_GENERADO=0
if [ -f "$GENERADO" ]; then cp "$GENERADO" "$TMP/previa.yml"; RESPALDO=1; fi
if [ -d "$AQUI/Generado" ]; then TENIA_GENERADO=1; fi

limpiar() {
    if [ "$RESPALDO" = 1 ]; then cp "$TMP/previa.yml" "$GENERADO"; else rm -f "$GENERADO"; fi
    if [ "$TENIA_GENERADO" = 0 ]; then rmdir "$AQUI/Generado" 2>/dev/null || true; fi
    rm -rf "$TMP"
}
trap limpiar EXIT HUP INT TERM

fallar() { echo "FALLO: $*" >&2; exit 1; }
comprobar_path() {
    grep -Fxq "    path: $2" "$1" || { echo "Esperaba «path: $2» en $1:" >&2; cat "$1" >&2; exit 1; }
}
valores_comun() {
    sh -c '. "$0"; printf "%s\n%s\n%s\n" "$PUERTA_REPO" "$CORREO_REPO" "$TRABAJO"' "$COMUN"
}
linea() { printf '%s\n' "$1" | sed -n "${2}p"; }

# xcodegen falso: no genera proyecto, solo comprueba que recibe un --spec existente.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/xcodegen" <<'XCODEGEN'
#!/bin/sh
spec=""
while [ $# -gt 0 ]; do
    case "$1" in
        --spec) spec=${2:-}; shift 2 ;;
        *) shift ;;
    esac
done
[ -n "$spec" ] && [ -f "$spec" ] || { echo "xcodegen de prueba: falta --spec" >&2; exit 2; }
exit 0
XCODEGEN
chmod +x "$TMP/bin/xcodegen"
PATH="$TMP/bin:$PATH"
export PATH

rm -f "$GENERADO"
( unset ATENEAKIT_RUTA; "$GENERADOR" >/dev/null )
ESPERADA=$(cd "$RAIZ/apple/AteneaKit" && pwd)
comprobar_path "$GENERADO" "$ESPERADA"
grep -Fq "__ATENEAKIT__" "$AQUI/proyecto.yml" || fallar "proyecto.yml ya no tiene el marcador"
echo "ok - el generador usa el AteneaKit del monorepo por defecto"

CON_ESPACIOS="$TMP/ruta con espacios/AteneaKit"
mkdir -p "$CON_ESPACIOS"
printf '// Paquete de prueba\n' >"$CON_ESPACIOS/Package.swift"
rm -f "$GENERADO"
ATENEAKIT_RUTA="$CON_ESPACIOS" "$GENERADOR" >/dev/null
ESPERADA=$(cd "$CON_ESPACIOS" && pwd)
comprobar_path "$GENERADO" "$ESPERADA"
echo "ok - ATENEAKIT_RUTA absoluto con espacios"

rm -f "$GENERADO"
( cd "$TMP" && ATENEAKIT_RUTA="ruta con espacios/AteneaKit" "$GENERADOR" >/dev/null )
comprobar_path "$GENERADO" "$ESPERADA"
echo "ok - ATENEAKIT_RUTA relativo con espacios"

rm -f "$GENERADO"
FALTA="$TMP/no existe/AteneaKit"
if ATENEAKIT_RUTA="$FALTA" "$GENERADOR" >"$TMP/salida" 2>"$TMP/error"; then
    fallar "el generador aceptó una ruta sin Package.swift"
fi
grep -Fq "$FALTA" "$TMP/error" || fallar "el error no dice la ruta: $(cat "$TMP/error")"
grep -Fq "ATENEAKIT_RUTA" "$TMP/error" || fallar "el error no dice cómo corregirlo"
[ ! -e "$GENERADO" ] || fallar "no debe crear el proyecto si falta AteneaKit"
echo "ok - diagnóstico claro si falta ATENEAKIT_RUTA"

FALSO="$TMP/monorepo sin paquete"
mkdir -p "$FALSO/apps/correo/apple/guion"
cp "$GENERADOR" "$FALSO/apps/correo/apple/guion/generar-proyecto.sh"
cp "$AQUI/proyecto.yml" "$FALSO/apps/correo/apple/proyecto.yml"
if ( unset ATENEAKIT_RUTA; sh "$FALSO/apps/correo/apple/guion/generar-proyecto.sh" ) >"$TMP/salida" 2>"$TMP/error"; then
    fallar "el generador aceptó un monorepo sin apple/AteneaKit"
fi
grep -Fq "$FALSO/apple/AteneaKit" "$TMP/error" || fallar "el error no dice la ruta del monorepo: $(cat "$TMP/error")"
echo "ok - diagnóstico claro si falta el AteneaKit del monorepo"

mkdir -p "$FALSO/apple/AteneaKit"
printf '// Paquete de prueba\n' >"$FALSO/apple/AteneaKit/Package.swift"
( unset ATENEAKIT_RUTA; sh "$FALSO/apps/correo/apple/guion/generar-proyecto.sh" >/dev/null )
ESPERADA=$(cd "$FALSO/apple/AteneaKit" && pwd)
comprobar_path "$FALSO/apps/correo/apple/proyecto-generado.yml" "$ESPERADA"
echo "ok - monorepo en una ruta con espacios"

SIN_XCODEGEN="$TMP/bin-sin-xcodegen"
mkdir -p "$SIN_XCODEGEN"
for herramienta in dirname mkdir awk; do
    ln -s "$(command -v "$herramienta")" "$SIN_XCODEGEN/$herramienta"
done
rm -rf "$FALSO/apps/correo/apple/Generado" "$FALSO/apps/correo/apple/proyecto-generado.yml"
if PATH="$SIN_XCODEGEN" /bin/sh "$FALSO/apps/correo/apple/guion/generar-proyecto.sh" >"$TMP/salida" 2>"$TMP/error"; then
    fallar "el generador siguió sin xcodegen"
fi
grep -Fq "xcodegen" "$TMP/error" || fallar "el error no dice que falta xcodegen: $(cat "$TMP/error")"
[ ! -e "$FALSO/apps/correo/apple/proyecto-generado.yml" ] || fallar "no debe crear proyecto-generado.yml si falta xcodegen"
[ ! -d "$FALSO/apps/correo/apple/Generado" ] || fallar "no debe crear Generado si falta xcodegen"
echo "ok - diagnóstico claro y sin restos si falta xcodegen"

valores=$( unset ATENEA_SERVIDORES ATENEA_REPO ATENEA_PUERTA_REPO ATENEA_CORREO_REPO ATENEA_TRABAJO; valores_comun )
[ "$(linea "$valores" 1)" = "$RAIZ" ] || fallar "la puerta por defecto no es la raíz del monorepo: $(linea "$valores" 1)"
[ "$(linea "$valores" 2)" = "$RAIZ/apps/correo" ] || fallar "el correo por defecto no es apps/correo: $(linea "$valores" 2)"
echo "ok - el arnés usa la puerta y el correo del monorepo por defecto"

LEGACY="$TMP/servidores con espacios"
mkdir -p "$LEGACY/atenea/puerta" "$LEGACY/atenea-correo/servidor"
LEGACY_TRABAJO="$TMP/trabajo con espacios"
valores=$( ( unset ATENEA_REPO ATENEA_PUERTA_REPO ATENEA_CORREO_REPO; \
    ATENEA_SERVIDORES="$LEGACY" ATENEA_TRABAJO="$LEGACY_TRABAJO" valores_comun ) )
[ "$(linea "$valores" 1)" = "$LEGACY/atenea" ] || fallar "ATENEA_SERVIDORES no dio la puerta: $(linea "$valores" 1)"
[ "$(linea "$valores" 2)" = "$LEGACY/atenea-correo" ] || fallar "ATENEA_SERVIDORES no dio el correo: $(linea "$valores" 2)"
[ "$(linea "$valores" 3)" = "$LEGACY_TRABAJO" ] || fallar "ATENEA_TRABAJO con espacios no se respetó: $(linea "$valores" 3)"
echo "ok - overrides ATENEA_SERVIDORES y ATENEA_TRABAJO con espacios"

REPO_ESPACIOS="$TMP/repo con espacios"
mkdir -p "$REPO_ESPACIOS/puerta" "$REPO_ESPACIOS/apps/correo/servidor"
valores=$( ( unset ATENEA_SERVIDORES ATENEA_PUERTA_REPO ATENEA_CORREO_REPO ATENEA_TRABAJO; \
    ATENEA_REPO="$REPO_ESPACIOS" valores_comun ) )
[ "$(linea "$valores" 1)" = "$REPO_ESPACIOS" ] || fallar "ATENEA_REPO no dio la puerta: $(linea "$valores" 1)"
[ "$(linea "$valores" 2)" = "$REPO_ESPACIOS/apps/correo" ] || fallar "ATENEA_REPO no dio el correo: $(linea "$valores" 2)"
echo "ok - ATENEA_REPO con espacios"

PUERTA_PROPIA="$TMP/puerta propia"
CORREO_PROPIO="$TMP/correo propio"
valores=$( ( unset ATENEA_SERVIDORES ATENEA_REPO ATENEA_TRABAJO; \
    ATENEA_PUERTA_REPO="$PUERTA_PROPIA" ATENEA_CORREO_REPO="$CORREO_PROPIO" valores_comun ) )
[ "$(linea "$valores" 1)" = "$PUERTA_PROPIA" ] || fallar "ATENEA_PUERTA_REPO no se respetó: $(linea "$valores" 1)"
[ "$(linea "$valores" 2)" = "$CORREO_PROPIO" ] || fallar "ATENEA_CORREO_REPO no se respetó: $(linea "$valores" 2)"
echo "ok - overrides ATENEA_PUERTA_REPO y ATENEA_CORREO_REPO con espacios"

SIN_REPO="$TMP/no existe"
if ( unset ATENEA_SERVIDORES ATENEA_PUERTA_REPO ATENEA_CORREO_REPO; ATENEA_REPO="$SIN_REPO" sh "$ARRANCAR" ) \
    >"$TMP/salida" 2>"$TMP/error"; then
    fallar "arrancar.sh siguió sin encontrar la puerta"
fi
grep -Fq "$SIN_REPO/puerta" "$TMP/error" || fallar "el error de arrancar.sh no dice la ruta: $(cat "$TMP/error")"
grep -Fq "ATENEA_REPO" "$TMP/error" || fallar "el error de arrancar.sh no dice el override"
echo "ok - diagnóstico claro del arnés si falta la puerta"

echo "Pruebas de rutas de Correo pasadas."
