# La prueba de integración de la fase 1

Levanta **las piezas de verdad, juntas**, en `127.0.0.1`, y comprueba que casan entre ellas por el contrato común
(`docs/CONTRATO.md`, v0.6). Es lo que hasta ahora no se había hecho: cada pieza se probó sola, contra juguetes que
imitaban a las demás.

Lo único que se imita es **lo de fuera**: los proveedores de correo (el IMAP y el SMTP de juguete del propio repo de
Correo, los de sus pruebas), Apple (un APNs de juguete en `ATENEA_APNS_URL`) y el proxy con HTTPS de delante. Nada
contra servicios reales.

## Qué levanta

| Pieza | Cómo arranca | Puerto |
|---|---|---|
| la puerta (`atenea`) | `node puerta/dist/main.js` con `ATENEA_CONFIG` | 8790 |
| Correo (`atenea-correo`) | `node servidor/servidor.mjs` con sus `ATENEA_CORREO_*` | 8791 |
| Archivos (`atenea-archivos`) | `node servidor/src/principal.mjs` con sus `ATENEA_ARCHIVOS_*` | 8792 |
| la memoria (`atenea-memoria`) | `node bin/cli-memoria.mjs serve --config …` con `[atenea]` | 8781 (y el MCP en 8782) |

Cada una con su configuración de verdad: las claves compartidas **en archivos** `0600`, la `.p8` de APNs en un
archivo, la puerta con su `origen` y sus tres apps, y la memoria con su escucha de Atenea encendida y una carpeta de
notas de juguete. No se arranca ninguna con los juguetes de sus pruebas.

Como las passkeys no se pueden registrar sobre una dirección IP (`docs/DOMINIO.md`), el navegador entra por
`https://atenea.ejemplo.com:<puerto>` a través de un proxy de juguete que termina TLS y pasa a la puerta en HTTP
plano, que es lo que hace el proxy de casa (§3). El certificado es un autofirmado de usar y tirar que va en
`certificado-juguete.mjs`; no es secreto de nadie.

## Una orden

```sh
node pruebas/integracion/integracion.mjs \
  --puerta=https://github.com/PabloPC05/atenea.git#fase-1 \
  --comando=…#fase-1-comando \
  --correo=…/atenea-correo.git#fase-1-web \
  --archivos=…/atenea-archivos.git#fase-1-web \
  --memoria=…/atenea-memoria.git#fase-1
```

Cada pieza se puede dar como **`url#rama`** (o `url#commit`), y entonces se clona limpia en el árbol de trabajo, o
como una **ruta local** a un clon que ya tengas, y entonces se usa tal cual (el comando y la puerta pueden venir del
mismo clon o de dos). Sin argumentos usa las ramas de los PR de la fase 1, en GitHub.

Lo que hace falta en la máquina:

- **Node 22.18 o posterior** (el comando usa el de la máquina; el resto de piezas, Node 22.5+).
- **`git`** y **`npm`** si se va a clonar y construir.
- **Playwright** con su Chromium (`~/.cache/ms-playwright`) para el punto 2. Se carga, por este orden, del que diga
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

Cada comprobación sale por pantalla con `bien`, `MAL` o `no se pudo`, y al final hay un resumen con los fallos por
punto y los commits probados.

## Opciones

| Opción | Qué hace |
|---|---|
| `--puerta`, `--comando`, `--correo`, `--archivos`, `--memoria` | `url#rama`, `url#commit` o una ruta local. Por defecto, los PR de la fase 1. |
| `--trabajo=<ruta>` | El árbol de trabajo (por defecto, uno nuevo en el temporal). |
| `--puntos=1,2,3` | Solo esos puntos (los que no se piden no se prueban). |
| `--conservar=1` | No borra el árbol de trabajo al acabar. |
| `--sin-construir=1` | No construye nada: da por hecho que las piezas ya están construidas. |
| `--playwright=<carpeta>`, `--bibliotecas=<rutas>` | Dónde está Playwright y las bibliotecas de su Chromium. |
| `--certificado=<ruta>` y `--clave=<ruta>` | Otro certificado para el proxy de juguete. |
| `--json=<ruta>` | Deja el resumen y los resultados en un JSON. |
| `--ayuda` | Esto. |

Los puntos 3, 4, 5 y 6 necesitan el agente del punto 3, que sale del código de emparejamiento del punto 2, así que
`--puntos=4` sin el 2 no tiene con qué.

## Lo que esta prueba no hace

- No dice si una pieza es correcta por dentro: eso lo dicen sus pruebas. Dice si **casan**.
- No prueba las apps de Apple (necesitan un Mac y un iPhone) ni la instalación con Docker o NixOS: arranca los
  procesos como los arrancaría su paquete, que no es lo mismo que probar el paquete.
- No habla con ningún servicio real: ni Apple, ni Gmail, ni iCloud.
