# Atenea · Correo

La aplicación de correo de [Atenea](https://github.com/PabloPC05/atenea): todas tus cuentas en una bandeja, con una copia local
sincronizada en tu servidor; apps para iPhone y Mac (SwiftUI) y web.

Cumple el [contrato común de Atenea](https://github.com/PabloPC05/atenea/blob/main/docs/CONTRATO.md). Licencia: AGPL-3.0.

> En desarrollo (fase 1: el servidor).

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

## Probarlo

```sh
cd servidor
node --test prueba/*.test.mjs          # todo contra juguetes en 127.0.0.1: nada real
```

Los juguetes (Gmail, IMAP, SMTP) están en `servidor/prueba/`. No se habla con ningún proveedor de verdad, ni en desarrollo ni en las
pruebas (contrato §11).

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
  archivos.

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
└── prueba/             los juguetes y las pruebas
```

Los documentos se despliegan en la puerta; aquí solo se sirve la API.
