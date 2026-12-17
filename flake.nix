{
  description = "Atenea: la puerta, el contrato, las apps (correo, archivos, memoria), el comando y la instalación de la suite";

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
      # Los módulos de NixOS de cada pieza (contrato §9) y el de la suite entera como `default`, que es el que
      # enciende las cuatro juntas (`services.atenea = { dominio = …; }`). Cada uno sabe de su pieza mejor que
      # nadie: `services.atenea.puerta`, `services.atenea-correo`, `services.atenea-archivos` y `services.cli-memoria`.
      nixosModules = {
        puerta = ./nixos/puerta.nix;
        correo = import ./apps/correo/nixos/default.nix;
        archivos = import ./apps/archivos/servidor/nix/module.nix;
        memoria = import ./apps/memoria/nix/module.nix;
        default = import ./docs/despliegue/nix/modulo.nix;
      };

      packages = paraCada (
        pkgs:
        let
          puerta = pkgs.callPackage ./nixos/paquete.nix { };
          correo = pkgs.callPackage ./apps/correo/nixos/paquete.nix { };
          archivos = pkgs.callPackage ./apps/archivos/servidor/nix/paquete.nix { };
          memoria = pkgs.callPackage ./apps/memoria/nix/package.nix { };
          cli = pkgs.callPackage ./cli/nix/paquete.nix { };
        in
        {
          inherit puerta correo archivos memoria cli;
          # `default` reúne la suite entera: todos los binarios juntos.
          default = pkgs.symlinkJoin {
            name = "atenea";
            paths = [
              puerta
              correo
              archivos
              memoria
              cli
            ];
          };
        }
      );

      # Lo que comprueba `nix flake check`: que cada módulo evalúe de verdad (con `builtins.seq` se fuerza la
      # derivación del sistema, sin construirla), y —para la puerta, que es la pieza central— que la configuración
      # que escribe lleve las rutas y los campos que toca.
      checks = paraCada (
        pkgs:
        let
          lib = nixpkgs.lib;
          sistema = pkgs.stdenv.hostPlatform.system;

          base = {
            boot.loader.grub.enable = false;
            fileSystems."/" = {
              device = "/dev/sda1";
              fsType = "ext4";
            };
            system.stateVersion = "24.11";
          };

          configurar = modulos:
            lib.nixosSystem {
              system = sistema;
              modules = [ base ] ++ modulos;
            };

          toplevelDe = modulos: (configurar modulos).config.system.build.toplevel.drvPath;

          evalua = nombre: modulos:
            builtins.seq (toplevelDe modulos) (
              pkgs.runCommandLocal nombre { } ''
                echo '${nombre} evalúa' > $out
              ''
            );

          # La puerta, con la batería de antes: con apps y sin ellas, y con dos orígenes (v0.7).
          configurarPuerta = ajustes:
            configurar [
              self.nixosModules.puerta
              {
                services.atenea.puerta =
                  {
                    enable = true;
                    origen = "https://atenea.ejemplo.com";
                  }
                  // ajustes;
              }
            ];

          toplevelPuerta = ajustes: (configurarPuerta ajustes).config.system.build.toplevel.drvPath;
          configuracionPuerta = ajustes: (configurarPuerta ajustes).config.environment.etc."atenea/puerta.json".source;

          conApps = {
            apps = {
              correo = {
                url = "http://127.0.0.1:8791";
                claveArchivo = "/run/secrets/correo.clave";
              };
              archivos = {
                url = "http://127.0.0.1:8792";
                credencial = "/run/secrets/archivos.clave";
                rutasPublicas = [
                  "/api/v1/archivos/compartido/*"
                  {
                    ruta = "/api/v1/archivos/subir/*";
                    metodos = [
                      "GET"
                      "PUT"
                    ];
                  }
                  {
                    ruta = "/api/v1/archivos/ver/*";
                  }
                ];
                plazoMs = 1500;
                web = false;
              };
            };
            avisos = {
              credencial = "/run/secrets/atenea-apns.p8";
              equipo = "EQUIPO1234";
              keyId = "CLAVE12345";
              tema = "com.ejemplo.atenea";
            };
          };

          sinApps = { };

          dosOrigenes = conApps // {
            origen = "https://panel.ejemplo.com";
            origenApi = "https://nube.ejemplo.com";
            rutaPuerta = "/atenea/";
            apps = conApps.apps // {
              correo = conApps.apps.correo // {
                rutasPublicas = [
                  {
                    ruta = "/api/v1/correo/oauth/volver";
                    origen = "web";
                  }
                ];
              };
            };
          };
        in
        {
          # La puerta: evalúa con apps, sin ellas y con dos orígenes, y la configuración que escribe es la que toca.
          modulo-puerta-evalua = builtins.seq (toplevelPuerta conApps) (
            builtins.seq (toplevelPuerta sinApps) (builtins.seq (toplevelPuerta dosOrigenes) (
              pkgs.runCommandLocal "atenea-modulo-puerta-evalua" { } ''
                echo 'el módulo de la puerta evalúa con apps, sin ellas y con dos orígenes' > $out
              ''
            ))
          );

          modulo-puerta-configuracion = pkgs.runCommandLocal "atenea-modulo-puerta-configuracion" { } ''
            grep -q '/run/secrets/correo.clave' ${configuracionPuerta conApps}
            grep -q '/run/credentials/atenea-puerta.service/archivos.clave' ${configuracionPuerta conApps}
            grep -q '/run/credentials/atenea-puerta.service/apns.p8' ${configuracionPuerta conApps}
            grep -q '"plazoMs": 1500' ${configuracionPuerta conApps}
            grep -q '"plazoMs": null' ${configuracionPuerta conApps}
            grep -q '"web": false' ${configuracionPuerta conApps}
            [ "$(grep -c '"web"' ${configuracionPuerta conApps})" = 1 ]
            grep -q '"/api/v1/archivos/compartido/\*"' ${configuracionPuerta conApps}
            grep -q '"ruta": "/api/v1/archivos/subir/\*"' ${configuracionPuerta conApps}
            grep -q '"metodos": \[' ${configuracionPuerta conApps}
            grep -q '"PUT"' ${configuracionPuerta conApps}
            grep -q '"ruta": "/api/v1/archivos/ver/\*"' ${configuracionPuerta conApps}
            grep -q '"HEAD"' ${configuracionPuerta conApps}
            grep -q '"origenApi": null' ${configuracionPuerta conApps}
            grep -q '"rutaPuerta": "/"' ${configuracionPuerta conApps}
            grep -q '"origen": "api"' ${configuracionPuerta conApps}
            grep -q '"origen": "https://panel.ejemplo.com"' ${configuracionPuerta dosOrigenes}
            grep -q '"origenApi": "https://nube.ejemplo.com"' ${configuracionPuerta dosOrigenes}
            grep -q '"rutaPuerta": "/atenea/"' ${configuracionPuerta dosOrigenes}
            grep -q '"origen": "web"' ${configuracionPuerta dosOrigenes}
            echo 'la configuración generada es la que toca' > $out
          '';

          # Las otras tres apps y la suite: que cada módulo evalúe de verdad.
          modulo-correo-evalua = evalua "atenea-modulo-correo-evalua" [
            self.nixosModules.correo
            { services.atenea-correo.enable = true; }
          ];

          modulo-archivos-evalua = evalua "atenea-modulo-archivos-evalua" [
            self.nixosModules.archivos
            {
              services.atenea-archivos = {
                enable = true;
                claveFirma = "/run/secrets/archivos.clave";
              };
            }
          ];

          modulo-memoria-evalua = evalua "atenea-modulo-memoria-evalua" [
            self.nixosModules.memoria
            { services.cli-memoria.enable = true; }
          ];

          modulo-suite-evalua = evalua "atenea-modulo-suite-evalua" [
            self.nixosModules.default
            { services.atenea.dominio = "atenea.ejemplo.com"; }
          ];
        }
      );

      # Entorno de desarrollo para la app multiplataforma Tauri v2 y los crates Rust:
      #   nix develop .#  (o nix-shell)
      devShells = paraCada (
        pkgs:
        let
          libreriasLinux = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
            pkgs.gtk3
            pkgs.webkitgtk_4_1
            pkgs.libsoup_3
            pkgs.librsvg
          ];
        in
        {
          default = pkgs.mkShell {
            packages = [
              pkgs.rustc
              pkgs.cargo
              pkgs.pkg-config
              pkgs.nodejs
            ]
            ++ libreriasLinux;
          };
        }
      );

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
        correo = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.correo}/bin/atenea-correo";
        };
        archivos = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.archivos}/bin/atenea-archivos";
        };
        memoria = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.memoria}/bin/cli-memoria";
        };
        cli = {
          type = "app";
          program = "${self.packages.${pkgs.stdenv.hostPlatform.system}.cli}/bin/atenea";
        };
      });
    };
}
