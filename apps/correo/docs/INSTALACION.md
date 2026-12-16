# Instalar el servidor de correo

Node 22, sin dependencias: este servidor es JavaScript a secas (`servidor/*.mjs`) y una base SQLite que trae Node
(`node:sqlite`). No hay `npm install` que hacer.

## Lo que hace falta

- **Node 22.5 o más** (la base usa `node:sqlite`, que en Node 22 es experimental y avisa al arrancar).
- Una carpeta de datos (`/var/lib/atenea-correo` por defecto) con su usuario.
- La **dirección pública** de la instalación en `ATENEA_URL` (a donde vuelve el consentimiento de OAuth).
- La **clave de la puerta** (`ATENEA_CLAVE_PUERTA` o `<secretos>/clave-puerta`): sin ella el servidor falla cerrado y no atiende
  nada. La pone la puerta de Atenea, no este servidor.
- Opcional: la carpeta de la memoria (`ATENEA_MEMORIA`), para `usos`.

## Carpetas

```
/var/lib/atenea-correo/
├── correo.db            la copia: cuentas, mensajes, carpetas, reglas, envíos, idempotencia, eventos
├── correo.db-wal        (mientras corre)
├── envios/              los mensajes compuestos que están retenidos (<id>.mime, 0600)
└── secretos/            (0700)
    ├── clave-puerta    la clave compartida con la puerta
    ├── <cuenta>.clave  la contraseña de aplicación de una cuenta IMAP
    └── <cuenta>.refresco el refresh_token de una cuenta OAuth
```

Todo lo de `secretos/` se escribe `0600` y **nunca** sale en una respuesta ni en el registro. Los correos **no** se guardan en
archivos sueltos: van en la base.

## Variables

| Variable | Por defecto | Qué es |
|---|---|---|
| `ATENEA_CORREO_DATOS` | `/var/lib/atenea-correo` | la carpeta de datos |
| `ATENEA_CORREO_BASE` | `<datos>/correo.db` | la base |
| `ATENEA_CORREO_SECRETOS` | `<datos>/secretos` | los secretos |
| `ATENEA_CLAVE_PUERTA` | `<secretos>/clave-puerta` | **la ruta** al archivo con la clave de la firma (§4.4); sin él (o con menos de 32 caracteres) no entra ninguna petición |
| `ATENEA_CORREO_HOST` | `127.0.0.1` | dónde escucha |
| `ATENEA_CORREO_PUERTO` | `8791` | el puerto |
| `ATENEA_URL` | — | la dirección pública (para el `redirect_uri` de OAuth) |
| `ATENEA_CORREO_SOLO_LECTURA` | no | no se escribe en ningún buzón (ni se manda, ni se marcan leídos, ni se tocan carpetas) |
| `ATENEA_CORREO_RETENCION` | `5` | segundos que un envío se queda retenido para poder deshacerlo (`0`, sin retención) |
| `ATENEA_CORREO_CUOTA_GMAIL` | `1500` | unidades por minuto que se permite gastar en Gmail |
| `ATENEA_CORREO_VENTANA_DIAS` | `180` | los días de la primera sincronización |
| `ATENEA_CORREO_MAX_INICIAL` | `3000` | el tope de correos de esa primera ventana (**por correo**, no por página) |
| `ATENEA_CORREO_CADA_GMAIL` | `15000` | cada cuánto se mira Gmail (ms) |
| `ATENEA_CORREO_CADA_IMAP` | `300000` | cada cuánto se hace la pasada entera de una cuenta IMAP (todas sus carpetas, ms) |
| `ATENEA_CORREO_IDLE` | sí | vigilar la entrada con IDLE: el correo nuevo (y lo borrado o marcado en otro sitio) se ve en segundos |
| `ATENEA_CORREO_CADA_SIN_IDLE` | `60000` | cada cuánto se mira la entrada de una cuenta IMAP **cuyo servidor no da IDLE** (ms) |
| `ATENEA_CORREO_COLA` | `30000` | cada cuánto se reintentan las escrituras pendientes (ms) |
| `ATENEA_CORREO_ENVIOS` | `5000` | cada cuánto se miran los envíos retenidos (ms) |
| `ATENEA_CORREO_CUENTAS` | — | un catálogo de cuentas (JSON) para sembrar la instalación: no pisa lo que ya hay y no trae secretos |
| `ATENEA_CORREO_WEB` | `<repo>/web/dist` | la web construida que sirve este servidor en `/correo/` (si no existe, la web contesta 404 y la API sigue igual). Puesta y **vacía** a propósito = esta instalación no sirve la web (es lo que hace el módulo de NixOS con `web = null`) |
| `ATENEA_MEMORIA` | — | la carpeta de la memoria, para `usos` |
| `ATENEA_GOOGLE_CLIENTE` / `ATENEA_GOOGLE_SECRETO` | — | el cliente OAuth de Google y **la ruta** a su secreto |
| `ATENEA_MICROSOFT_CLIENTE` / `_SECRETO` / `_INQUILINO` | — | lo mismo para Microsoft |
| `ATENEA_CORREO_SILENCIO` | no | no escribe nada en el registro (para las pruebas) |
| `ATENEA_CORREO_GMAIL_URL` | — | la base de la API de Gmail (solo para juguetes: en producción, no se pone) |

## A mano

```sh
cd servidor
ATENEA_CORREO_DATOS=/tmp/correo ATENEA_CORREO_SILENCIO=1 node servidor.mjs
```

Al arrancar escribe una línea JSON en el registro con el host, el puerto, el modo y si hay clave de la puerta. `SIGTERM` lo para
entero (compacta la base y cierra).

Comprueba que está:

```sh
curl -s http://127.0.0.1:8791/salud | head -c 300
```

`/salud` cuenta: si hay modo solo lectura, si hay clave de la puerta, las cuentas con su sincronización (última pasada, error,
`historyId`, `esperandoCuotaMs`, `inicialCortada`, `pendientes`), la cola de escrituras, los envíos retenidos y dudosos, y el último
evento. **Ojo**: `/salud` también pasa por la firma (§4.4); por la puerta, no por `curl` a pelo. Para probar sin puerta, pon la clave
en un archivo y firma como dice [`API.md`](API.md#cómo-se-llama).

## systemd

```ini
[Unit]
Description=Correo de Atenea
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=atenea-correo
Group=atenea-correo
StateDirectory=atenea-correo
StateDirectoryMode=0700
WorkingDirectory=/opt/atenea-correo/servidor
ExecStart=/usr/bin/node /opt/atenea-correo/servidor/servidor.mjs
Environment=ATENEA_URL=https://atenea.ejemplo.com
Environment=ATENEA_CORREO_DATOS=/var/lib/atenea-correo
LoadCredential=clave-puerta:/etc/atenea/clave-puerta
Environment=ATENEA_CLAVE_PUERTA=%d/clave-puerta
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Con `LoadCredential` la clave no está en el entorno del proceso hasta que systemd la monta (`%d`), y no sale en el journal.
`StateDirectory` crea `/var/lib/atenea-correo` con su dueño y `0700`.

## Docker

```sh
docker build -t atenea-correo .
docker run --rm -p 127.0.0.1:8791:8791 \
  -v atenea-correo-datos:/var/lib/atenea-correo \
  -e ATENEA_URL=https://atenea.ejemplo.com \
  --mount type=bind,src=/etc/atenea/clave-puerta,dst=/var/lib/atenea-correo/secretos/clave-puerta,readonly \
  atenea-correo
```

El puerto **no** se publica a internet: escucha en `127.0.0.1` y solo la puerta de Atenea habla con él (o un proxy delante, si la
puerta está en otra máquina). Los secretos, en archivos montados, no en variables.

La imagen construye la web en una etapa aparte (`npm ci && npm run build`) y copia `dist` a `/app/web/dist`: la imagen final no lleva
npm. Esa etapa necesita red al construir la imagen.

## NixOS

```nix
{
  inputs.atenea-correo.url = "github:PabloPC05/atenea-correo";
  # …
  imports = [ inputs.atenea-correo.nixosModules.default ];
  services.atenea-correo = {
    enable = true;
    url = "https://atenea.ejemplo.com";
    # clavePuertaFile = "/run/secrets/clave-puerta";  # o deja que la ponga la puerta

    # OAuth de Microsoft 365 (p. ej. una universidad u organización): el cliente, el inquilino y el archivo del secreto.
    microsoft = {
      cliente = "00000000-0000-0000-0000-000000000000";
      inquilino = "organizations"; # o el Id. de directorio de la organización
      secretoFile = "/run/secrets/microsoft-secreto";
    };
    # Y lo mismo para Google, si se usa:
    # google = { cliente = "…apps.googleusercontent.com"; secretoFile = "/run/secrets/google-secreto"; };
  };
}
```

El módulo pasa `ATENEA_MICROSOFT_CLIENTE`, `ATENEA_MICROSOFT_INQUILINO` y el secreto como **credencial de systemd**
(`LoadCredential`; la variable apunta a `%d/microsoft-secreto`). Con eso, en la web de Correo se puede dar de alta la
cuenta de Microsoft dejando vacíos «Cliente OAuth» y «Secreto OAuth»: se usan los de la instalación.

El módulo crea el usuario `atenea-correo`, su carpeta (`/var/lib/atenea-correo`, `0700`), el servicio con `Restart=always` y los
secretos por archivo. No abre el puerto: escucha en `127.0.0.1:8791`. El paquete lleva dentro la web ya construida y el servicio la
sirve en `/correo/` sin configurar nada (ver [La web](#la-web)).

## La web

La web se sirve desde el mismo servidor, en `/correo/`, y por defecto busca lo construido en `<repo>/web/dist` (o donde diga
`ATENEA_CORREO_WEB`). No hace falta un servidor de estáticos aparte: `servidor/web.mjs` quita el prefijo de la puerta
(`X-Atenea-Ruta-Original`, contrato §3), sirve `index.html` con `<base href="/correo/">` y pone las cabeceras de seguridad de la
suite (CSP, `nosniff`, `Referrer-Policy`).

Para construirla a mano hace falta Node 22 y red (para `npm ci`):

```sh
cd web
npm ci
npm run build            # deja web/dist
```

Con la imagen de Docker no hay nada que hacer (se construye en una etapa aparte), y con el paquete de Nix tampoco: `nixos/paquete.nix`
la construye con `buildNpmPackage` —las dependencias que fija `web/package-lock.json`, sin red y sin descargar los navegadores de
Playwright— y guarda solo lo construido, al lado del servidor, con su `ATENEA_CORREO_WEB` puesta por el envoltorio. Por eso una
instalación en NixOS sirve la web por defecto.

Si la instalación no sirve la web (por ejemplo, porque la pone un servidor de estáticos delante), se apaga: en NixOS,
`services.atenea-correo.web = null`; a mano, con la variable puesta y vacía:

```sh
ATENEA_CORREO_WEB= node servidor.mjs   # solo la API
```

En los dos casos el servicio solo contesta la API y todo lo demás funciona igual: la API no depende de la web. Y si la web está en otra
carpeta que la del paquete:

```nix
services.atenea-correo = {
  enable = true;
  web = /srv/atenea-correo/web;   # una carpeta con su index.html y sus estáticos
};
```

## Copia de seguridad

- La base: `correo.db` (con `sqlite3 correo.db ".backup copia.db"`, o copiando la base y el `-wal` con el servicio parado).
- Los secretos: `secretos/`. Sin ellos, una cuenta OAuth hay que volver a autorizarla y una IMAP hay que volver a dar su contraseña.
- Los envíos retenidos: `envios/` solo tiene lo que aún no ha salido; no hace falta copiarlo.

## Actualizar

1. Para el servicio.
2. Cambia el código (`git pull`, `docker pull`, `nix flake update`).
3. Arranca. La base se migra sola si el esquema cambia (`almacen.mjs` lleva su versión y no pisa lo que hay).
4. Mira `/salud` y el journal: si una cuenta quedó con error, ahí está el motivo.

## Lo que no hace

- No habla con las apps: eso es la puerta. Aquí no hay sesiones, ni dispositivos, ni APNs.
- No manda avisos al iPhone: emite `correo_nuevo` con `datos.avisar: true` y la puerta decide.
- No borra nada del buzón del proveedor al dar de baja una cuenta: la baja es de esta instalación.
