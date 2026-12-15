#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# La prueba del módulo de NixOS con los **paquetes reales** de las cuatro piezas:
#
#   1. `ejemplo/flake.nix` (el que se copia en una instalación) evalúa en modo puro, como `nixos-rebuild --flake`.
#   2. Los cuatro paquetes (puerta, correo, archivos y memoria) construyen.
#   3. Una máquina virtual de NixOS (`nixosTest`, con KVM) arranca la suite con el módulo y se le pasa `real/prueba.py`.
#
#   ATENEA_REAL_PUERTA=… ATENEA_REAL_CORREO=… ATENEA_REAL_ARCHIVOS=… ATENEA_REAL_MEMORIA=… ./pruebas/nix-real.sh [fase]
#
# Cada variable es la carpeta de un clon del repo de esa pieza, en la rama que toque (`atenea` fase-1, `atenea-correo` y
# `atenea-archivos` fase-1-web, `atenea-memoria` fase-1). Sin ellas, se clonan esas ramas de GitHub en una carpeta temporal
# (hace falta acceso). El argumento es la fase a correr: `ejemplo`, `paquetes` o `vm` (sin argumento, las tres).
#
# Nada de esto toca la configuración de la máquina: no hay `nixos-rebuild`; la máquina virtual es de usar y tirar. Hace falta
# red la primera vez (nixpkgs y las dependencias de npm) y /dev/kvm para la tercera. Construye una cosa pesada cada vez.
#
# `env -u LD_LIBRARY_PATH`: en algunas máquinas (NixOS con un `LD_LIBRARY_PATH` heredado) nix no arranca con él.

set -euo pipefail
cd "$(dirname "$0")/.."
INSTALACION="$PWD"
FASE="${1:-todo}"
SISTEMA="${ATENEA_REAL_SISTEMA:-x86_64-linux}"

nix() { env -u LD_LIBRARY_PATH nix "$@"; }

TEMPORAL="$(mktemp -d "${TMPDIR:-/tmp}/atenea-nix-real.XXXXXX")"
trap 'rm -rf "$TEMPORAL"' EXIT

# Las cuatro piezas: la carpeta que se diga, o su rama de GitHub clonada aquí.
pieza() {
  local variable="$1" repo="$2" rama="$3" carpeta
  carpeta="${!variable:-}"
  if [ -z "$carpeta" ]; then
    carpeta="$TEMPORAL/$repo"
    git clone --quiet --depth 1 --branch "$rama" "https://github.com/PabloPC05/$repo" "$carpeta"
  fi
  [ -f "$carpeta/flake.nix" ] || { echo "$variable: «$carpeta» no tiene flake.nix" >&2; exit 2; }
  printf '%s' "$(cd "$carpeta" && pwd)"
}
PUERTA="$(pieza ATENEA_REAL_PUERTA atenea fase-1)"
CORREO="$(pieza ATENEA_REAL_CORREO atenea-correo fase-1-web)"
ARCHIVOS="$(pieza ATENEA_REAL_ARCHIVOS atenea-archivos fase-1-web)"
MEMORIA="$(pieza ATENEA_REAL_MEMORIA atenea-memoria fase-1)"

# El mismo nixpkgs que fija el flake de la instalación (la prueba no depende de lo que valga la rama hoy).
RAMA_NIXPKGS="github:NixOS/nixpkgs/$(sed -n '/"nixpkgs": {/,/"original"/s/.*"rev": "\([0-9a-f]*\)".*/\1/p' flake.lock | head -1)"

# `path:` y no `git+file:`: da igual lo que tenga el árbol de cada clon, y no se escribe nada en él.
CAMBIOS=(
  --no-write-lock-file
  --override-input nixpkgs "$RAMA_NIXPKGS"
  --override-input atenea "path:$INSTALACION"
  --override-input atenea-puerta "path:$PUERTA"
  --override-input atenea-correo "path:$CORREO"
  --override-input atenea-archivos "path:$ARCHIVOS"
  --override-input atenea-memoria "path:$MEMORIA"
)

if [ "$FASE" = todo ] || [ "$FASE" = ejemplo ]; then
  # El ejemplo tal cual se copia, con las entradas cambiadas por las carpetas. **Evaluación pura** (sin `--impure`): es la que
  # hace `nixos-rebuild --flake` y la que rompía el módulo (las claves no se ven desde el almacén).
  mkdir "$TEMPORAL/ejemplo"
  cp ejemplo/flake.nix ejemplo/configuracion.nix "$TEMPORAL/ejemplo/"
  nix eval "${CAMBIOS[@]}" "path:$TEMPORAL/ejemplo#nixosConfigurations.servidor.config.system.build.toplevel.drvPath" >/dev/null
  echo "ejemplo: ejemplo/flake.nix evalúa en modo puro con los paquetes reales de las cuatro piezas"
fi

mkdir "$TEMPORAL/real"
cp pruebas/real/flake.nix pruebas/real/prueba.py "$TEMPORAL/real/"
REAL="path:$TEMPORAL/real"

if [ "$FASE" = todo ] || [ "$FASE" = paquetes ]; then
  nix build "${CAMBIOS[@]}" --no-link --print-out-paths "$REAL#packages.$SISTEMA.todos"
  echo "paquetes: puerta, correo, archivos y memoria construyen"
fi

if [ "$FASE" = todo ] || [ "$FASE" = vm ]; then
  [ -w /dev/kvm ] || echo "aviso: sin /dev/kvm la máquina virtual irá muy lenta" >&2
  nix build "${CAMBIOS[@]}" --no-link -L "$REAL#checks.$SISTEMA.suite"
  echo "vm: la suite arranca en una máquina virtual de NixOS y pasa real/prueba.py"
fi
