# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# El módulo de NixOS de la suite Atenea: enciende la puerta y las tres apps juntas, cada una con su usuario, su carpeta de
# datos, su puerto y **su** configuración: la de su servidor, no unas variables genéricas que nadie lee.
#
# Lo que se le pasa a cada pieza es lo que lee de verdad:
#   puerta    `ATENEA_CONFIG` (un `puerta.json` con las apps), `ATENEA_ORIGEN`, `ATENEA_ORIGEN_API`, `ATENEA_RUTA_PUERTA`,
#             `ATENEA_CONFIAR_PROXY=1`
#   correo    `ATENEA_CORREO_PUERTO/HOST/DATOS`, `ATENEA_CLAVE_PUERTA`, `ATENEA_URL` (la de la web: ahí vuelve el OAuth)
#   archivos  `ATENEA_ARCHIVOS_PUERTO/ESCUCHA/RAIZ/INDICE/CLAVE_FIRMA_ARCHIVO/URL_PUBLICA` (la de la API: los enlaces)
#   memoria   su `config.toml` con `data_dir`, `[listen]` y `[atenea]` (`key_file`, `address`, `port = 8781`)
#
# Y una clave por app (`claveCorreoArchivo`, `claveArchivosArchivo`, `claveMemoriaArchivo`), no una sola compartida por
# todas (contrato §4.4): la puerta firma con la de cada app y ninguna sirve para otra. Las claves entran como credenciales
# de systemd (`LoadCredential`), nunca en el entorno del sistema ni en el registro (contrato §9).
#
# **La forma recomendada, cuando estén los cuatro módulos, es no usar este archivo y componer los `nixosModules.default`
# de cada repo** (`services.atenea.puerta`, `services.atenea-correo`, `services.atenea-archivos` y
# `services.cli-memoria`): cada uno sabe de su pieza mejor que nadie. Mientras el módulo de la puerta llega con el código
# de `puerta/` (rama `fase-1`), este módulo arranca los cuatro binarios con su configuración real, que es lo que hay hoy.
# En el README está el ejemplo de las dos formas.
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

  /** La carpeta de datos de cada pieza. La de la memoria es la suya de siempre (`/var/lib/cli-memoria`). */
  datosDe = pieza: if pieza == "memoria" then "/var/lib/cli-memoria" else "/var/lib/atenea-${pieza}";

  /** El nombre del `StateDirectory` de systemd (siempre bajo /var/lib). */
  estadoDe = pieza: if pieza == "memoria" then "cli-memoria" else "atenea-${pieza}";

  /** La ruta donde systemd deja cada credencial del servicio. */
  credencialDe = pieza: nombre: "/run/credentials/atenea-${pieza}.service/${nombre}";

  /** El archivo con la clave de cada app (cada una la suya, contrato §4.4). */
  claveDe =
    pieza:
    {
      correo = cfg.claveCorreoArchivo;
      archivos = cfg.claveArchivosArchivo;
      memoria = cfg.claveMemoriaArchivo;
    }
    .${pieza};

  /**
    Las credenciales de una pieza: la clave de la puerta con la app, y en la puerta las tres claves (firma con la de cada
    app) más la `.p8` de APNs si la hay.
  */
  credencialesDe =
    pieza:
    if pieza == "puerta" then
      lib.optional cfg.correo.enable {
        nombre = "clave-correo";
        archivo = cfg.claveCorreoArchivo;
      }
      ++ lib.optional cfg.archivos.enable {
        nombre = "clave-archivos";
        archivo = cfg.claveArchivosArchivo;
      }
      ++ lib.optional cfg.memoria.enable {
        nombre = "clave-memoria";
        archivo = cfg.claveMemoriaArchivo;
      }
      ++ lib.optional (cfg.apns.claveArchivo != null) {
        nombre = "apns-clave";
        archivo = cfg.apns.claveArchivo;
      }
    else
      [
        {
          nombre = "clave-${pieza}";
          archivo = claveDe pieza;
        }
      ];

  /** La configuración de la puerta: las apps encendidas, con su URL, su clave y sus rutas públicas (contrato §3 y §4.4). */
  puertaJson = pkgs.writeText "puerta.json" (
    builtins.toJSON (
      {
        apps =
          lib.optional cfg.correo.enable {
            nombre = "correo";
            url = "http://127.0.0.1:${toString cfg.correo.puerto}";
            claveArchivo = credencialDe "puerta" "clave-correo";
            # La vuelta del consentimiento de OAuth: la abre el navegador, sin clave ni sesión. Con la web y la API en dos
            # dominios, por el de la web, que es de donde viene el navegador del dueño (contrato v0.7).
            rutasPublicas = [
              {
                ruta = "/api/v1/correo/oauth/volver";
                origen = "web";
              }
            ];
          }
          ++ lib.optional cfg.archivos.enable {
            nombre = "archivos";
            url = "http://127.0.0.1:${toString cfg.archivos.puerto}";
            claveArchivo = credencialDe "puerta" "clave-archivos";
            # Los enlaces para compartir y para que te suban algo: los usa quien tiene el enlace, no la puerta. Van las dos
            # formas que admite la app (la de su API y la de su web), como en `puerta/puerta.ejemplo.json`.
            rutasPublicas = [
              {
                ruta = "/api/v1/archivos/compartido/*";
                metodos = [
                  "GET"
                  "HEAD"
                  "PUT"
                ];
              }
              "/archivos/compartido/*"
            ];
          }
          ++ lib.optional cfg.memoria.enable {
            nombre = "memoria";
            url = "http://127.0.0.1:${toString cfg.memoria.puerto}";
            claveArchivo = credencialDe "puerta" "clave-memoria";
            # La memoria no tiene web: no hay nada público que servir.
            rutasPublicas = [ ];
          };
      }
      // lib.optionalAttrs (cfg.apns.claveArchivo != null) {
        # Sin este bloque la puerta no arranca con `avisos` (pide equipo, keyId y tema). La clave va como credencial.
        avisos = {
          claveArchivo = credencialDe "puerta" "apns-clave";
          inherit (cfg.apns) equipo keyId tema entorno;
        };
      }
    )
  );

  /** El `config.toml` de la memoria: sin la tabla `[atenea]` no arranca su escucha de Atenea. */
  memoriaToml = (pkgs.formats.toml { }).generate "cli-memoria.toml" {
    data_dir = datosDe "memoria";
    listen = {
      address = "127.0.0.1";
      port = 8782;
    };
    atenea = {
      key_file = credencialDe "memoria" "clave-memoria";
      address = cfg.escucha;
      port = cfg.memoria.puerto;
    };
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
      args ? "",
    }:
    let
      credenciales = credencialesDe pieza;
    in
    {
      description = descripcion;
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      environment = entorno;
      serviceConfig = {
        Type = "simple";
        ExecStart = "${binario}${args}";
        User = usuarioDe pieza;
        Group = usuarioDe pieza;
        StateDirectory = estadoDe pieza;
        StateDirectoryMode = "0700";
        WorkingDirectory = datosDe pieza;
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

  /** Las claves que tienen que existir: las de las apps encendidas (y la de cada app que la puerta firma). */
  clavesNecesarias = lib.unique (
    lib.optional cfg.correo.enable cfg.claveCorreoArchivo
    ++ lib.optional cfg.archivos.enable cfg.claveArchivosArchivo
    ++ lib.optional cfg.memoria.enable cfg.claveMemoriaArchivo
  );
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
      description = ''
        La dirección pública completa de la web: la de las passkeys, la sesión y las webs de Correo y Archivos. Con un
        solo dominio, también la que escriben las apps y los agentes.
      '';
    };

    dominioApi = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "nube.midominio.es";
      description = ''
        El dominio de la API, si va en otro que la web (contrato v0.7): el que escriben las apps de Apple y los agentes,
        el de emparejar y el de los enlaces compartidos de Archivos. Con él, la cookie y las passkeys solo valen en
        `dominio` y las claves solo en este. Sin él, todo va por `dominio`, como siempre. El proxy de los dos está en el
        README (Caddy y nginx).
      '';
    };

    urlApi = lib.mkOption {
      type = lib.types.str;
      default = if cfg.dominioApi != null then "https://${cfg.dominioApi}" else cfg.urlPublica;
      defaultText = lib.literalExpression ''
        if config.services.atenea.dominioApi != null then "https://''${config.services.atenea.dominioApi}"
        else config.services.atenea.urlPublica
      '';
      description = "La dirección pública completa de la API (la de `dominioApi`, o la de la web si no hay).";
    };

    rutaPuerta = lib.mkOption {
      type = lib.types.str;
      default = "/";
      example = "/atenea/";
      description = ''
        Dónde vive la página de la puerta (sesión, dispositivos, emparejar) en el dominio de la web. `/` si el dominio es
        de Atenea; algo como `/atenea/` si lo comparte con otra web, que se queda con `/`. Con una ruta que no es `/`, la
        cookie de sesión va solo por las rutas de Atenea.
      '';
    };

    escucha = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = ''
        Dónde escuchan las piezas (el `ATENEA_ESCUCHA` de la puerta, el `ATENEA_CORREO_HOST` del correo, el
        `ATENEA_ARCHIVOS_ESCUCHA` de los archivos y el `atenea.address` de la memoria). Por defecto `127.0.0.1`, que es lo
        que pide el contrato §3: las apps no se publican y la puerta va detrás del proxy de la misma máquina. Cámbialo
        solo si las apps viven en otra máquina de una red de confianza.
      '';
    };

    claveCorreoArchivo = lib.mkOption {
      type = lib.types.str;
      default = "/etc/atenea/clave-correo";
      description = ''
        Archivo con la clave que comparten la puerta y el correo (contrato §4.4). Es suya y de nadie más: si se filtra,
        solo se rota esa. Genérala con `openssl rand -hex 32 > /etc/atenea/clave-correo && chmod 0400 ...`.
      '';
    };

    claveArchivosArchivo = lib.mkOption {
      type = lib.types.str;
      default = "/etc/atenea/clave-archivos";
      description = "Archivo con la clave que comparten la puerta y los archivos (contrato §4.4).";
    };

    claveMemoriaArchivo = lib.mkOption {
      type = lib.types.str;
      default = "/etc/atenea/clave-memoria";
      description = "Archivo con la clave que comparten la puerta y la memoria (contrato §4.4).";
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
        description = "Puerto de la escucha de Atenea de la memoria (por defecto 8781, contrato §3). El del MCP (8782) es interno y no se publica.";
      };
      paquete = lib.mkOption {
        type = lib.types.package;
        description = "El paquete de `atenea-memoria` (`cli-memoria`).";
      };
      binario = lib.mkOption {
        type = lib.types.str;
        default = "${cfg.memoria.paquete}/bin/cli-memoria";
        defaultText = lib.literalExpression ''"''${config.services.atenea.memoria.paquete}/bin/cli-memoria"'';
        description = "El ejecutable de la memoria: su paquete se llama `cli-memoria`, no `atenea-memoria`.";
      };
    };

    apns = {
      claveArchivo = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = ''
          La clave `.p8` de APNs, si se quieren avisos al iPhone (contrato §8). Las apps no hablan con Apple: la lee la
          puerta, y entra como credencial de systemd, así que puede quedarse en 0400 de root. Con ella hacen falta
          `equipo`, `keyId` y `tema`: son el bloque `avisos` del `puerta.json`, y sin ellos la puerta no arranca.
        '';
      };

      equipo = lib.mkOption {
        type = lib.types.str;
        default = "";
        description = "El Team ID de la cuenta de desarrollador de Apple (10 caracteres), para los avisos (contrato §8).";
      };

      keyId = lib.mkOption {
        type = lib.types.str;
        default = "";
        description = "El Key ID de la clave `.p8` de APNs (10 caracteres).";
      };

      tema = lib.mkOption {
        type = lib.types.str;
        default = "";
        description = "El `apns-topic`: el identificador del paquete de la app de iPhone (`com.ejemplo.atenea`).";
      };

      entorno = lib.mkOption {
        type = lib.types.enum [
          "produccion"
          "desarrollo"
        ];
        default = "produccion";
        description = "Si los avisos van al APNs de producción o al de desarrollo.";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.puerta.enable || cfg.correo.enable || cfg.archivos.enable || cfg.memoria.enable;
        message = "services.atenea.enable está encendido pero no hay ninguna pieza encendida.";
      }
    ]
    ++ map (archivo: {
      assertion = builtins.pathExists archivo;
      message = ''
        services.atenea: no existe la clave compartida «${archivo}». Créala antes de arrancar
        (`openssl rand -hex 32 > ${archivo}` y `chmod 0400 ${archivo}`): sin ella la puerta y esa app no se creen
        (contrato §4.4). Cada app tiene la suya: `claveCorreoArchivo`, `claveArchivosArchivo` y `claveMemoriaArchivo`.
      '';
    }) clavesNecesarias
    ++ lib.optional (cfg.apns.claveArchivo != null) {
      assertion = builtins.pathExists cfg.apns.claveArchivo;
      message = "services.atenea.apns.claveArchivo («${cfg.apns.claveArchivo}») no existe: sin la `.p8` no hay avisos al iPhone (contrato §8).";
    }
    ++ lib.optional (cfg.apns.claveArchivo != null) {
      assertion = cfg.apns.equipo != "" && cfg.apns.keyId != "" && cfg.apns.tema != "";
      message = ''
        services.atenea.apns: con `claveArchivo` hacen falta `equipo`, `keyId` y `tema`. Son el bloque «avisos» del
        `puerta.json`, y sin ellos la puerta falla al arrancar («avisos necesita equipo, keyId y tema»).
      '';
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
          home = datosDe pieza;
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
          entorno = {
            # La configuración de la puerta: sus apps, cada una con su clave y sus rutas públicas.
            ATENEA_CONFIG = toString puertaJson;
            ATENEA_DATOS = datosDe "puerta";
            ATENEA_PUERTO = toString cfg.puerta.puerto;
            ATENEA_ESCUCHA = cfg.escucha;
            ATENEA_ORIGEN = cfg.urlPublica;
            # La API en otro dominio y la página de la puerta en otra ruta (v0.7); con uno solo, los dos son el mismo.
            ATENEA_ORIGEN_API = cfg.urlApi;
            ATENEA_RUTA_PUERTA = cfg.rutaPuerta;
            # Delante hay un proxy que pone el TLS (contrato §3): la puerta confía en sus cabeceras.
            ATENEA_CONFIAR_PROXY = "1";
          }
          // lib.optionalAttrs (cfg.apns.claveArchivo != null) {
            ATENEA_APNS_CLAVE = credencialDe "puerta" "apns-clave";
          };
        }
      );

      atenea-correo = lib.mkIf cfg.correo.enable (
        servicioDe {
          pieza = "correo";
          descripcion = "Atenea: el correo (todas las cuentas en una bandeja, sincronizadas en tu servidor)";
          binario = cfg.correo.binario;
          entorno = {
            ATENEA_CORREO_DATOS = datosDe "correo";
            ATENEA_CORREO_HOST = cfg.escucha;
            ATENEA_CORREO_PUERTO = toString cfg.correo.puerto;
            ATENEA_CLAVE_PUERTA = "%d/clave-correo";
            ATENEA_URL = cfg.urlPublica;
          };
        }
      );

      atenea-archivos = lib.mkIf cfg.archivos.enable (
        servicioDe {
          pieza = "archivos";
          descripcion = "Atenea: los archivos (tu Drive, con IDs fijos y enlaces para compartir)";
          binario = cfg.archivos.binario;
          entorno = {
            ATENEA_ARCHIVOS_RAIZ = "${datosDe "archivos"}/archivos";
            ATENEA_ARCHIVOS_INDICE = "${datosDe "archivos"}/indice/index.sqlite";
            ATENEA_ARCHIVOS_ESCUCHA = cfg.escucha;
            ATENEA_ARCHIVOS_PUERTO = toString cfg.archivos.puerto;
            ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO = "%d/clave-archivos";
            # Los enlaces compartidos van por la API, que no tiene la cookie de la sesión (v0.7).
            ATENEA_ARCHIVOS_URL_PUBLICA = cfg.urlApi;
          };
        }
      );

      atenea-memoria = lib.mkIf cfg.memoria.enable (
        servicioDe {
          pieza = "memoria";
          descripcion = "Atenea: la memoria (las notas que citan el correo y los archivos, para los agentes)";
          binario = cfg.memoria.binario;
          args = " serve --config ${memoriaToml}";
          entorno = {
            HOME = datosDe "memoria";
            NODE_ENV = "production";
          };
        }
      );
    };
  };
}
