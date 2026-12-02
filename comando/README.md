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
atenea memoria  listar · leer · buscar · crear · escribir · anexar · editar · mover · borrar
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
atenea archivos compartir f_7k2m9xqa --caduca 172800 --usos 3 --si   # 48 h, en segundos
atenea memoria crear temas/cafe.md --texto - --json < nota.md         # o `escribir`, si ya existe
```

## Límites

- **`--limite`, de 1 a 200** (contrato §5). Por encima o por debajo es un error de uso (2): lo comprueban el comando y la
  herramienta del MCP, no solo el esquema JSON.
- **Una respuesta de más de 32 MiB se corta** con un mensaje y el código 1: una puerta comprometida o un error de una app no
  se comen la memoria del agente.
- **Lo grande se sube por trozos** (contrato §5): hasta 8 MiB, un `POST /subir` en crudo; por encima, `POST /subidas`, un
  `PUT /subidas/<id>/trozos?desde=N` por cada 8 MiB y `POST /subidas/<id>/cerrar`, porque la puerta corta el cuerpo en
  25 MiB. Si un trozo falla, se deja la subida (`DELETE /subidas/<id>`). Con `--clave-idempotencia` cada paso lleva una
  clave derivada de ella, y repetir la orden no sube el archivo dos veces.
- **Una subida de más de 32 MiB no se manda** (código 2): el archivo se trae entero a memoria antes de subirlo. El tamaño se
  mira **antes de leer**: un archivo que ya se sabe que no cabe no se trae a memoria, y por la entrada estándar se lee por
  trozos y se corta en cuanto pasa del tope (sin esperar a que se cierre).
- Lo que se sube por la **entrada estándar** (`archivos subir -`) viaja byte a byte, sin pasar por texto: un PNG, un zip o un
  PDF llegan igual que por archivo.

## Salida

- **Compacta** (por defecto): una línea por elemento, campos separados por `·` y los que falten no aparecen:
  `id · fecha · tipo · título — resumen`. Lo que no es un elemento (una escritura) sale en una línea:
  `enviado · c_…`, `movido · c_… → archivo`, `compartido · https://… · caduca 2026-12-08 · 1 uso(s)`.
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
| `gestionar` | `correo marcar`, `correo mover`, `correo borrar`, `archivos subir`, `archivos mover`, `archivos borrar`, `archivos carpeta`, `memoria crear`, `memoria escribir`, `memoria anexar`, `memoria editar`, `memoria mover`, `memoria borrar`. |

El comando pregunta a la puerta quién llama (`GET /api/v1/dispositivos/quien`, contrato §4.3, que devuelve
`{sujeto, tipo, nombre, permisos}` con los permisos en una cadena separada por comas) y, si no los tiene, falla con 5 **sin
mandar la petición**. Si la puerta no da `sujeto` (una anterior a la v0.6), se compone con el `tipo` y el `id`. Si la puerta no sabe decirlo, manda la petición y decide el 403 de la puerta.

`--si` hace falta en lo destructivo (`correo borrar`, `archivos borrar`, `memoria borrar`) y en lo que sale fuera
(`correo enviar`, `correo responder`, `correo reenviar`, `archivos compartir`). `--simular` no manda nada y enseña la
petición.

## Lo que el comando espera de la puerta y de las apps

El contrato fija la puerta (§3), la autenticación (§4), las convenciones (§5), los IDs y las citas (§6) y la búsqueda (§7).
Estas son las rutas reales de los cuatro servidores (`puerta`, `atenea-correo`, `atenea-archivos` y `atenea-memoria`); el
comando no inventa ninguna:

| Qué | Petición | Respuesta |
|---|---|---|
| Quién llama | `GET /api/v1/dispositivos/quien` | `{ "sujeto", "tipo", "nombre", "permisos" }` (contrato §4.3, v0.6), con los permisos en una cadena separada por comas (`"leer,enviar"`). `sujeto` es `agente:<id>`, `dispositivo:<id>` o `sesion:<id>`; si no viene, se compone con `tipo` e `id`. Si la ruta no está (404), el comando sigue y decide el 403 de la puerta. |
| Buscar en todas | `GET /api/v1/buscar?q=&limite=` | `{ "total", "resultados": [ { "app", "id", "tipo", "titulo", "resumen", "fecha", "ruta_web" } ], "siguiente", "caidas": [ … ] }` (contrato §7; `ruta_web` es `null` en la memoria y `caidas` son las apps que no contestaron). |
| Buscar en una parte | `GET /api/v1/<correo\|archivos\|memoria>/buscar?q=&limite=` | igual, dentro de su prefijo. |
| Resolver un ID | `GET /api/v1/<app>/resolver/<id>` | la ficha del §6 para citar. En archivos y correo **no trae el cuerpo**: para eso está `/leer` y `/correos/<id>`. |
| Usos | `GET /api/v1/memoria/usos/<id>` | `{ "id", "total", "usos": [ { "nota", "titulo", "linea", "texto", "cita" } ] }`. Las citas las lleva la memoria: es la única que sabe qué nota cita un `f_…` o un `c_…`. |
| Correo: listar | `GET /api/v1/correo/correos?carpeta=&cuenta=&limite=&despues=` | `{ "correos": [ … ], "siguiente" }` (§5 para la paginación). |
| Correo: leer | `GET /api/v1/correo/correos/<id>` | el correo entero, con `texto`, `adjuntos`, `carpetas` y su `cita`. |
| Correo: enviar | `POST /api/v1/correo/enviar` `{ "para": […], "asunto", "texto", "cc"?, "cco"? }` | `{ "id", "id_c", "envio", "estado", … }`. |
| Correo: responder / reenviar | `POST /api/v1/correo/responder` o `/reenviar` `{ "id", …lo de preparar, "texto"?, "para"? }` | igual que `enviar`. `preparar` (`POST /api/v1/correo/preparar` `{id, modo}`) da el destinatario, el asunto, el citado y las referencias. |
| Correo: marcar / mover | `POST /api/v1/correo/marcar` `{ "ids": […], "leido"?, "destacado"? }`, `POST /api/v1/correo/mover` `{ "ids": […], "destino" }` | `{ "hechos": […], "errores": [] }`. |
| Correo: borrar | `POST /api/v1/correo/mover` `{ "ids": [<id>], "destino": "papelera" }` | Borrar es mover a la Papelera: la API no tiene `DELETE` de un correo. |
| Archivos: listar | `GET /api/v1/archivos/archivos?carpeta=&limite=&despues=` | `{ "carpeta", "total", "truncado", "elementos", "siguiente" }`, con carpetas (`tipo: "carpeta"`) y archivos (`tipo: "archivo"`). |
| Archivos: leer | `GET /api/v1/archivos/leer?id=` | `{ "id", "ruta", "texto", "total", "desde", "siguiente" }`; 422 si no hay texto que sacar. |
| Archivos: id / ruta | `GET /api/v1/archivos/id?ruta=`, `GET /api/v1/archivos/ruta?id=` | el documento del §6. |
| Archivos: subir | Hasta 8 MiB, `POST /api/v1/archivos/subir?carpeta=&nombre=` con los **bytes crudos**; más, por trozos de 8 MiB: `POST /subidas`, `PUT /subidas/<id>/trozos?desde=N`, `POST /subidas/<id>/cerrar` | `{ "id", "ruta", "tamano" }`. Nada de JSON con base64. 413 si la app tiene un tope menor. |
| Archivos: mover / borrar | `POST /api/v1/archivos/mover` `{ "id", "carpeta"?, "nombre"? }`, `POST /api/v1/archivos/papelera` `{ "id" }` | `{ "de", "a", "ruta", "id" }` y `{ "ruta", "id", "caduca" }`. |
| Archivos: compartir | `POST /api/v1/archivos/compartir` `{ "id", "caduca"?, "usos"? }` | `{ "id", "tipo", "documento", "ruta", "caduca", "usos", "usos_hechos", "vivo", "url" }`; `caduca` son **segundos** (7 días por defecto, máximo 30). |
| Archivos: carpetas | `GET /api/v1/archivos/archivos?carpeta=`, `POST /api/v1/archivos/carpetas` `{ "carpeta", "nombre" }` | las carpetas se sacan de los `tipo: "carpeta"` del listado; crear devuelve `{ "ruta" }`. |
| Memoria: listar | `GET /api/v1/memoria/notas?carpeta=&limite=&despues=` | `{ "carpeta", "total", "notas", "siguiente" }`. |
| Memoria: una nota | `GET /api/v1/memoria/notas/<ruta>` | la nota con `ruta`, `titulo`, `texto` y `hash`. |
| Memoria: crear | `POST /api/v1/memoria/notas` `{ "ruta", "contenido", "motivo"? }` | `{ "commit", "ruta", "hash", "avisos" }`. |
| Memoria: escribir | `PUT /api/v1/memoria/notas/<ruta>` `{ "contenido", "hash", "motivo"? }` | igual. El `hash` es el de la versión leída: se lee antes o se pasa con `--hash`. |
| Memoria: anexar | leer + `PUT /api/v1/memoria/notas/<ruta>` con el anexo detrás | igual (la API no tiene un «añadir al final»). |
| Memoria: editar | `POST /api/v1/memoria/notas/<ruta>/editar` `{ "ediciones": [ { "de", "a", "todas"? } ], "hash"?, "motivo"? }` | igual. |
| Memoria: mover / borrar | `POST /api/v1/memoria/notas/mover` `{ "de", "a", "hash", "motivo"? }`, `DELETE /api/v1/memoria/notas/<ruta>?hash=&motivo=` | igual. |
| Memoria: buscar | `GET /api/v1/memoria/buscar?q=&limite=` | como la búsqueda del §7. |

Todo con `Authorization: Bearer <clave>` y, en las escrituras, `Idempotency-Key` (el comando la genera, o la que se diga con
`--clave-idempotencia`; al reintentar un 502/503/504 se repite la misma, para no mandar dos correos).

## Pruebas

```sh
cd comando
npm install          # solo para comprobar tipos y lanzar las pruebas
npm test             # 69 pruebas, caja negra, contra la puerta de juguete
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
