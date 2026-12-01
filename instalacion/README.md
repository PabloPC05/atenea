# Instalar Atenea

Esta carpeta enciende **la suite entera** en un servidor: la puerta, el correo, los archivos y la memoria. Hay dos caminos y
se elige uno:

- **Docker Compose** (`docker-compose.yml`): vale en cualquier Linux con Docker. Es el camino corto.
- **NixOS** (`flake.nix` y `nix/modulo.nix`): cuatro servicios de systemd, cada uno con su usuario y su carpeta.

Lo que es Atenea y lo que cumple cada pieza está en el [contrato](../docs/CONTRATO.md). Esta guía es solo para instalarlo.

## Lo que necesitas

- Un servidor Linux con **Docker y el plugin de Compose**, o **NixOS**.
- Un **dominio** que apunte al servidor (`atenea.tudominio.com`): con él se registran las passkeys y se firman los enlaces.
  Es obligatorio en los dos caminos (el compose falla en seco si falta, y el módulo no trae uno de ejemplo a propósito).
- Un **proxy con HTTPS delante** (Caddy, nginx…). La puerta no habla TLS: lo pone el proxy (contrato §3). En
  `Caddyfile.ejemplo` hay uno de cinco líneas.
- Los **repos de las piezas** en el servidor (o a mano por Nix): este repo y los de `atenea-correo`, `atenea-archivos` y
  `atenea-memoria`.

> **Aviso de estado:** esta instalación está escrita contra el contrato **v0.2**, la de `main` (la v0.1 que traía este repo
> se sustituye sola al fusionar; lo que cambia —las rutas raras, que la puerta rechaza sin mirar a qué app van, y las firmas
> de un solo uso— es cosa de la puerta y las apps, no de cómo se instala). Cada imagen se construye
> desde su repo, y a día de hoy **ninguno de los cuatro publica todavía su `Dockerfile`**: no hay imágenes de ninguna pieza,
> ni de la puerta. El `docker-compose.yml` apunta ya a donde cada repo los va a poner (la tabla de abajo) y el módulo de Nix
> está listo para los paquetes de cada flake; hasta que estén, `docker compose up --build` no construye nada y `nix flake`
> no encuentra los paquetes. Lo que sí se comprueba hoy es que el compose y el módulo son válidos y dejan lo que el contrato
> pide (`pruebas/`).

### Dónde pone cada repo su imagen

| Pieza | `build.context` | `build.dockerfile` |
|---|---|---|
| la puerta | este repo (`..`) | `puerta/Dockerfile` |
| el correo | `../../atenea-correo` | `servidor/Dockerfile` |
| los archivos | `../../atenea-archivos` | `servidor/Dockerfile` |
| la memoria | `../../atenea-memoria` | `Dockerfile` |

Si alguno lo publica en otro sitio, se cambia esa línea del `docker-compose.yml` (y la prueba, que comprueba que son esos).

## Con Docker Compose

### 1. Los repos, al lado

Los cuatro repos, **en la misma carpeta** y con esos nombres: el compose los busca así por defecto, y es lo que documentan
los pasos siguientes.

```sh
mkdir -p ~/atenea && cd ~/atenea
git clone https://github.com/PabloPC05/atenea
git clone https://github.com/PabloPC05/atenea-correo
git clone https://github.com/PabloPC05/atenea-archivos
git clone https://github.com/PabloPC05/atenea-memoria
cd ~/atenea/atenea/instalacion
```

Si los tienes en otro sitio, se cambian las rutas en el `.env` (`ATENEA_REPO_CORREO` y compañía) o en el propio
`docker-compose.yml`.

### 2. La configuración

```sh
cp .env.ejemplo .env
$EDITOR .env          # pon tu dominio en ATENEA_DOMINIO
```

Lo que hay que mirar:

| Variable | Qué poner |
|---|---|
| `ATENEA_DOMINIO` | Tu dominio, sin `https://` ni barra final. **Obligatorio.** |
| `ATENEA_PUBLICAR_EN` | `127.0.0.1` si el proxy está en la misma máquina (lo normal). `0.0.0.0` solo si el proxy va en otro sitio: eso publica la puerta en HTTP plano en todas las interfaces, y delante tiene que haber algo que ponga el TLS. |
| `ATENEA_PUERTO` | El puerto de la puerta **en el servidor** (por defecto 8790). Dentro del contenedor siempre es el 8790: esto solo cambia el del servidor, y es el que tiene que usar el proxy. |
| `ATENEA_VERSION` | `local` para las imágenes que se construyen aquí. |

Dentro de los contenedores, las cuatro piezas escuchan en `0.0.0.0` (solo las ve Docker) y la puerta es lo único que se
publica, en `127.0.0.1` (contrato §3). Son dos cosas distintas y cada una tiene su nombre: `ATENEA_PUBLICAR_EN` es dónde se
publica **en el servidor**, y `ATENEA_ESCUCHA` es dónde escucha **la app dentro del contenedor** (va fija en `0.0.0.0`, no se
toca desde el `.env`, y es la misma variable que usan las piezas cuando no van en Docker).

### 3. Los secretos

```sh
./generar-secretos.sh
```

Crea `secretos/clave-compartida` (32 bytes al azar, permisos 0600; la carpeta, 0700): es la clave con la que la puerta firma
lo que manda a las apps (contrato §4.4). Esa carpeta no se publica nunca (tiene su `.gitignore`).

Si quieres avisos al iPhone, deja además la clave `.p8` de APNs en `secretos/apns-clave.p8` (contrato §8) y levanta con el
compose de los avisos, que añade solo ese archivo (no la carpeta entera):

```sh
docker compose -f docker-compose.yml -f docker-compose.apns.yml up -d --build
```

Sin la `.p8`, todo lo demás funciona: el compose base ni la monta ni le pasa la ruta a la puerta, así que la puerta arranca
igual.

### 4. El proxy

Copia `Caddyfile.ejemplo` a tu Caddy y cambia el dominio; con Caddy basta:

```sh
sudo cp Caddyfile.ejemplo /etc/caddy/Caddyfile    # y edita el dominio
sudo systemctl reload caddy
```

Caddy pide el certificado solo y manda todo a `127.0.0.1:8790` (o a tu `ATENEA_PUERTO`). Caddy ya pone `X-Forwarded-Proto`
por su cuenta; si usas nginx, es un `proxy_pass` a lo mismo y `proxy_set_header X-Forwarded-Proto https`.

### 5. Arrancar

```sh
docker compose up -d --build
docker compose ps
```

Comprobar que la puerta está en pie:

```sh
curl -fsS http://127.0.0.1:8790/salud && echo
curl -fsS https://atenea.tudominio.com/salud && echo     # por el proxy, con TLS
```

Los cuatro contenedores llevan `healthcheck`: en `docker compose ps` se ve `healthy` o `starting`, y no un «hecho» con una
app en bucle de reinicio.

### 6. La primera passkey

La primera vez que arranca, la puerta da un **código de un solo uso** para registrar la primera passkey (contrato §4.1). Lo
deja en su registro:

```sh
docker compose logs puerta | grep -i -m1 codigo
```

Abre `https://atenea.tudominio.com`, registra la passkey con ese código y, desde la web, añade los dispositivos que quieras
(los iPhone y Mac de las apps) y los **agentes** con sus permisos (contrato §4.2 y §4.3).

### 7. Actualizar, parar, borrar

```sh
git -C .. pull && git -C ../../atenea-correo pull    # lo que hayas actualizado
docker compose up -d --build                         # reconstruye y reinicia lo que cambie

docker compose stop             # parar sin perder nada
docker compose down             # parar y quitar los contenedores (los datos siguen en los volúmenes)
docker compose down -v          # ¡borra los datos! (los volúmenes)
```

## Con NixOS

El módulo enciende las cuatro piezas como servicios de systemd: `atenea-puerta`, `atenea-correo`, `atenea-archivos` y
`atenea-memoria`, cada uno con su usuario (`atenea-puerta`…) y sus datos en `/var/lib/atenea-<pieza>`.

### 1. La clave compartida

```nix
# configuration.nix
systemd.tmpfiles.rules = [
  "d /etc/atenea 0700 root root -"
];
```

Y la clave, una vez (no se pone en la configuración de Nix: es un secreto):

```sh
sudo mkdir -p /etc/atenea
sudo sh -c 'umask 077; if command -v openssl >/dev/null; then openssl rand -hex 32 > /etc/atenea/clave-compartida;
            else head -c 32 /dev/urandom | od -An -tx1 | tr -d " \n" > /etc/atenea/clave-compartida; fi'
sudo chmod 0400 /etc/atenea/clave-compartida
sudo test -s /etc/atenea/clave-compartida || echo "la clave ha salido vacía: míralo antes de arrancar"
```

Sin ese archivo el módulo **no evalúa** (hay una aserción): mejor que arrancar cuatro servicios en bucle.

### 2. El flake

`ejemplo/flake.nix` es un flake completo para copiar (`ejemplo/configuracion.nix` es el `configuration.nix` de mentira que
importa; se cambia entero por el de tu máquina): coge cada pieza de su repo como **entrada del flake** y le pasa su paquete
al módulo. El módulo vive en `instalacion/`, así que su entrada lleva `?dir=instalacion`, y el paquete de la puerta entra
por otra URL (la raíz del repo): una URL da una sola raíz.

```sh
sudo nixos-rebuild switch --flake .#servidor
```

Lo que hace falta entender:

- `services.atenea.enable = true`, `dominio` (**no tiene valor por defecto: sin él, no evalúa**) y, por cada pieza, su
  `paquete` (el `packages.<sistema>.default` de su flake) y su `puerto`. Los puertos por defecto son los del contrato:
  8790, 8791, 8792 y 8781.
- `escucha` (por defecto `127.0.0.1`): dónde escuchan las cuatro piezas. Es lo que pide el contrato §3, con el proxy en la
  misma máquina.
- `claveCompartidaArchivo`: dónde está la clave compartida del paso 1. Entra en cada servicio como **credencial de systemd**
  (`LoadCredential`), no como variable de entorno (contrato §9): puede quedarse en 0400 de root.
- `abrirPuerto` (por defecto `false`): abre el puerto de la puerta en el cortafuegos. Así, con el proxy delante, no hay
  nada abierto de más; ponlo en `true` solo si la puerta escucha en una interfaz de fuera.
- `apns.claveArchivo`: opcional, la `.p8` de los avisos (contrato §8). También entra como credencial, solo en la puerta.

Si un repo trae además su propio módulo de NixOS, se puede importar (`inputs.atenea-correo.nixosModules.default`) y apagar el
servicio que enciende este módulo (`services.atenea.correo.enable = false`) para no tenerlo dos veces.

### 3. Comprobar

```sh
systemctl status atenea-puerta atenea-correo atenea-archivos atenea-memoria
curl -fsS http://127.0.0.1:8790/salud && echo
journalctl -u atenea-puerta -f      # el código de la primera passkey sale aquí
```

## Dar acceso a un agente

1. En la web de la puerta, con la sesión abierta: **añadir dispositivo → tipo agente**, con los permisos que le quieras dar
   (contrato §4.3). La puerta enseña la clave **una sola vez**.
2. Guárdala en el servidor del agente, en 0600 (el comando no la usa si la puede leer más gente, y lo dice):

```sh
mkdir -p ~/.config/atenea
umask 077
printf '%s\n' 'la-clave' > ~/.config/atenea/clave
chmod 600 ~/.config/atenea/clave
```

3. El comando y el MCP:

```sh
export ATENEA_URL=https://atenea.tudominio.com
atenea permisos                       # quién soy y qué puedo
atenea buscar "factura" --en correo   # probar

node /ruta/a/atenea/mcp/bin/atenea-mcp   # el MCP por stdio, para el cliente que uses
```

`comando/README.md` y `mcp/README.md` cuentan las órdenes, las herramientas, los códigos de salida y los permisos que pide
cada cosa. Deja el comando instalado (`npm install -g ./comando`) si lo vas a usar desde cualquier sitio.

**Qué permisos darle a un agente:** `leer` para uno que solo busca y lee; `enviar` si además contesta o comparte enlaces;
`gestionar` para uno que ordena, escribe en la memoria o sube archivos. Lo destructivo y lo que sale fuera pide confirmación
(`--si` en el comando, `confirmar: true` en el MCP) aunque el permiso lo tenga.

## Copias de seguridad

Lo que hay que guardar es **la carpeta de datos de cada pieza** y **los secretos**:

- Docker: los volúmenes `atenea_datos-puerta`, `atenea_datos-correo`, `atenea_datos-archivos` y `atenea_datos-memoria`, más
  `instalacion/secretos/` y tu `.env`. Por ejemplo:

  ```sh
  for pieza in puerta correo archivos memoria; do
    docker run --rm -v "atenea_datos-$pieza:/datos:ro" -v "$PWD:/copia" alpine \
      tar czf "/copia/datos-$pieza.tgz" -C /datos .
  done
  ```

- NixOS: `/var/lib/atenea-puerta`, `/var/lib/atenea-correo`, `/var/lib/atenea-archivos`, `/var/lib/atenea-memoria` y
  `/etc/atenea/clave-compartida`.

La memoria son notas en Markdown con git (contrato §1): su carpeta es también un repo, y sirve un `git clone` de ella.

## Si algo va mal

| Lo que ves | Por dónde mirar |
|---|---|
| `docker compose up` dice que falta `ATENEA_DOMINIO` | No hay `.env` o está vacío: `cp .env.ejemplo .env` y pon el dominio. |
| La puerta no arranca y habla de la clave compartida | Falta `secretos/clave-compartida` o no lo puede leer: `./generar-secretos.sh`. |
| `docker compose ps` dice `restarting` todo el rato | Mira `docker compose logs <pieza>`: puede que la imagen no traiga el binario que espera el compose. |
| `curl /salud` no contesta | `docker compose logs puerta` (o `journalctl -u atenea-puerta`). |
| El MCP por HTTP contesta 401 | Le falta el token: el que se genera al arrancar sale en su stderr, o pon el tuyo en `ATENEA_MCP_TOKEN`. |
| El MCP por HTTP contesta 403 | La petición lleva `Origin`: eso es un navegador, y el MCP no atiende a navegadores. Usa un cliente de MCP. |
| El comando dice `falta ATENEA_URL` (3) | Exporta `ATENEA_URL` en el entorno del agente. |
| El comando dice `no encuentro la clave` (3) | No está `~/.config/atenea/clave` ni `ATENEA_CLAVE`. |
| El comando dice que la clave la puede leer más gente (3) | `chmod 600` al archivo, también si lo diste en `ATENEA_CLAVE_ARCHIVO`. |
| El comando dice `la clave no tiene el permiso` (5) | El agente se creó con menos permisos: se revoca y se crea otro desde la web (contrato §4.2). |
| El comando dice `no_autorizado` (4) | La clave se revocó o se copió mal: mira en la web los dispositivos del agente. |
| `404` al leer algo (6) | El ID es de otra instalación o ya no está. |

Los códigos de salida del comando están en `comando/README.md`; los del MCP, en `mcp/README.md`.

## Lo que esta carpeta no puede comprobar sola

- **Las imágenes de las piezas**: ningún repo publica todavía su `Dockerfile` (la tabla de arriba dice dónde va cada uno).
  El compose las construye desde su repo en cuanto estén; hasta entonces, `docker compose up --build` no construye nada.
- **Los nombres de sus variables**: el compose les pasa `ATENEA_PUERTO`, `ATENEA_ESCUCHA`, `ATENEA_DATOS`, `ATENEA_URL_PUBLICA` y
  `ATENEA_CLAVE_COMPARTIDA_ARCHIVO`, que es lo que el contrato §9 pide (configuración por `ATENEA_*`, secretos en archivos).
  Si una app usa otro nombre, se cambia aquí en una línea.
- **El usuario de los contenedores**: lo decide cada imagen. Aquí no se fuerza uno (`user:`) porque los volúmenes de datos
  serían del que arranca; sí se quitan capacidades, se pone el sistema de archivos de solo lectura y `no-new-privileges`.
- **La primera passkey y el código de un solo uso** son de la puerta; esta guía dice dónde sale, no cómo se genera.
- **Esto no se ha levantado entero**: se comprueba que el compose deja lo que el contrato pide, que la comprobación no es
  ciega (se le meten fallos a propósito y los tiene que ver) y que el módulo de NixOS evalúa el sistema entero y deja lo que
  tiene que dejar. No que las cuatro apps estén terminadas.

## Las pruebas de esta carpeta

```sh
./pruebas/compose-config.sh    # el compose: es válido, deja lo que el contrato pide y la comprobación no es ciega
./pruebas/nix-eval.sh          # el módulo: el sistema entero evalúa y cada servicio deja lo suyo
```

- **`compose-config.sh`** resuelve el compose (`docker compose config --format json`, con una clave de mentira en una
  carpeta temporal, sin tocar `secretos/`) y comprueba: que solo la puerta publica y solo en `127.0.0.1`, que las apps están
  en la red interna y cada salida con un solo servicio, que cada pieza se construye con el `Dockerfile` de su repo, que los
  puertos de las apps coinciden con los que usa la puerta, que los datos van a su volumen **y a ningún otro sitio**, que la
  clave compartida viaja solo como secreto, que no hay privilegios de más (ni root, ni capacidades añadidas, ni los espacios
  de nombres del anfitrión) y que hay `healthcheck`. Después **estropea ese mismo compose** de veinticinco maneras
  (privilegiado, root, sin `cap_drop`, con `cap_add`, con `/var/run/docker.sock` montado, con `pid: host`, con la clave en
  claro, `Dockerfile` cambiado, puerto que no coincide…) y exige que la comprobación las vea todas: si no, la prueba no
  valdría. También comprueba el compose de APNs y que sin `ATENEA_DOMINIO` no arranca.
- **`nix-eval.sh`** evalúa un sistema NixOS con las cuatro piezas (`pruebas/sistema.nix`), incluido
  `config.system.build.toplevel` —lo mismo que evalúa `nixos-rebuild`—, con paquetes **falsos que sí traen
  `bin/atenea-<pieza>`**: así una ruta equivocada se nota. Mira `serviceConfig` pieza por pieza (usuario, grupo, carpeta de
  datos y su modo, credenciales, `ProtectSystem`, `NoNewPrivileges`, entornos) y lee los guiones de arranque ya construidos,
  que es donde se le pasa la credencial a cada app. Y comprueba que el módulo **rechaza** lo que tiene que rechazar: sin
  dominio, sin el archivo de la clave, con una `.p8` que no está y sin ninguna pieza.

Ninguna necesita red (salvo nix la primera vez, para bajar nixpkgs), ninguna construye una imagen y ninguna toca servicios
reales.

## Qué hay aquí

| Archivo | Qué es |
|---|---|
| `docker-compose.yml` | La suite entera en Docker: puerta publicada en 127.0.0.1, apps en una red interna, cada salida con su servicio, datos en volúmenes, la clave compartida como secreto, sin privilegios de más. |
| `docker-compose.apns.yml` | Lo de los avisos al iPhone, aparte: monta solo la `.p8` de APNs (contrato §8). Se usa encima del otro. |
| `.env.ejemplo` | Lo que se puede cambiar (dominio, rutas de los repos, puerto). Se copia a `.env`. |
| `generar-secretos.sh` | Crea `secretos/clave-compartida` en 0600, con la carpeta en 0700. |
| `Caddyfile.ejemplo` | El proxy con HTTPS delante de la puerta (una sola dirección, contrato §3). |
| `flake.nix` + `nix/modulo.nix` | El módulo de NixOS que enciende las cuatro piezas juntas. |
| `ejemplo/flake.nix` + `ejemplo/configuracion.nix` | Un flake completo de ejemplo: cada pieza como entrada, sus paquetes al módulo, y un `configuration.nix` de mentira para que evalúe tal cual. |
| `pruebas/` | Las dos comprobaciones de arriba, con lo que usan (`sistema.nix`, `comprobar-compose.mjs`, `mutaciones-compose.mjs`, `comprobar-nix.mjs`). |
