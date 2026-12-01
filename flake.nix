{
  description = "Correo de Atenea: el servidor de correo de la suite Atenea (copia local, IMAP/SMTP, Gmail y Microsoft 365)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      sistemas = [ "x86_64-linux" "aarch64-linux" ];
      paraCada = f: nixpkgs.lib.genAttrs sistemas (sistema: f nixpkgs.legacyPackages.${sistema});
    in
    {
      # El paquete: el servidor tal cual (JavaScript sin dependencias) y un lanzador con Node 22.
      packages = paraCada (pkgs: {
        default = pkgs.stdenv.mkDerivation {
          pname = "atenea-correo";
          version = "0.1.0";
          src = pkgs.lib.cleanSource ./servidor;
          nativeBuildInputs = [ pkgs.makeWrapper ];
          installPhase = ''
            runHook preInstall
            mkdir -p $out/lib/atenea-correo
            cp -r . $out/lib/atenea-correo/
            makeWrapper ${pkgs.nodejs_22}/bin/node $out/bin/atenea-correo \
              --add-flags "$out/lib/atenea-correo/servidor.mjs"
            runHook postInstall
          '';
          meta = {
            description = "El servidor de correo de Atenea";
            homepage = "https://github.com/PabloPC05/atenea-correo";
            license = pkgs.lib.licenses.agpl3Only;
            mainProgram = "atenea-correo";
            platforms = sistemas;
          };
        };
      });

      # El módulo de NixOS (contrato §9): `nixosModules.default`.
      nixosModules.default = import ./nixos/default.nix { inherit self; };
      nixosModules.atenea-correo = self.nixosModules.default;

      formatter = paraCada (pkgs: pkgs.nixpkgs-fmt);
    };
}
