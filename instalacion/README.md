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

> **Aviso de estado:** esto está escrito contra el contrato **v0.5**, salvo la web y la API en dos dominios, que es de la
> **v0.7** (la de la rama `fase-1`, con la puerta que lo hace). Cada pieza se construye desde su repo y **cada una lee
> sus propias variables**, las de su servidor: `ATENEA_CORREO_*` en el correo, `ATENEA_ARCHIVOS_*` en los archivos, el
> `config.toml` en la memoria y `ATENEA_CONFIG`/`ATENEA_ORIGEN`/`ATENEA_CONFIAR_PROXY` en la puerta. La puerta (el código y su
> `puerta/Dockerfile`) llega con la rama `fase-1` de este repo: hasta que esté fusionada en la que clones, ese repo no trae
> `puerta/` y no hay imagen de la puerta. Con las cuatro imágenes construidas desde sus ramas, el compose se levantó entero y se
> probó de punta a punta (ver «Lo que esta carpeta no puede comprobar sola», más abajo).

### Dónde pone cada repo su imagen

| Pieza | `build.context` | `build.dockerfile` |
|---|---|---|
| la puerta | este repo (`..`) | `puerta/Dockerfile` |
| el correo | `../../atenea-correo` | `Dockerfile` (en la raíz del repo) |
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
| `ATENEA_DOMINIO` | Tu dominio, sin `https://` ni barra final. **Obligatorio.** Con dos dominios, el de la web. |
| `ATENEA_DOMINIO_API` | Opcional: el dominio de la API, si va en otro ([más abajo](#la-web-dentro-de-otra-web-y-la-api-en-otro-dominio)). |
| `ATENEA_RUTA_PUERTA` | Opcional: la ruta de la página de la puerta si la web comparte dominio con otra (por defecto `/`). |
| `ATENEA_PUBLICAR_EN` | `127.0.0.1` si el proxy está en la misma máquina (lo normal). `0.0.0.0` solo si el proxy va en otro sitio: eso publica la puerta en HTTP plano en todas las interfaces, y delante tiene que haber algo que ponga el TLS. |
| `ATENEA_PUERTO` | El puerto de la puerta **en el servidor** (por defecto 8790). Dentro del contenedor siempre es el 8790: esto solo cambia el del servidor, y es el que tiene que usar el proxy. |
| `ATENEA_VERSION` | `local` para las imágenes que se construyen aquí. |
| `ATENEA_CONFIG_PUERTA` | Opcional: el `puerta.json` que monta la puerta. Por defecto, `puerta.json.ejemplo`, que ya lleva las tres apps, sus claves y sus rutas públicas. |
| `ATENEA_CONFIG_MEMORIA` | Opcional: el `config.toml` de la memoria. Por defecto, `memoria.toml.ejemplo`, que ya lleva `data_dir`, `[listen]` y `[atenea]`. |

Dentro de los contenedores, las piezas escuchan en `0.0.0.0` (solo las ve Docker) y la puerta es lo único que se publica,
en `127.0.0.1` (contrato §3). Son dos cosas distintas: `ATENEA_PUBLICAR_EN` es dónde se publica **en el servidor**, y las
variables de cada app (`ATENEA_ESCUCHA` en la puerta, `ATENEA_CORREO_HOST` en el correo, `ATENEA_ARCHIVOS_ESCUCHA` en los
archivos y `atenea.address` en la memoria) dicen dónde escucha **dentro del contenedor**; van fijas en `0.0.0.0` y no se
tocan desde el `.env`.

### 3. Los secretos

```sh
./generar-secretos.sh
```

Crea **una clave por app** (contrato §4.4), con 32 bytes al azar cada una, en 0644 y con la carpeta en 0700:

| Archivo | Quién la usa |
|---|---|
| `secretos/clave-correo` | la puerta y `atenea-correo` (`ATENEA_CLAVE_PUERTA`, `/run/secrets/clave_correo`) |
| `secretos/clave-archivos` | la puerta y `atenea-archivos` (`ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO`, `/run/secrets/clave_archivos`) |
| `secretos/clave-memoria` | la puerta y `atenea-memoria` (`[atenea] key_file`, `/run/secrets/clave_memoria`) |

No sirven la una para la otra: si se filtra una, solo se rota esa y las demás siguen. La carpeta no se publica nunca (tiene
su `.gitignore`).

**Por qué 0644 y no 0600:** los contenedores no corren con tu usuario (la puerta y la memoria, con el 10001; el correo y los
archivos, con el 1000 de `node`) y Docker monta cada archivo tal cual, sin cambiarle dueño ni modo. Con 0600 no podrían
leerlo: la puerta se quedaría en bucle de reinicio con `EACCES` en el registro. Lo que protege las claves es la carpeta, en
0700: nadie más de la máquina llega a ellas. Si ya tenías las claves en 0600, vuelve a pasar `./generar-secretos.sh` (no las
cambia, solo les arregla el modo).

**Y que no se cuelen en una imagen:** la puerta se construye con la raíz de este repo como contexto (`ATENEA_REPO_PUERTA`, `..`), y
ahí dentro están `instalacion/.env` y `instalacion/secretos/clave-*`. Con las claves legibles (0644), un `COPY . .` en un
Dockerfile las metería en una capa de la imagen, y quien tuviera la imagen tendría las claves. Por eso el `.dockerignore` de la
raíz (llega con la rama `fase-1`, junto con la puerta) deja fuera `instalacion/.env` y `instalacion/secretos/clave-*`; `pruebas/compose-config.sh`
avisa si ese archivo falta o no los excluye. La clave `.p8` de APNs también (`instalacion/secretos/apns-clave.p8`).

La puerta firma con la de cada app, y las lee del `puerta.json` que se monta (`puerta.json.ejemplo` si no dices otra cosa):

```json
{ "nombre": "correo", "url": "http://correo:8791", "claveArchivo": "/run/secrets/clave_correo",
  "rutasPublicas": ["/api/v1/correo/oauth/volver"] }
```

La de los archivos lleva además `/api/v1/archivos/compartido/*` con `GET`, `HEAD` y `PUT` (los enlaces para descargar y para
subir), y la de la memoria no lleva ninguna (no tiene web).

Si quieres avisos al iPhone, deja además la clave `.p8` de APNs en `secretos/apns-clave.p8` (contrato §8; `generar-secretos.sh`
le pone el mismo 0644, por lo mismo) y levanta con el
compose de los avisos, que añade solo ese archivo (no la carpeta entera):

```sh
docker compose -f docker-compose.yml -f docker-compose.apns.yml up -d --build
```

Sin la `.p8`, todo lo demás funciona: el compose base ni la monta ni le pasa la ruta a la puerta, así que la puerta arranca
igual. Con ella, la puerta necesita además su bloque `avisos` en el `puerta.json` (equipo, keyId y tema).

### 4. El proxy

Copia `Caddyfile.ejemplo` a tu Caddy y cambia el dominio; con Caddy basta:

```sh
sudo cp Caddyfile.ejemplo /etc/caddy/Caddyfile    # y edita el dominio
sudo systemctl reload caddy
```

Caddy pide el certificado solo y manda todo a `127.0.0.1:8790` (o a tu `ATENEA_PUERTO`). Caddy ya pone `X-Forwarded-Proto`
por su cuenta; si usas nginx, es un `proxy_pass` a lo mismo y `proxy_set_header X-Forwarded-Proto https`. La puerta confía en
esas cabeceras porque lleva `ATENEA_CONFIAR_PROXY=1`.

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
deja en su registro, con letras y guiones (`9MYQ-4R9P-NVYK`) y 30 minutos de vida:

```sh
docker compose logs --no-log-prefix puerta | grep -A3 "Abre https"
```

Si caduca, pide otro con la orden de la instalación (mientras no haya ninguna passkey, un reinicio de la puerta también da
uno nuevo). Y si pierdes la passkey, la misma orden da el enlace de recuperación, de un solo uso:

```sh
docker compose exec puerta node puerta/dist/main.js orden codigo-arranque
docker compose exec puerta node puerta/dist/main.js orden enlace-recuperacion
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
`atenea-memoria`, cada uno con su usuario (`atenea-puerta`…) y sus datos (la memoria, en `/var/lib/cli-memoria`, como su
propio módulo).

### 1. Las claves

```nix
# configuration.nix
systemd.tmpfiles.rules = [
  "d /etc/atenea 0700 root root -"
];
```

Y las tres claves, una vez cada una (no se ponen en la configuración de Nix: son secretos):

```sh
sudo mkdir -p /etc/atenea
for clave in correo archivos memoria; do
  sudo sh -c "umask 077; openssl rand -hex 32 > /etc/atenea/clave-$clave"
  sudo chmod 0400 "/etc/atenea/clave-$clave"
done
```

Que existan **no se comprueba al evaluar** (en una evaluación pura, la de `nixos-rebuild --flake`, Nix no ve nada fuera del
almacén): si falta alguno, systemd se niega a arrancar esa pieza (`status=243/CREDENTIALS` en su registro) y las demás
siguen. Créalos antes del `nixos-rebuild`.

### 2. El flake

`ejemplo/flake.nix` es un flake completo para copiar (`ejemplo/configuracion.nix` es el `configuration.nix` de mentira que
importa; se cambia entero por el de tu máquina): coge cada pieza de su repo como **entrada del flake** y le pasa su paquete
al módulo. El módulo vive en `instalacion/`, así que su entrada lleva `?dir=instalacion`, y el paquete de la puerta entra
por otra URL (la raíz del repo): una URL da una sola raíz. Todas las entradas siguen al `nixpkgs` del flake (`follows`): así
hay un solo Node y una sola versión de las bibliotecas, y no una por pieza.

```sh
sudo nixos-rebuild switch --flake .#servidor
```

Lo que hace falta entender:

- `services.atenea.enable = true`, `dominio` (**no tiene valor por defecto: sin él, no evalúa**) y, por cada pieza, su
  `paquete` (el `packages.<sistema>.default` de su flake; el de la puerta es `packages.<sistema>.puerta`) y su `puerto`. Los puertos por defecto son los del contrato:
  8790, 8791, 8792 y 8781 (este último es la escucha de Atenea de la memoria; el del MCP, 8782, no se publica).
- `escucha` (por defecto `127.0.0.1`): dónde escuchan las piezas. Es lo que pide el contrato §3, con el proxy en la misma
  máquina.
- `claveCorreoArchivo`, `claveArchivosArchivo` y `claveMemoriaArchivo`: dónde están las tres claves del paso 1. Entran como
  **credenciales de systemd** (`LoadCredential`), no como variables de entorno (contrato §9): pueden quedarse en 0400 de
  root. La puerta recibe las tres (firma con la de cada app); cada app, la suya.
- `abrirPuerto` (por defecto `false`): abre el puerto de la puerta en el cortafuegos. Así, con el proxy delante, no hay
  nada abierto de más; ponlo en `true` solo si la puerta escucha en una interfaz de fuera.
- `apns.claveArchivo`: opcional, la `.p8` de los avisos (contrato §8). También entra como credencial, solo en la puerta. Con
  ella hacen falta `apns.equipo` (el Team ID), `apns.keyId` (el de la clave) y `apns.tema` (el `apns-topic`), y opcionalmente
  `apns.entorno` (`produccion` o `desarrollo`): el módulo escribe con eso el bloque `avisos` del `puerta.json`. Sin esos tres
  datos la puerta no arranca, así que el módulo no evalúa.

Lo que el módulo le pasa a cada servicio es lo que lee su servidor: la puerta recibe un `puerta.json` generado (con las apps
encendidas, su `claveArchivo` y sus `rutasPublicas`), `ATENEA_ORIGEN`, `ATENEA_ORIGEN_API`, `ATENEA_RUTA_PUERTA` y
`ATENEA_CONFIAR_PROXY=1`; el correo,
`ATENEA_CORREO_PUERTO/HOST/DATOS`, `ATENEA_CLAVE_PUERTA` y `ATENEA_URL`; los archivos, `ATENEA_ARCHIVOS_*`; y la memoria, su
`config.toml` con `data_dir`, `[listen]` y `[atenea]` (`key_file`, `address`, `port = 8781`).

**La otra forma, y la recomendada cuando esté el módulo de la puerta:** componer los cuatro `nixosModules.default` de cada
repo (`services.atenea.puerta`, `services.atenea-correo`, `services.atenea-archivos` y `services.cli-memoria`). Cada uno
sabe de su pieza mejor que nadie; este módulo existe para poder encender las cuatro hoy, con la configuración real de cada
una. En `ejemplo/flake.nix` están las dos, con la de componer comentada.

### 3. Comprobar

```sh
systemctl status atenea-puerta atenea-correo atenea-archivos atenea-memoria
curl -fsS http://127.0.0.1:8790/salud && echo
journalctl -u atenea-puerta -f      # el código de la primera passkey sale aquí
```

## La web dentro de otra web y la API en otro dominio

Desde la v0.7 del contrato, la web y la API pueden ir en dos dominios. El caso para el que está pensado: ya tienes una web
en un dominio (un panel, `panel.ejemplo.com`) y quieres que las webs de Correo y Archivos vivan **dentro** de ella
(`panel.ejemplo.com/correo/`, `panel.ejemplo.com/archivos/`), y que las apps de Apple y los agentes hablen con **otro**
dominio (`nube.ejemplo.com`). Con un solo dominio no hace falta nada de esta sección: todo funciona como arriba.

**Qué va por cada dominio:**

| | `panel.ejemplo.com` (la web) | `nube.ejemplo.com` (la API) |
|---|---|---|
| Passkeys, sesión y la página de la puerta | sí: la página en `/atenea/` | no: `/` manda a la de la web |
| Webs de Correo y Archivos | `/correo/`, `/archivos/` | mandan a la web |
| `/api/v1/*` | solo con la sesión (lo usan esas webs) | solo con claves (apps, agentes, comando, MCP) |
| Emparejar un aparato o un agente | se crea el código en la página | se canjea aquí |
| Enlaces compartidos de Archivos | — | aquí, sin sesión |
| Vuelta del OAuth de Correo | aquí, sin sesión | — |
| `/` y lo demás | **de la otra web** | — |

**Docker Compose**, en el `.env`:

```sh
ATENEA_DOMINIO=panel.ejemplo.com       # la web: passkeys, sesión, webs de las apps y la vuelta del OAuth
ATENEA_DOMINIO_API=nube.ejemplo.com    # la API: apps, agentes, emparejar y enlaces compartidos
ATENEA_RUTA_PUERTA=/atenea/            # la página de la puerta, porque `/` es de la otra web
```

El compose ya le pasa a cada pieza lo suyo: a la puerta, `ATENEA_ORIGEN` (la web), `ATENEA_ORIGEN_API` y
`ATENEA_RUTA_PUERTA`; al correo, `ATENEA_URL` con la web (es donde vuelve el navegador del OAuth); a los archivos,
`ATENEA_ARCHIVOS_URL_PUBLICA` con la API (sus enlaces no van donde está la sesión). En `puerta.json.ejemplo`, la vuelta del
OAuth lleva `"origen": "web"`; las demás rutas públicas van por la API.

**NixOS**: `services.atenea.dominio = "panel.ejemplo.com"`, `dominioApi = "nube.ejemplo.com"` y `rutaPuerta = "/atenea/"`
(en `ejemplo/flake.nix` están comentadas). El módulo pasa lo mismo que el compose.

**El proxy.** En el dominio de la otra web van a la puerta **exactamente** estas rutas, y ninguna más:

- `/atenea` y `/atenea/…` (o los de tu `ATENEA_RUTA_PUERTA`): la página de la puerta y su `auth/`;
- `/api/v1/…`;
- `/correo` y `/correo/…`, `/archivos` y `/archivos/…`.

Todo lo demás, `/` incluida (y las `/api/<nombre>` sin versión de la otra web), sigue yendo a la otra web. En el dominio de la
API va todo a la puerta. Hay un ejemplo completo para cada proxy: [`Caddyfile.dos-dominios.ejemplo`](Caddyfile.dos-dominios.ejemplo)
y [`nginx-dos-dominios.conf.ejemplo`](nginx-dos-dominios.conf.ejemplo). Los dos pasan el `Host` tal cual (en nginx,
`proxy_set_header Host $host`): es como la puerta sabe si una petición es de la web o de la API, y una con otro `Host` la
rechaza (421). Se han probado los dos delante de la puerta de verdad, con otra web de juguete detrás: `/`, `/auth/…`,
`/api/<nombre>`, `/correos` o `/salud` del panel llegan a la otra web, y `/atenea/…`, `/api/v1/…`, `/correo/…` y
`/archivos/…`, a la puerta.

**Las apps y los agentes** se configuran con la dirección de la API: `ATENEA_URL=https://nube.ejemplo.com` en el comando y el
MCP, y esa misma en la app de iPhone. La página de la puerta la enseña al crear el código de emparejar («Dirección del
servidor»); el QR sigue llevando solo el código.

**El riesgo de compartir dominio.** Para el navegador, la web de Atenea y la otra son **la misma web** (el mismo origen). La
cookie de sesión de Atenea es `HttpOnly` y solo va a las rutas de Atenea, así que la otra web no la ve ni la puede leer; pero
**un fallo de XSS en la otra web deja a quien lo aproveche hacer peticiones a `/api/v1/…` con tu sesión**: leer y mandar
correo, borrar archivos o crear un código para emparejar un aparato suyo. Esas peticiones salen del mismo origen, así que
pasan las comprobaciones de `Sec-Fetch-Site` y `Origin`. Atenea queda tan protegida como la menos segura de las dos webs. Si
no te fías del todo de la otra, dale a la web de Atenea su propio subdominio (`ATENEA_DOMINIO=atenea.ejemplo.com` sin
`ATENEA_RUTA_PUERTA`), con la API en otro o en el mismo.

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
  `instalacion/secretos/`, tu `.env` y, si los cambiaste, `puerta.json` y `memoria.toml`. Por ejemplo:

  ```sh
  for pieza in puerta correo archivos memoria; do
    docker run --rm -v "atenea_datos-$pieza:/datos:ro" -v "$PWD:/copia" alpine \
      tar czf "/copia/datos-$pieza.tgz" -C /datos .
  done
  ```

- NixOS: `/var/lib/atenea-puerta`, `/var/lib/atenea-correo`, `/var/lib/atenea-archivos`, `/var/lib/cli-memoria` y
  `/etc/atenea/clave-correo`, `clave-archivos` y `clave-memoria`.

La memoria son notas en Markdown con git (contrato §1): su carpeta es también un repo, y sirve un `git clone` de ella.

## Si algo va mal

| Lo que ves | Por dónde mirar |
|---|---|
| `docker compose up` dice que falta `ATENEA_DOMINIO` | No hay `.env` o está vacío: `cp .env.ejemplo .env` y pon el dominio. |
| La puerta no arranca y habla de la clave de una app | Falta `secretos/clave-<app>` o no lo puede leer: `./generar-secretos.sh`. |
| `EACCES` al abrir `/run/secrets/clave_…` (la puerta o la memoria reiniciándose) | Las claves están en 0600: el contenedor no corre con tu usuario y no las lee. `./generar-secretos.sh` las deja en 0644 (con la carpeta en 0700). |
| La puerta dice que no puede leer su configuración | No está el `puerta.json` que monta (`ATENEA_CONFIG_PUERTA`): el de ejemplo ya vale. |
| La memoria arranca pero la puerta no la alcanza | Su `config.toml` no lleva `[atenea]`, o el puerto no es el 8781: sin esa tabla no hay escucha de Atenea. |
| Los archivos no arrancan y hablan de la clave de firma | `ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO` tiene que ser el archivo del secreto (`/run/secrets/clave_archivos`). |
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

- **Las imágenes de las piezas**: la del correo y la de la memoria están en la raíz de su repo, y la de los archivos en
  `servidor/`; sus `Dockerfile` los mantienen sus repos. El compose los apunta y la prueba comprueba que son esos.
- **La puerta**: su código y su `Dockerfile` llegan con la rama `fase-1` de este repo. Hasta que esté fusionada en la rama que
  clones, el servicio `puerta` del compose no se puede construir; lo demás sí.
- **El usuario de los contenedores**: lo decide cada imagen (la puerta y la memoria, el 10001; el correo y los archivos, el
  1000 de `node`; ninguno es root). Aquí no se fuerza uno (`user:`) porque los volúmenes de datos serían del que arranca; sí
  se quitan capacidades, se pone el sistema de archivos de solo lectura y `no-new-privileges`.
- **La primera passkey y el código de un solo uso** son de la puerta; esta guía dice dónde sale, no cómo se genera.
- **Lo que sí se levantó entero (Docker):** las cuatro imágenes se construyeron desde sus repos y `docker compose up` las dejó
  `healthy` siguiendo esta guía; por la puerta se probó `/salud`, el primer arranque, emparejar un agente y, con el comando,
  buscar, crear una carpeta, subir un archivo (también uno de 20 MiB, por trozos), bajarlo por su enlace con el mismo sha256 y
  crear una nota; `down` y `up` (y un `docker kill` de las cuatro) no pierden nada; solo la puerta publica puerto, y en
  `127.0.0.1`; ningún contenedor es root ni tiene capacidades; y las claves no salen en `docker inspect` ni en los registros.
  **Con NixOS**: el módulo evalúa el sistema entero (`pruebas/nix-eval.sh`) y se levantó en una máquina virtual con los paquetes
  reales (`pruebas/nix-real.sh`); **con Docker, el compose** se levantó entero y la comprobación de `compose-config.sh` mira que
  deja lo que cada servidor espera y que no es ciega (se le meten fallos a propósito y los tiene que ver).

## Las pruebas de esta carpeta

```sh
./pruebas/compose-config.sh    # el compose: es válido, deja lo que los servidores esperan y la comprobación no es ciega
./pruebas/nix-eval.sh          # el módulo: el sistema entero evalúa y cada servicio deja lo suyo
./pruebas/nix-real.sh          # el módulo con los paquetes REALES: el ejemplo evalúa en modo puro, construyen y arrancan en una VM
```

- **`compose-config.sh`** crea las tres claves con `generar-secretos.sh` en una carpeta temporal (sin tocar `secretos/`) y mira sus permisos (carpeta
  0700, claves 0644 y distintas),
  resuelve el compose (`docker compose config --format json`) y comprueba: que cada pieza se construye con el `Dockerfile`
  de su repo, que cada app lee **sus** variables y ninguna de la instalación vieja (`ATENEA_PUERTO`, `ATENEA_DATOS`,
  `ATENEA_CLAVE_COMPARTIDA_ARCHIVO`…), que cada una tiene su clave y la puerta las tres, que la puerta monta su
  `puerta.json` (tres apps, `claveArchivo` y `rutasPublicas`) y la memoria su `config.toml` con `[atenea]`, que solo la
  puerta publica y solo en `127.0.0.1`, que las apps están en la red interna y cada salida con un solo servicio, que los
  datos van a su volumen **y a ningún otro sitio**, y que no hay privilegios de más. Después **estropea ese mismo compose**
  de cuarenta y cuatro maneras (privilegiado, root, sin `cap_drop`, con `cap_add`, con `/var/run/docker.sock` montado, con
  `pid: host`, con la clave en claro, con la clave única vieja, con una variable inventada, sin `puerta.json`, con el
  `Dockerfile` del correo en el sitio viejo, con el enlace de archivos solo por su API, con el puerto del correo cambiado…) y
  exige que la comprobación las vea todas:
  si no, la prueba no valdría. También comprueba el compose de APNs, que sin `ATENEA_DOMINIO` no arranca y el de **dos
  dominios** (`ATENEA_DOMINIO_API` y `ATENEA_RUTA_PUERTA`): la puerta con los dos orígenes y su ruta, el correo por la web,
  los archivos por la API, las mismas mutaciones y dos más (los enlaces de archivos en el dominio de la web y la vuelta del
  OAuth en el de la API), y que el compose de un dominio no pasa por uno de dos.
- **`nix-eval.sh`** evalúa un sistema NixOS con las cuatro piezas (`pruebas/sistema.nix`), incluido
  `config.system.build.toplevel` —lo mismo que evalúa `nixos-rebuild`—, con paquetes **falsos que sí traen
  `bin/atenea-<pieza>`**: así una ruta equivocada se nota. Mira `serviceConfig` pieza por pieza (usuario, grupo, carpeta de
  datos y su modo, credenciales, `ProtectSystem`, `NoNewPrivileges`, entornos), lee el `puerta.json` y el `config.toml` que
  genera (con las dos formas del enlace de archivos y, si hay `.p8`, el bloque `avisos`) y comprueba que cada servicio lleva lo
  suyo y no la `ATENEA_CLAVE_COMPARTIDA_ARCHIVO` genérica. Con `dominioApi` y `rutaPuerta`, que la puerta recibe los dos
  orígenes y su ruta, el correo el de la web y los archivos el de la API. Y comprueba que el módulo **rechaza** lo que tiene que rechazar: sin
  dominio, con la `.p8` pero sin `equipo`, `keyId` o `tema`, y sin ninguna pieza (que falte el archivo de una clave no se rechaza
  al evaluar, porque en una evaluación pura no se ve fuera del almacén: lo comprueba la máquina virtual de `nix-real.sh`).

- **`nix-real.sh`** es la de verdad, con los paquetes de cada repo (carpetas en `ATENEA_REAL_PUERTA`, `ATENEA_REAL_CORREO`,
  `ATENEA_REAL_ARCHIVOS` y `ATENEA_REAL_MEMORIA`, o sus ramas de GitHub si no se dicen) y en tres fases (`ejemplo`, `paquetes`,
  `vm`): (1) `ejemplo/flake.nix` evalúa **en modo puro** con los cuatro paquetes reales; (2) los cuatro construyen; y (3) una
  máquina virtual de NixOS (`nixosTest`, con KVM; `pruebas/real/`) arranca la suite con el módulo y comprueba los usuarios y
  los permisos de cada carpeta, que cada servicio corre con el suyo y sin capacidades, que solo escuchan en `127.0.0.1`, que
  hay una clave por app (distintas) y entran por `LoadCredential` (ni en el entorno, ni en `systemctl show`, ni en el
  registro), que cada app solo acepta la firma con **su** clave, que la puerta firma bien a las tres (`/api/v1/buscar` sin
  `caidas`), las rutas públicas y lo que no lo es, y que **todo sigue ahí** tras reiniciar los servicios y tras reiniciar la
  máquina. Otra máquina, sin claves, comprueba que systemd se niega a arrancar. Tarda unos minutos y construye dependencias de
  npm (una cosa pesada cada vez); no toca la configuración de esta máquina.

Las dos primeras no necesitan más red que la de nix la primera vez, no construyen nada pesado y no tocan servicios reales.

## Qué hay aquí

| Archivo | Qué es |
|---|---|
| `docker-compose.yml` | La suite entera en Docker: puerta publicada en 127.0.0.1, apps en una red interna, cada salida con su servicio, datos en volúmenes, una clave por app como secreto y la configuración de la puerta y de la memoria montada de solo lectura. |
| `docker-compose.apns.yml` | Lo de los avisos al iPhone, aparte: monta solo la `.p8` de APNs (contrato §8). Se usa encima del otro. |
| `puerta.json.ejemplo` | La configuración de la puerta: las tres apps, su `claveArchivo` y sus rutas públicas. |
| `memoria.toml.ejemplo` | La configuración de la memoria: `data_dir`, `[listen]` y `[atenea]` (con `key_file`, `address` y `port = 8781`). |
| `.env.ejemplo` | Lo que se puede cambiar (dominio, rutas de los repos, puerto y los archivos de configuración). Se copia a `.env`. |
| `generar-secretos.sh` | Crea `secretos/clave-correo`, `clave-archivos` y `clave-memoria`, cada una en 0644, con la carpeta en 0700. |
| `Caddyfile.ejemplo` | El proxy con HTTPS delante de la puerta (una sola dirección, contrato §3). |
| `Caddyfile.dos-dominios.ejemplo` + `nginx-dos-dominios.conf.ejemplo` | El proxy con la web dentro de otra web y la API en otro dominio (contrato v0.7): qué rutas van a la puerta y cuáles no. |
| `flake.nix` + `nix/modulo.nix` | El módulo de NixOS que enciende las cuatro piezas juntas, con la configuración real de cada una. |
| `ejemplo/flake.nix` + `ejemplo/configuracion.nix` | Un flake completo de ejemplo: cada pieza como entrada, sus paquetes al módulo, y un `configuration.nix` de mentira para que evalúe tal cual. |
| `pruebas/` | Las comprobaciones de arriba, con lo que usan (`sistema.nix`, `comprobar-compose.mjs`, `mutaciones-compose.mjs`, `comprobar-nix.mjs` y `real/` con la máquina virtual). |
