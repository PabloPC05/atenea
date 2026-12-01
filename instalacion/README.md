# Instalar Atenea

Esta carpeta enciende **la suite entera** en un servidor: la puerta, el correo, los archivos y la memoria. Hay dos caminos y
se elige uno:

- **Docker Compose** (`docker-compose.yml`): vale en cualquier Linux con Docker. Es el camino corto.
- **NixOS** (`flake.nix` y `nix/modulo.nix`): cuatro servicios de systemd, cada uno con su usuario y su carpeta.

Lo que es Atenea y lo que cumple cada pieza está en el [contrato](../docs/CONTRATO.md). Esta guía es solo para instalarlo.

## Lo que necesitas

- Un servidor Linux con **Docker y el plugin de Compose**, o **NixOS**.
- Un **dominio** que apunte al servidor (`atenea.tudominio.com`): con él se registran las passkeys y se firman los enlaces.
- Un **proxy con HTTPS delante** (Caddy, nginx…). La puerta no habla TLS: lo pone el proxy (contrato §3). En
  `Caddyfile.ejemplo` hay uno de cinco líneas.
- Los **repos de las piezas** en el servidor (o a mano por Nix): este repo y los de `atenea-correo`, `atenea-archivos` y
  `atenea-memoria`.

> **Aviso de estado:** esta instalación está escrita contra el contrato v0.1, que es lo que hay. Las imágenes de las cuatro
> piezas se construyen desde sus repos, y a día de hoy los de correo, archivos y memoria todavía no publican la suya. El
> `docker-compose.yml` y el módulo están preparados para cuando la publiquen; hasta entonces se puede levantar la puerta sola.

## Con Docker Compose

### 1. Los repos, al lado

```sh
mkdir -p ~/atenea && cd ~/atenea
git clone https://github.com/PabloPC05/atenea
git clone https://github.com/PabloPC05/atenea-correo
git clone https://github.com/PabloPC05/atenea-archivos
git clone https://github.com/PabloPC05/atenea-memoria
cd atenea/instalacion
```

Si los tienes en otro sitio, se cambian las rutas en el `.env` (`ATENEA_REPO_CORREO` y compañía).

### 2. La configuración

```sh
cp .env.ejemplo .env
$EDITOR .env          # pon tu dominio en ATENEA_DOMINIO
```

Lo que hay que mirar:

| Variable | Qué poner |
|---|---|
| `ATENEA_DOMINIO` | Tu dominio, sin `https://` ni barra final. |
| `ATENEA_ESCUCHA` | `127.0.0.1` si el proxy está en la misma máquina (lo normal). `0.0.0.0` solo si el proxy va en otro sitio. |
| `ATENEA_PUERTO` | El puerto local de la puerta. Por defecto 8790. |
| `ATENEA_VERSION` | `local` para las imágenes que se construyen aquí. |

### 3. Los secretos

```sh
./generar-secretos.sh
```

Crea `secretos/clave-compartida` (32 bytes al azar, permisos 600): es la clave con la que la puerta firma lo que manda a las
apps (contrato §4.4). Esa carpeta no se publica nunca (tiene su `.gitignore`). Si quieres avisos al iPhone, deja además la
clave `.p8` de APNs en `secretos/apns-clave.p8` (contrato §8); si no está, no hay avisos y todo lo demás funciona.

### 4. El proxy

Copia `Caddyfile.ejemplo` a tu Caddy y cambia el dominio; con Caddy basta:

```sh
sudo cp Caddyfile.ejemplo /etc/caddy/Caddyfile    # y edita el dominio
sudo systemctl reload caddy
```

Caddy pide el certificado solo y manda todo a `127.0.0.1:8790`. Si usas nginx, es un `proxy_pass` a lo mismo con
`X-Forwarded-Proto https`.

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
git -C ../ pull && git -C ../../atenea-correo pull      # lo que hayas actualizado
docker compose up -d --build                            # reconstruye y reinicia lo que cambie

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
sudo sh -c 'openssl rand -hex 32 > /etc/atenea/clave-compartida'
sudo chmod 0400 /etc/atenea/clave-compartida
```

### 2. El flake

`ejemplo/flake.nix` es un flake completo para copiar: coge cada pieza de su repo como **entrada del flake** y le pasa su
paquete al módulo.

```sh
sudo nixos-rebuild switch --flake .#servidor
```

Lo que hace falta entender:

- `services.atenea.enable = true` y, por cada pieza, su `paquete` (el `packages.<sistema>.default` de su flake) y su
  `puerto`. Los puertos por defecto son los del contrato: 8790, 8791, 8792 y 8781.
- `claveCompartidaArchivo`: dónde está la clave compartida del paso 1. Entra en cada servicio como **credencial de systemd**,
  no como variable de entorno (contrato §9).
- `abrirPuerto = false` si tienes Caddy en la misma máquina: la puerta escucha en `127.0.0.1` y solo Caddy la ve.
- `apns.claveArchivo`: opcional, la `.p8` de los avisos (contrato §8).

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
2. Guárdala en el servidor del agente, en 0600:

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
| `curl /salud` no contesta | `docker compose logs puerta` (o `journalctl -u atenea-puerta`). |
| El comando dice `falta ATENEA_URL` (3) | Exporta `ATENEA_URL` en el entorno del agente. |
| El comando dice `no encuentro la clave` (3) | No está `~/.config/atenea/clave` ni `ATENEA_CLAVE`. |
| El comando dice `la clave no tiene el permiso` (5) | El agente se creó con menos permisos: se revoca y se crea otro desde la web (contrato §4.2). |
| El comando dice `no_autorizado` (4) | La clave se revocó o se copió mal: mira en la web los dispositivos del agente. |
| `404` al leer algo (6) | El ID es de otra instalación o ya no está. |

Los códigos de salida del comando están en `comando/README.md`; los del MCP, en `mcp/README.md`.

## Lo que esta carpeta no puede comprobar sola

- **Las imágenes de las apps**: los repos de correo, archivos y memoria todavía no tienen `Dockerfile`. El compose las
  construye desde su repo en cuanto lo tengan; hasta entonces, `docker compose up` solo levanta la puerta.
- **Los nombres de sus variables**: el compose les pasa `ATENEA_PUERTO`, `ATENEA_DATOS`, `ATENEA_URL_PUBLICA` y
  `ATENEA_CLAVE_COMPARTIDA_ARCHIVO`, que es lo que el contrato §9 pide (configuración por `ATENEA_*`, secretos en archivos).
  Si una app usa otro nombre, se cambia aquí en una línea.
- **La primera passkey y el código de un solo uso** son de la puerta; esta guía dice dónde sale, no cómo se genera.
- **Esto no se ha levantado entero**: se comprueba que el compose es válido y que el módulo de NixOS evalúa, no que las
  cuatro apps estén terminadas.

## Las pruebas de esta carpeta

```sh
./pruebas/compose-config.sh    # `docker compose config` y que deje lo que el contrato pide
./pruebas/nix-eval.sh          # que el módulo de NixOS evalúe y deje servicios, usuarios, puertos y credencial
```

Ninguna necesita red (salvo nix la primera vez, para bajar nixpkgs), ninguna construye nada y ninguna toca servicios reales.

## Qué hay aquí

| Archivo | Qué es |
|---|---|
| `docker-compose.yml` | La suite entera en Docker: puerta publicada en 127.0.0.1, apps en una red interna, datos en volúmenes, la clave compartida como secreto. |
| `.env.ejemplo` | Lo que se puede cambiar (dominio, rutas de los repos, puerto). Se copia a `.env`. |
| `generar-secretos.sh` | Crea `secretos/clave-compartida` en 0600. |
| `Caddyfile.ejemplo` | El proxy con HTTPS delante de la puerta (una sola dirección, contrato §3). |
| `flake.nix` + `nix/modulo.nix` | El módulo de NixOS que enciende las cuatro piezas juntas. |
| `ejemplo/flake.nix` | Un flake completo de ejemplo: cada pieza como entrada, sus paquetes al módulo. |
| `pruebas/` | Las dos comprobaciones de arriba. |
