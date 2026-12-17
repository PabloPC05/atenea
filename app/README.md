# App multiplataforma de Atenea (Tauri v2)

Una sola app para **escritorio (macOS, Linux, Windows)** y **móvil (iOS, Android)**: interfaz
React + TypeScript + Vite compartida y núcleo local-first en Rust (`atenea-cliente`) con caché
SQLite, correo, archivos/espacios y sincronización selectiva por espacios.

```
app/
  src/                  interfaz React/TypeScript (responsive: barra lateral / barra inferior)
  src-tauri/            cáscara Tauri v2, configuración, permisos y comandos tipados
    src/lib.rs          comandos: emparejar, correo_*, archivos_*, espacios_*, sync_*
    src/main.rs         arranque de escritorio
    tauri.conf.json     identificador genérico com.ejemplo.atenea
    capabilities/       permisos de la ventana principal
  dist/                 build de Vite (ignorado por git)
```

El núcleo que usan tanto esta app como el binario headless `atenea-sync` vive en la raíz del repo:
`crates/contrato` (contrato v0.7) y `crates/cliente` (cliente HTTPS con `reqwest` + rustls, caché
SQLite con `rusqlite`, planificador y ejecutor de sincronización). No se habla con las apps de
Atenea directamente: todo pasa por la puerta con `Authorization: Bearer <clave>`.

## Requisitos

- **Node.js 22+** y **npm**.
- **Rust estable** (edición 2021; probado con 1.95) y **Cargo**.
- **Tauri CLI v2**: viene en `devDependencies` (`@tauri-apps/cli`), se usa con `npm run tauri`.
- **Linux**: `pkg-config`, `gtk3`, `webkitgtk_4_1`, `libsoup_3` y un compilador C.
  - Debian/Ubuntu: `build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev`.
  - Nix (sin tocar el sistema):
    ```sh
    nix-shell -p rustc cargo nodejs npm pkg-config gtk3 webkitgtk_4_1 libsoup_3
    ```
- **macOS**: Xcode Command Line Tools (`xcode-select --install`).
- **Windows**: Microsoft C++ Build Tools y WebView2 (incluido en Windows 10/11 actuales).

## Escritorio

```sh
cd app
npm install --no-audit --no-fund
npm run tauri dev        # desarrollo con recarga de la interfaz
npm run tauri build      # instaladores/paketes para el sistema actual
```

Comprobaciones útiles:

```sh
npm run build                                # tsc --noEmit + vite build
npm test                                     # Vitest (formato, tema, archivos, App)
cargo check --manifest-path app/src-tauri/Cargo.toml
```

El workspace Rust de la raíz **excluye** `app/src-tauri` para que `cargo test --workspace` funcione
en máquinas headless sin GTK/WebKitGTK; la app se comprueba aparte con el comando anterior.

### Uso de la app

1. **Dispositivo**: escribe la dirección de la API (`https://atenea.ejemplo.com`), el código de 8
   caracteres que da la puerta y un nombre; la clave se guarda en la caché local con permisos 0600.
2. **Correo**: cuentas, carpetas, lista de correos, lector seguro (texto plano y HTML aislado en
   `iframe` con `sandbox=""`, sin scripts), redactor, responder, destacar y mandar a la papelera.
3. **Archivos y Espacios**: selector Bóveda/Espacios (con fallback limpio si el servidor aún no
   expone `/espacios`), navegación por carpetas, subida, descarga, creación de carpetas, mover,
   borrar y enlaces para compartir. En un espacio usa sus rutas propias (`/espacios/:espacio/listar`,
   `.../descargar`, `.../subir`, `.../carpeta`, `.../mover`, `.../borrar`); en la Bóveda, las de
   siempre (`/archivos`, `/descargar`, `/subir`, `/carpetas`, `/mover`, `/papelera`).
4. **Sincronización**: perfiles con carpeta local, espacio y reglas de exclusión (una por línea,
   estilo `.stignore`; `/*/codigo/*` ignora el interior de `codigo` preservando la carpeta padre).
   Dry-run para ver el plan y sincronización real con detección de conflictos (se guarda una copia
   local `.sync-conflict-*` sin destruir datos y se señalan los conflictos dentro de `.git`).

Los perfiles se guardan en la caché SQLite de la app y, si el servidor expone
`PUT /api/v1/archivos/sync/perfiles/:dispositivoId`, también allí (con `espacio`, `activo`,
`ignorar` y `solo_lectura`); si no existe ese endpoint se guardan solo en el dispositivo y se avisa.

## iOS

Hace falta macOS con Xcode y los objetivos de Rust:

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
cd app
npm install --no-audit --no-fund
npm run tauri ios init       # una vez: genera el proyecto Xcode
npm run tauri ios dev        # simulador/dispositivo en desarrollo
npm run tauri ios build      # compilar para iOS
```

`app/src-tauri/src/lib.rs` lleva `#[cfg_attr(mobile, tauri::mobile_entry_point)]`, así que el mismo
código sirve para iOS y Android.

## Android

Hace falta Android Studio con SDK y NDK, `JAVA_HOME` y `ANDROID_HOME` (o `NDK_HOME`) y:

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
cd app
npm install --no-audit --no-fund
npm run tauri android init   # una vez: genera el proyecto Android
npm run tauri android dev
npm run tauri android build
```

Si vas a empaquetar iconos nativos (`.icns`, `.ico`, densidades de Android) puedes regenerarlos a
partir de `src-tauri/icons/icon.png` con `npm run tauri icon src-tauri/icons/icon.png`.

## `atenea-sync`: máquinas headless y servidores de desarrollo

Para Linux/macOS/Windows sin interfaz gráfica (un servidor casero, un contenedor o un equipo de
desarrollo) está el binario `atenea-sync`, que usa el mismo motor de sincronización:

```sh
cargo build -p atenea-cliente --bin atenea-sync --release
# binario en target/release/atenea-sync (o atenea-sync.exe en Windows)
```

Configuración en `~/.config/atenea-sync/config.toml` (en Windows bajo `%USERPROFILE%\.config\atenea-sync`;
se puede cambiar con `ATENEA_SYNC_CONFIG_DIR`). La clave se guarda en
`~/.config/atenea-sync/clave` con permisos **0600**; si el archivo lo puede leer más gente, el
comando se niega a usarlo. El estado de sincronización va en SQLite en
`~/.local/state/atenea-sync/estado.sqlite` (o `ATENEA_SYNC_STATE_DIR`).

```sh
# 1. Emparejar (el código se normaliza como dice el contrato)
atenea-sync emparejar --servidor https://atenea.ejemplo.com --codigo ABCD-2345 --nombre servidor-casero

# 2. Ver estado y quién es el dispositivo
atenea-sync estado

# 3. Planificar sin tocar nada y sincronizar
atenea-sync sincronizar --simular
atenea-sync sincronizar
atenea-sync sincronizar --perfil documentos --continuo --intervalo 60
```

Ejemplo de `config.toml` genérico (los perfiles también se pueden crear desde la app):

```toml
servidor = "https://atenea.ejemplo.com"
intervalo_segundos = 30

[dispositivo]
id = "disp_ejemplo"
nombre = "servidor-casero"
tipo = "dispositivo"
permisos = "leer,enviar,gestionar"

[[perfiles]]
id = "perfil-documentos"
nombre = "Documentos"
espacio = "boveda"          # o el id de un espacio (p. ej. e_proyectos)
carpeta = "/srv/documentos"
ignorar = ["node_modules", "target", ".venv"]

[[perfiles]]
id = "perfil-proyectos"
nombre = "Proyectos"
espacio = "e_proyectos"
carpeta = "/srv/proyectos"
ignorar = ["/*/codigo/*"]
```

Con `--simular` se enseña el plan (descargar, subir, conflictos y avisos) sin modificar archivos ni
el servidor. En modo real, los conflictos conservan la copia local como
`<nombre>.sync-conflict-<fecha>-<dispositivo>.<ext>` y dejan la versión del servidor en la ruta
original, señalando si el conflicto cae dentro de `.git`.

## Pruebas

```sh
# En la raíz del repo
cargo test --workspace
# Si el host tiene GTK/WebKitGTK (o con nix-shell como arriba)
cargo check --manifest-path app/src-tauri/Cargo.toml
# En app/
npm run build && npm test
```

Las pruebas de `crates/cliente/tests/` levantan un servidor HTTP de juguete en `127.0.0.1` y
prueban emparejamiento, correo, archivos, espacios/perfiles con fallback, sincronización selectiva
(`/*/codigo/*` frente a `/*/documentacion/*`), preservación de la carpeta padre y conflictos
(incluidos los de `.git`).
