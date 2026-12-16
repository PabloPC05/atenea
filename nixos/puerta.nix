{
  config,
  lib,
  pkgs,
  ...
}:

# El módulo de NixOS de la puerta de Atenea (contrato §9).
#
# La configuración se escribe en /etc/atenea/puerta.json (nunca con secretos dentro: solo las rutas de las
# claves) y las claves se pueden pasar como credenciales de systemd, que es lo que el contrato llama
# «credenciales de systemd».

let
  cfg = config.services.atenea.puerta;
  formato = pkgs.formats.json { };

  nombreDelServicio = "atenea-puerta";

  claveDe = nombre: app:
    if app.credencial != null then
      "/run/credentials/${nombreDelServicio}.service/${nombre}.clave"
    else
      app.claveArchivo;

  appATexto = nombre: app: {
    inherit nombre;
    url = app.url;
    claveArchivo = claveDe nombre app;
    inherit (app) plazoMs tamanoMaximo rutasPublicas;
  }
  # `web` solo si se dice: sin él, la puerta decide (sí, salvo la memoria, que es una capa sin web).
  // lib.optionalAttrs (app.web != null) { inherit (app) web; };

  # La clave `.p8` de APNs, por el mismo camino que las de las apps.
  claveApns =
    if cfg.avisos == null then
      null
    else if cfg.avisos.credencial != null then
      "/run/credentials/${nombreDelServicio}.service/apns.p8"
    else
      cfg.avisos.claveArchivo;

  ajustes =
    {
      escucha = cfg.escucha;
      puerto = cfg.puerto;
      datos = cfg.datos;
      origen = cfg.origen;
      # La API en otro dominio, la página de la puerta en otra ruta (v0.7); `null` es «como siempre».
      origenApi = cfg.origenApi;
      rutaPuerta = cfg.rutaPuerta;
      rpId = cfg.rpId;
      cookieNombre = cfg.cookieNombre;
      rpNombre = cfg.rpNombre;
      sesionDias = cfg.sesionDias;
      codigoArranqueMinutos = cfg.codigoArranqueMinutos;
      emparejamientoMinutos = cfg.emparejamientoMinutos;
      recuperacionMinutos = cfg.recuperacionMinutos;
      plazoAppMs = cfg.plazoAppMs;
      tamanoMaximo = cfg.tamanoMaximo;
      confiarProxy = cfg.confiarProxy;
      sesionExterna = cfg.sesionExterna;
      permitirMarcoMismoOrigen = cfg.permitirMarcoMismoOrigen;
      apps = lib.mapAttrsToList appATexto cfg.apps;
    }
    // lib.optionalAttrs (cfg.avisos != null) {
      avisos = {
        claveArchivo = claveApns;
        inherit (cfg.avisos)
          equipo
          keyId
          tema
          entorno
          ;
      };
    };

  credencialesDeApps = lib.mapAttrsToList (nombre: app: "${nombre}.clave:${app.credencial}") (
    lib.filterAttrs (_nombre: app: app.credencial != null) cfg.apps
  );

  credencialesApns =
    if cfg.avisos != null && cfg.avisos.credencial != null then [ "apns.p8:${cfg.avisos.credencial}" ] else [ ];

  credenciales = credencialesDeApps ++ credencialesApns;
in
{
  options.services.atenea.puerta = {
    enable = lib.mkEnableOption "la puerta de Atenea";

    paquete = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ./paquete.nix { };
      defaultText = lib.literalExpression "pkgs.callPackage ./paquete.nix { }";
      description = "El paquete de la puerta que se instala.";
    };

    escucha = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = "Dirección en la que escucha. Detrás de un proxy inverso, `127.0.0.1` es lo normal.";
    };

    puerto = lib.mkOption {
      type = lib.types.port;
      default = 8790;
      description = "Puerto de la puerta (el 8790 del contrato).";
    };

    datos = lib.mkOption {
      type = lib.types.path;
      default = "/var/lib/atenea-puerta";
      description = "Carpeta de datos de la puerta (la base de datos y el estado).";
    };

    origen = lib.mkOption {
      type = lib.types.str;
      example = "https://atenea.ejemplo.com";
      description = ''
        El origen público de la instalación, sin barra final: el de la web, las passkeys y la cookie de sesión,
        así que tiene que ser exactamente el que se ve en el navegador. Si no se da `origenApi`, también el de
        la API.
      '';
    };

    origenApi = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "https://nube.ejemplo.com";
      description = ''
        El origen de la API (apps, agentes, emparejar y enlaces públicos), si va en otro dominio que la web
        (contrato v0.7). Con dos orígenes la puerta mira el `Host` de cada petición: la cookie y las passkeys
        solo valen en `origen`, las claves solo en este, y un `Host` que no es ninguno se rechaza. Sin él, todo
        va por `origen`, como siempre.
      '';
    };

    rutaPuerta = lib.mkOption {
      type = lib.types.str;
      default = "/";
      example = "/atenea/";
      description = ''
        La ruta de la página propia de la puerta (sesión, dispositivos, emparejar) y de su `auth/`. `/` si la
        puerta tiene el dominio de la web para ella; algo como `/atenea/` si comparte el dominio con otra web,
        que se queda `/`. Con una ruta que no es `/`, la cookie de sesión va solo por las rutas de Atenea.
      '';
    };

    rpId = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "ejemplo.com";
      description = ''
        El RP ID de las passkeys: el dominio de la web (por defecto) o un sufijo suyo que se pueda registrar,
        con las reglas de WebAuthn. Cambiarlo obliga a registrar otra vez las passkeys.
      '';
    };

    cookieNombre = lib.mkOption {
      type = lib.types.str;
      default = "atenea_sesion";
      description = "El nombre de la cookie de sesión, por si choca con alguna de la otra web del mismo dominio.";
    };

    rpNombre = lib.mkOption {
      type = lib.types.str;
      default = "Atenea";
      description = "Nombre que se enseña al registrar una passkey.";
    };

    sesionDias = lib.mkOption {
      type = lib.types.ints.positive;
      default = 30;
      description = "Días que dura la sesión de la web.";
    };

    codigoArranqueMinutos = lib.mkOption {
      type = lib.types.ints.positive;
      default = 30;
      description = "Minutos que vale el código de un solo uso del primer arranque.";
    };

    emparejamientoMinutos = lib.mkOption {
      type = lib.types.ints.positive;
      default = 5;
      description = "Minutos que vale un código de emparejamiento (el contrato dice cinco).";
    };

    recuperacionMinutos = lib.mkOption {
      type = lib.types.ints.positive;
      default = 15;
      description = "Minutos que vale el enlace de recuperación de una passkey.";
    };

    plazoAppMs = lib.mkOption {
      type = lib.types.ints.positive;
      default = 2000;
      description = "Plazo por defecto para hablar con una app, en milisegundos.";
    };

    tamanoMaximo = lib.mkOption {
      type = lib.types.ints.positive;
      default = 25 * 1024 * 1024;
      description = "Tamaño máximo de cuerpo que se le admite a una app, en bytes.";
    };

    confiarProxy = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = ''
        Si se hace caso a `X-Forwarded-For` para los límites de intentos. Como el binario, viene activado: el
        contrato (§3) pone un proxy delante de la puerta, y sin esto todos los clientes comparten un solo cubo.
        Solo se cree el **último** salto de la cabecera, y solo si quien llama es de loopback o de la red
        privada, así que exponer la puerta directamente no abre nada.

        El TLS lo pone ese proxy: la puerta habla HTTP plano y su cookie de sesión va con `Secure`, que solo
        vale sobre HTTPS. Sin proxy delante no hay sesión de navegador, así que no expongas el puerto.
      '';
    };

    sesionExterna = lib.mkOption {
      type = lib.types.nullOr (
        lib.types.submodule {
          options = {
            cabecera = lib.mkOption {
              type = lib.types.str;
              example = "x-usuario-autenticado";
              description = ''
                La cabecera que fija el proxy de confianza para decir que la petición ya viene autenticada por
                otra web del mismo origen. Se normaliza a minúsculas.
              '';
            };
            valor = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
              example = "1";
              description = ''
                Si se da, la cabecera tiene que traer exactamente este valor; si no, basta con que no venga vacía.
              '';
            };
          };
        }
      );
      default = null;
      example = {
        cabecera = "x-usuario-autenticado";
        valor = "1";
      };
      description = ''
        Sesión delegada en un proxy inverso de confianza: una web anfitriona del mismo origen gestiona sus
        propias passkeys y su sesión, y el proxy añade esta cabecera a las peticiones que ya autenticó. Con
        ella la puerta acepta la petición como la sesión del dueño (solo en el origen de la web, nunca en la
        API cuando van separados), sin passkey ni cookie propias.

        **Seguridad:** el proxy inverso DEBE borrar la cabecera entrante del cliente antes de fijarla él
        mismo. Si un cliente puede enviar esa cabecera a la puerta, se autentica como el dueño. `null` (por
        defecto) apaga la función por completo.
      '';
    };

    permitirMarcoMismoOrigen = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Si es verdadero, las páginas HTML de la puerta se sirven con `X-Frame-Options: SAMEORIGIN` y
        `frame-ancestors 'self'`, para que otra web del mismo origen pueda incrustarlas en un `iframe`.
        Falso (por defecto) mantiene `X-Frame-Options: DENY` y `frame-ancestors 'none'`.
      '';
    };

    apps = lib.mkOption {
      type = lib.types.attrsOf (
        lib.types.submodule {
          options = {
            url = lib.mkOption {
              type = lib.types.str;
              example = "http://127.0.0.1:8791";
              description = "Base del servidor de la app. Debe escuchar solo en 127.0.0.1.";
            };

            credencial = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
              example = "/run/secrets/atenea-correo.clave";
              description = ''
                Archivo con la clave compartida puerta↔app, que systemd monta como credencial del servicio.
                Es la forma que el contrato recomienda para los secretos.
              '';
            };

            claveArchivo = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
              description = "Alternativa a `credencial`: la ruta de la clave tal cual, sin pasar por systemd.";
            };

            web = lib.mkOption {
              type = lib.types.nullOr lib.types.bool;
              default = null;
              example = false;
              description = ''
                Si la app tiene web en `/<nombre>/` (la página de la puerta enlaza a ella tras entrar). Sin decirlo,
                la puerta entiende que sí, salvo la `memoria`, que es una capa sin web (contrato §1).
              '';
            };

            plazoMs = lib.mkOption {
              type = lib.types.nullOr lib.types.ints.positive;
              default = null;
              description = "Plazo para esta app; si no se dice, el general.";
            };

            tamanoMaximo = lib.mkOption {
              type = lib.types.nullOr lib.types.ints.positive;
              default = null;
              description = "Tamaño máximo de cuerpo para esta app; si no se dice, el general.";
            };

            rutasPublicas = lib.mkOption {
              # Una ruta, o una ruta con sus métodos (lo que ya lee `puerta/src/config.ts`): los enlaces de
              # subida de Archivos necesitan `PUT`, y con solo `str` no se podía declarar desde NixOS.
              type = lib.types.listOf (
                lib.types.either lib.types.str (
                  lib.types.submodule {
                    options = {
                      ruta = lib.mkOption {
                        type = lib.types.str;
                        description = ''
                          La ruta pública completa: `/api/v1/<app>/…` o `/<app>/…`. Un `*` al final vale por
                          cualquier cosa detrás.
                        '';
                      };
                      metodos = lib.mkOption {
                        type = lib.types.listOf lib.types.str;
                        default = [
                          "GET"
                          "HEAD"
                        ];
                        description = "Los métodos que se admiten en esa ruta. Por defecto, `GET` y `HEAD`.";
                      };
                      origen = lib.mkOption {
                        type = lib.types.enum [
                          "web"
                          "api"
                        ];
                        default = "api";
                        description = ''
                          Por qué origen entra si la web y la API van separadas (v0.7): `api` (por defecto, sin
                          cookie) o `web` (la vuelta del OAuth de Correo, que abre el navegador del dueño).
                        '';
                      };
                    };
                  }
                )
              );
              default = [ ];
              example = [
                "/api/v1/archivos/compartido/*"
                {
                  ruta = "/api/v1/archivos/compartido/*";
                  metodos = [
                    "GET"
                    "PUT"
                  ];
                }
              ];
              description = ''
                Rutas públicas de la app, por su ruta pública completa: `/api/v1/<app>/…` o `/<app>/…`. Un `*` al
                final vale por cualquier cosa detrás. Una ruta se puede escribir tal cual (vale `GET` y `HEAD`) o
                como un objeto con sus `metodos`, para los enlaces de subida que admiten `PUT`. Sin sesión, con
                sujeto `anonimo` y sin permisos.
              '';
            };
          };
        }
      );
      default = { };
      description = "Las apps que hay detrás de la puerta, por nombre.";
    };

    avisos = lib.mkOption {
      type = lib.types.nullOr (
        lib.types.submodule {
          options = {
            claveArchivo = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
              description = "La clave `.p8` de APNs de la instalación, tal cual, sin pasar por systemd.";
            };
            credencial = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
              example = "/run/secrets/atenea-apns.p8";
              description = ''
                La clave `.p8` de APNs como credencial de systemd del servicio: es la forma que el contrato
                recomienda para los secretos (§9).
              '';
            };
            equipo = lib.mkOption {
              type = lib.types.str;
              description = "El identificador del equipo de desarrollador (el `iss` del JWT).";
            };
            keyId = lib.mkOption {
              type = lib.types.str;
              description = "El identificador de la clave de APNs (el `kid` del JWT).";
            };
            tema = lib.mkOption {
              type = lib.types.str;
              example = "com.ejemplo.atenea";
              description = "El tema de APNs: el identificador del paquete de la app de iPhone.";
            };
            entorno = lib.mkOption {
              type = lib.types.enum [ "produccion" "desarrollo" ];
              default = "produccion";
              description = "Entorno de APNs.";
            };
          };
        }
      );
      default = null;
      description = "Los avisos al iPhone. Si no está, la puerta no manda ninguno.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = lib.all (app: (app.credencial != null) != (app.claveArchivo != null)) (
          lib.attrValues cfg.apps
        );
        message = "services.atenea.puerta.apps.<nombre>: pon «credencial» o «claveArchivo», pero no las dos ni ninguna.";
      }
      {
        assertion =
          cfg.avisos == null || (cfg.avisos.credencial != null) != (cfg.avisos.claveArchivo != null);
        message = "services.atenea.puerta.avisos: pon «credencial» o «claveArchivo», pero no las dos ni ninguna.";
      }
      {
        assertion = !cfg.confiarProxy || cfg.escucha == "127.0.0.1" || cfg.escucha == "::1";
        message = "services.atenea.puerta: con «confiarProxy» la puerta tiene que escuchar en 127.0.0.1.";
      }
    ];

    users.users.atenea-puerta = {
      isSystemUser = true;
      group = "atenea-puerta";
      home = cfg.datos;
    };
    users.groups.atenea-puerta = { };

    systemd.tmpfiles.rules = [
      "d ${cfg.datos} 0700 atenea-puerta atenea-puerta -"
    ];

    systemd.services.atenea-puerta = {
      description = "Atenea: la puerta";
      documentation = [ "https://github.com/PabloPC05/atenea/blob/main/docs/CONTRATO.md" ];
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];

      serviceConfig = {
        ExecStart = "${cfg.paquete}/bin/atenea-puerta";
        User = "atenea-puerta";
        Group = "atenea-puerta";
        WorkingDirectory = cfg.datos;
        Environment = [ "ATENEA_CONFIG=/etc/atenea/puerta.json" ];
        Restart = "on-failure";
        RestartSec = 2;

        # Los secretos, como credenciales de systemd (§9).
        LoadCredential = credenciales;

        # Endurecimiento: la puerta solo necesita su carpeta de datos y la red.
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        ReadWritePaths = [ cfg.datos ];
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_UNIX"
        ];
        CapabilityBoundingSet = [ "" ];
        AmbientCapabilities = [ "" ];
        LockPersonality = true;
        SystemCallFilter = [ "@system-service" ];
      };
    };

    # La configuración no lleva secretos: solo dice dónde están.
    environment.etc."atenea/puerta.json".source = formato.generate "puerta.json" ajustes;
  };
}
