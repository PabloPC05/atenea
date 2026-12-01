# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# El módulo de NixOS de la suite Atenea: enciende la puerta y las tres apps juntas, cada una con su usuario, su carpeta de
# datos (/var/lib/atenea-<pieza>), su puerto y la clave compartida (contrato §3, §4.4 y §9).
#
# Aquí no se construye nada: los paquetes vienen de cada repo, que los publica en su flake. En el README está el flake que
# los enlaza (`instalacion/ejemplo/flake.nix`).
#
# Las apps escuchan solo donde diga `escucha` (por defecto 127.0.0.1) y cada una comprueba la firma de la puerta; la puerta
# es la única que se publica fuera de la máquina, y normalmente detrás de un proxy que pone el TLS (Caddy:
# `reverse_proxy 127.0.0.1:8790`).

{ config, lib, pkgs, ... }:

let
  cfg = config.services.atenea;

  piezas = [ "puerta" "correo" "archivos" "memoria" ];

  /** Las piezas encendidas. */
  activas = builtins.filter (pieza: cfg.${pieza}.enable) piezas;

  /** El usuario y el grupo de cada pieza: `atenea-puerta`, `atenea-correo`… */
  usuarioDe = pieza: "atenea-${pieza}";

  /**
    Las credenciales de una pieza: siempre la clave compartida (contrato §4.4) y, en la puerta, la `.p8` de APNs si la hay.
    Cada una entra con `LoadCredential` y el arranque le pasa su ruta a la app en una variable: en un archivo, con permisos
    del servicio, nunca en el entorno del sistema ni en una ruta que el usuario del servicio no pueda leer (contrato §9).
  */
  credencialesDe =
    pieza:
    [
      {
        nombre = "clave-compartida";
        variable = "ATENEA_CLAVE_COMPARTIDA_ARCHIVO";
        archivo = cfg.claveCompartidaArchivo;
      }
    ]
    ++ lib.optional (pieza == "puerta" && cfg.apns.claveArchivo != null) {
      nombre = "apns-clave";
      variable = "ATENEA_APNS_CLAVE_ARCHIVO";
      archivo = cfg.apns.claveArchivo;
    };

  /**
    El servicio de sistema de una pieza, con su usuario, su carpeta de datos y sus credenciales de systemd.
  */
  servicioDe =
    {
      pieza,
      descripcion,
      binario,
      entorno,
      credenciales,
    }:
    let
      usuario = usuarioDe pieza;
      exportaciones = lib.concatMapStrings (
        credencial:
        "export ${credencial.variable}=\"\${CREDENTIALS_DIRECTORY:?systemd no dio la carpeta de credenciales}/${credencial.nombre}\"\n"
      ) credenciales;
      arranque = pkgs.writeShellScript "atenea-${pieza}" (exportaciones + "exec ${binario}\n");
    in
    {
      description = descripcion;
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      environment = entorno;
      serviceConfig = {
        Type = "simple";
        ExecStart = arranque;
        User = usuario;
        Group = usuario;
        StateDirectory = "atenea-${pieza}";
        StateDirectoryMode = "0700";
        WorkingDirectory = "/var/lib/atenea-${pieza}";
        Restart = "on-failure";
        RestartSec = 5;
        # Las credenciales de la instalación, leídas por systemd y servidas al servicio en su carpeta privada.
        LoadCredential = map (credencial: "${credencial.nombre}:${credencial.archivo}") credenciales;
        # Endurecimiento: solo puede escribir en su carpeta de datos y hablar por la red.
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_UNIX"
        ];
        RestrictNamespaces = true;
        CapabilityBoundingSet = "";
      };
    };

  puerto = pieza: cfg.${pieza}.puerto;

  /** El entorno común de las apps: su puerto, dónde escucha, su carpeta de datos y la dirección pública de los enlaces. */
  entornoDe =
    pieza:
    {
      ATENEA_PUERTO = toString (puerto pieza);
      ATENEA_ESCUCHA = cfg.escucha;
      ATENEA_DATOS = "/var/lib/atenea-${pieza}";
      ATENEA_URL_PUBLICA = cfg.urlPublica;
    };
in
{
  options.services.atenea = {
    enable = lib.mkEnableOption "Atenea (la puerta, el correo, los archivos y la memoria)";

    dominio = lib.mkOption {
      type = lib.types.str;
      example = "atenea.midominio.es";
      description = ''
        El dominio de la instalación: el de las passkeys, los enlaces y los avisos (contrato §4.1). No tiene valor por
        defecto a propósito: poner uno de ejemplo registra las passkeys contra un dominio que no es tuyo.
      '';
    };

    urlPublica = lib.mkOption {
      type = lib.types.str;
      default = "https://${cfg.dominio}";
      defaultText = lib.literalExpression ''"https://''${config.services.atenea.dominio}"'';
      description = "La dirección pública completa, tal y como la escriben las apps y los agentes.";
    };

    escucha = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = ''
        Dónde escuchan las cuatro piezas (se pasa como `ATENEA_ESCUCHA`). Por defecto `127.0.0.1`, que es lo que pide el
        contrato §3: las apps no se publican y la puerta va detrás del proxy de la misma máquina. Cámbialo solo si las
        apps viven en otra máquina de una red de confianza.
      '';
    };

    claveCompartidaArchivo = lib.mkOption {
      type = lib.types.str;
      default = "/etc/atenea/clave-compartida";
      description = ''
        Archivo con la clave con la que la puerta firma lo que manda a las apps (contrato §4.4). Se lee como credencial de
        systemd; tiene que existir antes de arrancar, en 0400 y del dueño que toque. Genéralo con
        `openssl rand -hex 32 > /etc/atenea/clave-compartida && chmod 0400 ...`.
      '';
    };

    abrirPuerto = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Abrir el puerto de la puerta en el cortafuegos. Por defecto no se abre: la puerta escucha en 127.0.0.1 y delante
        hay un proxy en la misma máquina (lo normal, y lo que el contrato pide: una sola dirección con TLS). Ponlo en true
        solo si la puerta escucha en una interfaz de fuera.
      '';
    };

    puerta = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Encender la puerta.";
      };
      puerto = lib.mkOption {
        type = lib.types.port;
        default = 8790;
        description = "Puerto de la puerta (por defecto 8790, contrato §3).";
      };
      paquete = lib.mkOption {
        type = lib.types.package;
        description = "El paquete de la puerta (el `packages.<sistema>.default` de este repo).";
      };
      binario = lib.mkOption {
        type = lib.types.str;
        default = "${cfg.puerta.paquete}/bin/atenea-puerta";
        defaultText = lib.literalExpression ''"''${config.services.atenea.puerta.paquete}/bin/atenea-puerta"'';
        description = "El ejecutable de la puerta, si el paquete lo llama de otra manera.";
      };
    };

    correo = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Encender el servidor de correo.";
      };
      puerto = lib.mkOption {
        type = lib.types.port;
        default = 8791;
        description = "Puerto del correo (por defecto 8791, contrato §3).";
      };
      paquete = lib.mkOption {
        type = lib.types.package;
        description = "El paquete de `atenea-correo`.";
      };
      binario = lib.mkOption {
        type = lib.types.str;
        default = "${cfg.correo.paquete}/bin/atenea-correo";
        defaultText = lib.literalExpression ''"''${config.services.atenea.correo.paquete}/bin/atenea-correo"'';
        description = "El ejecutable del correo, si el paquete lo llama de otra manera.";
      };
    };

    archivos = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Encender el servidor de archivos.";
      };
      puerto = lib.mkOption {
        type = lib.types.port;
        default = 8792;
        description = "Puerto de archivos (por defecto 8792, contrato §3).";
      };
      paquete = lib.mkOption {
        type = lib.types.package;
        description = "El paquete de `atenea-archivos`.";
      };
      binario = lib.mkOption {
        type = lib.types.str;
        default = "${cfg.archivos.paquete}/bin/atenea-archivos";
        defaultText = lib.literalExpression ''"''${config.services.atenea.archivos.paquete}/bin/atenea-archivos"'';
        description = "El ejecutable de archivos, si el paquete lo llama de otra manera.";
      };
    };

    memoria = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Encender el servidor de la memoria.";
      };
      puerto = lib.mkOption {
        type = lib.types.port;
        default = 8781;
        description = "Puerto de la memoria (por defecto 8781, contrato §3).";
      };
      paquete = lib.mkOption {
        type = lib.types.package;
        description = "El paquete de `atenea-memoria`.";
      };
      binario = lib.mkOption {
        type = lib.types.str;
        default = "${cfg.memoria.paquete}/bin/atenea-memoria";
        defaultText = lib.literalExpression ''"''${config.services.atenea.memoria.paquete}/bin/atenea-memoria"'';
        description = "El ejecutable de la memoria, si el paquete lo llama de otra manera.";
      };
    };

    apns = {
      claveArchivo = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = ''
          La clave `.p8` de APNs, si se quieren avisos al iPhone (contrato §8). La puerta la lee; las apps no hablan con
          Apple. Entra como credencial de systemd (`LoadCredential`), así que puede quedarse en 0400 de root: no hace falta
          que el usuario del servicio la pueda leer.
        '';
      };
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.puerta.enable || cfg.correo.enable || cfg.archivos.enable || cfg.memoria.enable;
        message = "services.atenea.enable está encendido pero no hay ninguna pieza encendida.";
      }
      {
        assertion = builtins.pathExists cfg.claveCompartidaArchivo;
        message = ''
          services.atenea.claveCompartidaArchivo («${cfg.claveCompartidaArchivo}») no existe. Créala antes de arrancar
          (`openssl rand -hex 32 > ${cfg.claveCompartidaArchivo}` y `chmod 0400 ${cfg.claveCompartidaArchivo}`): sin ella no
          hay forma de que la puerta y las apps se crean (contrato §4.4).
        '';
      }
    ]
    ++ lib.optional (cfg.apns.claveArchivo != null) {
      assertion = builtins.pathExists cfg.apns.claveArchivo;
      message = "services.atenea.apns.claveArchivo («${cfg.apns.claveArchivo}») no existe: sin la `.p8` no hay avisos al iPhone (contrato §8).";
    };

    # Un usuario del sistema por pieza (`atenea-puerta`…), con su grupo: es el dueño de la carpeta de datos.
    users.groups = builtins.listToAttrs (
      map (pieza: {
        name = usuarioDe pieza;
        value = { };
      }) activas
    );
    users.users = builtins.listToAttrs (
      map (pieza: {
        name = usuarioDe pieza;
        value = {
          isSystemUser = true;
          group = usuarioDe pieza;
          # El GECOS de un usuario no admite dos puntos: «Atenea puerta», no «Atenea: puerta».
          description = "Atenea ${pieza}";
          home = "/var/lib/atenea-${pieza}";
          homeMode = "0700";
        };
      }) activas
    );

    networking.firewall.allowedTCPPorts = lib.mkIf (cfg.puerta.enable && cfg.abrirPuerto) [ cfg.puerta.puerto ];

    systemd.services = {
      atenea-puerta = lib.mkIf cfg.puerta.enable (
        servicioDe {
          pieza = "puerta";
          descripcion = "Atenea: la puerta (una sola dirección, sesiones y dispositivos, y el reparto a las apps)";
          binario = cfg.puerta.binario;
          credenciales = credencialesDe "puerta";
          entorno = (entornoDe "puerta") // {
            ATENEA_DOMINIO = cfg.dominio;
            # Delante hay un proxy que pone el TLS (contrato §3): la puerta escucha HTTP en la propia máquina.
            ATENEA_CONFIA_EN_PROXY = "1";
          } // lib.optionalAttrs cfg.correo.enable {
            ATENEA_CORREO_URL = "http://127.0.0.1:${toString (puerto "correo")}";
          } // lib.optionalAttrs cfg.archivos.enable {
            ATENEA_ARCHIVOS_URL = "http://127.0.0.1:${toString (puerto "archivos")}";
          } // lib.optionalAttrs cfg.memoria.enable {
            ATENEA_MEMORIA_URL = "http://127.0.0.1:${toString (puerto "memoria")}";
          };
        }
      );

      atenea-correo = lib.mkIf cfg.correo.enable (
        servicioDe {
          pieza = "correo";
          descripcion = "Atenea: el correo (todas las cuentas en una bandeja, sincronizadas en tu servidor)";
          binario = cfg.correo.binario;
          credenciales = credencialesDe "correo";
          entorno = entornoDe "correo";
        }
      );

      atenea-archivos = lib.mkIf cfg.archivos.enable (
        servicioDe {
          pieza = "archivos";
          descripcion = "Atenea: los archivos (tu Drive, con IDs fijos y enlaces para compartir)";
          binario = cfg.archivos.binario;
          credenciales = credencialesDe "archivos";
          entorno = entornoDe "archivos";
        }
      );

      atenea-memoria = lib.mkIf cfg.memoria.enable (
        servicioDe {
          pieza = "memoria";
          descripcion = "Atenea: la memoria (las notas que citan el correo y los archivos, para los agentes)";
          binario = cfg.memoria.binario;
          credenciales = credencialesDe "memoria";
          entorno = entornoDe "memoria";
        }
      );
    };
  };
}
