# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# El sistema con el que se prueba el módulo de NixOS (`pruebas/nix-eval.sh`): un NixOS mínimo, las cuatro piezas encendidas
# y **paquetes falsos que sí traen su binario** (`bin/atenea-<pieza>`), para que una ruta equivocada se note en vez de quedar
# tapada. Nada de aquí se construye como sistema: solo se evalúa (el `toplevel` incluido, que es lo que hace `nixos-rebuild`)
# y se construyen los cuatro paquetes falsos, que son cuatro guiones de dos líneas.
#
# Los parámetros existen para poder comprobar que el módulo **rechaza** lo que tiene que rechazar (sin dominio, sin alguna de
# las tres claves, con una `.p8` que no está): `pruebas/nix-eval.sh` los usa con `nix eval` esperando el fallo. Cada app
# tiene su clave (contrato §4.4), así que son tres archivos y no uno.

{
  # `nix eval --impure` y una ruta a un archivo que existe: las claves las crea la propia prueba.
  sistema ? builtins.currentSystem,
  # null = no se pone (el módulo tiene que exigirlo).
  dominio ? "atenea.ejemplo.com",
  # La API en otro dominio y la página de la puerta en otra ruta (contrato v0.7). null y "/" = un solo dominio.
  dominioApi ? null,
  rutaPuerta ? "/",
  claveCorreo ? builtins.getEnv "ATENEA_PRUEBA_CLAVE_CORREO",
  claveArchivos ? builtins.getEnv "ATENEA_PRUEBA_CLAVE_ARCHIVOS",
  claveMemoria ? builtins.getEnv "ATENEA_PRUEBA_CLAVE_MEMORIA",
  abrirPuerto ? false,
  escucha ? "127.0.0.1",
  apns ? null,
  # Los datos del bloque `avisos` del puerta.json (contrato §8). Vacíos a propósito: con la .p8 son obligatorios, y así se
  # puede comprobar que el módulo lo rechaza.
  apnsEquipo ? "EQUIPO1234",
  apnsKeyId ? "CLAVE12345",
  apnsTema ? "com.ejemplo.atenea",
  apnsEntorno ? "produccion",
  piezas ? [
    "puerta"
    "correo"
    "archivos"
    "memoria"
  ],
}:

let
  flake = builtins.getFlake (toString ../.);
  nixpkgs = flake.inputs.nixpkgs;
  pkgs = import nixpkgs { inherit sistema; };
  lib = nixpkgs.lib;

  /** Un paquete de mentira, con el mismo nombre de binario que el de verdad. */
  paqueteFalso =
    pieza:
    pkgs.runCommand "atenea-${pieza}-de-mentira" { } ''
      mkdir -p $out/bin
      printf '#!/bin/sh\nexit 0\n' > $out/bin/atenea-${pieza}
      chmod +x $out/bin/atenea-${pieza}
    '';

  nombres = [
    "puerta"
    "correo"
    "archivos"
    "memoria"
  ];

  config = (nixpkgs.lib.nixosSystem {
    system = sistema;
    modules = [
      flake.nixosModules.default
      (
        { lib, ... }:
        {
          system.stateVersion = "25.05";
          boot.loader.grub.enable = false;
          fileSystems."/" = {
            device = "/dev/sda1";
            fsType = "ext4";
          };
          services.atenea =
            {
              enable = true;
              inherit abrirPuerto escucha rutaPuerta;
              claveCorreoArchivo = claveCorreo;
              claveArchivosArchivo = claveArchivos;
              claveMemoriaArchivo = claveMemoria;
            }
            // lib.optionalAttrs (dominio != null) { inherit dominio; }
            // lib.optionalAttrs (dominioApi != null) { inherit dominioApi; }
            // lib.optionalAttrs (apns != null) {
              apns = {
                claveArchivo = apns;
                equipo = apnsEquipo;
                keyId = apnsKeyId;
                tema = apnsTema;
                entorno = apnsEntorno;
              };
            }
            // {
              puerta.paquete = paqueteFalso "puerta";
              correo.paquete = paqueteFalso "correo";
              archivos.paquete = paqueteFalso "archivos";
              memoria.paquete = paqueteFalso "memoria";
              puerta.binario = "${paqueteFalso "puerta"}/bin/atenea-puerta";
              correo.binario = "${paqueteFalso "correo"}/bin/atenea-correo";
              archivos.binario = "${paqueteFalso "archivos"}/bin/atenea-archivos";
              # El paquete de la memoria se llama `cli-memoria`; el de mentira trae `atenea-memoria`.
              memoria.binario = "${paqueteFalso "memoria"}/bin/atenea-memoria";
              puerta.enable = lib.elem "puerta" piezas;
              correo.enable = lib.elem "correo" piezas;
              archivos.enable = lib.elem "archivos" piezas;
              memoria.enable = lib.elem "memoria" piezas;
            };
        }
      )
    ];
  }).config;

  /** Lo que deja un servicio, pieza por pieza (null si la pieza está apagada y no hay servicio). */
  servicio =
    pieza:
    let
      nombre = "atenea-${pieza}";
      s = config.systemd.services.${nombre} or null;
    in
    if s == null then
      null
    else
      {
        descripcion = s.description;
        usuario = s.serviceConfig.User;
        grupo = s.serviceConfig.Group;
        carpeta = s.serviceConfig.StateDirectory;
        modoCarpeta = s.serviceConfig.StateDirectoryMode;
        umask = s.serviceConfig.UMask;
        credenciales = s.serviceConfig.LoadCredential;
        protectSystem = s.serviceConfig.ProtectSystem;
        protectHome = s.serviceConfig.ProtectHome;
        noNewPrivileges = s.serviceConfig.NoNewPrivileges;
        capabilityBoundingSet = s.serviceConfig.CapabilityBoundingSet;
        entorno = s.environment;
        arranque = toString s.serviceConfig.ExecStart;
      };

  /** La configuración que genera el módulo, tal cual (para leerla en la prueba). */
  configuracionPuerta =
    if config.systemd.services ? atenea-puerta then
      builtins.fromJSON (builtins.readFile config.systemd.services.atenea-puerta.environment.ATENEA_CONFIG)
    else
      null;

  configuracionMemoria =
    if config.systemd.services ? atenea-memoria then
      builtins.readFile (
        builtins.head (
          builtins.filter (arg: lib.hasSuffix ".toml" arg) (
            lib.splitString " " (toString config.systemd.services.atenea-memoria.serviceConfig.ExecStart)
          )
        )
      )
    else
      null;

  descripciones = builtins.listToAttrs (
    map (pieza: {
      name = "atenea-${pieza}";
      value = config.users.users.${"atenea-${pieza}"}.description;
    }) (builtins.filter (pieza: lib.elem pieza piezas) nombres)
  );
in
{
  inherit config pkgs paqueteFalso;

  /** Los cuatro paquetes falsos como una sola derivación: `nix build` de esto los deja en el almacén. */
  paquetes = pkgs.linkFarm "atenea-paquetes-de-mentira" (
    map (pieza: {
      name = pieza;
      path = paqueteFalso pieza;
    }) nombres
  );

  /** Lo que mira la prueba del módulo (todo menos `config`, que no se puede serializar tal cual). */
  resumen = {
    # Evaluar esto es lo que hace `nixos-rebuild`: si el módulo no compila (un GECOS con dos puntos, por ejemplo), aquí salta.
    toplevel = config.system.build.toplevel.drvPath;
    servicios = builtins.sort builtins.lessThan (
      builtins.filter (nombre: config.systemd.services ? ${nombre}) (map (pieza: "atenea-${pieza}") nombres)
    );
    usuarios = builtins.sort builtins.lessThan (
      builtins.filter (usuario: builtins.match "atenea-.*" usuario != null) (builtins.attrNames config.users.users)
    );
    inherit descripciones;
    piezas = builtins.listToAttrs (
      map (pieza: {
        name = pieza;
        value = servicio pieza;
      }) nombres
    );
    binarios = builtins.listToAttrs (
      map (pieza: {
        name = pieza;
        value = config.services.atenea.${pieza}.binario;
      }) nombres
    );
    puertos = [
      config.services.atenea.puerta.puerto
      config.services.atenea.correo.puerto
      config.services.atenea.archivos.puerto
      config.services.atenea.memoria.puerto
    ];
    cortafuegos = config.networking.firewall.allowedTCPPorts;
    dominio = config.services.atenea.dominio;
    urlPublica = config.services.atenea.urlPublica;
    escucha = config.services.atenea.escucha;
    inherit configuracionPuerta configuracionMemoria;
  };
}
