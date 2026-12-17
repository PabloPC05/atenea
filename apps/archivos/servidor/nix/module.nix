# El módulo de NixOS de Atenea · Archivos: el servidor como servicio del sistema.
#
#   services.atenea-archivos = {
#     enable = true;
#     claveFirma = config.sops.secrets."atenea/archivos-clave".path; # el archivo con la clave compartida con la puerta
#     urlPublica = "https://atenea.ejemplo.com";
#   };
#
# Lo que hace: un usuario del sistema, los datos en /var/lib/atenea-archivos (como pide el contrato, §9), la clave de la
# puerta como credencial de systemd —nunca en una variable de entorno suelta— y el servicio endurecido. El servidor
# escucha en 127.0.0.1: solo la puerta habla con él (§3). El paquete trae también la web, y su envoltorio deja puesta la
# `ATENEA_ARCHIVOS_WEB`: el servidor sirve la web y la API en el mismo puerto.
{ config, lib, pkgs, ... }:

let
  cfg = config.services.atenea-archivos;
  datos = "/var/lib/atenea-archivos";

  tipoEspacio = lib.types.submodule {
    options = {
      id = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "El id del espacio (en un attrset se toma de la clave si no se dice).";
      };
      nombre = lib.mkOption {
        type = lib.types.str;
        description = "El nombre que se enseña del espacio.";
      };
      raiz = lib.mkOption {
        type = lib.types.str;
        description = "La carpeta raíz del espacio (ruta absoluta).";
      };
      indexarIds = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Si los archivos del espacio entran en la base de IDs f_… (por defecto no).";
      };
      soloLectura = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Si el espacio es de solo lectura (se monta en ReadOnlyPaths y la API rechaza escrituras).";
      };
      exclusiones = lib.mkOption {
        type = lib.types.nullOr (lib.types.either (lib.types.listOf lib.types.str) (lib.types.attrsOf (lib.types.listOf lib.types.str)));
        default = null;
        description = "Exclusiones del espacio: lista de patrones o attrset con carpetas, nombres, prefijos y patrones.";
      };
    };
  };

  espaciosConfigurados =
    if cfg.espacios == null then
      [ ]
    else if builtins.isAttrs cfg.espacios then
      lib.mapAttrsToList (
        id: e:
        let
          base = {
            inherit (e) nombre raiz indexarIds soloLectura;
            id = if e.id != null then e.id else id;
          };
        in
        base // lib.optionalAttrs (e.exclusiones != null) { inherit (e) exclusiones; }
      ) cfg.espacios
    else
      map (
        e:
        let
          base = {
            inherit (e) id nombre raiz indexarIds soloLectura;
          };
        in
        base // lib.optionalAttrs (e.exclusiones != null) { inherit (e) exclusiones; }
      ) cfg.espacios;

  espaciosJson = pkgs.writeText "atenea-archivos-espacios.json" (builtins.toJSON espaciosConfigurados);
  espaciosEscritura = map (e: e.raiz) (builtins.filter (e: !e.soloLectura) espaciosConfigurados);
  espaciosLectura = map (e: e.raiz) (builtins.filter (e: e.soloLectura) espaciosConfigurados);
in
{
  options.services.atenea-archivos = {
    enable = lib.mkEnableOption "el servidor de Archivos de Atenea";

    paquete = lib.mkOption {
      type = lib.types.package;
      default = import ./paquete.nix { inherit pkgs lib; };
      defaultText = lib.literalMD "el paquete de este repositorio";
      description = "El paquete del servidor de Archivos (trae el servidor y la web construida).";
    };

    puerto = lib.mkOption {
      type = lib.types.port;
      default = 8792;
      description = "El puerto en el que escucha (el del contrato: 8792).";
    };

    escucha = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = ''
        Dónde escucha. Lo normal es 127.0.0.1: la puerta es lo único expuesto. Solo se cambia si la puerta va en otro
        contenedor o en otra máquina de una red privada.
      '';
    };

    raiz = lib.mkOption {
      type = lib.types.str;
      default = "${datos}/archivos";
      description = "La carpeta raíz de los archivos (la que se indexa).";
    };

    indice = lib.mkOption {
      type = lib.types.str;
      default = "${datos}/indice/index.sqlite";
      description = "El archivo del índice (SQLite). Sus temporales de WAL viven al lado.";
    };

    urlPublica = lib.mkOption {
      type = lib.types.str;
      default = "https://atenea.ejemplo.com";
      description = "La dirección pública de la suite, para armar las URLs de los enlaces para compartir.";
    };

    claveFirma = lib.mkOption {
      type = lib.types.path;
      description = ''
        El archivo con la clave compartida entre la puerta y Archivos (la de la firma del §4.4). Se lee al arrancar y se
        pasa como credencial de systemd: no aparece en el entorno del proceso ni en los registros.
      '';
      example = "/run/secrets/atenea-archivos-clave";
    };

    usuario = lib.mkOption {
      type = lib.types.str;
      default = "atenea-archivos";
      description = "El usuario con el que corre el servicio.";
    };

    grupo = lib.mkOption {
      type = lib.types.str;
      default = "atenea-archivos";
      description = ''
        El grupo de la carpeta y de todo lo que se cree dentro. Es el grupo que se hereda (§: los archivos que crea el
        servidor son de su carpeta, no del proceso). Añade aquí a quien tenga que entrar por otro lado.
      '';
    };

    papeleraDias = lib.mkOption {
      type = lib.types.ints.positive;
      default = 30;
      description = "Los días que se guarda lo borrado antes de purgarlo (el contrato dice 30).";
    };

    maxSubidaMb = lib.mkOption {
      type = lib.types.ints.positive;
      default = 10240;
      description = "El límite de una subida, en MB (413 si se pasa).";
    };

    maxTrozoMb = lib.mkOption {
      type = lib.types.ints.positive;
      default = 16;
      description = "El límite de un trozo de una subida por trozos, en MB. Va por debajo del tope de cuerpo de la puerta (25 MB), que lee el cuerpo entero para la firma; para subirlo más, súbelo también allí.";
    };

    maxEnlaceMb = lib.mkOption {
      type = lib.types.ints.positive;
      default = 100;
      description = "El límite de lo que se puede subir por un enlace público, en MB.";
    };

    escaneoSegundos = lib.mkOption {
      type = lib.types.ints.unsigned;
      default = 300;
      description = "Cada cuánto se escanea la carpeta para poner el índice al día. 0 lo apaga.";
    };

    permitirMarcoMismoOrigen = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Si es verdadero, la web se sirve con `frame-ancestors 'self'` en vez de `frame-ancestors 'none'`, para que otra web del
        mismo origen pueda incrustarla en un `iframe`. Falso (por defecto) no deja enmarcarla a nadie.
      '';
    };

    espacios = lib.mkOption {
      type = lib.types.either (lib.types.attrsOf tipoEspacio) (lib.types.listOf tipoEspacio);
      default = { };
      description = ''
        Los espacios de trabajo adicionales (además de la bóveda principal): un attrset por id o una lista de
        `{ id, nombre, raiz, indexarIds?, soloLectura?, exclusiones? }`. Se serializan a un JSON en el store, se pasa
        `ATENEA_ARCHIVOS_ESPACIOS` al servicio y sus raíces se añaden a `ReadWritePaths` (o `ReadOnlyPaths` si son de
        solo lectura).
      '';
      example = lib.literalExpression ''
        {
          proyectos = {
            nombre = "Proyectos";
            raiz = "/srv/proyectos";
            exclusiones = [ "node_modules" "target" ];
          };
          archivo = {
            nombre = "Archivo";
            raiz = "/srv/archivo";
            soloLectura = true;
          };
        }
      '';
    };

    entornoExtra = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      description = "Más variables ATENEA_ARCHIVOS_* que se le pasen al servicio.";
      example = { ATENEA_ARCHIVOS_MAX_TEXTO = "50000"; };
    };
  };

  config = lib.mkIf cfg.enable {
    users.users.${cfg.usuario} = {
      isSystemUser = true;
      group = cfg.grupo;
      home = datos;
      homeMode = "0770";
      description = "Atenea · Archivos";
    };
    users.groups.${cfg.grupo} = { };

    # Con setgid en la carpeta, lo que se cree dentro nace ya con el grupo bueno; y el servidor además lo pone él
    # mismo en cada archivo (0660) y cada carpeta (2770), que es lo que antes se perdía con `copyFileSync`. La carpeta
    # de los metadatos (`.atenea`, con la papelera, las subidas a medias y las copias de lectura) se la pone el servidor
    # en 0700: es suya, no del grupo, y así el `UMask` de aquí no le da a nadie dónde escribir dentro.
    systemd.tmpfiles.rules = [
      "d ${datos} 2770 ${cfg.usuario} ${cfg.grupo} -"
      "d ${cfg.raiz} 2770 ${cfg.usuario} ${cfg.grupo} -"
      "d ${datos}/indice 2770 ${cfg.usuario} ${cfg.grupo} -"
    ];

    systemd.services.atenea-archivos = {
      description = "Atenea · Archivos: el servidor de archivos";
      documentation = [ "https://github.com/PabloPC05/atenea-archivos/blob/main/docs/API.md" ];
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      wants = [ "network.target" ];

      environment = {
        ATENEA_ARCHIVOS_RAIZ = cfg.raiz;
        ATENEA_ARCHIVOS_INDICE = cfg.indice;
        ATENEA_ARCHIVOS_ESCUCHA = cfg.escucha;
        ATENEA_ARCHIVOS_PUERTO = toString cfg.puerto;
        ATENEA_ARCHIVOS_URL_PUBLICA = cfg.urlPublica;
        ATENEA_ARCHIVOS_PAPELERA_DIAS = toString cfg.papeleraDias;
        ATENEA_ARCHIVOS_MAX_SUBIDA_MB = toString cfg.maxSubidaMb;
        ATENEA_ARCHIVOS_MAX_TROZO_MB = toString cfg.maxTrozoMb;
        ATENEA_ARCHIVOS_MAX_ENLACE_MB = toString cfg.maxEnlaceMb;
        ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS = toString cfg.escaneoSegundos;
        ATENEA_PERMITIR_MARCO_MISMO_ORIGEN = if cfg.permitirMarcoMismoOrigen then "1" else "0";
        # %d es la carpeta de credenciales de systemd: la clave va por ahí, no por el entorno.
        ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO = "%d/clave-firma";
      } // lib.optionalAttrs (espaciosConfigurados != [ ]) {
        ATENEA_ARCHIVOS_ESPACIOS = "${espaciosJson}";
      } // cfg.entornoExtra;

      serviceConfig = {
        Type = "simple";
        ExecStart = "${cfg.paquete}/bin/atenea-archivos";
        User = cfg.usuario;
        Group = cfg.grupo;
        WorkingDirectory = datos;
        Restart = "on-failure";
        RestartSec = 3;
        # Los archivos que se creen son del grupo, no del mundo.
        UMask = "0007";
        # La clave de la puerta, montada como credencial (nunca en el entorno ni en la línea de órdenes).
        LoadCredential = "clave-firma:${cfg.claveFirma}";
        StateDirectory = "atenea-archivos";
        StateDirectoryMode = "2770";

        # Endurecido: solo escribe en sus datos, y no necesita nada más del sistema.
        NoNewPrivileges = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectControlGroups = true;
        ProtectProc = "invisible";
        ProcSubset = "pid";
        RestrictAddressFamilies = [ "AF_INET" "AF_INET6" "AF_UNIX" ];
        RestrictNamespaces = true;
        RestrictSUIDSGID = true;
        LockPersonality = true;
        ReadWritePaths = [ datos ] ++ espaciosEscritura;
        ReadOnlyPaths = espaciosLectura;
      };
    };
  };
}
