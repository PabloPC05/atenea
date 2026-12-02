{
  description = "Correo de Atenea: el servidor de correo de la suite Atenea (copia local, IMAP/SMTP, Gmail y Microsoft 365)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      sistemas = [ "x86_64-linux" "aarch64-linux" ];
      paraCada = f: nixpkgs.lib.genAttrs sistemas (sistema: f nixpkgs.legacyPackages.${sistema});
    in
    {
      # El paquete: el servidor (JavaScript sin dependencias) con su web construida y un lanzador con Node 22. La web se construye
      # aparte (Vite, sin red) en `nixos/paquete.nix`, que es también de donde el módulo saca su paquete por defecto.
      packages = paraCada (pkgs: {
        default = import ./nixos/paquete.nix { inherit pkgs; };
      });

      # El módulo de NixOS (contrato §9): `nixosModules.default`.
      nixosModules.default = import ./nixos/default.nix { inherit self; };
      nixosModules.atenea-correo = self.nixosModules.default;

      formatter = paraCada (pkgs: pkgs.nixpkgs-fmt);
    };
}
