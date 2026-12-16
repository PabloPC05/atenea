# Atenea · Archivos

La aplicación de archivos de [Atenea](https://github.com/PabloPC05/atenea): tus archivos en tu servidor, como un Drive
propio, con IDs fijos, búsqueda por el texto de los documentos, papelera y enlaces para compartir; con su web, y más
adelante una app para iPhone y una para Mac tipo Drive.

Cumple el [contrato común de Atenea](https://github.com/PabloPC05/atenea/blob/main/docs/CONTRATO.md). Licencia: AGPL-3.0.

## Qué hay hoy (fase 1)

**El servidor** (esto es lo que está hecho, en `servidor/`):

- Una **carpeta raíz** configurable y un **índice** con IDs `f_…` del contrato: renombrar o mover un archivo **no le
  cambia el ID**, y lo borrado se queda 30 días en la papelera, recuperable.
- **Adopción** del índice del sistema anterior (su `index.sqlite`, con sus tablas `files` y `doc_refs`) sin cambiar
  ni un ID, con un informe de lo que se adoptó y lo que no.
- La **API** del contrato: listar, ver **recientes**, buscar (por nombre y **dentro del texto** de los documentos), leer
  (PDF, Word, PowerPoint, Excel, OpenDocument y texto), descargar, subir en flujo y **por trozos** con reanudación,
  carpetas, mover, copiar, papelera (también **vaciar la papelera** de una vez), recuperar, `id`, `ruta`, `resolver`,
  `usos` y compartir con **enlaces de un solo uso, con caducidad y revocables**, servidos por una ruta pública.
- La **firma de la puerta** (§4.4), de un solo uso dentro de su ventana (una petición capturada no se repite), y los
  permisos `leer` / `enviar` / `gestionar`.
- **Eventos** en flujo (SSE) con `Last-Event-ID`, **búsqueda** del §7, idempotencia, paginación y errores con la forma
  del contrato.
- Los archivos que crea **heredan el grupo de su carpeta** (el fallo del sistema anterior, arreglado y con prueba).
- **Dockerfile** y **módulo de NixOS** (`nixosModules.default`), con los datos en `/var/lib/atenea-archivos` y los
  secretos en archivos.

**La web** (en `web/`, servida por el mismo servidor, en el mismo puerto):

- **Navegar** como en un Drive: barra lateral (raíz, **Recientes**, Compartidos, Papelera), migas de pan, lista y
  cuadrícula con icono por tipo, y un enlace directo y recargable para cada carpeta y cada archivo. En el móvil, lo
  mismo. **Recientes** enseña lo último tocado en todas las carpetas, con paginación, y la **Papelera** se puede vaciar
  entera con confirmación.
- **Buscar** por nombre y por el texto de los documentos, con los resultados en la misma vista.
- **Subir** con el botón o arrastrando, varios a la vez y carpetas enteras, con progreso, cancelar y **por trozos
  reanudables**: si se corta la red, sigue donde lo dejó.
- **Organizar**: crear carpeta, renombrar, mover, copiar, a la papelera y recuperar, con selección múltiple y atajos.
- **Ver** una vista previa de PDF, imágenes y texto; descargar; y **detalles** de cada archivo con su ID, su ruta, su
  tamaño, sus fechas, su cita `[doc: f_… · ruta]` (con botón de copiar) y sus usos, que se le piden a la memoria
  (`GET /api/v1/memoria/usos/<id>`, contrato §6) y, si no está, se dice.
- **Compartir**: crear un enlace con caducidad y, si se quiere, de un solo uso, copiarlo, ver los del archivo y revocarlos.
- **En vivo**: la carpeta abierta se pone al día sola con los eventos del servidor, y también en claro y en oscuro.
- La página del enlace (la que abre quien lo recibe, sin sesión y por un enlace firmado como lo anónimo) y la vista
  previa las sirve el servidor con una página sencilla y la misma hoja de estilo.

Cómo se construye y se prueba, en [`web/README.md`](web/README.md). Todo lo del servidor está contado en
[`docs/API.md`](docs/API.md).

Lo que **no** hay todavía: la app de iPhone y la de Mac.

## Probarlo

```bash
cd servidor
npm run pruebas
```

Hace falta Node 22.5 o más nuevo (el índice va con `node:sqlite`, que viene dentro: el servidor no tiene dependencias de
npm) y, para leer documentos, `pdftotext` (poppler) y `unzip`. Son 174 pruebas (las de PDF se saltan solas si no hay
`pdftotext`, y lo dicen).

La web:

```bash
cd web
npm install
npm run pruebas   # las piezas, con Vitest
npm run e2e       # de punta a punta, con Playwright y una puerta de juguete en 127.0.0.1
```

## Usarlo

Con Docker (desde la raíz del repositorio: la imagen compila la web en una etapa aparte):

```bash
docker build -f servidor/Dockerfile -t atenea-archivos .
docker run -d --name atenea-archivos \
  -p 127.0.0.1:8792:8792 \
  -v atenea-archivos-datos:/var/lib/atenea-archivos \
  -v /ruta/a/la-clave-de-la-puerta:/run/credenciales/archivos-clave:ro \
  atenea-archivos
```

Con NixOS:

```nix
{
  imports = [ (builtins.getFlake "github:PabloPC05/atenea-archivos").nixosModules.default ];
  services.atenea-archivos = {
    enable = true;
    claveFirma = config.sops.secrets."atenea/archivos-clave".path;
    urlPublica = "https://atenea.ejemplo.com";
  };
}
```

O a mano (`npm start`), con las variables de [`docs/API.md`](docs/API.md#2-configuración).

El servidor escucha en `127.0.0.1:8792` y **solo atiende peticiones firmadas por la puerta** (lo único exento es
`/salud`): delante va la puerta del repo `atenea`, que es lo único expuesto. La web va servida por el mismo proceso: la
puerta le pasa las peticiones de `/archivos/…` **firmadas** y con la cabecera `X-Atenea-Ruta-Original`, y el servidor
contesta con la web o con la API según la ruta. Lo público (un enlace para compartir) llega firmado con sujeto `anonimo`
y sin permisos, como manda el §3.

## Para pasar el índice del sistema anterior

```bash
node servidor/bin/adoptar-indice.mjs --desde /ruta/al/index.sqlite --simular
```

Sin `--simular`, lo adopta de verdad: los IDs no cambian, las citas no se pierden y el índice de origen no se toca.

## Cómo está hecho

- `servidor/src/indice/` — el índice y la adopción del anterior. El reconocimiento de renombrados y movimientos está
  explicado en el propio código y en [`docs/API.md`](docs/API.md#9-el-índice-y-los-ids). **Está en el repositorio**: el
  `.gitignore` ancla las carpetas de datos a la raíz (`/archivos/`, `/indice/`) para que un nombre de carpeta de datos no
  se lleve por delante el código, y `pruebas/humo.test.mjs` lo vigila.
- `servidor/src/api.mjs` — las rutas.
- `servidor/src/puerta.mjs` — la firma y los permisos.
- `servidor/src/enlaces.mjs`, `operaciones.mjs`, `texto.mjs` — compartir, lo que se hace con los archivos y leerlos.
- `servidor/src/web.mjs` — la web y las páginas públicas: los estáticos, el `<base>` y el `<meta>` de la ruta en la web,
  la vista previa (`/ver/…`) y la página de un enlace para compartir.
- `servidor/pruebas/` — las pruebas, y `pruebas/conformidad.mjs` para pasar la batería de la puerta cuando exista.
- `web/` — la web (Preact y Vite): las vistas, el cliente de la API, las subidas por trozos y la hoja de estilos. Su
  [`README`](web/README.md) cuenta cómo se construye y cómo se prueba, y `web/capturas/` enseña cómo se ve.

En español todo lo propio (código, comentarios, documentación y mensajes), como pide el contrato.
