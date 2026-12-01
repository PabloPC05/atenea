# La puerta de Atenea

La única dirección pública de la instalación: comprueba quién llama (passkeys en la web, dispositivos y
agentes emparejados), reparte por prefijo a los servidores de las apps y los firma (contrato §3 y §4).

Node 22 o posterior y TypeScript. Todo lo que se guarda de una clave o de un token es su `sha256`.

## Qué hace

- **La web del dueño** en `/`: registrar la primera passkey con el código del primer arranque, entrar, salir,
  ver los dispositivos y los agentes, emparejar uno nuevo con su QR y revocar los que ya no valgan. Sin
  framework: HTML y JavaScript a pelo, con una política de seguridad estricta (`script-src 'self'`).
- **`/auth/*`**: passkeys (§4.1). Sesión en una cookie `HttpOnly`, `Secure`, `SameSite=Strict`, con caducidad;
  las escrituras con cookie exigen además `Sec-Fetch-Site: same-origin`. Los desafíos de WebAuthn son de un
  solo uso y caducan a los cinco minutos, y el contador de la passkey se comprueba (un contador que no sube se
  rechaza: huele a copia).
- **`/api/v1/dispositivos/*`**: códigos de emparejamiento de un solo uso de cinco minutos, en QR y en ocho
  caracteres; claves de 32 bytes que se enseñan una sola vez; permisos `leer`/`enviar`/`gestionar`; listar y
  revocar (vale en la petición siguiente).
- **El reparto**: `/api/v1/<app>/…` va al servidor de la app, quitando el prefijo; la web de cada app, en
  `/<app>/…`. Las **rutas públicas** que declara cada app pasan sin sesión, con sujeto `anonimo` y sin
  permisos.
- **La firma** (§4.4): `X-Atenea-Sujeto`, `X-Atenea-Permisos`, `X-Atenea-Hora` y `X-Atenea-Firma` (HMAC-SHA256).
- **`/api/v1/buscar`** (§7): todas las apps a la vez, con un plazo por app; la que no contesta sale en
  `parciales` y no frena a las demás.
- **`/api/v1/eventos`** (§8): Server-Sent Events de todas las apps juntos, con `Last-Event-ID` y latido.
- **Los avisos al iPhone** (§8): guarda los tokens de APNs de cada dispositivo y la clave `.p8`, y manda el
  aviso cuando un evento lo pide.
- **`/salud`**: para saber si el proceso está vivo, sin sesión y sin tocar a las apps.

## Cómo se arranca

```sh
npm install
npm run build
ATENEA_CONFIG=/etc/atenea/puerta.json node puerta/dist/main.js
```

La primera vez, el registro del servicio dice el **código de un solo uso** que hay que escribir en la web
para registrar la primera passkey:

```
Primer arranque de Atenea: no hay ninguna passkey.
Abre https://atenea.ejemplo.com y escribe este código (caduca en 30 minutos):

    XXXX-XXXX-XXXX
```

Si se pierde la passkey, la instalación da un **enlace de un solo uso** (nunca por la web):

```sh
atenea-puerta orden enlace-recuperacion    # imprime https://…/auth/recuperacion?testigo=…
atenea-puerta orden codigo-arranque        # un código de arranque nuevo, por si caducó
```

## La configuración

Un archivo JSON (`ATENEA_CONFIG`, o `puerta.json` dentro de la carpeta de datos) y variables `ATENEA_*` que
mandan sobre él. **Los secretos no van aquí**: aquí van las rutas de los archivos donde están.

```json
{
  "escucha": "127.0.0.1",
  "puerto": 8790,
  "datos": "/var/lib/atenea-puerta",
  "origen": "https://atenea.ejemplo.com",
  "apps": [
    {
      "nombre": "archivos",
      "url": "http://127.0.0.1:8792",
      "claveArchivo": "/run/credenciales/atenea/archivos.clave",
      "rutasPublicas": ["/api/v1/archivos/compartido/*", "/archivos/compartido/*"]
    }
  ]
}
```

Hay un ejemplo completo en [`puerta.ejemplo.json`](puerta.ejemplo.json).

| Campo | Qué es | Por defecto |
|---|---|---|
| `escucha` | Dirección en la que escucha (`ATENEA_ESCUCHA`) | `127.0.0.1` |
| `puerto` | Puerto (`ATENEA_PUERTO`) | `8790` |
| `datos` | Carpeta de datos, con la base SQLite (`ATENEA_DATOS`) | `./datos` |
| `origen` | Origen público exacto, el de las passkeys (`ATENEA_ORIGEN`) | — o `https://` + `dominio` |
| `dominio` | Atajo de `origen` (`ATENEA_DOMINIO`) | — |
| `rpId` | RP ID de WebAuthn (`ATENEA_RP_ID`) | el dominio del origen |
| `rpNombre` | Nombre que se ve al registrar la passkey (`ATENEA_RP_NOMBRE`) | `Atenea` |
| `sesionDias` | Días que dura la sesión (`ATENEA_SESION_DIAS`) | `30` |
| `codigoArranqueMinutos` | Vida del código del primer arranque | `30` |
| `emparejamientoMinutos` | Vida del código de emparejamiento | `5` |
| `recuperacionMinutos` | Vida del enlace de recuperación | `15` |
| `plazoAppMs` | Plazo por app para búsqueda y eventos | `2000` |
| `tamanoMaximo` | Tamaño máximo de cuerpo, en bytes | `25 MiB` |
| `confiarProxy` | Hacer caso a `X-Forwarded-For` para los límites | `false` |
| `apps` | Las apps (`ATENEA_APPS`, un JSON) | `[]` |
| `avisos` | Los avisos de APNs | ninguno |

Cada app: `nombre` (minúsculas, números y guiones; `api`, `auth` y `salud` están cogidos), `url`,
`claveArchivo` (si no se dice, `datos/claves/<nombre>.clave`), `rutasPublicas`, `plazoMs` y `tamanoMaximo`.

De los avisos: `claveArchivo` (la `.p8`), `equipo`, `keyId`, `tema`, `entorno` (`produccion` o `desarrollo`) y,
para las pruebas, `urlBase` (`ATENEA_APNS_URL`).

Las claves se leen como texto y se les quitan los espacios y saltos de los extremos; se exigen 16 bytes como
mínimo. Una clave compartida se genera, por ejemplo, con `openssl rand -hex 32 > archivos.clave`, y la misma
en los dos lados.

## Decisiones que el contrato no fija

Están aquí para que se puedan discutir, no porque sean invisibles:

1. **Qué firma la firma**. La puerta firma la ruta **tal y como la recibe la app** (con el prefijo ya quitado)
   y la consulta sin tocar. La app puede comprobarlo con lo que tiene delante, sin saber cómo la llamaron.
   Para los enlaces compartidos se manda además `X-Atenea-Ruta-Publica` con la ruta original: es informativa,
   no va firmada y no autoriza nada.
2. **Las rutas públicas se declaran por su ruta pública completa** (`/api/v1/archivos/compartido/*` o
   `/archivos/compartido/*`), y la puerta rechaza al arrancar una declaración que no entre por el prefijo de su
   app. Por defecto solo `GET` y `HEAD`; para otra cosa, `{"ruta": …, "metodos": ["GET", "POST"]}`.
3. **Qué es un aviso**. Un evento pide aviso si sus `datos` traen `{"aviso": {"titulo": "…", "cuerpo": "…"}}`.
   La puerta escucha los eventos de todas las apps como `agente:puerta` con permiso `leer` y reparte el aviso
   entre los tokens apuntados. Las apps no hablan con Apple.
4. **Idempotencia** (§5). La puerta reenvía `Idempotency-Key` intacta a las apps y no deduplica nada: el efecto
   de una escritura está en la app, que es quien tiene que recordar la clave. Sus propias escrituras ya son
   idempotentes por naturaleza (crear un código que caduca, revocar), y guardar la respuesta de `emparejar`
   dejaría la clave del dispositivo recuperable en la base de datos, en contra de §4.2.
5. **El QR** se entrega como `data:` URL con un SVG, en la misma respuesta que crea el código: así la puerta no
   guarda el código en claro (solo su `sha256`) y no hay que volver a pedirlo.
6. **Un solo origen, sin CORS**. La puerta no pone `Access-Control-Allow-Origin`: no quiere que nadie la llame
   desde otro sitio con una cookie.
7. **`anonimo`** llega con la cabecera `X-Atenea-Permisos` vacía, no sin cabecera.
8. **El ID del correo y el del documento** (`f_`/`c_`) usan base32 de Crockford en minúscula; los ejemplos del
   contrato llevan `0` y `1`, que la RFC 4648 no tiene, así que se elige el alfabeto que sí encaja con ellos. Lo
   hace el paquete [`@atenea/contrato`](../paquetes/contrato/README.md), que es el que usan las apps.

## Docker y NixOS

```sh
docker build -f puerta/Dockerfile -t atenea-puerta .

docker run --rm -p 127.0.0.1:8790:8790 \
  -v atenea-puerta:/var/lib/atenea-puerta \
  -v /ruta/a/puerta.json:/etc/atenea/puerta.json:ro \
  -v /ruta/a/claves:/claves:ro \
  atenea-puerta
```

En la imagen, la configuración se lee de `/etc/atenea/puerta.json` (y las `ATENEA_*` siguen mandando sobre
ella). El contenedor corre con el usuario `atenea-puerta` (uid 10001) y escucha en `0.0.0.0:8790`, así que el
proxy de delante puede hablarle.

El módulo de NixOS está en `nixosModules.puerta` y se configura con `services.atenea.puerta.*`; las claves de
las apps se pueden pasar como `credenciales` de systemd (`LoadCredential`), que es lo que recomienda el §9.

## Pruebas

```sh
npm test          # compila y pasa todo (122 pruebas)
```

Lo que se prueba: el reparto y el prefijo que se quita, la firma (buena, mala, caducada y con el cuerpo
cambiado) contra un servidor de juguete que la comprueba de verdad, las passkeys con un autenticador de
juguete (registro, entrada, repetición de un desafío, origen ajeno, recuperación), el emparejamiento y la
revocación, los permisos, las rutas públicas, la búsqueda con una app lenta y otra caída, los eventos con
`Last-Event-ID` y latido, los avisos (con un APNs de juguete por HTTP/2), el QR (contra las matrices de una
implementación independiente) y la configuración.
