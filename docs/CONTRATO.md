# El contrato común de Atenea (v0.7)

Lo que cumplen todas las piezas de Atenea. Si una aplicación lo cumple, encaja en la suite; si algo de aquí cambia, cambia la
versión y se avisa en cada repo. En caso de duda, manda este documento y se pregunta antes de inventar.

## 1. Qué es Atenea

- Una **suite de aplicaciones autoalojada**, en software libre (**AGPL-3.0**): cada persona la instala en su propio servidor.
- **Una persona por instalación**, por ahora (el código no debe impedir varias más adelante: guarda el dueño de cada cosa).
- **Aplicaciones**: **Correo** y **Archivos**, y las que vengan. Cada una tiene su servidor, su web y sus apps de Apple.
- **La memoria** no es una aplicación: es una capa invisible que se construye a partir de los archivos, el correo y las
  conversaciones con agentes, y la usan los agentes. Nada automático por ahora: los agentes la escriben cuando se les pide.
- **Lo que no es Atenea**: lo particular de cada instalación (por ejemplo, una terminal de agentes, otros servicios propios o un panel
  personal). Atenea no sabe nada de eso; al revés, sí: esas cosas usan Atenea por su comando y su MCP, como cualquier agente.

## 2. Repos

| Repo | Qué lleva |
|---|---|
| `atenea` (este) | la **puerta**, el inicio de sesión y los dispositivos, este contrato y su batería de pruebas de conformidad, `AteneaKit` (Swift), el comando `atenea` y el servidor MCP, y la instalación de la suite entera (Docker Compose y módulo de NixOS) |
| `atenea-correo` | el servidor de correo, su web y la app de Correo para iPhone y Mac |
| `atenea-archivos` | el servidor de archivos (carpeta, índice con IDs, enlaces), su web, la app de iPhone y, más adelante, la de Mac tipo Drive |
| `atenea-memoria` | la memoria (notas en Markdown con git, su servidor y sus reglas) |

Los repos están **interconectados por este contrato**, no por código compartido entre servidores: cada servidor se puede actualizar sin
tocar los demás. Lo único compartido como código es `AteneaKit` (las apps de Apple) y, si hace falta, un paquete pequeño de
utilidades del contrato para Node que publica este repo.

## 3. Cómo se ejecuta

```
                       Internet (HTTPS)
                              │
                     ┌────────▼────────┐
                     │  la puerta      │  atenea (este repo): una sola dirección, TLS por el proxy de delante
                     │  /auth /disp... │  comprueba quién llama y reparte
                     └──┬──────┬──────┬┘
          /api/v1/correo│      │/api/v1/archivos     /api/v1/memoria (sin web)
                ┌───────▼┐  ┌──▼────────┐  ┌──────────────┐
                │ correo │  │ archivos  │  │   memoria    │   cada uno en 127.0.0.1:<su puerto>,
                └────────┘  └───────────┘  └──────────────┘   solo acepta peticiones firmadas por la puerta
```

- **Una dirección pública, con el dominio de cada instalación** (por ejemplo, `atenea.ejemplo.com`), con HTTPS que pone el
  proxy de delante (Caddy, nginx o el que use cada uno), como en Nextcloud o Immich. El dominio es **configuración** (el `origen` de
  la puerta), nunca código: ninguna pieza lo escribe ni lo supone, y las webs van con rutas relativas. Quien no tenga dominio tiene
  alternativas en [`DOMINIO.md`](DOMINIO.md). Quien se conecta nunca necesita una VPN.
- **O dos: la web en un origen y la API en otro** (v0.7). Es opcional; con uno solo todo es como arriba. Con dos:
  - el **origen de la web** (`origen`, por ejemplo `https://panel.ejemplo.com`) lleva las passkeys, la cookie de sesión, la página
    de la puerta, las webs de las apps (`/<app>/`) y la API **solo con la cookie** (es lo que usan esas webs);
  - el **origen de la API** (`origenApi`, por ejemplo `https://nube.ejemplo.com`) lleva la API **solo con claves** (apps de Apple,
    agentes, el comando y el MCP), emparejar (`POST /api/v1/dispositivos/emparejar`) y los tokens de avisos;
  - la puerta sabe de cuál es cada petición por su `Host` (el que pasa el proxy) y **rechaza (421) un `Host` que no sea ninguno
    de los dos**; `/salud` contesta sea cual sea. Una petición `GET`/`HEAD` a algo que vive en el otro origen se redirige allí
    con la misma ruta; cualquier otra, 421 con el origen bueno en el mensaje (su cuerpo no se reenvía).
  - La web puede vivir **dentro de otra web** del mismo dominio: entonces la página de la puerta y su `auth/` van en
    `rutaPuerta` (por ejemplo, `/atenea/` y `/atenea/auth/*`) en vez de en `/`, y el proxy de ese dominio solo manda a la puerta
    `rutaPuerta`, `/api/v1/*` y `/<app>` de cada app con web. Lo demás (`/`, y las `/api/<nombre>` sin versión de la otra web) no
    es de Atenea, y la puerta no lo contesta aunque le llegue. Ojo: al compartir origen, un fallo de XSS en la otra web puede
    usar la sesión de Atenea (ver [`DOMINIO.md`](DOMINIO.md)).
- **Detrás del proxy**: la puerta solo cree `X-Forwarded-For` (el último salto) si la petición le llega desde la propia máquina o la
  red privada, y **nunca da por buena una petición por venir de `127.0.0.1`**: con un proxy o un túnel delante, todo llega de ahí.
- **La puerta** (este repo) es lo único expuesto. Rutas propias: su página y `auth/*` (passkeys) en `rutaPuerta` (`/` por
  defecto: `/` y `/auth/*`), `/api/v1/dispositivos/*` (emparejar y revocar), `/api/v1/buscar` (búsqueda en todas las apps),
  `/api/v1/eventos` (eventos de todas), `/salud`. El resto lo reparte por prefijo: `/api/v1/<app>/…` → el servidor de esa app,
  quitando el prefijo. La web de cada app se sirve en `/<app>/`. Quien enlaza o redirige a la página de la puerta usa
  `rutaPuerta`, nunca `/` a pelo: la puerta se la manda a cada app en `X-Atenea-Portada` cuando no es `/` (§4.4).
- **Rutas públicas**: lo que una app declara público (por ejemplo, un enlace compartido de Archivos: `/compartido/<token>`) pasa por la
  puerta **sin sesión**, con `X-Atenea-Sujeto: anonimo` y sin permisos; la app comprueba el token y sus límites (caducidad, un solo
  uso). Cada app declara sus rutas públicas en su documentación y la puerta las lee de su configuración. Con dos orígenes, cada
  ruta pública vive en uno (v0.7): **por defecto en el de la API**, que no tiene cookie, porque lo que abre cualquiera con un enlace
  (los compartidos de Archivos) no debe servirse donde está la sesión; en el de la web solo lo que abre el navegador del dueño
  viniendo de allí (la vuelta del OAuth de Correo). Cada app genera sus URLs públicas con el origen de la suya (la configuración de
  la instalación se lo da: Archivos, el de la API; la vuelta del OAuth de Correo, el de la web).
- **Rutas raras, fuera**: la puerta rechaza (400) cualquier ruta con separadores codificados (`%2f`, `%5c`), `%00`, segmentos
  vacíos (`//`) o `..`, antes de mirar a qué app va, y **nunca reenvía las cabeceras `X-Atenea-*` que mande el cliente**: las
  quita y pone las suyas.
- **Los servidores de las apps** escuchan solo en `127.0.0.1` (o un socket Unix) y **solo aceptan peticiones firmadas por la puerta**
  (sección 4.4). Nunca se exponen directamente.
- **Puertos por defecto**: puerta 8790, correo 8791, archivos 8792, memoria 8781. Todos configurables.

## 4. Quién llama: sesiones, dispositivos y agentes

### 4.1 El dueño, en la web: passkeys
WebAuthn (passkeys) con el dominio de la instalación (el RP ID es ese dominio: si la instalación cambia de dominio, las passkeys se
registran otra vez con el enlace de recuperación y las apps se vuelven a emparejar). La primera passkey se registra con un código de
un solo uso que da la instalación al arrancar por primera vez (en el registro del servicio). Sesión en una cookie `HttpOnly`,
`Secure`, `SameSite=Strict`, con caducidad; las peticiones que escriben con cookie exigen además `Sec-Fetch-Site: same-origin`.
Recuperación: una orden de la instalación que da un enlace de un solo uso (nunca por la web), a la página de la puerta.

Con dos orígenes (v0.7), **todo esto vale solo en el de la web**: las passkeys se registran y se usan con ese origen, la cookie solo
se pone ahí y en el de la API no cuenta (una petición que solo trae la cookie es como si no trajera nada), y las escrituras con
cookie que traigan `Origin` tienen que traer el de la web. El RP ID es el dominio de la web o, si se fija aparte, un sufijo suyo que se
pueda registrar (`ejemplo.com` para `panel.ejemplo.com`; nunca un dominio de primer nivel, el de la API si no es sufijo, ni una IP).
Si la página de la puerta no está en `/` (comparte dominio con otra web), la cookie no va con `Path=/`: va una por cada ruta de
Atenea (`rutaPuerta`, `/api/v1` y `/<app>`), para no llegarle a la otra web, y su nombre se puede cambiar por si choca con uno de
ella.

### 4.2 Las apps: dispositivos emparejados
1. Con la sesión abierta en la web, el dueño pide «añadir dispositivo»: la puerta da un **código de un solo uso** (5 minutos) como QR y
   como 8 caracteres legibles: **base32 de Crockford** (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`, 32 símbolos, sin `I`, `L`, `O` ni `U`),
   sacados sin sesgo (un byte aleatorio por carácter, `& 31`). Quien lo lee no distingue mayúsculas y minúsculas, cambia `I` y `L`
   por `1` y `O` por `0`, e ignora espacios y guiones. El QR lleva el mismo código y nada más (la app ya sabe a qué puerta habla).
   La web dice además **la dirección que se escribe en la app o en el agente**, que es el origen de la API (`servidor` en la respuesta
   de `POST /api/v1/dispositivos/parejas`); con un solo origen, el de siempre.
2. La app manda el código y un nombre (`POST /api/v1/dispositivos/emparejar`, en el origen de la API) y recibe **una clave propia** (32 bytes aleatorios,
   base64url) y los permisos que el dueño eligió. La app la guarda en el **Llavero** del aparato.
3. Cada petición de la app lleva `Authorization: Bearer <clave>`. La puerta guarda solo el **sha256** de cada clave. Con dos
   orígenes, las claves **solo valen en el de la API**; en el de la web se rechazan (401 `clave_fuera_de_la_api`, con la dirección
   buena en el mensaje), para que nada que no sea un navegador dependa del proxy de la otra web.
4. Revocar (desde la web) vale en la petición siguiente.

### 4.3 Los agentes
Igual que un dispositivo, de tipo `agente`: una clave por agente, con sus permisos, que usan el comando `atenea` y el servidor MCP.

Cualquiera que llame (sesión, dispositivo o agente) puede preguntar quién es y qué puede hacer con
`GET /api/v1/dispositivos/quien` → `{ "sujeto", "tipo", "nombre", "permisos" }`.

### 4.4 Permisos y la firma hacia las apps
- Permisos: **`leer`**, **`enviar`** (correo: enviar, responder, reenviar; archivos: compartir) y **`gestionar`** (todo lo que cambia:
  marcar, mover, borrar, subir, carpetas, reglas…). `gestionar` incluye los otros dos; `enviar` incluye `leer`.
- La puerta pasa a la app quién llama en cabeceras: `X-Atenea-Sujeto` (`sesion:<id>` | `dispositivo:<id>` | `agente:<id>` | `anonimo`),
  `X-Atenea-Permisos` (`leer,enviar,gestionar`), `X-Atenea-Hora` (epoch ms) y `X-Atenea-Firma` = HMAC-SHA256 en hex, con la clave
  compartida puerta↔app, de `<método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>`. La app rechaza (401)
  cualquier petición sin firma válida, con más de 30 s de diferencia o **con una firma que ya aceptó** (guarda las firmas aceptadas
  durante la ventana, 60 s, para que una petición capturada no se pueda repetir), y decide con `X-Atenea-Permisos` qué deja hacer (403 si no le
  llega).
- Cada app declara en su documentación qué permiso pide cada acción.
- Además de las firmadas, la puerta manda dos cabeceras **informativas, que no van en la firma ni autorizan nada**:
  `X-Atenea-Ruta-Original` (la ruta pública por la que se entró) y, si la página de la puerta no está en `/`, `X-Atenea-Portada`
  (su ruta, por ejemplo `/atenea/`): es a donde la web de una app manda a quien no tiene sesión (v0.7). Sin ella, `/`.

## 5. Convenciones de la API
- JSON en UTF-8, rutas en español y en minúsculas, versionadas: `/api/v1/…`.
- Errores: el código HTTP que toque y `{ "error": { "codigo": "texto_corto", "mensaje": "frase en español" } }`.
- Paginación: `?limite=` (por defecto 50, máximo 200) y `?despues=<cursor opaco>`; la respuesta lleva `siguiente` si hay más. El
  cursor es **siempre una cadena** (también en lo que junta la puerta: si junta varias apps, mete sus cursores en una sola cadena
  opaca).
- Fechas en ISO 8601 con zona (`2026-12-01T14:05:00Z`).
- **Idempotencia**: toda escritura acepta `Idempotency-Key`; repetir la misma clave en 24 h devuelve la misma respuesta sin repetir el
  efecto (imprescindible para enviar correo).
- Límites de tamaño por app, documentados (413 si se pasan). Por encima de todos está el tope de cuerpo de la puerta (25 MiB por
  defecto): lo grande se sube **por trozos** de 8 MiB, que caben siempre.

## 6. IDs y citas
| Qué | ID | Cita (para la memoria) |
|---|---|---|
| Documento | `f_` + 8 caracteres base32 en minúscula, fijo aunque el archivo se mueva o se renombre | `[doc: f_7k2m9xqa · Carpeta/archivo.pdf]` |
| Correo | `c_` + 12 caracteres base32 en minúscula, derivados del `Message-ID` normalizado (si no tiene, de cuenta + fecha + remitente + asunto), fijo aunque se mueva de carpeta | `[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Asunto»]` |
| Nota | su ruta en la memoria | `[[nombre-de-la-nota]]` |

Cada app sabe resolver sus IDs (`GET /api/v1/<app>/resolver/<id>`). **Qué notas citan algo lo dice la memoria**:
`GET /api/v1/memoria/usos/<id>` para cualquier `f_…` o `c_…` (las apps no ven las notas: cada pieza puede ir en su máquina o su
contenedor). Quien quiera los usos de un documento o de un correo se los pide a la memoria.
El `id` de una nota (en `buscar`, `resolver` y `usos`) es su ruta en la memoria (`proyectos/atenea.md`), sin prefijo: quien
compruebe IDs acepta `f_…`, `c_…` y rutas de notas. En una URL, la ruta de una nota va con sus `/` tal cual
(`/api/v1/memoria/notas/proyectos/atenea.md`), **nunca como `%2f`**, que la puerta rechaza (§3).

## 7. Búsqueda
Cada app tiene `GET /api/v1/buscar?q=&limite=` (en su propio prefijo) que devuelve
`{ "total": n, "resultados": [ { "id", "tipo", "titulo", "resumen", "fecha", "ruta_web" } ] }`. Todos son cadenas (`resumen` es `""`
si no hay extracto) salvo `ruta_web`, que es la ruta en la web de la app (`/<app>/…`) o `null` si la app no tiene web (la memoria). La puerta junta las de todas en
`/api/v1/buscar`, por partes, con un plazo por app (una app lenta no frena a las demás), y añade `"app"` a cada resultado y
`"caidas": ["<app>", …]` con las que no contestaron a tiempo.

## 8. Eventos y avisos
- Cada app tiene `GET /api/v1/eventos` (Server-Sent Events): `{ "tipo", "id", "fecha", "datos" }`, con `Last-Event-ID` para no perder
  nada al reconectar. La puerta los junta en `/api/v1/eventos` con el id `<app>:<id>`; quien escucha la puerta le devuelve en
  `Last-Event-ID` **el id tal cual lo recibió**, y la puerta reparte a cada app el suyo.
- **Avisos al iPhone**: la puerta guarda los tokens de APNs de cada dispositivo y la clave `.p8` de la instalación, y manda el aviso
  cuando una app emite un evento que lo pide (correo nuevo). Ninguna app habla con Apple directamente. Un evento pide aviso si sus
  `datos` traen `"aviso": { "titulo": "…", "cuerpo": "…" }` (`titulo` obligatorio, `cuerpo` opcional); sin eso, no hay aviso.

## 9. Configuración, secretos e instalación
- Configuración por variables `ATENEA_*` y un archivo por app; **los secretos, en archivos** (credenciales de systemd o secretos de
  Docker), nunca en variables que salgan en registros, nunca en git, nunca en la salida.
- Cada servidor: un `Dockerfile` y un módulo de NixOS (`nixosModules.default`) en su repo. Este repo junta la suite: `docker compose`
  con todas las piezas y un módulo de NixOS que las enciende juntas.
- Datos de cada app en su carpeta (`/var/lib/atenea-<app>`), con su usuario.

## 10. Apps de Apple
- **SwiftUI, nativas**: una app por aplicación (Correo, Archivos), cada una para iPhone y con **su propia app de Mac** (mismo proyecto,
  destinos separados). Versiones mínimas: las actuales menos una.
- **`AteneaKit`** (Swift Package, en `apple/AteneaKit` de este repo): el cliente de la API, emparejar y guardar la clave en el
  Llavero, los modelos comunes, los IDs y las citas, y la copia local (para usar sin conexión). Las apps lo usan como dependencia.
- La copia local de cada app sigue al servidor y le manda los cambios; **el servidor manda** si hay diferencias.
- Pruebas contra un **servidor de juguete** que cumple este contrato (lo da la batería de conformidad de este repo).

## 11. Reglas para quien desarrolla
- Español en código propio, comentarios, documentación, mensajes y commits.
- Cabecera AGPL-3.0 donde toque y el `LICENSE` de este repo en cada uno.
- **Ningún dato personal** en los repos (se publicarán): ni direcciones, ni dominios, ni nombres, ni rutas de nadie. Ejemplos inventados
  (`ejemplo.com`).
- **Nada contra servicios reales** en desarrollo ni en pruebas: juguetes y simuladores en `127.0.0.1`.
- Pruebas para todo lo que se toque; nada se da por bueno sin pasarlas.
- Ramas y PR en borrador; sin merge ni despliegue sin que lo pida el dueño.

## Cambios
- **v0.7** (2026-12-02): la web y la API pueden ir en orígenes distintos (§3): passkeys, cookie y `Sec-Fetch-Site`/`Origin` solo
  en el de la web, claves solo en el de la API, un `Host` ajeno se rechaza (421) y el RP ID se puede fijar aparte (§4.1); la página
  de la puerta y su `auth/` pueden vivir en una ruta (`rutaPuerta`) dentro de otra web, con la cookie limitada a las rutas de
  Atenea y `X-Atenea-Portada` para las apps (§3, §4.4); la web dice la dirección de la API al emparejar, y el QR sigue con el código
  solo (§4.2); cada ruta pública vive en un origen, el de la API por defecto (§3). Con un solo origen, nada cambia.
- **v0.6** (2026-12-02): `GET /api/v1/dispositivos/quien` para saber quién llama y con qué permisos (§4.3); los usos de un `f_…` o
  un `c_…` los da la memoria, y la memoria la puede leer cualquiera con `leer`, no solo los agentes (§3, §6); las rutas de notas van
  con `/`, nunca `%2f` (§6); los campos de la búsqueda, cadenas salvo `ruta_web` (§7); el aviso de un evento,
  `datos.aviso = { titulo, cuerpo }` (§8); y las subidas grandes, por trozos de 8 MiB bajo el tope de la puerta (§5).
- **v0.5** (2026-12-01): el `id` de una nota es su ruta (§6) y `ruta_web` es `null` en una app sin web, como la memoria (§7). La
  batería de conformidad tiene que aceptar los dos.
- **v0.4** (2026-12-01): el código de emparejamiento, en base32 de Crockford y sin sesgo, y el QR con el mismo código (§4.2); el
  cursor, siempre una cadena (§5); la búsqueda juntada con `app` y `caidas` (§7); y los ids de eventos de la puerta, `<app>:<id>`
  (§8).
- **v0.3** (2026-12-01): cada instalación pone su propio dominio detrás de su proxy, y `DOMINIO.md` da las alternativas a quien no
  lo tenga (§3); la puerta no da por buena una petición por venir de `127.0.0.1` (§3); cambiar de dominio obliga a registrar otra vez
  las passkeys (§4.1).
- **v0.2** (2026-12-01): la puerta rechaza rutas con separadores codificados, `%00`, `//` o `..` y quita las `X-Atenea-*` del
  cliente (§3); las apps rechazan una firma repetida dentro de la ventana (§4.4).
- **v0.1** (2026-12-01): primera versión.
