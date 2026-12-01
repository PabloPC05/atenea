# El comando `atenea`

Un solo comando para que una persona o un agente use **toda** la suite Atenea: buscar, leer, correo, archivos y memoria.
Habla **solo con la puerta**, por HTTPS, con la clave de un agente (contrato §4.3). No hay otra puerta, ni otra clave, ni
llamadas a las apps por su cuenta.

```
$ atenea buscar "factura noviembre" --en correo,archivos
c_3hq8z0v2k1ma · 2026-11-26 · correo · Factura de noviembre — Hola Ana: Te paso la factura…
f_7k2m9xqa · 2026-11-26 · documento · factura-noviembre.pdf — Facturas

$ atenea citar f_7k2m9xqa
[doc: f_7k2m9xqa · Facturas/factura-noviembre.pdf]
```

- Sin dependencias: solo Node (22.18 o posterior, que quita los tipos de TypeScript solo) y su biblioteca estándar.
- Salida compacta: **una línea por elemento**, para leerla tú o para que la lea un agente.
- Lo que escribe se puede **simular** (`--simular`), lo que borra o sale fuera **se confirma** (`--si`), y las escrituras
  llevan `Idempotency-Key` (contrato §5).
- Códigos de salida para todo, para que un agente sepa qué ha pasado sin leer el mensaje.

## Instalar

```sh
npm install -g ./comando          # deja `atenea` en el PATH
# o, sin instalar nada:
node comando/bin/atenea --help
```

Hace falta Node 22.18 o posterior. En Nix, el paquete del repo expone `atenea` (ver `../instalacion/README.md`).

## Configurar

| Variable | Qué es |
|---|---|
| `ATENEA_URL` | **Obligatoria.** La dirección de tu puerta: `https://atenea.ejemplo.com`. Solo se admite `http://` en tu propia máquina (`127.0.0.1`), o con `ATENEA_PERMITIR_HTTP=1` para pruebas. |
| `ATENEA_CLAVE` | La clave del agente. Cómoda para agentes en un contenedor, pero lo suyo es el archivo. |
| `ATENEA_CLAVE_ARCHIVO` | Un archivo con la clave, si no está en `~/.config/atenea/clave` (también tiene que estar en 0600). |
| `ATENEA_CA` | Un archivo con el certificado de tu instalación, si la CA no es la del sistema (Caddy con su CA interna, por ejemplo). |
| `ATENEA_PLAZO` | Plazo de cada petición en milisegundos (por defecto 10000). |
| `ATENEA_PERMITIR_HTTP` | `1` para hablar sin TLS con una puerta de pruebas. |

Por defecto la clave se lee de `~/.config/atenea/clave` (o `$XDG_CONFIG_HOME/atenea/clave`), y **tiene que estar en 0600**:
si la puede leer más gente, el comando no la usa y lo dice (`chmod 600 ...`). La comprobación vale igual si la das en
`ATENEA_CLAVE_ARCHIVO`: no se salta por decir la ruta a mano.

Para conseguir la clave: en la web, el dueño crea un dispositivo **de tipo agente** con sus permisos y la puerta da la clave
una sola vez (contrato §4.2 y §4.3). Se guarda así:

```sh
mkdir -p ~/.config/atenea
umask 077
printf '%s\n' 'la-clave-que-dio-la-puerta' > ~/.config/atenea/clave
chmod 600 ~/.config/atenea/clave
```

## Órdenes

```
atenea buscar <texto…> [--en correo,archivos,memoria] [--limite N] [--json]     N: de 1 a 200 (§5)
atenea leer <f_… | c_… | nota>       la ficha y, debajo, el texto
atenea usos <f_… | c_…>              qué notas citan ese documento o correo
atenea citar <f_… | c_… | nota>      la cita lista para pegar en la memoria (contrato §6)
atenea permisos                      quién es esta clave y qué puede
atenea salud                         si la puerta está en pie (no hace falta clave)

atenea correo   listar · leer · enviar · responder · reenviar · marcar · mover · borrar
atenea archivos listar · leer · id · ruta · subir · mover · borrar · compartir · carpetas · carpeta
atenea memoria  listar · leer · buscar · escribir · anexar · mover · borrar
```

`atenea <orden> --help` cuenta el uso, el permiso que pide y sus opciones. `atenea correo --help` cuenta las de un grupo.
Los nombres en inglés (`search`, `read`, `send`, `delete`…) valen como alias.

Ejemplos:

```sh
atenea buscar "presupuesto" --en archivos --limite 5
atenea leer f_3p8n2wqz --json
atenea correo listar --carpeta entrada --limite 10
atenea correo enviar --para ana@ejemplo.com --asunto "Hola" --texto - --si < cuerpo.txt
atenea archivos subir ./informe.pdf --a Facturas            # pide permiso gestionar
atenea archivos compartir f_7k2m9xqa --horas 48 --si
atenea memoria escribir temas/cafe.md --texto - --json < nota.md
```

## Límites

- **`--limite`, de 1 a 200** (contrato §5). Por encima o por debajo es un error de uso (2): lo comprueban el comando y la
  herramienta del MCP, no solo el esquema JSON.
- **Una respuesta de más de 32 MiB se corta** con un mensaje y el código 1: una puerta comprometida o un error de una app no
  se comen la memoria del agente.
- **Una subida de más de 32 MiB no se manda** (código 2): el archivo va entero en una petición, en `contenido_base64`. Si la
  app tiene un tope menor, lo dirá con un 413. El tamaño se mira **antes de leer**: un archivo que ya se sabe que no cabe no
  se trae a memoria, y por la entrada estándar se lee por trozos y se corta en cuanto pasa del tope (sin esperar a que se
  cierre).
- Lo que se sube por la **entrada estándar** (`archivos subir -`) viaja byte a byte, sin pasar por texto: un PNG, un zip o un
  PDF llegan igual que por archivo.

## Salida

- **Compacta** (por defecto): una línea por elemento, campos separados por `·` y los que falten no aparecen:
  `id · fecha · tipo · título — resumen`. Lo que no es un elemento (una escritura) sale en una línea:
  `enviado · c_…`, `movido · c_… → archivo`, `compartido · https://… · caduca 2026-12-08`.
- **`--json`**: la respuesta entera de la puerta, tal cual (o el objeto que se monta al buscar en varias partes).
- Los avisos van por **stderr** (una parte que no contestó, un permiso que falta) y el resultado por **stdout**.

## Códigos de salida

| Código | Qué significa |
|---|---|
| 0 | Bien. |
| 1 | La puerta contestó con un error que no es de permiso, de red ni de uso (400, 409, 413, 500…). |
| 2 | Mal los argumentos: opción desconocida, falta el texto o el destino. |
| 3 | Falta configuración: `ATENEA_URL`, la clave, el archivo de la CA, permisos del archivo de la clave. |
| 4 | 401: la clave no vale (revocada, caducada o mal copiada). |
| 5 | 403: la clave no tiene el permiso que pide la orden. |
| 6 | 404: no existe lo que se pide. |
| 7 | No se pudo hablar con la puerta: sin conexión, TLS, plazo agotado. |
| 8 | Hacía falta `--si` y no estaba: **no se hizo nada**. |
| 9 | 429: demasiadas peticiones. |

## Permisos (contrato §4.4)

`gestionar` incluye `enviar`, y `enviar` incluye `leer`.

| Permiso | Órdenes |
|---|---|
| ninguno | `salud` (no hace falta clave) y `permisos` (contesta a cualquier clave válida). |
| `leer` | `buscar`, `leer`, `usos`, `citar`, todos los `listar` y `buscar` de cada grupo, `archivos id`, `archivos ruta`, `archivos carpetas`. |
| `enviar` | `correo enviar`, `correo responder`, `correo reenviar`, `archivos compartir`. |
| `gestionar` | `correo marcar`, `correo mover`, `correo borrar`, `archivos subir`, `archivos mover`, `archivos borrar`, `archivos carpeta`, `memoria escribir`, `memoria anexar`, `memoria mover`, `memoria borrar`. |

El comando pregunta a la puerta qué permisos tiene la clave (`GET /api/v1/agentes/yo`) y, si no los tiene, falla con 5 **sin
mandar la petición**. Si la puerta no sabe decirlo, manda la petición y decide el 403 de la puerta.

`--si` hace falta en lo destructivo (`correo borrar`, `archivos borrar`, `memoria borrar`) y en lo que sale fuera
(`correo enviar`, `correo responder`, `correo reenviar`, `archivos compartir`). `--simular` no manda nada y enseña la
petición.

## Lo que el comando espera de la puerta y de las apps

El contrato fija la puerta (§3), la autenticación (§4), las convenciones (§5), los IDs y las citas (§6) y la búsqueda (§7).
Estas son las rutas que usa el comando; **las que no están en el contrato las proponemos aquí**, y el PR las señala para que
las apps las implementen igual:

| Qué | Petición | Respuesta |
|---|---|---|
| Identidad de la clave | `GET /api/v1/agentes/yo` | `{ "id", "nombre", "permisos": ["leer", …] }`. Si no está (404), el comando sigue y decide el 403 de la puerta. |
| Buscar en todas | `GET /api/v1/buscar?q=&limite=` | `{ "total", "resultados": [ … ] }` (contrato §7). |
| Buscar en una parte | `GET /api/v1/<correo\|archivos\|memoria>/buscar?q=&limite=` | igual (contrato §7, dentro de su prefijo). |
| Resolver un ID | `GET /api/v1/<app>/resolver/<id>` | el elemento del §6 y, si es texto, `texto` (o `cuerpo`/`contenido`); los documentos traen `ruta`. |
| Usos | `GET /api/v1/<app>/usos/<id>` | `{ "total", "usos": [ { "nota", "titulo", "fecha" } ] }` (§6, «qué notas los citan»). |
| Correo: listar | `GET /api/v1/correo/mensajes?carpeta=&limite=&despues=` | `{ "total", "resultados", "siguiente"? }` (§5 para la paginación). |
| Correo: enviar | `POST /api/v1/correo/mensajes` `{ "para": […], "asunto", "texto", "copia"?, "copia_oculta"? }` | `{ "id" }`. |
| Correo: responder / reenviar / mover | `POST /api/v1/correo/mensajes/<id>/{responder,reenviar,mover}` | `{ "id" }`. |
| Correo: marcar | `PATCH /api/v1/correo/mensajes/<id>` `{ "leido"?, "destacado"? }` | `{ "id" }`. |
| Correo: borrar | `DELETE /api/v1/correo/mensajes/<id>` | `{ "id" }`. |
| Archivos: listar | `GET /api/v1/archivos/documentos?carpeta=&ruta=&limite=&despues=` | `{ "total", "resultados", "siguiente"? }`. |
| Archivos: subir | `POST /api/v1/archivos/documentos` `{ "carpeta", "nombre", "contenido_base64" }` | `{ "id", "ruta" }`. Los límites de tamaño son de la app (contrato §5): 413 si se pasa. |
| Archivos: mover / borrar / compartir | `POST …/documentos/<id>/mover`, `DELETE …/documentos/<id>`, `POST …/documentos/<id>/compartir` | `{ "id" }`; al compartir, `{ "enlace", "caduca" }`. |
| Archivos: carpetas | `GET /api/v1/archivos/carpetas`, `POST /api/v1/archivos/carpetas` `{ "ruta" }` | `{ "resultados": [ { "ruta" } ] }`. |
| Memoria: listar | `GET /api/v1/memoria/notas?limite=&despues=` | `{ "total", "resultados", "siguiente"? }`. |
| Memoria: una nota | `GET`/`PUT`/`DELETE /api/v1/memoria/notas/<ruta>` | la nota con `ruta`, `titulo`, `texto`; al escribir, `{ "texto" }`. |
| Memoria: anexar / mover | `POST /api/v1/memoria/notas/<ruta>/anexos`, `POST …/notas/<ruta>/mover` | `{ "ruta" }`. |
| Memoria: buscar | `GET /api/v1/memoria/buscar?q=&limite=` | como la búsqueda del §7. |

Todo con `Authorization: Bearer <clave>` y, en las escrituras, `Idempotency-Key` (el comando la genera, o la que se diga con
`--clave-idempotencia`; al reintentar un 502/503/504 se repite la misma, para no mandar dos correos).

## Pruebas

```sh
cd comando
npm install          # solo para comprobar tipos y lanzar las pruebas
npm test             # 67 pruebas, caja negra, contra la puerta de juguete
npm run comprobar    # tsc: los tipos
```

La puerta de juguete (`pruebas/puerta-juguete.ts`) es un servidor de 127.0.0.1 que imita la API del contrato y la de arriba,
con claves de juguete para cada permiso, idempotencia, paginación y errores. Nada toca servicios reales.

## Lo que no hace (todavía)

- No hay `atenea eventos` (los SSE del §8): un comando que se queda escuchando no encaja con que lo llame un agente; si hace
  falta, será otra orden.
- No empareja dispositivos ni registra passkeys: eso es de la web de la puerta (§4.1 y §4.2).
- Los reintentos son uno y solo para fallos de red o 502/503/504; no hay espera entre intentos.
- **El paquete no se publica** (`private`): se instala por ruta (`npm install -g ./comando`). El día que se publique, el MCP
  y él tendrán que ir en un paquete que lleve las dos carpetas (el MCP importa `../comando/src`).
