{
  description = "Atenea: la puerta, el contrato común y la instalación de la suite";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      sistemas = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      paraCada = f: nixpkgs.lib.genAttrs sistemas (sistema: f nixpkgs.legacyPackages.${sistema});
    in
    {
      # El módulo de la puerta. Se puede importar tal cual desde otra configuración de NixOS.
      nixosModules.puerta = ./nixos/puerta.nix;

      packages = paraCada (pkgs: {
        puerta = pkgs.callPackage ./nixos/paquete.nix { };
      });

      apps = paraCada (pkgs: {
        puerta = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.puerta}/bin/atenea-puerta";
        };
        conformidad = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.puerta}/bin/atenea-conformidad";
        };
        juguete = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.puerta}/bin/atenea-juguete";
        };
      });
    };
}
