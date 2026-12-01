{
  description = "Mi servidor con Atenea: un ejemplo para copiar y cambiar los nombres";

  # Cada pieza de la suite es un repo, y entra como entrada del flake: su paquete, con su módulo si lo trae.
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
    atenea.url = "github:PabloPC05/atenea";
    atenea-correo.url = "github:PabloPC05/atenea-correo";
    atenea-archivos.url = "github:PabloPC05/atenea-archivos";
    atenea-memoria.url = "github:PabloPC05/atenea-memoria";
  };

  outputs =
    {
      self,
      nixpkgs,
      atenea,
      atenea-correo,
      atenea-archivos,
      atenea-memoria,
    }:
    let
      sistema = "x86_64-linux";
    in
    {
      nixosConfigurations.servidor = nixpkgs.lib.nixosSystem {
        system = sistema;
        modules = [
          # Aquí van tu hardware, tu proxy, tu usuario… (el `configuration.nix` de siempre).
          ./configuracion.nix

          # El módulo de la suite: enciende las cuatro piezas.
          atenea.nixosModules.default

          ({ config, ... }: {
            services.atenea = {
              enable = true;
              dominio = "atenea.ejemplo.com";
              # La clave compartida puerta↔apps (contrato §4.4). Se crea antes como en el README.
              claveCompartidaArchivo = "/etc/atenea/clave-compartida";
              # Delante va este Caddy, en la misma máquina: no hace falta abrir el puerto fuera.
              abrirPuerto = false;

              puerta.paquete = atenea.packages.${sistema}.default;
              correo.paquete = atenea-correo.packages.${sistema}.default;
              archivos.paquete = atenea-archivos.packages.${sistema}.default;
              memoria.paquete = atenea-memoria.packages.${sistema}.default;
            };

            # El TLS y la única dirección pública (contrato §3): Caddy delante de la puerta.
            services.caddy = {
              enable = true;
              virtualHosts."atenea.ejemplo.com".extraConfig = ''
                reverse_proxy 127.0.0.1:${toString config.services.atenea.puerta.puerto}
              '';
            };
            networking.firewall.allowedTCPPorts = [
              80
              443
            ];
          })
        ];
      };
    };
}
