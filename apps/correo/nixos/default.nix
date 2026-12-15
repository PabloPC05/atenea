# El módulo de NixOS del servidor de correo de Atenea.
#
#   imports = [ inputs.atenea-correo.nixosModules.default ];
#   services.atenea-correo = {
#     enable = true;
#     url = "https://atenea.ejemplo.com";
#   };
#
# Crea su usuario, su carpeta de datos (`/var/lib/atenea-correo`, 0700) y el servicio, con la clave de la puerta como credencial
# de systemd (un archivo, nunca una variable que salga en el journal). **No** abre el puerto: escucha en 127.0.0.1 y solo la puerta
# de Atenea habla con él. Los secretos de las cuentas (contraseñas de aplicación y `refresh_token`) los escribe el propio servicio en
# `<datos>/secretos` con 0600 la primera vez que se da de alta una cuenta por la API.
#
# El paquete trae también la web construida, al lado del servidor, y el servicio la sirve en `/correo/` por defecto: no hay que
# construir nada ni poner ninguna variable. `web = null` deja la instalación sin web (solo la API), que es lo que hace falta si la
# web la pone otro (la puerta, un servidor de estáticos delante).
{ self }:

{ config, lib, pkgs, ... }:

let
  cfg = config.services.atenea-correo;
  paquetePorDefecto = self.packages.${pkgs.stdenv.hostPlatform.system}.default;
in
{
  options.services.atenea-correo = {
    enable = lib.mkEnableOption "el servidor de correo de Atenea";

    package = lib.mkOption {
      type = lib.types.package;
      default = paquetePorDefecto;
      defaultText = lib.literalExpression "self.packages.\${pkgs.stdenv.hostPlatform.system}.default";
      description = "El paquete del servidor de correo (trae también la web construida, la que se sirve por defecto).";
    };

    usuario = lib.mkOption {
      type = lib.types.str;
      default = "atenea-correo";
      description = "El usuario con el que corre el servicio (y el dueño de la carpeta de datos).";
    };

    grupo = lib.mkOption {
      type = lib.types.str;
      default = "atenea-correo";
      description = "El grupo del servicio.";
    };

    datos = lib.mkOption {
      type = lib.types.path;
      default = "/var/lib/atenea-correo";
      description = "La carpeta de datos: la base, los envíos retenidos y los secretos.";
    };

    host = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = "Dónde escucha la API. Por defecto, solo en la propia máquina.";
    };

    puerto = lib.mkOption {
      type = lib.types.port;
      default = 8791;
      description = "El puerto de la API.";
    };

    url = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = ''
        La dirección pública de la instalación (`ATENEA_URL`): a donde vuelve el consentimiento de OAuth. Sin ella, las cuentas de
        Google y Microsoft no se pueden autorizar.
      '';
    };

    clavePuertaFile = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      description = ''
        El archivo con la clave que comparte con la puerta de Atenea (32 caracteres o más). Se monta como credencial de systemd
        (`LoadCredential`), así que no aparece en el entorno del proceso ni en el journal. Si se deja en `null`, se lee de
        `<datos>/secretos/clave-puerta`, que es donde la deja la puerta.
      '';
    };

    soloLectura = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "No escribir nada en ningún buzón: ni enviar, ni marcar, ni carpetas. La copia local se sigue bajando.";
    };

    retencionSegundos = lib.mkOption {
      type = lib.types.ints.unsigned;
      default = 5;
      description = "Cuántos segundos se retiene un envío para poder deshacerlo (0, sin retención).";
    };

    cuotaGmail = lib.mkOption {
      type = lib.types.ints.positive;
      default = 1500;
      description = "Unidades de la API de Gmail por minuto y cuenta (la de Google es 15.000 y la comparten otros clientes).";
    };

    ventanaDias = lib.mkOption {
      type = lib.types.ints.positive;
      default = 180;
      description = "Los días de correo que se bajan la primera vez.";
    };

    maxInicial = lib.mkOption {
      type = lib.types.ints.positive;
      default = 3000;
      description = "El tope de correos de esa primera ventana (por correo, no por página).";
    };

    memoria = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      description = "La carpeta de la memoria, para `usos` (qué notas citan un correo).";
    };

    web = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = "${cfg.package}/lib/atenea-correo/web";
      defaultText = lib.literalExpression ''"''${cfg.package}/lib/atenea-correo/web"'';
      description = ''
        La web ya construida que sirve este servidor en `/correo/`, pasada como `ATENEA_CORREO_WEB`. Por defecto, la que trae el
        paquete (`lib/atenea-correo/web`), así que una instalación normal la sirve sin tocar nada. `null` deja la instalación sin web
        (solo la API), para cuando la pone otro. Para servir otra cosa, apunta a una carpeta con un `index.html` y sus estáticos
        (`cd web && npm ci && npm run build`).
      '';
    };

    entorno = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      example = { ATENEA_GOOGLE_CLIENTE = "1234-abc.apps.googleusercontent.com"; };
      description = ''
        Variables de entorno de más para el servicio. **Nada que sea un secreto**: para eso están los archivos. Los clientes OAuth y
        la ruta de sus secretos, por ejemplo.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.${cfg.usuario} = {
      isSystemUser = true;
      group = cfg.grupo;
      home = cfg.datos;
      description = "Correo de Atenea";
    };
    users.groups.${cfg.grupo} = { };

    systemd.services.atenea-correo = {
      description = "Correo de Atenea";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];

      serviceConfig = {
        Type = "simple";
        User = cfg.usuario;
        Group = cfg.grupo;
        ExecStart = "${cfg.package}/bin/atenea-correo";
        Restart = "always";
        RestartSec = 5;
        # La carpeta de datos y sus permisos (0700: dentro están los secretos). `StateDirectory` de systemd solo sabe crear carpetas
        # bajo `/var/lib`, y `datos` es configurable: se pide solo cuando la carpeta es de ahí (y systemd ya la crea con su dueño y
        # su modo), y si no, la crea el `ExecStartPre` **a nombre del usuario del servicio** (antes de bajar privilegios, porque solo
        # root puede cambiar el dueño de una carpeta). Antes estaba fijo en `atenea-correo` aunque `datos` fuera otro, así que
        # systemd creaba una carpeta que no se usaba y `WorkingDirectory` podía apuntar a una que no existía (auditoría del PR #2,
        # punto 3.6); y luego el `mkdir`/`chmod` corría como root y dejaba la carpeta `root:root 0700`, con lo que el servicio, que
        # no es root, no podía escribir nada en ella: ni la base ni `secretos/`. Con `install -d -o … -g …` queda de su dueño
        # (comprobación del PR #2, 2.3).
        WorkingDirectory = cfg.datos;
        ExecStartPre = lib.mkIf (!(lib.hasPrefix "/var/lib/" cfg.datos))
          "+${pkgs.coreutils}/bin/install -d -o ${cfg.usuario} -g ${cfg.grupo} -m 0700 ${cfg.datos}";
        # Nada de privilegios que no hagan falta.
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ReadWritePaths = [ cfg.datos ];
        CapabilityBoundingSet = "";
        AmbientCapabilities = "";
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" "AF_NETLINK" ];
        UMask = "0077";
      } // lib.optionalAttrs (lib.hasPrefix "/var/lib/" cfg.datos) {
        StateDirectory = lib.removePrefix "/var/lib/" cfg.datos;
        StateDirectoryMode = "0700";
      } // lib.optionalAttrs (cfg.clavePuertaFile != null) {
        LoadCredential = "clave-puerta:${cfg.clavePuertaFile}";
      };

      environment = {
        ATENEA_CORREO_DATOS = cfg.datos;
        ATENEA_CORREO_HOST = cfg.host;
        ATENEA_CORREO_PUERTO = toString cfg.puerto;
        ATENEA_CORREO_SOLO_LECTURA = if cfg.soloLectura then "1" else "0";
        ATENEA_CORREO_RETENCION = toString cfg.retencionSegundos;
        ATENEA_CORREO_CUOTA_GMAIL = toString cfg.cuotaGmail;
        ATENEA_CORREO_VENTANA_DIAS = toString cfg.ventanaDias;
        ATENEA_CORREO_MAX_INICIAL = toString cfg.maxInicial;
        # Vacía a propósito es «esta instalación no sirve la web»: el servidor distingue una variable sin poner (busca `web/dist`
        # junto a su código) de una puesta y vacía (no sirve la web y solo contesta la API).
        ATENEA_CORREO_WEB = if cfg.web == null then "" else toString cfg.web;
      } // lib.optionalAttrs (cfg.url != null) {
        ATENEA_URL = cfg.url;
      } // lib.optionalAttrs (cfg.clavePuertaFile != null) {
        # `%d` es la carpeta de credenciales de systemd: la clave no está en el entorno hasta que se monta.
        ATENEA_CLAVE_PUERTA = "%d/clave-puerta";
      } // lib.optionalAttrs (cfg.memoria != null) {
        ATENEA_MEMORIA = toString cfg.memoria;
      } // cfg.entorno;
    };

    # A propósito no hay `openFirewall`: la API escucha en 127.0.0.1 y la puerta de Atenea va por dentro de la máquina.
  };
}
