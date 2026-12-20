# La API de Archivos de Atenea

El servidor de archivos de [Atenea](https://github.com/PabloPC05/atenea): una carpeta raíz, un índice con IDs fijos
(`f_…`, §6 del [contrato](https://github.com/PabloPC05/atenea/blob/main/docs/CONTRATO.md)), enlaces para compartir y la
API que pide el contrato. Se instala en tu servidor y lo usas desde la web, el iPhone y los agentes.

Todo lo de aquí es lo que hace el código de `servidor/`. Si algo no cuadra con el contrato, es un fallo: se dice y se
arregla.

---

## 1. Cómo se ejecuta

El servidor escucha en `127.0.0.1:8792` y **solo acepta peticiones firmadas por la puerta** (§3 y §4.4). Delante va la
puerta del repo `atenea`, que es lo único expuesto; aquí no hay TLS ni sesiones: eso es de la puerta.

```
la puerta  ──/api/v1/archivos/… (firmado)──►  archivos :8792  ──►  /var/lib/atenea-archivos
```

### Con Docker

```bash
# Desde la raíz del repositorio: la imagen compila también la web (etapa aparte, con Vite).
docker build -f servidor/Dockerfile -t atenea-archivos .
docker run -d --name atenea-archivos \
  -p 127.0.0.1:8792:8792 \
  -v atenea-archivos-datos:/var/lib/atenea-archivos \
  -v /ruta/a/la-clave-de-la-puerta:/run/credenciales/archivos-clave:ro \
  atenea-archivos
```

Dentro del contenedor escucha en `0.0.0.0`, porque la puerta va en otro contenedor de la misma red de Docker; fuera solo
se publica en `127.0.0.1` (o no se publica, si la puerta lo alcanza por la red interna). La imagen trae `pdftotext`
(poppler-utils) y `unzip`, que es lo que hace falta para leer los documentos, y **la web ya construida** (la compila una
etapa anterior de la imagen y queda en `/app/web`, que es lo que apunta `ATENEA_ARCHIVOS_WEB`).

### Con NixOS

```nix
{
  imports = [ (builtins.getFlake "github:PabloPC05/atenea-archivos").nixosModules.default ];

  services.atenea-archivos = {
    enable = true;
    claveFirma = config.sops.secrets."atenea/archivos-clave".path;
    urlPublica = "https://atenea.ejemplo.com";
    espacios = {
      proyectos = {
        nombre = "Proyectos";
        raiz = "/srv/proyectos";
        exclusiones = [ "node_modules" "target" ];
      };
      archivo = {
        nombre = "Archivo";
        raiz = "/srv/archivo";
        soloLectura = true;
      };
    };
  };
}
```

Crea el usuario `atenea-archivos`, los datos en `/var/lib/atenea-archivos` (§9) con setgid y grupo propio, y pasa la
clave como **credencial de systemd** (`LoadCredential`), no como variable de entorno. El paquete compila también la web
(`buildNpmPackage` con las dependencias del `package-lock.json`, sin red en la construcción) y su envoltorio deja puesta
la `ATENEA_ARCHIVOS_WEB`.

### A mano

```bash
cd servidor
ATENEA_ARCHIVOS_RAIZ=/srv/archivos \
ATENEA_ARCHIVOS_INDICE=/srv/indice/index.sqlite \
ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO=/run/credenciales/archivos-clave \
npm start
```

Hace falta Node 22.5 o más nuevo (el índice va con `node:sqlite`, que viene dentro) y, para leer documentos,
`pdftotext` (poppler) y `unzip`. Si faltan, el servidor arranca igual y avisa cuando se le pide leer un PDF
(`422` con el motivo), en vez de devolver nada.

---

## 2. Configuración

Todo por variables `ATENEA_ARCHIVOS_*`. **Los secretos no van aquí: van en un archivo** (§9).

| Variable | Por defecto | Qué es |
|---|---|---|
| `ATENEA_ARCHIVOS_RAIZ` | `/var/lib/atenea-archivos/archivos` | La carpeta raíz que se indexa y se sirve. |
| `ATENEA_ARCHIVOS_INDICE` | `/var/lib/atenea-archivos/indice/index.sqlite` | El índice (SQLite, en modo WAL; sus `-wal` y `-shm` viven al lado). |
| `ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO` | *(vacío)* | **Obligatorio.** El archivo con la clave compartida con la puerta. Si falta, el servidor no arranca. |
| `ATENEA_ARCHIVOS_ESCUCHA` | `127.0.0.1` | Dónde escucha. |
| `ATENEA_ARCHIVOS_PUERTO` | `8792` | El puerto (§3). |
| `ATENEA_ARCHIVOS_URL_PUBLICA` | `https://atenea.ejemplo.com` | La dirección pública de la suite, para armar las URLs de los enlaces. |
| `ATENEA_ARCHIVOS_WEB` | `web/dist` del repositorio | Dónde están los estáticos de la web construida (la sirve este mismo proceso). Si no está, las rutas de la web contestan 503 con la explicación y la API sigue igual. |
| `ATENEA_ARCHIVOS_MAX_SUBIDA_MB` | `10240` | Límite de una subida (10 GB). |
| `ATENEA_ARCHIVOS_MAX_TROZO_MB` | `16` | Límite de un trozo de una subida por trozos (por debajo del tope de cuerpo de la puerta; ver abajo). |
| `ATENEA_ARCHIVOS_MAX_ENLACE_MB` | `100` | Límite de lo que se sube por un enlace público. |
| `ATENEA_ARCHIVOS_PAPELERA_DIAS` | `30` | Los días que se guarda lo borrado antes de purgarlo. |
| `ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS` | `300` | Cada cuánto se escanea la carpeta. `0` lo apaga (la papelera se sigue purgando cada hora). |
| `ATENEA_ARCHIVOS_FIRMAS_SEGUNDOS` | `60` | Cuánto se acuerdan las firmas aceptadas: una firma vale una sola vez (§4.4). |
| `ATENEA_ARCHIVOS_EVENTOS_MAXIMOS` | `8` | Conexiones de `/eventos` (SSE) a la vez por sujeto. |
| `ATENEA_ARCHIVOS_IDEMPOTENCIA_HORAS` | `24` | Cuánto vale una `Idempotency-Key`. |
| `ATENEA_ARCHIVOS_MAX_TEXTO` | `100000` | Lo más que devuelve `leer` de una vez (y lo que se mira al buscar dentro). |
| `ATENEA_ARCHIVOS_ESPERA_HASH_SEGUNDOS` | `60` | Cuánto se espera antes de calcular el sha256 (puede estar a medio escribir). |
| `ATENEA_ARCHIVOS_EXCLUSIONES` | *(vacío)* | La ruta de un JSON con más cosas que no se indexan, que se suman a las de siempre: listas de textos en `carpetas` (carpetas enteras, por su ruta desde la raíz: `Proyectos/Borradores`), `archivosSueltos` (carpetas de las que solo entran las subcarpetas, no los archivos sueltos en ellas), `prefijos` (cualquier trozo de la ruta que empiece así), `nombres`, `patrones` (por el nombre del archivo) y `conflictos`. Es el mismo formato que el índice del sistema anterior. Si no se puede leer, el servidor no arranca. |
| `ATENEA_ARCHIVOS_ESPACIOS` | *(vacío)* | Un JSON inline (o la ruta de un archivo JSON) con espacios de trabajo adicionales: una lista de `{ id, nombre, raiz, indexarIds?, soloLectura?, exclusiones? }`. `id` cumple `[a-z0-9][a-z0-9_-]{0,39}` y no puede ser `boveda`; `raiz` es una ruta absoluta que exista o se pueda crear; `indexarIds` y `soloLectura` son `false` por defecto; `exclusiones` es una lista de patrones glob o un objeto `{ carpetas?, nombres?, prefijos?, patrones? }`. Una configuración mal formada detiene el arranque. Los espacios con `indexarIds: false` (el valor por defecto) no entran en la base de IDs `f_…` ni generan citas `[doc: f_…]`. |

### Los límites de tamaño (§5)

Una subida suelta o un trozo se cortan con **413**. En una subida por trozos, el total también se comprueba al
prepararla (`422` si ya se anuncia más grande de lo que cabe). Los límites son los de la tabla.

El trozo va **holgado por debajo del tope de cuerpo de la puerta** (25 MB por defecto): la puerta lee el cuerpo entero
en memoria para calcular el sha256 de la firma (§4.4), así que un trozo más grande que su tope se queda en su 413 antes
de llegar aquí. De ahí los 16 MB: se puede subir `ATENEA_ARCHIVOS_MAX_TROZO_MB`, pero hay que subir también el de la
puerta.

---

## 3. La puerta: firma y permisos (§4.4)

Cada petición llega con cuatro cabeceras de la puerta y se comprueba **antes de hacer nada**:

```
X-Atenea-Sujeto    sesion:<id> | dispositivo:<id> | agente:<id>
X-Atenea-Permisos  leer,enviar,gestionar
X-Atenea-Hora      epoch en milisegundos
X-Atenea-Firma     HMAC-SHA256 en hexadecimal, con la clave compartida, de:
                   <método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>
```

- Sin firma, con una firma que no cuadra o con más de **30 s** de diferencia con el reloj del servidor: **401**
  `sin_firma`. La comparación es en tiempo constante.
- **Una firma vale una sola vez** (§4.4, contrato v0.2): la firma cubre el método, la ruta, el sujeto, los permisos, la
  hora y el sha256 del cuerpo, así que dos peticiones con la misma firma son la misma petición. Las aceptadas se guardan
  los **60 s** de la ventana (`ATENEA_ARCHIVOS_FIRMAS_SEGUNDOS`) y una repetición es un **401** `sin_firma`: una
  petición capturada no se puede volver a mandar. Cada petición lleva su propia hora, así que lo normal es que dos
  peticiones seguidas tengan firmas distintas.
- **Lo barato va primero**: sin las cuatro cabeceras de la puerta se contesta 401 antes de leer el cuerpo, así que una
  subida sin firma no llega a escribir nada en disco.
- **La ruta firmada** es la que ve el servidor. Como la puerta quita el prefijo (§3), una petición puede llegar como
  `/api/v1/archivos/buscar?q=tasa` o como `/buscar?q=tasa`; se acepta la firma con cualquiera de las dos formas, porque
  las dos salen de la misma petición.
- **Los permisos** los decide la puerta y aquí solo se comprueban: `gestionar` incluye `enviar` y `leer`, y `enviar`
  incluye `leer`. Un permiso que no existe no da nada. Si falta el que hace falta: **403** `sin_permiso`.
- **`anonimo` es un sujeto del contrato** (§3): es el de una ruta pública, va sin permisos y no lee nada. Una cabecera
  `X-Atenea-Permisos` **vacía** no es una cabecera que falte (es la de lo anónimo); un `anonimo` **con** permisos se
  rechaza con 401, porque la puerta no le da ninguno.

### Qué permiso pide cada acción

| Acción | Permiso |
|---|---|
| Listar, ver recientes, buscar, leer, descargar, `id`, `ruta`, `resolver`, `usos`, `eventos`, ver la papelera, la vista previa (`/ver/<id>`) | `leer` |
| Crear carpetas, subir (suelto o por trozos), mover, copiar, tirar a la papelera, recuperar, vaciar la papelera | `gestionar` |
| Crear enlaces para compartir, verlos y revocarlos (compartir es «enviar» en Archivos) | `enviar` |

### Lo que está exento de firma

**Solo `GET /salud`** (y su `HEAD`): para el sistema que vigila el servicio. No dice nada de nadie (ni una ruta, ni un
nombre, ni cuántos archivos hay) y contesta `{ "estado", "app", "version" }` y nada más. Con otro método es un **405**
`metodo_no_vale`, como en `/ver/<id>`: la salud se lee, no se toca. El índice, su papelera y el último escaneo se miran
firmados y con el permiso `leer`, por `GET /`.

Lo demás **va firmado, también la web y lo público** (§3: los servidores de las apps solo aceptan peticiones firmadas por
la puerta).

- **La web** —los estáticos, el `index.html` de cualquier ruta de `/<app>/` y la hoja de la página pública— llega con la
  firma del dueño: la puerta tiene su sesión y firma por ella. Sin firma no se sirve nada de la web (401 `sin_firma`), ni
  el `index.html`.
- **Los enlaces para compartir** (`/compartido/<token>`, y `/publico/<token>` como alias) llegan con la firma de lo
  anónimo: `X-Atenea-Sujeto: anonimo` y `X-Atenea-Permisos` **vacía**. Se aceptan como cualquier otra firma; **el token
  sigue siendo la credencial**, y como lo anónimo no tiene permisos, la API y la vista previa le contestan 403.
- La **vista previa** (`/ver/<id>`) va firmada y pide el permiso `leer`, como el resto de la API (§6). Se mira con `GET`
  o `HEAD`; con otro método, 405.

---

## 4. Convenciones (§5)

- JSON en UTF-8, rutas en español y en minúsculas.
- **Errores**:
  ```json
  { "error": { "codigo": "no_encontrado", "mensaje": "No existe ese archivo o esa carpeta." } }
  ```
  El `codigo` es corto y estable; el `mensaje`, una frase en español para enseñar.
- **Paginación**: `?limite=` (por defecto 50, **máximo 200**; fuera de ahí, 400) y `?despues=<cursor opaco>`. La
  respuesta lleva `siguiente` cuando hay más, y ese valor es lo que se pasa en `despues`.
- **Fechas**: ISO 8601 en UTC, `2026-12-01T14:05:00Z`.
- **Idempotencia**: toda escritura acepta `Idempotency-Key`. Repetirla en 24 h devuelve la misma respuesta (con
  `Idempotent-Replayed: true`) sin repetir el efecto. La misma clave con **otra** petición es un **409**: no se devuelve
  la respuesta de otra cosa. Vale también para las subidas: un reintento no sube el archivo dos veces.
  Los **secretos** de una respuesta (el `token` de un enlace y su `url`) **no se guardan en la base**: van en memoria,
  con su caducidad. Mientras el servidor siga en marcha, el reintento recibe exactamente lo mismo; tras un reinicio,
  recibe el resto de la respuesta sin el token (el enlace sigue existiendo, pero el token no está en ningún sitio que se
  pueda volcar).
- **IDs** (§6): `f_` y 8 caracteres de base32 de Crockford en minúscula (`0123456789abcdefghjkmnpqrstvwxyz`: sin `i`,
  `l`, `o` ni `u`), al azar. **No cambian nunca** al mover o renombrar.
- Las **carpetas no tienen ID**. El contrato se lo da a los documentos; `GET /id?ruta=<carpeta>` devuelve 422 con esa
  explicación.

---

## 5. Las rutas

Todas cuelgan de `/api/v1/archivos/`. Detrás de la puerta se ven sin el prefijo (`/api/v1/archivos/buscar` llega como
`/buscar`); el servidor acepta las dos formas.

### 5.1 Leer

| Método | Ruta | Qué hace |
|---|---|---|
| `GET` | `/archivos?carpeta=&limite=&despues=` | Lo que hay en una carpeta: carpetas primero, luego por nombre. |
| `GET` | `/recientes?limite=&despues=` | Los documentos vivos por fecha de modificación, el más reciente primero. |
| `GET` | `/buscar?q=&limite=&despues=&en=&contenido=` | Busca por nombre y **dentro del texto** de los documentos (§7). |
| `GET` | `/leer?id=…` o `?ruta=…` `&desde=&max=&paginas=` | El texto de un documento, por trozos si es largo. |
| `GET` | `/descargar?id=…` o `?ruta=…` | Los bytes, con su tipo y su nombre. |
| `GET` | `/id?ruta=…` | El ID de una ruta (lo registra si no estaba). |
| `GET` | `/ruta?id=…` | Dónde está ahora un documento y sus datos. |
| `GET` | `/resolver/<id>` | De un ID a su documento, con la cita de la memoria (§6). |
| `GET` | `/usos/<id>` | Qué notas lo citan (§6). **Vacío**: los usos los da la memoria, y la web se los pide a ella (`GET /api/v1/memoria/usos/<id>`). Se mantiene para no romper a quien ya lo llamara. |
| `GET` | `/papelera?limite=&despues=` | Lo que hay en la papelera y cuándo se purga. |
| `GET` | `/compartir?limite=&despues=&todos=1` | Los enlaces creados (sin el token). |
| `GET` | `/eventos` | Los eventos en flujo (SSE, §8). |
| `GET` | `/salud` | Si está vivo: `{ estado, app, version }`. Sin firma, y sin decir nada más (ni el índice, ni la papelera). Solo `GET` y `HEAD`: con otro método, 405. |

**`/archivos`** devuelve:

```json
{
  "carpeta": "Proyectos",
  "total": 2,
  "truncado": false,
  "elementos": [
    { "id": null, "tipo": "carpeta", "titulo": "Matricula", "ruta": "Proyectos/Matricula", "tamano": null, "fecha": "2026-11-20T09:12:00Z", "ruta_web": "/archivos/Proyectos/Matricula" },
    { "id": "f_7k2m9xqa", "tipo": "archivo", "titulo": "tasa.pdf", "ruta": "Proyectos/tasa.pdf", "tamano": 18233, "fecha": "2026-11-19T18:00:00Z", "ruta_web": "/archivos/Proyectos/tasa.pdf" }
  ],
  "siguiente": null
}
```

No se listan los archivos ocultos (los que empiezan por `.`), ni la carpeta de los metadatos del servidor, ni los enlaces
simbólicos: un enlace no es un documento (y su tamaño y su fecha serían los de fuera). De una carpeta se leen como mucho
**20 000** entradas de una vez; si hay más, `truncado` lo dice en vez de callarse.

**`/recientes`** devuelve `{ total, elementos, siguiente }`, con los mismos campos de documento que `/buscar` (`id`,
`tipo`, `titulo`, `ruta`, `tamano`, `fecha`, `ruta_web`, `cita`…) y solo documentos **vivos**: los de la papelera no salen.
Se ordenan por fecha de modificación de más reciente a más antigua y, a igualdad de fecha, por ruta. Respeta las
exclusiones del índice (`ATENEA_ARCHIVOS_EXCLUSIONES` y las de siempre) y la paginación es la del §5: `?limite=` y
`?despues=` con el cursor opaco de `siguiente`. Antes de responder pone el índice al día si hace falta.

**Los nombres son los bytes del disco.** El nombre de un archivo no se normaliza: si en el disco está en NFD (`café`
con la `e` y el acento sueltos, lo que dejan macOS, `rsync` y Syncthing), la `ruta` que dan `/archivos`, `/ruta`,
`/resolver` y `/buscar` es esa, y `/leer`, `/descargar` y el enlace público la encuentran. Pedirla en NFC también vale
—son el mismo archivo—, y se resuelve tramo a tramo (una carpeta en NFD y un archivo en NFC, o al revés).

**Comprobar y abrir es el mismo acto.** Un documento se abre con un descriptor (`O_NOFOLLOW`, y el camino real del
descriptor comprobado contra la raíz) y se sirve de ahí, así que cambiar el archivo por un enlace simbólico entre la
comprobación y la lectura no sirve de nada: sale 404. Un archivo que ya no está es un **404** `no_encontrado`, no un
500.

**Y vale para todo lo que toca el disco**, no solo para servir: una carpeta se abre tramo a tramo, cada uno desde el
descriptor de la de su padre (`O_NOFOLLOW` y `O_DIRECTORY`, y el camino real del descriptor comprobado contra la raíz), y
lo de dentro se nombra **por el descriptor** (`/proc/self/fd/<fd>`) y no por su ruta: lo que se copia, se mueve, se tira a
la papelera, se recupera, se sube o se crea es lo que se abrió, aunque el nombre pase a ser un enlace a mitad de la
operación. Los metadatos también se leen así (`lstat` por el descriptor de la carpeta), así que listar o pedir el ID de
algo no puede dar el tamaño ni la fecha de un archivo de fuera. Un enlace simbólico no es un documento: no se lista, no se
copia, ni se le da ID, y una ruta que pase por uno es un **400**. (En un sistema sin `/proc/self/fd` ni `/dev/fd` se opera
por la ruta ya comprobada, que es lo que había antes de esto; en Linux —lo que se despliega— siempre está.)

**`/leer`** devuelve `{ id, ruta, texto, total, desde, siguiente }`; si `siguiente` no es `null`, se sigue con
`?desde=<ese número>`. Formatos: PDF (con `pdftotext`), Word (`.docx`), PowerPoint (`.pptx`), Excel (`.xlsx`),
OpenDocument (`.odt`, `.ods`, `.odp`), `.zip` (su listado) y cualquier archivo de texto. `?paginas=3` o `2-5` solo vale
para PDF. Si no hay texto que sacar (un escaneo, un binario, falta `pdftotext`): **422** con el motivo. El listado de un
`.zip` es el de `unzip -l`, con **la ruta del documento** (`Archive: Proyectos/paquete.zip`): ni la copia de la que
sale ni el camino de la instalación del servidor, que no se enseña.

**`/resolver/<id>`** (la forma de una cita, §6):

```json
{
  "id": "f_7k2m9xqa",
  "tipo": "archivo",
  "titulo": "tasa.pdf",
  "ruta": "Proyectos/tasa.pdf",
  "tamano": 18233,
  "fecha": "2026-11-19T18:00:00Z",
  "sha256": "…",
  "en_papelera": false,
  "ruta_web": "/archivos/Proyectos/tasa.pdf",
  "cita": "[doc: f_7k2m9xqa · Proyectos/tasa.pdf]"
}
```

Un documento **en la papelera sigue resolviendo por su ID** (con `en_papelera: true`): una cita vieja de la memoria no
se puede romper porque alguien tire el archivo.

### 5.2 Escribir (permiso `gestionar`)

| Método | Ruta | Qué hace |
|---|---|---|
| `POST` | `/carpetas` `{carpeta, nombre}` | Una carpeta nueva. |
| `POST` | `/subir?carpeta=&nombre=` | Sube un archivo **en flujo** (el cuerpo son los bytes). |
| `POST` | `/subidas` `{carpeta, nombre, bytes}` | Prepara una subida **por trozos**. |
| `PUT` | `/subidas/<id>/trozos?desde=N` | Añade un trozo (el cuerpo son los bytes). |
| `POST` | `/subidas/<id>/cerrar` | Ya está entera: se pone en su sitio y se le da su ID. |
| `DELETE` | `/subidas/<id>` | La deja estar. |
| `POST` | `/mover` `{id\|ruta, carpeta?, nombre?}` | Mueve o renombra, **un archivo o una carpeta entera**. El ID no cambia. |
| `POST` | `/copiar` `{id\|ruta, carpeta?, nombre?}` | Copia (con un ID nuevo), un archivo o una carpeta entera. |
| `POST` | `/papelera` `{id\|ruta}` | A la papelera, 30 días, recuperable. |
| `DELETE` | `/papelera` | Vacía la papelera: borra definitivamente lo que hay en `.atenea/papelera/` y sus filas de `papelera`/`archivos`. |
| `POST` | `/recuperar` `{id}` | La saca y la devuelve a su sitio, con el mismo ID. |

- **Subir en flujo**: `POST /subir?carpeta=Proyectos&nombre=tasa.pdf` con los bytes en el cuerpo. El límite es
  `ATENEA_ARCHIVOS_MAX_SUBIDA_MB` (413 si se pasa). Devuelve `{ id, ruta, tamano }`.
- **Subir por trozos**, para lo que se puede cortar:

  ```http
  POST /subidas   {"carpeta":"Proyectos","nombre":"video.mp4","bytes":1048576000}
  → {"id":"s_…","carpeta":"Proyectos","nombre":"video.mp4","bytes":1048576000,"recibidos":0,"caduca":"…"}

  PUT /subidas/s_…/trozos?desde=0            <10 MB de bytes>
  PUT /subidas/s_…/trozos?desde=10485760     <10 MB de bytes>
  …

  POST /subidas/s_…/cerrar
  → {"id":"f_…","ruta":"Proyectos/video.mp4","tamano":1048576000}
  ```

  Un trozo tiene que empezar donde va la subida (`desde=<recibidos>`), salvo que se reenvíe uno que **ya estaba**: si
  los bytes coinciden, no pasa nada (un reintento después de un corte de red no rompe nada) y si no coinciden, 409. Si
  el trozo empieza más allá de lo recibido, 409 y el mensaje dice por dónde va. Una subida a la que le faltan bytes no
  se puede cerrar (409). La parte a medias la lleva el servidor en `.atenea/subidas` (0700, de nadie más): si ese nombre
  es un enlace simbólico, el trozo y el cerrar contestan **400** en vez de seguir el enlace —ni se escribe fuera de la
  raíz ni se pone el enlace en la carpeta con el nombre del documento.
- **Vaciar la papelera** (`DELETE /papelera`, permiso `gestionar`): borra definitivamente todo lo que hay en
  `.atenea/papelera/` y las filas de `papelera` y `archivos` (con sus citas). Devuelve `{ "eliminados": N }`, el número de
  elementos de la papelera que se han eliminado. Acepta `Idempotency-Key`: repetir la clave devuelve el mismo conteo sin
  repetir el efecto. Lo que ya estuviera en la papelera deja de resolver por su ID.
- **No se pisa nada**: subir o copiar con un nombre que ya está en la carpeta pone `nombre (1).ext`, no sobrescribe.
  Mover sí es estricto: si el destino existe, 409.
- Si la carpeta de destino no existe: 404. No se crean carpetas por sorpresa.

### 5.3 Compartir (permiso `enviar`)

Los enlaces son lo que se manda a quien no tiene cuenta: una URL con **caducidad** y **de un solo uso**, revocable.

| Método | Ruta | Qué hace |
|---|---|---|
| `POST` | `/compartir` `{id\|ruta, caduca?, usos?}` | Un enlace para descargar un documento. |
| `POST` | `/compartir` `{tipo:"subida", carpeta, nombre, caduca?, usos?}` | Un enlace para que te suban algo. |
| `GET` | `/compartir` | Los enlaces que hay, con su estado. |
| `DELETE` | `/compartir/<id>` | Lo revoca: la siguiente petición ya no vale. |

```json
{
  "id": "e_7k2m9xqa",
  "tipo": "descarga",
  "documento": "f_7k2m9xqa",
  "ruta": "Proyectos/tasa.pdf",
  "caduca": "2026-12-08T14:05:00Z",
  "usos": 1,
  "usos_hechos": 0,
  "vivo": true,
  "url": "https://atenea.ejemplo.com/api/v1/archivos/compartido/YmFzZTY0dXJsLWRlLTMyLWJ5dGVz…"
}
```

- `caduca` son **segundos** desde ahora. Por defecto 7 días; mínimo un minuto, máximo 30 días.
- `usos` por defecto **1** (lo que pide el encargo); se pueden pedir más (hasta 1000).
- El token (32 bytes al azar en base64url) **solo se enseña al crearlo**: en la base solo está su sha256, así que un
  volcado no da enlaces vivos. `GET /compartir` no lo devuelve. Con `Idempotency-Key`, la respuesta guardada tampoco
  lleva el token ni la `url` (van en memoria): ver §4.
- La `url` sale de `ATENEA_ARCHIVOS_URL_PUBLICA`.

### 5.4 Espacios de trabajo

Además de la bóveda principal (`boveda`), se pueden configurar raíces adicionales con `ATENEA_ARCHIVOS_ESPACIOS`
(o `services.atenea-archivos.espacios` en NixOS). Los endpoints de esta sección no cambian nada de la bóveda: sin
espacios configurados, `/espacios` devuelve solo la bóveda y el resto de endpoints existentes se comportan igual. Los
espacios con `indexarIds: false` no escriben en la base de IDs `f_…` ni generan citas `[doc: f_…]`.

| Método | Ruta | Permiso | Qué hace |
|---|---|---|---|
| `GET` | `/espacios` | `leer` | La bóveda (`boveda`, `indexarIds: true`, `soloLectura: false`) y los espacios configurados, con `{ id, nombre, indexarIds, soloLectura }`. |
| `GET` | `/espacios/:espacio/listar?ruta=` | `leer` | Las entradas de una carpeta: `{ espacio, ruta, entradas: [{ nombre, ruta, tipo, tamano, modificado }] }`. Aplica las exclusiones del espacio, oculta los nombres que empiezan por `.` y los enlaces simbólicos, y protege contra traversal y enlaces como `rutas.mjs`. |
| `GET` | `/espacios/:espacio/descargar?ruta=` | `leer` | Los bytes del archivo en streaming, con `ETag` y `Last-Modified` (un `If-None-Match` que coincida devuelve `304`). |
| `PUT` | `/espacios/:espacio/subir?ruta=` | `gestionar` | Guarda los bytes del cuerpo en esa ruta (crea las carpetas que falten, de forma atómica con un temporal en la misma carpeta y `rename`, heredando el grupo y el modo del servicio). **403** si el espacio es de solo lectura. |
| `POST` | `/espacios/:espacio/carpeta` | `gestionar` | Crea una carpeta: `{ ruta }` o `{ carpeta, nombre }`. Crea las carpetas padre que falten. |
| `POST` | `/espacios/:espacio/mover` | `gestionar` | Mueve o renombra dentro del espacio: `{ de, a }` (también vale `{ ruta, a }`). |
| `DELETE` | `/espacios/:espacio/borrar?ruta=` | `gestionar` | Borra un archivo o una carpeta entera. **403** si el espacio es de solo lectura. |
| `GET` | `/espacios/:espacio/manifiesto?desde=&dispositivo=` | `leer` | El inventario ligero de archivos y carpetas visibles: `{ espacio, generadoEn, entradas: [{ ruta, tipo, tamano, modificadoMs, huella? }] }`. Aplica las exclusiones del espacio y las reglas `ignorar` del perfil del dispositivo indicado (o del propio sujeto `dispositivo:<id>`). `desde` (ms epoch) deja solo lo modificado en ese momento o después. `huella` es una huella ligera de tamaño y fecha (no un sha256). |

En las rutas de mutación de un espacio (`subir`, `carpeta`, `mover`, `borrar`), si el sujeto es `dispositivo:<id>`
se aplican también las reglas de su perfil para ese espacio: un perfil inactivo o `solo_lectura: true` rechaza la
escritura con **403**, y las rutas ignoradas por el perfil (o con un ancestro ignorado) se rechazan igual que las
exclusiones del espacio. El destino de un movimiento también tiene que estar permitido, y no se puede borrar ni mover
una carpeta que contenga rutas ignoradas, excluidas u ocultas. Las rutas ocultas (cualquier tramo que empiece por `.`)
se rechazan explícitamente con **400** en las rutas de espacios, tanto de lectura como de escritura, en lugar de
saneárselas o renombrarlas, porque el manifiesto no las expone. La Bóveda sigue funcionando igual a través de sus rutas
propias; los endpoints de espacios no cambian su comportamiento.

Las entradas del manifiesto respetan los patrones con estilo `.stignore`:

- Un patrón sin `/` (como `node_modules` o `target`) coincide con cualquier tramo de la ruta y excluye esa carpeta y todo
  lo que lleva dentro.
- Un patrón con `/` coincide con la ruta completa; `*` no cruza barras y `?` casa un carácter. Un patrón que empieza
  por `/` está anclado a la raíz del espacio (en la práctica `/*/codigo/*` casa `proyectos/codigo/archivo`, no algo más
  profundo salvo que sea un prefijo de carpeta que se poda).
- Si un patrón termina en `/*` (como `/*/codigo/*`), se ignora el contenido interno **pero la carpeta padre se conserva
  como entrada de tipo `carpeta` (vacía)** en el manifiesto, para que un cliente de sincronización no la itere como
  borrada.
- Las exclusiones del espacio se aplican además de las reglas del perfil y con la misma semántica.

### 5.5 Perfiles de sincronización selectiva por dispositivo

Cada dispositivo puede tener un perfil por espacio en la tabla `perfiles_sync` de SQLite (`dispositivo_id`,
`espacio_id`, `activo`, `ignorar_json`, `solo_lectura`, `actualizado_en`).

| Método | Ruta | Permiso | Qué hace |
|---|---|---|---|
| `GET` | `/sync/perfiles?dispositivo=` | `leer` (y `gestionar` para ver todos) | Devuelve `{ perfiles: [{ dispositivo_id, espacio_id, espacio, activo, ignorar, ignorar_json, solo_lectura, actualizado_en }] }`. Un sujeto `dispositivo:<id>` solo consulta los suyos (aunque pida otro en la consulta); una sesión con `gestionar` ve todos o filtra con `?dispositivo=`. |
| `PUT` | `/sync/perfiles/:dispositivoId` | `gestionar` | Guarda qué espacios sincroniza el dispositivo y sus reglas `ignorar`. Acepta `{ espacios: [{ espacio, activo?, ignorar?, solo_lectura? }] }` (o `perfiles`), `{ espacios: ["proyectos", ...], ignorar: [...] }`, un objeto `{ proyectos: { activo, ignorar } }`, o un solo `{ espacio, activo?, ignorar?, solo_lectura? }` para actualizar solo ese espacio sin tocar los demás. Un sujeto `dispositivo:<id>` solo puede modificar su propio perfil: intentar cambiar el de otro dispositivo devuelve **403**. |

Ejemplo:

```http
PUT /sync/perfiles/movil
{
  "espacios": [
    { "espacio": "proyectos", "activo": true, "ignorar": ["/*/codigo/*", "node_modules", "target"], "solo_lectura": false }
  ]
}
```

Un `GET /espacios/proyectos/manifiesto?dispositivo=movil` devuelve el inventario con las reglas de ese perfil; si el
perfil existe con `activo: false`, devuelve `entradas: []`. Si no hay perfil para ese dispositivo, el manifiesto aplica
solo las exclusiones del espacio.


---

## 6. La ruta pública de los enlaces

```
GET  /compartido/<token>     →  los bytes del documento (200), o 404 si no existe, caducó, se revocó o ya se gastó
HEAD /compartido/<token>     →  lo mismo, sin cuerpo y **sin gastar el uso** (un previsualizador no lo rompe)
PUT  /compartido/<token>     →  subir un archivo por un enlace de subida (201 con { id, ruta, tamano })
PUT  /compartido/<token>?nombre=otro.txt   →  con otro nombre
```

`/publico/<token>` hace lo mismo: es el nombre que usó la primera versión del servidor y se mantiene como alias para lo
que ya estuviera publicado.

Todas las fallas son el mismo **404** y el `codigo` es siempre `no_encontrado`; el `mensaje` sí dice qué pasó (no
existe, caducó, se revocó o ya se gastó), que es lo útil para quien recibe el enlace: adivinarlo no sirve de nada con un
token de 32 bytes al azar. Los errores llevan la forma del contrato.

El enlace es del **documento** (§6), no de su ruta: si el archivo se renombra o se mueve, el enlace sigue sirviendo el
mismo, y si otro archivo ocupa la ruta vieja, no se sirve el otro. Si el documento está en la papelera, el enlace deja
de valer.

- Un enlace de **un solo uso** se reclama en una sola escritura: dos peticiones a la vez con el mismo token no pueden
  pasar las dos.
- Si la descarga se corta a medias, **el uso se devuelve** y el enlace sigue valiendo: un corte de red no gasta un
  enlace.
- Un enlace de subida **solo** acepta `PUT` (o `POST`). Si es de descarga, `GET`; con otro método, 405.

### La página del enlace, la vista previa y la web

Lo que se ve en el navegador lo sirve este mismo proceso, en el mismo puerto. **Todo va firmado** (§3): la web y la
página de un enlace llegan con la firma de la puerta —la del dueño con su sesión o, en una ruta pública, la de lo
anónimo—, y la vista previa con la del dueño y el permiso `leer`, porque un documento no se enseña por su ID porque lo
diga una cabecera que la puerta no firma. Lo primero que se mira en una petición es de quién es:

- `GET /compartido/<token>` con `Accept: text/html` y **sin** `?descargar=1` → una página HTML con el nombre, el tamaño y
  el botón de descargar, con la hoja común (`GET /compartido/compartido.css`). El nombre y el tamaño son los del
  **documento del enlace, por su ID** (§6): si se renombra, la página sigue enseñando el suyo, y si otro archivo ocupa la
  ruta que se guardó al crear el enlace, no enseña el del otro. Los bytes siguen yendo por el mismo
  `/compartido/<token>` de siempre: `?descargar=1` (o un cliente que no pide HTML) recibe el archivo, no la página. La
  web no contesta estas rutas cuando no son la página: se aparta y las sirve el §6, para que un `index.html` no se las
  coma. `/publico/<token>` y `/publico/compartido.css` hacen lo mismo: son el nombre de la primera versión del servidor.
- `GET /ver/<id>` → la vista previa de un documento **en línea**: PDF, imágenes y texto. Va **firmada** y con el permiso
  `leer`, igual que `GET /descargar`; la pinta la web (es una página) pero la firma se comprueba donde se comprueban
  todas. SVG y HTML no (**415**): se ejecutarían en el origen de la suite. Si el documento no existe o está en la
  papelera, 404. Lleva la **CSP** de la suite y `Referrer-Policy: same-origin`, como el resto (ver más abajo).
- La **web** (`/archivos/…`): la puerta quita el prefijo y deja `X-Atenea-Ruta-Original: /archivos/…`. Por esa cabecera el
  servidor sabe que la petición es de la web y contesta los estáticos (con su tipo y su caché), el `index.html` para
  cualquier otra ruta —así un enlace directo a una carpeta o a un archivo se puede recargar y la web decide qué enseñar— o
  la vista previa. Sin esa cabecera, la petición es de la API. La cabecera no va firmada, así que solo elige entre dos
  formas de la **misma** petición firmada; lo que se sirve lo decide la ruta que se firmó.
- La **portada de la puerta** (contrato v0.7): si la página de la puerta no está en `/`, la puerta manda `X-Atenea-Portada` con su
  ruta (por ejemplo `/atenea/`; informativa, como `X-Atenea-Ruta-Original`: no va firmada ni autoriza nada). El servidor la **valida**
  —solo vale una ruta de este origen: una sola `/` al principio, sin `//`, esquema, `..`, consulta ni caracteres raros; si no, `/`— y la
  deja en el `index.html` como `<meta name="atenea-portada" content="/atenea/">`. Con la portada en `/` el `index.html` queda como
  siempre. La web la vuelve a validar y es a donde manda a quien no tiene sesión (un 401).
- Un estático de `/estaticos/` que no está es un **404**, no el `index.html`: si falta un trozo del paquete (una caché
  rancia, un despliegue a medias), el navegador tiene que ver que falta y no recibir HTML donde espera un módulo. Las
  demás rutas sí vuelven a la web. Los nombres se buscan decodificados (`/con%20espacio.js` es `con espacio.js`).
- El `index.html` lleva lo que el servidor **ya sabe de la ruta**, en un `<meta name="atenea-que-es" content="…">`:
  `carpeta`, `archivo` o `nada`. Una dirección (`/archivos/<ruta>`) no distingue una carpeta de un archivo, y la web lo
  lee al arrancar: si es una carpeta, la lista sin preguntar por `/id?ruta=` (que contestaba 422), y si es un archivo, lo
  abre. Los estáticos llevan su tipo y su caché; el `index.html`, `no-store`.
- Todo lo que sirve la web lleva la **CSP** de `web-comun.md` y `Referrer-Policy: same-origin`: los estáticos, el
  `index.html`, la página del enlace y la vista previa. La de las páginas es
  `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'`:
  nada de fuera, nada en línea y que nadie enmarque la app. La **vista previa** (`/ver/<id>`) lleva la misma, salvo
  `frame-ancestors`, que baja a `'self'`: la web la enseña dentro de un `<iframe>` suyo y con `'none'` el navegador no
  pinta el documento en el marco (el visor del PDF se queda en blanco; comprobado en Chromium). `'self'` sigue sin dejar
  que la enmarque otra web.

La web se construye aparte (`web/`, con Vite) y sus estáticos se buscan en `ATENEA_ARCHIVOS_WEB` (por defecto, `web/dist`
del repositorio; en la imagen de Docker y en el paquete de NixOS, la suya). Si no está construida, las rutas de la web
contestan **503** con la explicación y la API sigue funcionando.

---

## 7. Búsqueda (§7)

```http
GET /buscar?q=tasa&limite=20
```

```json
{
  "total": 1,
  "resultados": [
    {
      "id": "f_7k2m9xqa",
      "tipo": "archivo",
      "titulo": "tasa.pdf",
      "resumen": "…la tasa de matrícula del curso…",
      "fecha": "2026-11-19T18:00:00Z",
      "ruta": "Proyectos/tasa.pdf",
      "ruta_web": "/archivos/Proyectos/tasa.pdf",
      "en": "texto",
      "cita": "[doc: f_7k2m9xqa · Proyectos/tasa.pdf]"
    }
  ],
  "siguiente": null
}
```

- Mira **el nombre** siempre y, además, **el texto** de los documentos (salvo `?contenido=0`). `en` dice en qué acertó.
- `resumen` es **siempre una cadena**: en una coincidencia por el nombre va vacía (`""`), porque no hay texto que
  resumir. Nunca es `null`: la puerta y la batería de conformidad descartan el resultado entero si no es una cadena.
- Ni mayúsculas ni acentos: «matrícula» se encuentra con `matricula`.
- Con varias palabras, tienen que estar todas.
- `?en=<carpeta>` limita a lo que hay dentro.
- Para buscar dentro se abren como mucho **200 documentos de hasta 5 MB**, y como mucho **32 MB de texto por búsqueda**
  (lo caro son los PDF): es una búsqueda para encontrar, no para leerlo todo.
- La búsqueda **cede el bucle** entre documento y documento: mientras busca, `/salud`, las descargas, los eventos y las
  subidas siguen funcionando (con solo `leer`, que es el permiso más bajo, no se puede parar el servidor).
- Un archivo de texto de más de **8 MB** no se lee entero (`/leer` devuelve 422 con el motivo): `head`, `tail` o `rg` lo
  hacen mejor, y leer 50 MB de golpe paraba el proceso.
- Antes de buscar, si el índice lleva un rato sin escanear, se escanea.

`ruta_web` es la ruta de la web de Archivos (`/archivos/<carpeta>/<archivo>`); la usará la web cuando esté.

---

## 8. Eventos (§8)

```http
GET /eventos
Last-Event-ID: 42
```

`text/event-stream`; cada evento es un `data:` con la forma del contrato y su `id:` para reconectar:

```
id: 43
data: {"tipo":"archivo_nuevo","id":"f_7k2m9xqa","fecha":"2026-12-01T14:05:00Z","datos":{"ruta":"Proyectos/tasa.pdf"}}

```

| `tipo` | Cuándo |
|---|---|
| `archivo_nuevo` | Aparece un documento (subido, copiado o visto por el escaneo). |
| `archivo_cambiado` | Cambia su contenido. |
| `archivo_movido` | Se mueve o se renombra. `datos.de` y `datos.a`. |
| `archivo_borrado` | Desaparece o se tira a la papelera. |
| `archivo_recuperado` | Vuelve de la papelera. |
| `archivo_subido` | Se termina una subida (con su tamaño y quién). |
| `carpeta_nueva`, `carpeta_copiada`, `carpeta_recuperada` | Carpetas. |
| `enlace_creado`, `enlace_revocado` | Enlaces para compartir. |
| `indice_adoptado` | Se ha adoptado un índice del sistema anterior. |

Los eventos se guardan en el índice: con `Last-Event-ID` se recibe lo que pasó mientras no estabas, y luego lo que vaya
llegando. Cada 25 s se manda un latido (`: latido`) para que no se caiga la conexión.

De cada sujeto se admiten como mucho **8 conexiones a la vez** (`ATENEA_ARCHIVOS_EVENTOS_MAXIMOS`); la siguiente es un
**429** `demasiadas_conexiones`. Una conexión SSE no se cierra sola, y sin tope un cliente con un bucle deja el servidor
con las que quiera.

---

## 9. El índice y los IDs

Un archivo tiene **un ID que no cambia**. Para conseguirlo, cada 5 minutos (o cuando se pide un listado) se recorre la
carpeta y se reconoce lo que ya estaba, de más fiable a menos:

1. **La misma ruta con los mismos datos** (inodo, tamaño y fecha de modificación): no ha cambiado.
2. **La ruta es nueva, pero acaba de desaparecer un archivo con el mismo inodo, tamaño y fecha**: es un `mv` o un
   renombrado. El inodo solo no basta (el sistema los reutiliza: un archivo nuevo se quedaría con el ID de un muerto),
   por eso se piden los tres.
3. **La ruta es nueva y el contenido es el de un archivo que ya no está**: es como renombra un editor que guarda en un
   temporal y lo pone en su sitio. Se compara el sha256, y solo si el tamaño coincide.
4. Si nada encaja: **ID nuevo**.

Lo que hay que saber:

- **Editar un archivo en su sitio conserva su ID** (es lo que importa para las citas).
- **Editar y renombrar a la vez da un archivo nuevo**: ni el inodo con su fecha ni el contenido son los del anterior.
  Es la consecuencia de la regla y está así a propósito.
- **Un archivo que ya no está no se borra del índice**: se marca como borrado (30 días), una cita vieja lo sigue
  resolviendo, y se puede recuperar. Pasados los días se purga la fila y la copia. La papelera caduca aunque el escaneo
  esté apagado (`ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS=0`): la purga también corre cada hora por su cuenta.
- **Un archivo que se va y vuelve conserva su ID.** Un `rsync`, una copia de seguridad que se restaura, un conflicto de
  Syncthing o un `mv` que el escaneo pilla en medio: el archivo desaparece (el escaneo lo da de baja) y vuelve. Las
  bajas recientes (dentro de los días de la papelera) vuelven a ser candidatas, por inodo o por contenido, y el archivo
  se queda con su ID (`archivo_recuperado`, y el resumen del escaneo lo cuenta en `recuperados`). Lo que se tiró a la
  papelera **a propósito** no resucita así: su copia sigue en `.atenea/papelera/` y recuperarlo es cosa de
  `/recuperar`.
- Los archivos que crea el servidor (subidos, copiados, carpetas) **heredan el grupo de su carpeta** y se quedan con
  `0660` (o `2770` con setgid, si es carpeta). En el sistema anterior un `copyFileSync` se dejaba el grupo del proceso y
  dejaba archivos a los que no llegaba todo el mundo: aquí no pasa, y hay una prueba que lo comprueba de verdad.
- **La carpeta de los metadatos es 0700**: `.atenea` y las suyas (`.atenea/papelera`, `.atenea/subidas`,
  `.atenea/lectura`) son del usuario del servicio y de nadie más. Antes nacían con el modo por defecto (0755, o 0770 con
  el `UMask` del módulo), así que un miembro del grupo compartido podía escribir dentro — y una carpeta en la que otros
  escriben da dónde dejar un enlace con el que el servidor acabe escribiendo fuera con su propia identidad. Las que ya
  estén creadas se aprietan a 0700 la primera vez que se usan.
- No se indexan: la carpeta de metadatos del servidor (`.atenea`), los archivos ocultos, `node_modules`, `.git`,
  `__pycache__`, `target`, `.venv`… ni los conflictos de los sincronizadores (`*.sync-conflict-*`), que se cuentan
  aparte porque no son documentos. Se puede ampliar con `ATENEA_ARCHIVOS_EXCLUSIONES`.

### La papelera

Tirar algo a la papelera lo mueve a `.atenea/papelera/` y lo marca como borrado. `GET /papelera` dice dónde estaba y
cuándo se purga. Recuperar lo devuelve **a su sitio y con su ID**; si su sitio está ocupado, se pone al lado con «(1)»
sin pisar lo que hay; si su carpeta ya no existe, se vuelve a crear. Las carpetas también se tiran y se recuperan
enteras, con los IDs de lo que llevan dentro.

### La adopción del índice del sistema anterior

```bash
node bin/adoptar-indice.mjs --desde /var/lib/instalacion-anterior/indice/index.sqlite \
                            --indice /var/lib/atenea-archivos/indice/index.sqlite \
                            --raiz   /var/lib/atenea-archivos/archivos \
                            --simular
```

Pasa `files` y `doc_refs` del índice viejo a `archivos` y `citas` de este **sin cambiar ningún ID**. Trabaja sobre una
copia del origen (no lo toca), se puede repetir sin duplicar nada y deja un informe: qué adoptó, qué ya estaba y qué no
pudo (con el motivo). Un ID que no tenga la forma del contrato se rechaza en vez de meterse: la API no podría resolverlo
nunca. `--simular` cuenta lo mismo sobre una **base en memoria**: no crea el índice de destino ni escribe una fila.

La ruta de cada fila se adopta **tal cual está en el disco**: no se normaliza el Unicode. Un nombre en NFD (macOS,
`rsync`, Syncthing) se quedaba con otra forma que el archivo no tiene, el escaneo siguiente no lo reconocía, daba de baja
la fila adoptada y le ponía un ID nuevo; ahora se guarda con sus bytes y conserva su ID. Una ruta que se queda vacía al
limpiarla, o que un ID ya ocupe con otra ruta en el destino, sale en el informe como conflicto.

El informe dice también `idsCambiados`, que se mira de verdad (la ruta y el estado de cada ID en el destino, no solo que
la fila exista) y tiene que salir **0**.

Y dice `nombresDelDisco`: las filas en las que el índice trae el nombre en una forma (NFC) y el disco lo tiene en la otra
(NFD). Esos se adoptan con el nombre del disco —el índice, la ruta y el archivo tienen que decir lo mismo, o el escaneo
siguiente no los reconoce y el ID se pierde— y salen en el informe con las dos formas, para poder mirarlos. Un nombre que
no está en el disco en ninguna de las dos formas no entra aquí: se adopta tal cual viene.

Las **citas** (`doc_refs`) se conservan en la tabla `citas` aunque `/usos` devuelva vacío: cuando la memoria llegue, no
se habrá perdido nada, y quien quiera los usos de verdad se los pide a ella (§6, v0.6).

---

## 10. El contrato: lo que dice (v0.6) y lo que queda abierto

`GET /` dice la versión que esta app cumple: `"contrato": "v0.6"`. **Lo que las v0.2 a v0.6 añadieron, y aquí ya está:**

- **Una firma vale una sola vez** (§4.4): las aceptadas se recuerdan la ventana (60 s) y repetirlas es un 401. Ver §3.
- **Las rutas públicas** (§3) van con `X-Atenea-Sujeto: anonimo` y sin permisos, y es la app la que comprueba el token.
  Aquí son `/compartido/<token>` y llegan firmadas así: se acepta esa firma (la cabecera de permisos vacía) y el token es
  la credencial. Sin firma no se atiende nada, ni lo público: solo `/salud`.
- **El dominio es configuración, nunca código** (v0.3): aquí es `ATENEA_ARCHIVOS_URL_PUBLICA`, y no hay ningún dominio
  escrito en el código ni en las pruebas (solo `atenea.ejemplo.com` en los ejemplos).
- **Rutas raras y cabeceras del cliente** (§3): las corta la puerta, no esta app; aquí no se acepta ninguna `X-Atenea-*`
  que no venga firmada, porque sin firma válida no se atiende nada.
- **El cursor es siempre una cadena** (v0.4, §5): `siguiente` es el base64url de un JSON pequeño, en `/archivos`,
  `/buscar`, `/papelera` y `/compartir`, y es lo que se pasa en `?despues=`.
- **`ruta_web`** (v0.4, §7): `/<app>/<ruta>`, con cada tramo codificado. Aquí nunca es `null`: los documentos tienen web.
- **Los ids de los eventos y `Last-Event-ID`** (v0.4, §8): el `id:` de SSE es la secuencia, y se devuelve tal cual para
  seguir donde se quedó. La puerta los junta como `<app>:<id>`; eso es cosa suya.
- **El id de una nota y `ruta_web` nula** (v0.5, §6 y §7): son de la memoria; Archivos da IDs a documentos y siempre tiene
  web, así que no le tocan.
- **Los usos de un `f_…` los da la memoria** (v0.6, §6): `/usos/<id>` contesta `usos: []` con una nota, y las citas
  adoptadas se quedan guardadas esperándola.
- **Los campos de la búsqueda son cadenas** (v0.6, §7): `resumen` es `""` en una coincidencia por el nombre, nunca `null`.
- **Lo grande, por trozos por debajo del tope de la puerta** (v0.6, §5): el trozo por defecto es de 16 MB (25 es el tope de
  la puerta), y un `PUT` de 8 MiB se acepta.

**Lo que sigue sin decir, y cómo se ha resuelto:**

1. **La ruta que se firma** cuando la puerta quita el prefijo: no dice si se firma la de fuera o la de dentro. Se
   aceptan las dos.
2. **Cómo se llama la cabecera del token de idempotencia**: se usa `Idempotency-Key`, que es lo que dice el contrato.
3. **`usos`**: el contrato dice que lo da la memoria, y la web se los pide ahí desde la v0.6 (§6). El `/usos` de Archivos
   sigue devolviendo vacío con una nota (sobra cuando la memoria esté en todas las instalaciones); las citas adoptadas
   quedan guardadas esperándola.
4. **La batería de conformidad** de la puerta (`atenea/paquetes/contrato`) todavía no existe (en `atenea` solo están
   `docs/CONTRATO.md` y `docs/DOMINIO.md`). Mientras tanto:
   - `pruebas/contrato.test.mjs` comprueba el contrato por secciones (114 pruebas en total con las demás).
   - `pruebas/conformidad.mjs` está preparado para pasarla cuando esté: monta el servidor, le pasa
     `ATENEA_ARCHIVOS_URL`, `ATENEA_ARCHIVOS_CLAVE` y `ATENEA_ARCHIVOS_RAIZ`, la lanza y devuelve su resultado.

---

## 11. Pruebas

```bash
cd servidor
npm run pruebas            # node --test (174 pruebas)
npm run pruebas -- --watch # mientras se trabaja
```

Necesitan Node 22.5+ y, para las de PDF, `pdftotext`. Si no está, esa prueba se salta y lo dice (no se da por buena).

Lo que se prueba, por si hay que mirarlo:

| Archivo | Qué |
|---|---|
| `pruebas/indice.test.mjs` | IDs fijos: renombrar, mover, editar, editar y renombrar a la vez, borrar, recuperar, un archivo que se va y vuelve, purgar, reconocer por el contenido, exclusiones, enlaces simbólicos. |
| `pruebas/adopcion.test.mjs` | Adoptar un índice de juguete con el esquema del anterior: ningún ID cambia, las citas llegan, el origen no se toca, los nombres en NFD se respetan, simular no escribe (ni crea el índice), un ID mal formado se rechaza y el informe cuenta lo que de verdad ha pasado. |
| `pruebas/operaciones.test.mjs` | El grupo heredado (con un grupo de verdad distinto del del proceso), mover, copiar, no pisar, la papelera y la recuperación de archivos y carpetas. |
| `pruebas/texto.test.mjs` | PDF, docx, xlsx, OpenDocument, zip, texto, binarios y el resumen de la búsqueda. |
| `pruebas/puerta.test.mjs` | La firma del §4.4 al detalle (también la de lo anónimo, con los permisos vacíos), el desfase, la guarda de firmas de un solo uso y su ventana, los permisos y su jerarquía. |
| `pruebas/enlaces.test.mjs` | Caducidad, un solo uso, revocación, devolver el uso, el token no se guarda, los topes. |
| `pruebas/api.test.mjs` | La API entera por HTTP, con la firma de verdad: enlaces simbólicos, nombres en NFD (leer, descargar y compartir), carpetas movidas y copiadas, 413 sin cortar, 401 antes de leer el cuerpo, el token fuera de la base, la ruta pública por ID, la subida por un enlace público (el cuerpo ya leído, que es lo que firma la puerta, y `guardar` escribiéndolo por el descriptor de la carpeta), la web detrás de la firma (también la de lo anónimo), `/salud` sin el índice y solo con GET o HEAD, `/ver` solo con GET y HEAD, una búsqueda que no para el servidor, `/recientes` paginado y sin exclusiones ni papelera, `DELETE /papelera` con su conteo e idempotencia, y que el listado de un `.zip` dice la ruta del documento y ninguna del servidor. |
| `pruebas/subidas.test.mjs` | 5 MB en flujo, 3 MB por trozos con un corte y reanudación, los límites (también el de un enlace público), un enlace plantado en `.atenea/subidas` (400 y nada de fuera) y que las carpetas privadas del servicio son 0700. |
| `pruebas/contrato.test.mjs` | El contrato por secciones (§3, §4.4, §5, §6, §7, §8), con la firma de un solo uso incluida. |
| `pruebas/carrera.test.mjs` | La carrera entre comprobar y abrir: un proceso aparte cambia el archivo por un enlace simbólico mientras se pide, 250 veces por ruta, y no puede salir el archivo de fuera por `/descargar`, `/leer`, `/buscar` ni por la ruta pública sin firma. Un archivo que se va es un 404, no un 500. |
| `pruebas/carrera-operaciones.test.mjs` | La misma carrera, en las operaciones que escriben: copiar (un archivo y una carpeta), mover, la papelera, recuperar, subir, crear una carpeta, adoptar y escanear, y `/id`. Cada una, una vez sin atacante (tiene que funcionar) y luego muchas con el atacante girando: ni lo de fuera entra en la raíz, ni se escribe o se borra nada fuera, ni el índice se queda con sus datos. |
| `pruebas/espacios.test.mjs` | Configuración y validación de espacios, anti-traversal y enlaces, solo lectura, subida atómica, no contaminación de IDs `f_…`, perfiles por dispositivo y patrones `ignorar` (conservando la carpeta padre con `/*`). |
| `pruebas/perfiles.test.mjs` | Aislamiento de perfiles entre dispositivos, límites de `ignorar`/`solo_lectura`/inactivo en las mutaciones de espacios, protección de ancestros, destinos, subárboles con ignorados u ocultos, rechazo explícito de rutas ocultas sin renombrar, un dispositivo no modifica perfiles ajenos y persistencia tras reiniciar. |
| `pruebas/rutas.test.mjs` | Que `lstatDentro` no siga un enlace (ni dé el tamaño de lo que hay detrás), que un enlace en un tramo de en medio no se abra ni se mire, que dos formas del mismo nombre en una carpeta den siempre la misma respuesta, y que abrir y cerrar carpetas mil veces no deje descriptores abiertos. |
| `pruebas/fallos.test.mjs` | Que un `ENOENT` es un 404 del contrato y no un 500 con su traza, que lo que sí es un fallo del servidor se apunta, que una respuesta empezada se corta en vez de dejar al cliente esperando, y que devolver el uso de un enlace con el índice ya cerrado no rompe. |
| `pruebas/humo.test.mjs` | Que arranca de verdad (`/salud`, 401 sin firma, parar) y que git no se está tragando ningún fichero del servidor. |
| `pruebas/web.test.mjs` | La web: los estáticos (con su nombre codificado y sin enlaces simbólicos), el `<base>` y el `<meta>` de lo que se sabe de la ruta, la vista previa (y que SVG y HTML no se sirven en línea), la página del enlace en su ruta canónica y por el ID del documento, el 404 de un estático que falta, la CSP (también la de la vista previa, con el marco abierto a la propia web) y lo que no es de la web. |

---

## 12. Licencia

AGPL-3.0. Ver [`LICENSE`](../LICENSE).
