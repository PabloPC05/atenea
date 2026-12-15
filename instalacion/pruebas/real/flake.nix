# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# La prueba del módulo de NixOS con los **paquetes reales** de las cuatro piezas, en una máquina virtual (`nixosTest`).
#
# No se lanza a mano: `pruebas/nix-real.sh` copia esta carpeta a un sitio temporal, sustituye las entradas por las carpetas
# de cada pieza y construye `checks.<sistema>.suite`. Las entradas de abajo son las ramas de GitHub de cada pieza y sirven
# de valor por defecto; las entradas siguen a `nixpkgs` (`follows`), que es lo que recomienda el ejemplo del README.
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
    atenea = {
      url = "github:PabloPC05/atenea?dir=instalacion";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    atenea-puerta = {
      url = "github:PabloPC05/atenea/fase-1";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    atenea-correo = {
      url = "github:PabloPC05/atenea-correo/fase-1-web";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    atenea-archivos = {
      url = "github:PabloPC05/atenea-archivos/fase-1-web";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    atenea-memoria = {
      url = "github:PabloPC05/atenea-memoria/fase-1";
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
      pkgs = nixpkgs.legacyPackages.${sistema};

      # Los paquetes, tal y como los enlaza `ejemplo/flake.nix`. El de la puerta se llama `puerta`, no `default`.
      paquetes = {
        puerta = atenea-puerta.packages.${sistema}.puerta;
        correo = atenea-correo.packages.${sistema}.default;
        archivos = atenea-archivos.packages.${sistema}.default;
        memoria = atenea-memoria.packages.${sistema}.default;
      };

      # Las claves de la prueba: una por app y distintas, con el salto de línea final que deja `openssl rand -hex 32 > …`.
      claves = {
        correo = "82dd20bc8cccac82968d7a3855fae40f1b377a591ceccd02fa1130e93f674cca\n";
        archivos = "61869ea0366cb27cb8cbf2c38cf019cbca4727b8b03343291b83fdb7c64b55ec\n";
        memoria = "2fe6b690a4b3a62f8945f69fe6c493db051ec2010c9e26ae72100ca54fba04f2\n";
      };

      # La instalación de la prueba: el módulo de la suite con los paquetes reales.
      instalacion =
        { ... }:
        {
          imports = [ atenea.nixosModules.default ];
          services.atenea = {
            enable = true;
            dominio = "atenea.ejemplo.com";
            puerta.paquete = paquetes.puerta;
            correo.paquete = paquetes.correo;
            archivos.paquete = paquetes.archivos;
            memoria.paquete = paquetes.memoria;
          };
          virtualisation.memorySize = 2048;
          environment.systemPackages = [ pkgs.python3 ];
        };
    in
    {
      packages.${sistema} = paquetes // {
        todos = pkgs.linkFarm "atenea-paquetes-reales" (
          pkgs.lib.mapAttrsToList (name: path: { inherit name path; }) paquetes
        );
      };

      checks.${sistema}.suite = pkgs.testers.runNixOSTest {
        name = "atenea-suite";
        nodes = {
          # La instalación con sus claves puestas, como las deja `generar-secretos.sh` o `openssl rand`.
          servidor =
            { ... }:
            {
              imports = [ instalacion ];
              environment.etc = {
                "atenea/clave-correo" = { text = claves.correo; mode = "0400"; };
                "atenea/clave-archivos" = { text = claves.archivos; mode = "0400"; };
                "atenea/clave-memoria" = { text = claves.memoria; mode = "0400"; };
              };
            };
          # La misma, sin las claves: tiene que negarse a arrancar y decirlo.
          sinclaves = instalacion;
        };
        testScript = builtins.readFile ./prueba.py;
      };
    };
}
