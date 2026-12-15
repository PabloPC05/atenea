{
  description = "Atenea · Archivos: el servidor de archivos de Atenea (carpeta, índice con IDs fijos, enlaces y API del contrato)";

  # El contrato (§9) pide que cada servidor de la suite traiga su módulo de NixOS como `nixosModules.default` y su
  # `Dockerfile`. El Dockerfile está en servidor/Dockerfile.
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
      # services.atenea-archivos = { enable = true; claveFirma = …; };
      nixosModules.default = import ./servidor/nix/module.nix;
      nixosModules.atenea-archivos = self.nixosModules.default;

      packages = paraCada (pkgs: {
        default = import ./servidor/nix/paquete.nix { inherit pkgs; };
        atenea-archivos = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      });

      # Para lanzarlo sin NixOS (por ejemplo en una máquina de pruebas): `nix run`.
      apps = paraCada (pkgs: {
        default = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.default}/bin/atenea-archivos";
          meta.description = "El servidor de Archivos de Atenea";
        };
      });

      formatter = paraCada (pkgs: pkgs.nixfmt-rfc-style);
    };
}
