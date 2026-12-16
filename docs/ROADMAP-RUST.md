# Hoja de ruta: de Node a un único workspace de Rust

Por qué, hacia dónde y en qué orden mover las piezas de Atenea de Node a Rust, sin romper nada de lo que ya funciona ni perder
datos. El contrato sigue siendo [CONTRATO.md](CONTRATO.md); esto solo cambia el **runtime** de cada pieza.

## Por qué

- **Un solo proceso por pieza, de verdad**: hoy el servidor de correo son varios `.mjs` que comparten un proceso; en Rust, un binario
  con un scheduler que aprovecha todos los núcleos (los servidores son intensivos en CPU: descodificar MIME, indexar FTS, firmar).
- **Menos superficie**: una dependencia de npm es un árbol de cientos de paquetes; en Rust, el `Cargo.toml` dice exactamente qué se
  usa. Para una suite autoalojada, menos dependencias es menos mantenimiento y menos riesgo.
- **Tipos compartidos de verdad**: el contrato (`c_…`, `f_…`, la firma, el SSE) como un crate, no como un README y tres
  implementaciones a mano en cada lenguaje.

## Arquitectura objetivo

Un único **Cargo workspace** con un crate por pieza y `crates/contrato` como núcleo compartido:

```
Cargo.toml                     # [workspace] con todos los crates
crates/
  contrato/                    # lo común, sin dependencias pesadas
    src/
      ids.rs                   # f_ (8 base32), c_ (12 base32), rutas de notas; y sus citas
      firma.rs                 # HMAC-SHA256 en hex, cabeceras X-Atenea-*, rechazo de repeticiones
      sse.rs                   # { tipo, id, fecha, datos } y Last-Event-ID
      tipos.rs                 # Resultado de buscar, quién llama, permisos, errores { codigo, mensaje }
      citas.rs                 # [doc: …], [correo: …], [[nota]]
  puerta/                      # la puerta (hoy puerta/)
  correo/                      # el servidor de correo (hoy apps/correo/servidor)
  archivos/                    # el servidor de archivos (hoy apps/archivos/servidor)
  memoria/                     # la memoria (hoy apps/memoria/src)
  cli/                         # el comando atenea y el MCP (hoy cli/)
```

`crates/contrato` es lo que hoy viven `paquetes/contrato` (Node) y las cabeceras que cada servidor implementa a mano. Se porta tal
cual el contrato, sin cambios de comportamiento:

- **IDs**: `f_` + 8 caracteres base32 en minúscula (fijo aunque el archivo se mueva o renombre); `c_` + 12 base32 en minúscula
  (derivado del `Message-ID` normalizado); una nota es su ruta. Las citas: `[doc: f_7k2m9xqa · Carpeta/archivo.pdf]`,
  `[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Asunto»]`, `[[nota]]`.
- **Firma** (§4.4): `HMAC-SHA256(clave, "<método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>")` en
  hex, con la ventana de 30 s y el rechazo de firmas ya aceptadas (60 s). El crate da el verificador y el generador.
- **SSE** (§8): el mismo formato de evento y la misma disciplina de `Last-Event-ID`, para que la puerta siga juntándolos sin
  enterarse de quién los emite.
- **Tipos**: los tipos del contrato (resultado de buscar, `quien`, permisos, errores) como structs con `serde`, para serializar
  exactamente lo que hoy se escribe a mano.

Las webs (Vite + React) y las apps de Apple (SwiftUI + `AteneaKit`) **no se mueven**: hablan con la API por el contrato, no con el
runtime. Un servidor en Rust es invisible para ellas.

## Orden de migración

De menos a más riesgo, para que cada paso se valide contra lo anterior y nada quede roto por partes:

1. **`cli`** (el comando `atenea` y el MCP). Es un cliente: habla con la puerta por HTTPS, no guarda estado. Es el terreno más
   seguro para fijar el estilo del workspace, el manejo de errores y `crates/contrato` (firmas, IDs, tipos) antes de tocarlo en un
   servidor. Ya no hay que depender de que Node quite los tipos de TypeScript solo.
2. **`apps/memoria`**. Es el servidor más autocontenido (notas en Markdown sobre git, un índice SQLite) y el que menos habla con
   terceros. Sirve para fijar el patrón de «servidor que firma comprobaciones y emite SSE» con un ejemplo pequeño.
3. **`apps/archivos`**. Misma forma (índice SQLite con IDs fijos, enlaces, subidas por trozos), ya con un patrón probado en memoria.
4. **`puerta`**. El corazón: passkeys (WebAuthn), dispositivos, reparto, agregación de búsqueda y de eventos, avisos APNs. Se deja
   para cuando el resto ya funciona, porque todo lo demás se prueba contra ella.
5. **`apps/correo`**. Lo más grande y con más aristas (IMAP/SMTP, Gmail, Microsoft 365, MIME, IDLE, el almacén con FTS5). Va al
   final, cuando el workspace y la puerta ya están rodados.

En todo momento coexisten piezas en Node y en Rust: la puerta reparte por prefijo (§3) y no le importa en qué lenguaje corre cada
app. Una pieza se sustituye de una en una, en su carpeta, sin mover a las demás.

## SQLite compatible en binario: cero migración de datos

Los datos de las apps viven en SQLite y **no se migran al cambiar de runtime**. El esquema de hoy (que ya usan
`apps/correo/servidor/almacen.mjs`, `apps/archivos/servidor/src/indice/` y `apps/memoria`) se mantiene byte a byte cuando la pieza
pasa a `rusqlite`:

- **Mismo formato de archivo**: `node:sqlite` y `rusqlite` son envoltorios de la misma librería SQLite. Un archivo escrito por uno
  lo abre el otro sin conversión. Se fija una versión mínima de SQLite (con FTS5 y, si toca, JSON1) en ambos lados.
- **Mismas claves de texto**: `TEXT` con collation y el mismo `PRAGMA` de codificación (UTF-8). Nada de tipos exóticos: las fechas,
  como hoy, en ISO 8601 UTC o epoch ms, y los cuerpos, en `BLOB` (compresión con `zlib`/`zstd` ya aplicada en el propio byte array).
- **Misma semántica de escritura**: el `user_version` y la tabla de `MIGRACIONES` son el contrato del esquema, no del lenguaje. La
  secuencia de `PRAGMA` (WAL, `synchronous`, `journal_size_limit`, `cache_size`, `incremental_vacuum`) se reproduce tal cual en
  `rusqlite`.
- **Prueba de ida y vuelta**: antes de dar una pieza por migrada, se abre su base escrita por Node con `rusqlite` (y al revés) y se
  comparan los resultados de las mismas consultas. Es la puerta que demuestra «cero migración», no una promesa.

El plan de `apps/correo` en concreto (partición vertical de cuerpos, FTS5, compresión, mantenimiento) está pensado para que el
esquema resultante sea directamente el que `rusqlite` leerá; ver `apps/correo/servidor/almacen.mjs`.

## Puertas obligatorias antes de sustituir cada servicio en NixOS

Ningún servicio se cambia en la instalación de `servidor` hasta pasar **todas** estas puertas, en este orden:

1. **Suite de conformidad** (`paquetes/contrato`): la batería de pruebas que ya hoy comprueba IDs, firmas, SSE, citas y
   comportamiento de la API. La pieza en Rust la pasa contra los mismos juguetes que la pieza en Node.
2. **Verificación diferencial** con [`erkamyaman/rust-anything`](https://github.com/erkamyaman/rust-anything): el servicio de
   referencia en Node es sobre el que se capturan las trazas (`app capture`, guarda lo que responde); la pieza nueva en Rust
   recibe el tráfico en sombra (`app shadow`, misma entrada, y sus respuestas se comparan con las de Node) y se verifica con
   `app replay` (se repiten escenarios guardados) y `gate` (solo pasa si las dos coinciden). Con esto, «igual que antes» deja de ser
   una opinión y pasa a ser una comprobación automática.
3. **`cargo clippy -- -D warnings`** limpio: ningún aviso se cuela en una pieza que va a sustituir a otra que ya funciona.
4. **Skills de idioma**: [`rewrite-rs/skills`](https://github.com/rewrite-rs/skills) (o `BeautifulRust`) para que el código siga las
   convenciones del idioma, como hoy sigue las de Node.

Solo cuando las cuatro están en verde se toca el `nixosModules.<pieza>` y el servicio que apunta a `servidor`. La pieza en Node no se
borra al sustituirla: queda hasta que la de Rust lleva un tiempo en producción sin sorpresas (los binarios viejos no estorban).

## Build en Nix para `servidor` (servidor casero modesto x86_64)

`servidor` es un servidor casero modesto x86_64 con disco limitado: compilar Rust ahí (en especial la puerta y correo, con `ring`, `rustls` y el
ecosistema de `axum`/`tokio`) satura la CPU y el disco sin necesidad.

- **`crane`** para la caché incremental: cada crate es una derivación de `crane` y la caché de Nix evita recompilar lo que no cambió.
  Con `nix develop`, el desarrollo local aprovecha la misma caché.
- **Binarios precompilados en CI/Mac**: lo normal es compilar en un runner (GitHub Actions con caché de `sccache`/`crane`) o en el
  Mac, y que `servidor` solo **sustituya binarios** (`nix build` contra una caché, o descargando el artefacto de la release). `servidor`
  nunca compila Rust si no es estrictamente necesario.
- **Un solo flake, dos caminos**: `nix build .#correo` usa la caché si existe; el `nixosModules` sigue siendo el mismo. El paquete
  de Rust es transparente para la instalación: cambia el binario, no la configuración.

Con esto, la migración no requiere más disco ni más CPU en el servidor de lo que ya usa hoy.
