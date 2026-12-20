# La prueba de integración de la fase 1

Levanta **las piezas de verdad, juntas**, en `127.0.0.1`, y comprueba que casan entre ellas por el contrato común
(`docs/CONTRATO.md`, v0.6). Es lo que hasta ahora no se había hecho: cada pieza se probó sola, contra juguetes que
imitaban a las demás.

Lo único que se imita es **lo de fuera**: los proveedores de correo (el IMAP y el SMTP de juguete del propio repo de
Correo, los de sus pruebas), Apple (un APNs de juguete en `ATENEA_APNS_URL`) y el proxy con HTTPS de delante. Nada
contra servicios reales.

## Qué levanta

| Pieza | Cómo arranca | Puerto del contrato |
|---|---|---|
| la puerta (`atenea`) | `node puerta/dist/main.js` con `ATENEA_CONFIG` | 8790 |
| Correo (`atenea-correo`) | `node servidor/servidor.mjs` con sus `ATENEA_CORREO_*` | 8791 |
| Archivos (`atenea-archivos`) | `node servidor/src/principal.mjs` con sus `ATENEA_ARCHIVOS_*` | 8792 |
| la memoria (`atenea-memoria`) | `node bin/cli-memoria.mjs serve --config …` con `[atenea]` | 8781 (y el MCP en 8782) |

Por defecto la prueba usa **puertos libres que le da el sistema** (en la máquina pueden trabajar otros a la vez y los
879x fijos se pisarían); con `--puertos=contrato` usa los de la tabla.

Cada una con su configuración de verdad: las claves compartidas **en archivos** `0600`, la `.p8` de APNs en un
archivo, la puerta con su `origen` y sus tres apps, y la memoria con su escucha de Atenea encendida y una carpeta de
notas de juguete. No se arranca ninguna con los juguetes de sus pruebas.

La configuración es la de una instalación: la puerta declara las rutas públicas como en `puerta.ejemplo.json` (los
enlaces compartidos de Archivos, con `PUT` para los de subida, y la vuelta del consentimiento de Correo), y la cuenta
de Correo de juguete lleva `exigirTls: false` porque su SMTP de juguete va en claro (es el interruptor que Correo tiene
para pruebas; por defecto un envío exige TLS).

Como las passkeys no se pueden registrar sobre una dirección IP (`docs/DOMINIO.md`), el navegador entra por
`https://atenea.ejemplo.com:<puerto>` a través de un proxy de juguete que termina TLS y pasa a la puerta en HTTP
plano, que es lo que hace el proxy de casa (§3). El certificado es un autofirmado de usar y tirar que **genera la propia prueba en cada ejecución**
(`certificado-juguete.mjs`, con `node:crypto`, sin `openssl`): no hay ninguna clave privada en el repo.
Su prueba, sola y sin piezas: `node --test pruebas/integracion/certificado-juguete.pruebas.mjs`.

## Una orden

```sh
node pruebas/integracion/integracion.mjs
```

Antes de clonar, construir o arrancar nada, la orden hace una **comprobación previa (preflight)**. Si algo no está
listo, enseña todos los problemas juntos, cada uno con la ruta o el valor que falló y qué hacer para arreglarlo, y
sale con código no cero sin tocar el árbol de trabajo ni levantar procesos. Comprueba:

- **Dependencias**: Node 22.18 o posterior, `node` y `git` en el `PATH`, y `npm` solo si hay alguna pieza por construir.
  Si se piden los puntos 2 o 9 (o todos), Playwright, su Chromium y las bibliotecas que Chromium necesite; si se pide
  otro punto, no hace falta. Si faltan bibliotecas, el aviso dice cuáles y que se pueden pasar con `--bibliotecas` o
  `ATENEA_PRUEBAS_LD_LIBRARY_PATH`.
- **Rutas personalizadas**: cada ruta local de `--puerta`, `--comando`, `--correo`, `--archivos` y `--memoria` tiene
  que existir, ser un repositorio git con commit y traer los archivos base de su pieza. Con `--sin-construir=1` también
  tienen que estar sus artefactos ya construidos. Las fuentes `url#rama` se validan sin tocar la red y sus archivos se
  comprueban otra vez al terminar el clon. Se respetan las rutas con espacios y las que se pasen en cualquier opción.
- **Opciones con ruta**: `--certificado` y `--clave` van juntos y deben existir; `--playwright` debe apuntar a un módulo
  válido; `--trabajo` no puede ser un archivo y la carpeta de `--json` debe existir.

`--solo-comprobar=1` hace solo esa comprobación y sale (0 si todo está bien, 1 si falta algo), sin lanzar la
integración. Sus pruebas, positivas y negativas: `node --test pruebas/integracion/preflight.pruebas.mjs`.

Sin argumentos usa las **rutas locales del monorepo** (la puerta en la raíz, y `cli/`, `apps/correo/`,
`apps/archivos/` y `apps/memoria/`): no se clona nada. Cada pieza se puede dar también como **`url#rama`** (o
`url#commit`), y entonces se clona limpia en el árbol de trabajo, o como una **ruta local** a un clon que ya tengas:

```sh
node pruebas/integracion/integracion.mjs \
  --puerta=https://github.com/PabloPC05/atenea.git#fase-1 \
  --comando=https://github.com/PabloPC05/atenea.git#fase-1-comando \
  --correo=https://github.com/PabloPC05/atenea-correo.git#fase-1-web \
  --archivos=https://github.com/PabloPC05/atenea-archivos.git#fase-1-web \
  --memoria=https://github.com/PabloPC05/atenea-memoria.git#fase-1
```

Lo que hace falta en la máquina:

- **Node 22.18 o posterior** (el comando usa el de la máquina; el resto de piezas, Node 22.5+, y `node` tiene que
  estar en el `PATH` porque la prueba lanza procesos con él).
- **`git`** en el `PATH`, y **`npm`** si hay que clonar y construir (si las piezas ya están construidas no se usa).
- **Playwright** con su Chromium (`~/.cache/ms-playwright`) para los puntos 2 y 9. Se carga, por este orden, del que diga
  `--playwright=<carpeta>`, del que ya trae la web de Archivos (`<archivos>/web/node_modules/playwright`) o de
  `playwright` del `PATH`. Si este Chromium no encuentra sus bibliotecas, se le pasan solo a él con
  `--bibliotecas=<rutas separadas por :>` o con `ATENEA_PRUEBAS_LD_LIBRARY_PATH`, igual que en el `web/README.md` de
  Archivos.

Construye lo que falte (la puerta con `npm install && npm run build`, la memoria igual, y las dos webs con
`npm install && npm run build`), una compilación pesada a la vez, y no vuelve a construir lo que ya está.

El árbol de trabajo es una carpeta temporal (`--trabajo=<ruta>` para elegirla) con las piezas, las claves, los datos
de cada servidor y los registros de cada proceso en `registro/`. Al acabar se borra, salvo con `--conservar=1`, que
es lo que se quiere cuando algo falla: los registros son lo que dice por qué.

## Qué comprueba

1. **El arranque**: las cuatro piezas en su puerto del contrato, contestando, escuchando **solo en `127.0.0.1`**, y la
   puerta diciendo el código del primer arranque.
2. **El dueño en la web**, en Chromium con un autenticador de WebAuthn virtual: el código del primer arranque, la
   primera passkey, salir y entrar, un código de emparejamiento (base32 de Crockford) y su QR, y `/correo/` y
   `/archivos/` abiertos por la puerta con la sesión del dueño.
3. **Emparejar**: el código de la web canjeado por un agente (en minúsculas y con guion, para ver que se lee sin
   distinguir), la clave de 32 bytes, `GET /api/v1/dispositivos/quien`, y que el código es de un solo uso.
4. **Con el comando `atenea`**: `permisos`, la búsqueda juntada de las tres apps (con `caidas` y el cursor de cadena,
   y paginando de verdad), subir **20 MiB** por la puerta y bajarlo idéntico (sha256), subirlos también **por trozos de
   8 MiB**, crear una nota con `/` en su ruta que cite un `f_…` y un `c_…` y pedir sus `usos` a la memoria, y leer un
   correo (con `destacado` y `html`).
5. **Eventos y avisos**: un correo nuevo en el IMAP de juguete llega como `correo_nuevo` por `/api/v1/eventos` con
   id `<app>:<id>` y `datos.aviso`, la reconexión con `Last-Event-ID` sigue desde ahí, y la puerta manda el aviso al
   APNs de juguete, firmado con el JWT ES256.
6. **Lo que no debe pasar**: nada contesta en las apps sin la firma de la puerta (salvo `/salud`), un agente con solo
   `leer` no escribe (403) ni colando las cabeceras `X-Atenea-*`, y la puerta corta con 400 las rutas raras (`%2f`,
   `%5c`, `%00`, `//`, `..`) sin mirar a qué app van.

7. **Los enlaces compartidos de Archivos** (`ampliacion.mjs`): crear uno por la puerta (con el `url` del origen de la
   instalación y un token de 32 bytes), abrirlo **sin sesión** (también por el proxy con HTTPS, con su página y su hoja),
   que el de un solo uso no valga dos veces **ni con 2 o 12 peticiones a la vez** (y que uno de 3 usos dé justo 3),
   que `HEAD` y la página no gasten el uso, caducado (un minuto de verdad), revocado, los topes al crear, de subida por
   `PUT` (sin pisar nada, nombres con `..` o `/`, 26 MiB a un enlace de subida), el método tiene que ser el del enlace,
   renombrar y papelera, y que **desde un enlace no se llegue a nada más**: ni la API de Archivos, ni Correo, ni la
   memoria, ni la web, ni otro documento, ni con `X-Atenea-*` falsas.
8. **Enviar correo**, contra el SMTP de juguete: la misma `Idempotency-Key` por `/enviar` y por `/acciones/enviar` (y
   cinco a la vez) deja **un** correo; deshacer a tiempo (por la ruta y por la acción) deja ninguno, y deshacer lo que
   ya salió da 409; **responder** y **reenviar** con el comando (cabeceras `In-Reply-To`/`References`, `RE:`/`RV:`);
   `--clave-idempotencia` por el comando; un lector no envía; y un **envío dudoso** (el SMTP recibe el mensaje y se
   corta antes de confirmarlo) **no sale solo**, se puede reenviar (con el mismo `Message-ID`) o descartar, y solo con
   `enviar`.
9. **Recuperar la passkey** con `atenea-puerta orden enlace-recuperacion` (la orden de verdad, con la configuración de
   la puerta): enlace con el origen de la instalación, el testigo no sale en el registro, abrirlo registra una passkey
   nueva en Chromium con un autenticador virtual (`recuperacion.mjs`) y se vuelve a entrar con ella, **el mismo enlace
   no vale dos veces** (ni por la web ni por la API), uno nuevo quema el anterior, no hay ruta que dé un enlace, y las
   claves de los agentes siguen valiendo.
10. **Varios a la vez y los límites de la puerta**: cinco agentes (dos con `gestionar`, uno con `enviar`, dos con
    `leer`) pidiendo cosas distintas en paralelo a las tres apps, sin mezclar respuestas (cada uno ve su `quien`, sus
    enlaces y sus archivos) y con cada permiso respetado; después, el tope de cuerpo (26 MiB → 413), los cinco flujos de
    eventos por sujeto (el sexto, 429), los 20 intentos por origen al emparejar y al entrar (el 21, 429) y una ráfaga de
    150 peticiones a la vez (200 o el 503 `demasiadas_peticiones`, nunca otra cosa).

El punto 6 se ejecuta **el último** (aunque se numerara antes): acaba parando Archivos para ver que la puerta sigue con
las demás, y los puntos 7 a 10 la necesitan en pie.

Cada comprobación sale por pantalla con `bien`, `MAL` o `no se pudo`, y al final hay un resumen con los fallos por
punto y los commits probados. Lo que falla es **un hallazgo de la pieza**, no de la prueba: esta no arregla nada.

## Opciones

| Opción | Qué hace |
|---|---|
| `--puerta`, `--comando`, `--correo`, `--archivos`, `--memoria` | `url#rama`, `url#commit` o una ruta local. Por defecto, las rutas locales del monorepo. |
| `--trabajo=<ruta>` | El árbol de trabajo (por defecto, uno nuevo en el temporal). |
| `--puntos=1,2,3` | Solo esos puntos, del 1 al 10 (los que no se piden no se prueban). |
| `--puertos=contrato` | Los puertos del contrato (879x) en vez de unos libres. |
| `--conservar=1` | No borra el árbol de trabajo al acabar. |
| `--sin-construir=1` | No construye nada: da por hecho que las piezas ya están construidas. |
| `--solo-comprobar=1` | Solo ejecuta el preflight (dependencias y rutas); no construye ni arranca nada. |
| `--playwright=<carpeta>`, `--bibliotecas=<rutas>` | Dónde está Playwright y las bibliotecas de su Chromium. |
| `--certificado=<ruta>` y `--clave=<ruta>` | Otro certificado (y su clave) para el proxy de juguete, en vez del que se genera. |
| `--json=<ruta>` | Deja el resumen y los resultados en un JSON. |
| `--ayuda` | Esto. |

Los puntos 3 a 10 necesitan el agente del punto 3, que sale del código de emparejamiento del punto 2, así que
`--puntos=4` sin el 2 no tiene con qué (el 10, además, canjea cinco códigos más que da el punto 2).

## Lo que esta prueba no hace

- No dice si una pieza es correcta por dentro: eso lo dicen sus pruebas. Dice si **casan**.
- No prueba las apps de Apple (necesitan un Mac y un iPhone) ni la instalación con Docker o NixOS: arranca los
  procesos como los arrancaría su paquete, que no es lo mismo que probar el paquete.
- No habla con ningún servicio real: ni Apple, ni Gmail, ni iCloud.
