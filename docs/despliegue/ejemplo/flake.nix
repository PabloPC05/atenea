# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
{
  description = "Mi servidor con Atenea: un ejemplo para copiar y cambiar los nombres";

  # Cada pieza de la suite es un repo, y entra como entrada del flake: su paquete, con su módulo si lo trae.
  #
  # Ojo con el repo de la puerta: el módulo de NixOS vive en `instalacion/` (de ahí el `?dir=`) y el paquete de la puerta en
  # la raíz del mismo repo, así que hacen falta **dos** entradas: una URL da una sola raíz.
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
    # Todas siguen al `nixpkgs` de arriba (`follows`): una sola versión de Node y de las bibliotecas, en vez de una por pieza
    # (los flakes de archivos y de memoria ni siquiera fijan la suya, así que sin esto cada `nix flake update` les cambia el suelo).
    atenea = {
      url = "github:PabloPC05/atenea?dir=instalacion";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    atenea-puerta = {
      url = "github:PabloPC05/atenea";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    atenea-correo = {
      url = "github:PabloPC05/atenea-correo";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    atenea-archivos = {
      url = "github:PabloPC05/atenea-archivos";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    atenea-memoria = {
      url = "github:PabloPC05/atenea-memoria";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      atenea,
      atenea-puerta,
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
          # Aquí van tu hardware, tu proxy, tu usuario… (el `configuracion.nix` de siempre; hay uno de mentira al lado).
          ./configuracion.nix

          # El módulo de la suite: enciende las cuatro piezas con su configuración real (el puerta.json de la puerta, las
          # variables de cada servidor y el config.toml de la memoria).
          #
          # La otra forma, cuando el módulo de la puerta venga con `puerta/` (rama fase-1): componer los cuatro
          # `nixosModules.default` de cada repo en vez de este módulo.
          #
          #   atenea-puerta.nixosModules.default
          #   atenea-correo.nixosModules.default
          #   atenea-archivos.nixosModules.default
          #   atenea-memoria.nixosModules.default
          #
          # y configurar `services.atenea.puerta.origen`, `services.atenea-correo.{url,clavePuertaFile}`,
          # `services.atenea-archivos.{claveFirma,urlPublica}` y `services.cli-memoria.atenea.{enable,keyFile}`.
          atenea.nixosModules.default

          ({ config, ... }: {
            services.atenea = {
              enable = true;
              dominio = "atenea.ejemplo.com";
              # La web dentro de otra web y la API en otro dominio (contrato v0.7; mira el README): `dominio` es entonces el de
              # la web, y estos dos, el de la API y la ruta de la página de la puerta. Sin ellos, todo va por `dominio`.
              # dominioApi = "nube.ejemplo.com";
              # rutaPuerta = "/atenea/";
              # Una clave por app (contrato §4.4): la puerta firma con la de cada una y ninguna sirve para otra. Se crean
              # antes como en el README (`generar-secretos.sh` en la instalación de Docker, o `openssl rand -hex 32`).
              claveCorreoArchivo = "/etc/atenea/clave-correo";
              claveArchivosArchivo = "/etc/atenea/clave-archivos";
              claveMemoriaArchivo = "/etc/atenea/clave-memoria";
              # Las apps escuchan solo en la propia máquina y delante va este Caddy: no hay que abrir el puerto fuera.
              abrirPuerto = false;

              # El paquete de la puerta se llama `puerta` (el flake de la puerta no tiene `default`); los demás, `default`.
              puerta.paquete = atenea-puerta.packages.${sistema}.puerta;
              correo.paquete = atenea-correo.packages.${sistema}.default;
              archivos.paquete = atenea-archivos.packages.${sistema}.default;
              memoria.paquete = atenea-memoria.packages.${sistema}.default;
            };

            # El TLS y la única dirección pública (contrato §3): Caddy delante de la puerta. Con dos dominios, los dos
            # `virtualHosts` de `Caddyfile.dos-dominios.ejemplo`.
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
