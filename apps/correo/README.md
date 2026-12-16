# Atenea · Correo

La aplicación de correo de [Atenea](https://github.com/PabloPC05/atenea): todas tus cuentas en una bandeja, con una copia local
sincronizada en tu servidor; apps para iPhone y Mac (SwiftUI) y web.

Cumple el [contrato común de Atenea](https://github.com/PabloPC05/atenea/blob/main/docs/CONTRATO.md). Licencia: AGPL-3.0.

> En desarrollo (fase 1: el servidor y la web).

## Qué hay

`servidor/` es el servidor: Node 22, **sin dependencias**, con la base que trae Node (`node:sqlite`).

- **Cuentas para cualquiera**: IMAP/SMTP con contraseña de aplicación (con presets para iCloud, Gmail y Microsoft), Gmail y Google
  Workspace por OAuth y Microsoft 365 por OAuth. Alta, prueba, autorización y baja por la API.
- **Una copia local** de todo, con búsqueda, hilos, adjuntos y carpetas, para que la bandeja no dependa de que el proveedor conteste.
- **Envíos con red**: retenidos unos segundos (configurable) para poder deshacerlos. Un envío que pudo llegar al proveedor **no se
  reenvía nunca solo**: se busca en Enviados por su `Message-ID` (varias veces: la copia tarda) y, si no aparece, se queda dudoso
  hasta que su dueño decide reenviarlo o descartarlo. El proveedor diciendo `250` se apunta antes de nada, así que una caída después
  no lo manda otra vez.
- **Borradores con versiones**: una edición vieja no pisa una nueva, y avisa si se envió o se borró en otro sitio.
- **Los IDs del contrato** (`c_…`, del `Message-ID`, fijos), la búsqueda, los eventos y `resolver`/`usos`.
- **La cuota de Gmail** con cuidado: se queda con una décima parte, espera cuando Google dice que pare y no vuelve a los 15 s. Si la
  primera sincronización no cabe, no se apunta el `historyId` a propósito y `/salud` lo cuenta.
- **Modo solo lectura**, que cubre también las carpetas y la sincronización a la fuerza.

`web/` es la web: Preact y TypeScript, construida con Vite, servida por el mismo servidor en `/correo/` detrás de la puerta (el
servidor no sabe de dominios: usa `X-Atenea-Ruta-Original`, contrato §3).

- **La bandeja de todas las cuentas**, con los colores de cada una, búsqueda (con quién manda cada correo), una fila por conversación
  con su contador y paginación al bajar. En el móvil, una sola línea de cabecera, «Escribir» flotante y las carpetas en un panel.
- **Leer con el HTML de verdad y con su estilo**, pero sin que el correo pueda hacer nada: `DOMPurify`, un `iframe` con `sandbox`
  (sin scripts, formularios, ventanas ni navegación) y una CSP propia; el CSS del correo pasa por un filtro propio
  (`web/src/modelo/css-correo.ts`: nada que pida algo de fuera, nada de `position: fixed`) y se pone por el CSSOM, así que la CSP de
  la suite (`style-src 'self'`) no se afloja. El marco se ajusta al alto del correo, y uno ancho se encoge para caber. Las imágenes
  remotas no se piden hasta que se dice, y los enlaces se abren fuera con `rel="noopener noreferrer"`.
- **Escribir, responder, responder a todos y reenviar**, con borradores que se guardan solos con su versión y envíos con su
  retención, su cuenta atrás y su «deshacer».
- **Cuentas, reglas y envíos sin confirmar**, y los eventos en vivo por SSE.
- **Claro y oscuro**, teclado (`j`/`k`/`x`/Intro/`c`/`/`/`?`/`Esc`) y móvil: en pantallas estrechas el lateral empieza plegado.

## Probarlo

```sh
cd servidor
node --test prueba/*.test.mjs          # todo contra juguetes en 127.0.0.1: nada real

cd web
npm ci
npm run pruebas                       # unitarias (vitest, jsdom)
npm run build                         # dist/ (lo que sirve el servidor)
npm run pruebas:e2e                   # de punta a punta (Playwright, contra el juguete del puerto 8799)
npm run pruebas:hostil                 # el banco de correos hostiles contra el marco del correo (Chromium, ver abajo)
npm run pruebas:origenes               # dos dominios, con la puerta de verdad, Caddy y Archivos (ver abajo)
```

`pruebas:hostil` es el ataque al marco en el que se ve el HTML de un correo (`sandbox="allow-same-origin"`, sin scripts, y el filtro
propio de CSS): unos 185 correos hostiles (CSS disfrazado, at-reglas y propiedades nuevas, `:visited`, SVG, MathML, mutaciones de HTML,
`meta refresh`, `base`, formularios, enlaces con `target`…) se abren en la web de verdad y se toca todo lo de dentro. Se comprueba que no
corre nada, que no sale ninguna petición (ni siquiera sin la CSP, en una página sin política), que la página de fuera queda igual y que el
CSS que le llega al marco, mirado con el propio motor, no trae nada que no debía. El banco está en `web/pruebas/hostil/corpus.ts`.

`pruebas:origenes` monta de verdad el contrato v0.7: Chromium con una passkey virtual, Caddy con `panel.localhost` (la web, con otra web
de juguete en `/` y la puerta en `/atenea/`) y `nube.localhost` (la API), la puerta de verdad, este servidor y el de Archivos. Hace
falta la puerta (`atenea`, con `npm ci && npm run build`) y `atenea-archivos` (con su web construida) clonados, y Caddy:

```sh
ATENEA_PUERTA_DIR=/ruta/a/atenea ATENEA_ARCHIVOS_DIR=/ruta/a/atenea-archivos ATENEA_CADDY=/ruta/a/caddy npm run pruebas:origenes
```

Sin esas variables, la prueba se salta diciendo qué falta. Todo va por `127.0.0.1` con puertos que pide al sistema.

Los juguetes (Gmail, IMAP, SMTP y la puerta) están en `servidor/prueba/` y `web/pruebas/e2e/juguete/`. No se habla con ningún
proveedor de verdad, ni en desarrollo ni en las pruebas (contrato §11).

Si el sistema no tiene las bibliotecas que pide el Chromium de Playwright en la ruta de siempre (en NixOS pasa), se le pasan solo a
él:

```sh
ATENEA_PRUEBAS_LD_LIBRARY_PATH=/nix/store/…-glib-2.88.3/lib:/nix/store/… npm run pruebas:e2e
```

Las capturas del PR se rehacen con `npm run capturas` (escritorio y móvil, claro y oscuro) y quedan en `web/capturas/`.

## Arrancarlo

Hace falta Node 22.5 o más y la clave que comparte con la puerta de Atenea:

```sh
cd servidor
ATENEA_CORREO_DATOS=/tmp/correo ATENEA_CLAVE_PUERTA=/tmp/correo/secretos/clave-puerta node servidor.mjs
```

Escucha en `127.0.0.1:8791` y solo acepta peticiones firmadas por la puerta. Todo lo demás (variables, systemd, Docker, NixOS,
copias de seguridad) está en [`docs/INSTALACION.md`](docs/INSTALACION.md).

## Documentación

| Documento | Qué hay |
|---|---|
| [`docs/API.md`](docs/API.md) | todas las rutas y acciones, los permisos, la paginación, la idempotencia y lo que cambia respecto al prototipo |
| [`docs/CONFORMIDAD.md`](docs/CONFORMIDAD.md) | cómo se comprueba que cumple el contrato y cómo se pasará la batería de la puerta |
| [`docs/AUTORIZACION-GOOGLE.md`](docs/AUTORIZACION-GOOGLE.md) | crear el cliente OAuth de Google paso a paso |
| [`docs/AUTORIZACION-MICROSOFT.md`](docs/AUTORIZACION-MICROSOFT.md) | lo mismo para Microsoft 365 |
| [`docs/INSTALACION.md`](docs/INSTALACION.md) | variables, carpetas, secretos, systemd, Docker, NixOS y copias |

## Desplegarlo

- **Docker**: `docker build -t atenea-correo .` (el `Dockerfile` de la raíz).
- **NixOS**: `nixosModules.default` (`servidor` como paquete `default`), con los datos en `/var/lib/atenea-correo` y los secretos en
  archivos. El paquete lleva la web construida (`nixos/paquete.nix`, con `buildNpmPackage`) y el servicio la sirve en `/correo/` sin
  configurar nada; `services.atenea-correo.web = null` deja la instalación sin web.

En los dos casos el puerto se queda en `127.0.0.1`: la que habla con las apps es la puerta, no este servidor.

## Estructura

```
servidor/
├── servidor.mjs        el servicio: configuración, relojes y arranque
├── api.mjs             las rutas del contrato (firma, permisos, límites)
├── puerta.mjs          la firma de la puerta (§4.4)
├── motor.mjs           las acciones del prototipo y las de la API
├── almacen.mjs         la copia local (SQLite) y sus migraciones
├── sincronizador.mjs   Gmail e IMAP: la ventana inicial, el incremental y la cuota
├── conectores.mjs      IMAP, SMTP y Gmail
├── cuentas.mjs / cuentas-api.mjs / oauth.mjs / credenciales.mjs
├── mime.mjs / ids.mjs / permisos.mjs / memoria.mjs / cuota.mjs
├── imap.mjs / smtp.mjs / gmail.mjs
├── web.mjs             la web construida (rutas con base, CSP y 404)
└── prueba/             los juguetes y las pruebas

web/
├── src/                la web: api/, estado/, modelo/, componentes/, vistas/
├── pruebas/            unitarias (vitest) y de punta a punta (Playwright)
├── capturas/           las capturas del PR (escritorio y móvil, claro y oscuro)
└── dist/               lo construido (`npm run build`); no se guarda en el repo

nixos/
├── default.nix         el módulo de NixOS: el servicio, su usuario y los secretos por archivo
└── paquete.nix         el paquete: el servidor y la web construida con `buildNpmPackage`
```

Arriba, la API. La web va al lado (`web.mjs` la sirve cuando hay `dist`), y los documentos se despliegan en la puerta.
