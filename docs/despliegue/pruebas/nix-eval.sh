#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# Comprueba el módulo de NixOS: que el sistema entero evalúa (con `config.system.build.toplevel`, que es lo que evalúa
# `nixos-rebuild`), que cada servicio deja lo que el contrato pide (usuario, carpeta de datos, credenciales, endurecimiento
# y entorno), que los binarios a los que apunta existen de verdad y que el módulo rechaza lo que tiene que rechazar.
#
#   ./pruebas/nix-eval.sh
#
# Los paquetes son falsos (`pruebas/sistema.nix`), pero traen `bin/atenea-<pieza>`: si el módulo se equivoca de ruta, salta.
# No construye el sistema: solo lo evalúa y construye cuatro guiones de arranque de dos líneas. Necesita red la primera vez
# (nix descarga nixpkgs) y no toca ninguna pieza de verdad.
#
# `env -u LD_LIBRARY_PATH`: en algunas máquinas (NixOS con un `LD_LIBRARY_PATH` heredado) node y nix no arrancan con él.

set -euo pipefail
cd "$(dirname "$0")/.."

exec env -u LD_LIBRARY_PATH node pruebas/comprobar-nix.mjs
