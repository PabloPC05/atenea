# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
{
  description = "Atenea: la instalación de la suite entera (el módulo de NixOS; el docker-compose.yml se usa sin Nix)";

  # Las piezas se cogen de su repo, cada una como entrada del flake (ver ejemplo/flake.nix). Este flake solo trae nixpkgs:
  # el módulo no construye nada, recibe los paquetes.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";

  outputs =
    { self, nixpkgs }:
    {
      nixosModules.default = import ./nix/modulo.nix;
      nixosModules.atenea = self.nixosModules.default;
    };
}
