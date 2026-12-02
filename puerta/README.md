# La puerta de Atenea

La única dirección pública de la instalación: comprueba quién llama (passkeys en la web, dispositivos y
agentes emparejados), reparte por prefijo a los servidores de las apps y los firma (contrato §3 y §4).

Node 22 o posterior y TypeScript. Todo lo que se guarda de una clave o de un token es su `sha256`.

## Qué hace

- **La web del dueño** en `/` (o en `rutaPuerta`, v0.7): registrar la primera passkey con el código del primer arranque, entrar, salir,
  ver los dispositivos y los agentes, emparejar uno nuevo con su QR y revocar los que ya no valgan. Sin
  framework: HTML y JavaScript a pelo, con una política de seguridad estricta (`script-src 'self'`).
- **`/auth/*`** (o `<rutaPuerta>auth/*`): passkeys (§4.1). Sesión en una cookie `HttpOnly`, `Secure`, `SameSite=Strict`, con caducidad;
  las escrituras con cookie exigen además `Sec-Fetch-Site: same-origin`. Los desafíos de WebAuthn son de un
  solo uso y caducan a los cinco minutos, y el contador de la passkey se comprueba (un contador que no sube se
  rechaza: huele a copia).
- **`/api/v1/dispositivos/*`**: códigos de emparejamiento de un solo uso de cinco minutos, en QR y en ocho
  caracteres del **base32 de Crockford** (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`, sin `I`, `L`, `O` ni `U`; se lee sin
  distinguir mayúsculas y con `I`/`L` por `1` y `O` por `0`); el QR lleva ese código y nada más (v0.4). Claves de
  32 bytes que se enseñan una sola vez; permisos `leer`/`enviar`/`gestionar`; listar y revocar (vale en la
  petición siguiente). `GET /api/v1/dispositivos/quien` (§4.3, v0.6) y su alias `/yo` dicen quién llama y con
  qué permisos, que es lo que pide el comando `atenea`.
- **El reparto**: `/api/v1/<app>/…` va al servidor de la app, quitando el prefijo; la web de cada app, en
  `/<app>/…`. Las **rutas públicas** que declara cada app pasan sin sesión, con sujeto `anonimo` y sin
  permisos.
- **Rutas raras, fuera**: una ruta con `%2f`, `%5c`, `%00`, `//`, `..` o `..;` se rechaza con 400 antes de mirar a
  qué app va. Se miran la ruta tal y como llega, la que deja el parser de URLs y las dos decodificaciones de
  cada una, así que un `..%2f` o un `%252e%252e` no pueden meter una ruta pública dentro de una privada. Las
  `X-Atenea-*` que mande el cliente se tiran: las pone la puerta. Las rutas de notas con sus `/`
  (`/api/v1/memoria/notas/proyectos/atenea.md`) no son raras: pasan tal cual (§6).
- **La firma** (§4.4): `X-Atenea-Sujeto`, `X-Atenea-Permisos`, `X-Atenea-Hora` y `X-Atenea-Firma` (HMAC-SHA256).
- **`/api/v1/buscar`** (§7): todas las apps a la vez, con un plazo por app; la que no contesta sale en `caidas`
  (v0.4) y en `parciales`, y no frena a las demás. Cada resultado lleva su `app`, `ruta_web` puede ser `null`
  (una app sin web, como la memoria) y `siguiente` es **una sola cadena opaca** con el cursor de cada app dentro
  (§5, v0.4): al volver en `?despues=`, cada app recibe el suyo.
- **`/api/v1/eventos`** (§8): Server-Sent Events de todas las apps juntos, con `Last-Event-ID` y latido.
- **Los avisos al iPhone** (§8): guarda los tokens de APNs de cada dispositivo y la clave `.p8`, y manda el
  aviso cuando un evento lo pide.
- **La web y la API en orígenes distintos** (v0.7), si se quiere: ver más abajo.
- **`/salud`**: para saber si el proceso está vivo, sin sesión y sin tocar a las apps. Solo dice `estado`:
  la versión y qué apps hay no se cuentan sin credencial.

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
| `origen` | Origen público exacto, el de las passkeys y la web (`ATENEA_ORIGEN`) | — o `https://` + `dominio` |
| `dominio` | Atajo de `origen` (`ATENEA_DOMINIO`) | — |
| `origenWeb` | El de la web, si va aparte (`ATENEA_ORIGEN_WEB`); manda sobre `origen` | `origen` |
| `origenApi` | El de la API, si va en otro dominio (`ATENEA_ORIGEN_API`) | `origen` |
| `rutaPuerta` | Dónde vive la página de la puerta y su `auth/` (`ATENEA_RUTA_PUERTA`) | `/` |
| `cookieNombre` | Nombre de la cookie de sesión (`ATENEA_COOKIE_NOMBRE`) | `atenea_sesion` |
| `rpId` | RP ID de WebAuthn (`ATENEA_RP_ID`): el dominio de la web o un sufijo suyo | el dominio de la web |
| `rpNombre` | Nombre que se ve al registrar la passkey (`ATENEA_RP_NOMBRE`) | `Atenea` |
| `sesionDias` | Días que dura la sesión (`ATENEA_SESION_DIAS`) | `30` |
| `codigoArranqueMinutos` | Vida del código del primer arranque | `30` |
| `emparejamientoMinutos` | Vida del código de emparejamiento | `5` |
| `recuperacionMinutos` | Vida del enlace de recuperación | `15` |
| `plazoAppMs` | Plazo por app para búsqueda y eventos | `2000` |
| `tamanoMaximo` | Tamaño máximo de cuerpo, en bytes | `25 MiB` |
| `peticionesSimultaneas` | Peticiones a la vez a las apps (`ATENEA_PETICIONES_SIMULTANEAS`) | `64` |
| `confiarProxy` | Hacer caso a `X-Forwarded-For` para los límites (`ATENEA_CONFIAR_PROXY`) | `true` |
| `apps` | Las apps (`ATENEA_APPS`, un JSON) | `[]` |
| `avisos` | Los avisos de APNs | ninguno |

Cada app: `nombre` (minúsculas, números y guiones; `api`, `auth` y `salud` están cogidos), `url`,
`claveArchivo` (si no se dice, `datos/claves/<nombre>.clave`), `rutasPublicas`, `plazoMs`, `tamanoMaximo` y `web`
(si la app tiene web en `/<nombre>/`; por defecto sí, salvo `memoria`). La página de la puerta enlaza, tras entrar, a
las apps con web, siempre por su ruta en el origen de la web (`/correo/`), nunca por el de la API.

En `rutasPublicas`, cada entrada es una ruta —vale `GET` y `HEAD`— o un objeto
`{ "ruta": "/api/v1/archivos/compartido/*", "metodos": ["GET", "HEAD", "PUT"] }` cuando la app necesita
otros métodos, como los enlaces públicos de subida de Archivos. Con la web y la API separadas, el objeto
puede decir además `"origen": "web"` o `"api"` (por defecto, `api`).

### Páginas para el navegador

Quien abre algo en un navegador (`GET`/`HEAD` con `Sec-Fetch-Dest: document` o, si no lo manda, `Accept: text/html`)
recibe una página y no el JSON crudo: no encontrado (404), sin sesión, una app que no contesta (502/504) o que da un
error con su JSON, y el resto de errores de la puerta, con el mismo código HTTP. Cada página lleva su hoja de estilo
dentro (con su hash en la política de contenido) y ningún script. La API sigue contestando JSON a quien pide JSON o
`*/*`, y un `fetch` de la web (`Sec-Fetch-Dest: empty`) también.

**Sin sesión**: un `GET` a la web de una app se redirige a la página de la puerta, y si quien pide es un navegador lleva
`?volver=<ruta>` para volver a donde iba tras entrar. `auth/sesion?volver=…` devuelve esa ruta ya comprobada o `null`:
solo vale `/<app>` o `/<app>/…` de una app con web, de este origen. No vale nada que empiece por `//` o con otro
esquema, que lleve `\`, controles, espacios, `#`, `%2f`, `..` o `//`, ni la propia puerta ni una ruta de la API; la
página vuelve a comprobar que es de su origen antes de moverse, y solo se mueve si quien pide acaba de entrar.

### La web en un origen y la API en otro (v0.7)

Con `origen` (o `origenWeb`) y `origenApi` distintos, la puerta mira el `Host` de cada petición:

- en el **de la web**: las passkeys, la cookie (solo ahí), la página de la puerta en `rutaPuerta`, las webs
  de las apps y `/api/v1/*` **solo con la cookie**. Una clave de app o de agente se rechaza (401
  `clave_fuera_de_la_api`, con la dirección buena). Las escrituras con cookie que traen `Origin` tienen que
  traer el de la web.
- en el **de la API**: `/api/v1/*` **solo con claves**, emparejar y los tokens de APNs. La cookie no cuenta.
  `/` manda a la página de la web.
- **un `Host` que no es ninguno**: 421 `host_desconocido`. `/salud` contesta igual, para quien vigila desde
  la máquina.
- **lo que vive en el otro origen**: un `GET`/`HEAD` va allí con la misma ruta (302); lo demás, 421
  `otro_origen` sin reenviar nada. Las rutas públicas van por la API salvo las que digan `"origen": "web"`.

Con `rutaPuerta` distinta de `/` (la web comparte dominio con otra), la página está en, por ejemplo,
`/atenea/`, su `auth/` en `/atenea/auth/*`, y `/` no es de la puerta. La cookie ya no va con `Path=/`: va
una por cada ruta de Atenea (`/atenea`, `/api/v1` y `/<app>`), y a las apps les llega `X-Atenea-Portada:
/atenea/` para que sus webs sepan a dónde mandar a quien no tiene sesión. Qué rutas tiene que mandar el
proxy y el riesgo de compartir origen con otra web están en [`DOMINIO.md`](../docs/DOMINIO.md).

**Decisión: las claves, solo en la API.** Una clave no se manda sola (no es una cookie), así que admitirla
en la web no abriría un CSRF; pero en el dominio de la web la API pasa por el proxy de otra web, que la
puede registrar o cortar. Así todo lo que no es un navegador va por un solo sitio, un cliente mal
configurado falla en seguida y con la dirección buena en el mensaje, y la web se puede cerrar o proteger
aparte sin que se entere ningún agente.

De los avisos: `claveArchivo` (la `.p8`), `equipo`, `keyId`, `tema`, `entorno` (`produccion` o `desarrollo`) y,
para las pruebas, `urlBase` (`ATENEA_APNS_URL`).

`confiarProxy` viene activado porque el contrato (§3) pone un proxy delante de la puerta: sin él, todos los
clientes comparten un solo cubo en los límites de intentos y unos fallos ajenos dejan al dueño sin emparejar.
Se cree **el último** salto de `X-Forwarded-For` (el que añade el proxy de casa; los de la izquierda los pone
el cliente) y solo si quien llama es de loopback o de la red privada, así que exponer el puerto directamente
tampoco permite elegir tu propio cubo.

Las claves se leen como texto y se les quitan los espacios y saltos de los extremos; se exigen 16 bytes como
mínimo. Una clave compartida se genera, por ejemplo, con `openssl rand -hex 32 > archivos.clave`, y la misma
en los dos lados.

## Decisiones que el contrato no fija

Están aquí para que se puedan discutir, no porque sean invisibles:

1. **Qué firma la firma**. La puerta firma la ruta **tal y como la recibe la app** (con el prefijo ya quitado)
   y la consulta sin tocar. La app puede comprobarlo con lo que tiene delante, sin saber cómo la llamaron.
   Se manda además `X-Atenea-Ruta-Original` con la ruta pública por la que se entró: es informativa, no va
   firmada y no autoriza nada.
2. **Las rutas públicas se declaran por su ruta pública completa** (`/api/v1/archivos/compartido/*` o
   `/archivos/compartido/*`), y la puerta rechaza al arrancar una declaración que no entre por el prefijo de su
   app. Por defecto solo `GET` y `HEAD`; para otra cosa, `{"ruta": …, "metodos": ["GET", "POST"]}`.
3. **Qué es un aviso**. Un evento pide aviso si sus `datos` traen `{"aviso": {"titulo": "…", "cuerpo": "…"}}`.
   La puerta escucha los eventos de todas las apps como un agente de verdad —`Avisos de la puerta`, con permiso
   `leer`, una fila en la tabla de dispositivos— y reparte el aviso entre los tokens apuntados. Así la app puede
   comprobar el sujeto y el dueño puede revocarlo como a cualquier otro. Las apps no hablan con Apple.
4. **Idempotencia** (§5). La puerta reenvía `Idempotency-Key` intacta a las apps y no deduplica nada: el efecto
   de una escritura está en la app, que es quien tiene que recordar la clave. Sus propias escrituras ya son
   idempotentes por naturaleza (crear un código que caduca, revocar), y guardar la respuesta de `emparejar`
   dejaría la clave del dispositivo recuperable en la base de datos, en contra de §4.2.
5. **El QR** se entrega como `data:` URL con un SVG, en la misma respuesta que crea el código: así la puerta no
   guarda el código en claro (solo su `sha256`) y no hay que volver a pedirlo. Lleva **el código y nada más**
   (§4.2, v0.4), porque la app ya sabe a qué puerta habla; el `enlace` `atenea://emparejar?…` va aparte, en la
   misma respuesta, para quien lo pueda abrir. La web del dueño pinta ese `data:` directamente; no hay ninguna
   ruta que sirva el QR aparte.
6. **Sin CORS**. La puerta no pone `Access-Control-Allow-Origin`: no quiere que nadie la llame desde otro
   sitio con una cookie. Tampoco con dos orígenes: la web llama a su propio origen y la API no usa cookie.
7. **`anonimo`** llega con la cabecera `X-Atenea-Permisos` vacía, no sin cabecera.
8. **El ID del correo y el del documento** (`f_`/`c_`) usan base32 de Crockford en minúscula; los ejemplos del
   contrato llevan `0` y `1`, que la RFC 4648 no tiene, así que se elige el alfabeto que sí encaja con ellos. Lo
   hace el paquete [`@atenea/contrato`](../paquetes/contrato/README.md), que es el que usan las apps.

9. **Crear identidades y revocarlas es solo del dueño**, con la sesión abierta en la web (§4.2, paso 1). Un
   agente con `gestionar` trabaja con lo que hay, pero no crea códigos de emparejamiento ni revoca a otros: si
   lo hiciera, cualquier clave de agente comprometida se fabricaría claves nuevas con más permisos.
10. **Un solo código de arranque vivo**. Al arrancar sin passkeys se quema el código anterior y se da uno nuevo,
   que se dice una sola vez (en la salida de error, que es lo que se lee en el registro del servicio). No se
   reutiliza el anterior porque solo se guarda su `sha256`.
11. **Límites de lo que se acumula**: como mucho `peticionesSimultaneas` peticiones a la vez hacia las apps
   (503 si se pasa) y cinco flujos de eventos por sujeto (429). Cada cuerpo se lee entero en memoria, así que
   el tope es lo que evita que veinte subidas a la vez se coman la máquina. El sitio se suelta en cuanto la app
   contesta, así que una respuesta que se alarga (los eventos de una app) no se queda con el aforo: lo que se
   acumula es el cuerpo, y ese ya se ha leído. El peor caso de memoria es `peticionesSimultaneas ×
   tamanoMaximo` por app, así que en una máquina pequeña baja los dos valores.
12. **Los tokens de APNs tienen dueño**: un token vivo que ya es de un dispositivo no se reasigna (409); si
   estaba revocado, sí (un aparato reinstalado).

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

**No publiques el puerto sin el proxy**: la puerta habla HTTP plano y las cookies van con `Secure`, que solo
vale sobre HTTPS. El proxy del §3 (Caddy o el que sea) es el que pone el TLS; por eso el ejemplo publica en
`127.0.0.1`.

El módulo de NixOS está en `nixosModules.puerta` (y `nixosModules.default`, que es lo que pide el §9) y se
configura con `services.atenea.puerta.*`; las claves de las apps **y la `.p8` de APNs** se pueden pasar como
credenciales de systemd (`LoadCredential`), que es lo que recomienda el §9.

```sh
nix flake check                 # evalúa el módulo con apps y sin ellas y mira la configuración generada
nix build .#puerta              # el paquete, con su LICENSE dentro
```

## Pruebas

```sh
npm test          # desde la raíz del repo: compila y pasa todo (188 pruebas, con las del contrato)
```

Lo que se prueba: el reparto y el prefijo que se quita, la firma (buena, mala, caducada y con el cuerpo
cambiado) contra un servidor de juguete que la comprueba de verdad, las passkeys con un autenticador de
juguete (registro, entrada, repetición de un desafío, origen ajeno, recuperación), el emparejamiento y la
revocación, los permisos, las rutas públicas, la búsqueda con una app lenta y otra caída, los eventos con
`Last-Event-ID` y latido, los avisos (con un APNs de juguete por HTTP/2), el QR, la configuración, las rutas
raras, los límites (cabecera reenviada, peticiones a la vez, flujos), la paginación de la búsqueda, las firmas
repetidas y que el código y la AGPL-3.0 estén donde tienen que estar. Y la web y la API en orígenes
distintos (`origenes.pruebas.ts`): que con un solo origen nada cambia, y cruzándolos a propósito (la cookie
en la API, una clave en la web, un `Host` falso, la portada en `/`, emparejar por la web, un `Origin` ajeno,
cada ruta pública por el origen que no es).
