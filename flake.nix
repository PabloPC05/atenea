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
      # El módulo de la puerta, con los dos nombres: `default` es el que pide el contrato (§9).
      nixosModules.puerta = ./nixos/puerta.nix;
      nixosModules.default = ./nixos/puerta.nix;

      packages = paraCada (pkgs: {
        puerta = pkgs.callPackage ./nixos/paquete.nix { };
      });

      # Lo que comprueba `nix flake check`: que el módulo evalúe de verdad (con apps y sin ellas, que es lo
      # que rompía la aserción) y que la configuración que escribe lleve las rutas que toca. No construye el
      # sistema entero: solo evalúa su derivación (`builtins.seq` la fuerza) y el fichero de configuración.
      checks = paraCada (
        pkgs:
        let
          lib = nixpkgs.lib;
          sistema = pkgs.stdenv.hostPlatform.system;

          configurar = ajustes:
            lib.nixosSystem {
              system = sistema;
              modules = [
                self.nixosModules.puerta
                {
                  services.atenea.puerta =
                    {
                      enable = true;
                      origen = "https://atenea.ejemplo.com";
                    }
                    // ajustes;
                  boot.loader.grub.enable = false;
                  fileSystems."/" = {
                    device = "/dev/sda1";
                    fsType = "ext4";
                  };
                  system.stateVersion = "24.11";
                }
              ];
            };

          toplevelDe = ajustes: (configurar ajustes).config.system.build.toplevel.drvPath;
          configuracionDe = ajustes: (configurar ajustes).config.environment.etc."atenea/puerta.json".source;

          conApps = {
            apps = {
              correo = {
                url = "http://127.0.0.1:8791";
                claveArchivo = "/run/secrets/correo.clave";
              };
              archivos = {
                url = "http://127.0.0.1:8792";
                credencial = "/run/secrets/archivos.clave";
                # Las dos formas de una ruta pública: la de siempre (vale GET y HEAD) y la que lleva sus
                # métodos, que es la de los enlaces de subida con PUT.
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
                # Una app sin web propia: el campo `web` por app (lo lee la página de la puerta).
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

          # La web y la API en dominios distintos, con la página de la puerta en su ruta (v0.7).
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
          # Con apps y sin ellas: la aserción de las claves de las apps se evaluaba contra un conjunto.
          modulo-evalua = builtins.seq (toplevelDe conApps) (
            builtins.seq (toplevelDe sinApps) (builtins.seq (toplevelDe dosOrigenes) (
              pkgs.runCommandLocal "atenea-modulo-evalua" { } ''
                echo 'el módulo de la puerta evalúa con apps, sin ellas y con dos orígenes' > $out
              ''
            ))
          );

          # Y lo que escribe: las claves por credencial de systemd, también la .p8 de APNs.
          modulo-configuracion = pkgs.runCommandLocal "atenea-modulo-configuracion" { } ''
            grep -q '/run/secrets/correo.clave' ${configuracionDe conApps}
            grep -q '/run/credentials/atenea-puerta.service/archivos.clave' ${configuracionDe conApps}
            grep -q '/run/credentials/atenea-puerta.service/apns.p8' ${configuracionDe conApps}
            grep -q '"plazoMs": 1500' ${configuracionDe conApps}
            # Las claves que no se dicen salen como null, y el binario tiene que leerlas como «no está»:
            # por eso está la prueba de config.ts con esta misma forma.
            grep -q '"plazoMs": null' ${configuracionDe conApps}
            # El campo `web` por app: se escribe si se dice y, si no, no sale (la puerta decide).
            grep -q '"web": false' ${configuracionDe conApps}
            [ "$(grep -c '"web"' ${configuracionDe conApps})" = 1 ]
            # Las rutas públicas, en las dos formas: la de siempre y la que lleva sus métodos; y la que no los
            # dice sale con GET y HEAD.
            grep -q '"/api/v1/archivos/compartido/\*"' ${configuracionDe conApps}
            grep -q '"ruta": "/api/v1/archivos/subir/\*"' ${configuracionDe conApps}
            grep -q '"metodos": \[' ${configuracionDe conApps}
            grep -q '"PUT"' ${configuracionDe conApps}
            grep -q '"ruta": "/api/v1/archivos/ver/\*"' ${configuracionDe conApps}
            grep -q '"HEAD"' ${configuracionDe conApps}
            # Con un solo origen, lo de siempre: la API sin decir, la página en `/` y las rutas públicas por la API.
            grep -q '"origenApi": null' ${configuracionDe conApps}
            grep -q '"rutaPuerta": "/"' ${configuracionDe conApps}
            grep -q '"origen": "api"' ${configuracionDe conApps}
            # Con dos (v0.7): cada origen, la ruta de la página y la vuelta del OAuth por la web.
            grep -q '"origen": "https://panel.ejemplo.com"' ${configuracionDe dosOrigenes}
            grep -q '"origenApi": "https://nube.ejemplo.com"' ${configuracionDe dosOrigenes}
            grep -q '"rutaPuerta": "/atenea/"' ${configuracionDe dosOrigenes}
            grep -q '"origen": "web"' ${configuracionDe dosOrigenes}
            echo 'la configuración generada es la que toca' > $out
          '';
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
      });
    };
}
