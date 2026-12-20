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
npm install -g ./cli          # deja `atenea` en el PATH
# o, sin instalar nada:
node cli/bin/atenea --help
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
atenea buscar <texto…> [--en correo,archivos,memoria] [--limite N] [--despues <cursor>] [--json]     N: de 1 a 200 (§5)
atenea leer <f_… | c_… | nota>       la ficha y, debajo, el texto
atenea usos <f_… | c_…>              qué notas citan ese documento o correo
atenea citar <f_… | c_… | nota>      la cita lista para pegar en la memoria (contrato §6)
atenea permisos                      quién es esta clave y qué puede
atenea salud                         si la puerta está en pie (no hace falta clave)

atenea correo   listar · leer · enviar · responder · reenviar · marcar · mover · borrar · previsualizar-regla
atenea archivos listar · recientes · leer · id · ruta · subir · bajar · mover · borrar · vaciar-papelera · compartir · carpetas · carpeta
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
atenea correo previsualizar-regla r_facturas --limite 100     # vista previa sin aplicar; pide gestionar
atenea archivos subir ./informe.pdf --a Facturas            # pide permiso gestionar; del tamaño que sea
atenea archivos bajar f_7k2m9xqa --a ~/Descargas             # a disco, según llega; no pisa nada sin --sobrescribir
atenea buscar informe --limite 20                            # si hay más, el cursor sale por stderr…
atenea buscar informe --limite 20 --despues <cursor>         # …y así se sigue la búsqueda
atenea archivos compartir f_7k2m9xqa --caduca 172800 --usos 3 --si   # 48 h, en segundos
atenea memoria crear temas/cafe.md --texto - --json < nota.md         # o `escribir`, si ya existe
```

## Límites

- **`--limite`, de 1 a 200** (contrato §5). Por encima o por debajo es un error de uso (2): lo comprueban el comando y la
  herramienta del MCP, no solo el esquema JSON. En `correo previsualizar-regla` el límite es el de Correo: de 1 a 2000
  correos de Recibidos por cuenta (por defecto 300), y también es error de uso si se sale de ahí.
- **`correo previsualizar-regla` no aplica nada y falla cerrado.** Llama solo a la acción `previsualizar_regla` con
  `simular: true`, `id` y el `limite` opcional, pide `gestionar` y nunca reintenta con `aplicar_regla`: un servidor
  anterior a esa acción contesta 404 y la orden sale con 6 sin tocar nada. La simulación no lleva `Idempotency-Key`.
- **Una respuesta de más de 32 MiB se corta** con un mensaje y el código 1: una puerta comprometida o un error de una app no
  se comen la memoria del agente.
- **Lo grande se sube por trozos, del tamaño que sea** (contrato §5): hasta 8 MiB, un `POST /subir` en crudo; por encima,
  `POST /subidas`, un `PUT /subidas/<id>/trozos?desde=N` por cada 8 MiB y `POST /subidas/<id>/cerrar`, porque la puerta
  corta el cuerpo en 25 MiB. **El comando no pone tope propio** (el que haya lo pone la app, con un 413). El archivo se lee
  **del disco, un trozo cada vez** (y la entrada estándar igual): subir 500 MiB gasta unos 10 MiB más que Node en vacío, y
  los mismos que subir 5 GiB. Un trozo que falla por la red o por un 5xx se reintenta (hasta 3 veces, con una espera que
  crece) con la misma `Idempotency-Key`. Con `--clave-idempotencia` cada paso lleva una clave derivada de ella, y repetir la
  orden no sube el archivo dos veces.
- **Una subida cortada se reanuda.** Al preparar una subida de un archivo, el comando apunta qué subida es y hasta dónde
  llegó en `$XDG_STATE_HOME/atenea/subidas/` (por defecto `~/.local/state/atenea/subidas/`, carpeta 0700 y apunte 0600,
  **sin la clave**). Si la orden se corta (la red, un Ctrl-C), repetir **la misma orden** sigue por el último trozo
  confirmado: la app acepta que se reenvíe un trozo que ya estaba si los bytes coinciden. El apunte vale mientras el archivo
  tenga el mismo tamaño y la misma fecha y la subida no haya caducado en la app (24 h); si no, empieza una nueva.
- **Sin restos si falla de verdad.** Un fallo que no se arregla repitiendo (un 4xx: sin sitio, sin permiso, el trozo no
  coincide…) cancela la subida en la app (`DELETE /subidas/<id>`) y borra el apunte. Lo que viene por la entrada estándar no
  se puede volver a leer, así que no se reanuda: si falla, se cancela. Una subida cortada **por la red** queda a medias a
  propósito (es lo que permite seguirla) hasta que se repite la orden o la app la caduca.
- **Bajar** (`archivos bajar <f_…> [--a <archivo|carpeta>] [--sobrescribir]`, permiso `leer`) escribe en disco según llega
  (`GET /descargar`): no se junta en memoria, así que no tiene tope de tamaño (500 MiB gastan unos 80 MiB más que Node en
  vacío, los mismos que 5 GiB). Va a una parte a medias (`.atenea-parte-…`, en la carpeta de destino) y solo cuando ha
  llegado entera —y del tamaño que dijo la app— se pone en su sitio, **sin pisar nada** salvo con `--sobrescribir`. Si falla
  o se interrumpe, la parte se borra. Dice el `sha256` de lo que bajó. El nombre que da la app se limpia (nada de `../`).
  Archivos no sirve bajadas parciales (`Range`), así que no se reanuda: se baja otra vez.
- Lo que se sube por la **entrada estándar** (`archivos subir -`) viaja byte a byte, sin pasar por texto: un PNG, un zip o un
  PDF llegan igual que por archivo. Con ella no se sabe cuánto va a haber: lo que cabe en 8 MiB va de un cuerpo y lo demás,
  por trozos con la subida preparada sin `bytes`.
- **`--despues <cursor>`** sigue una búsqueda o un listado por donde iba (§5): el cursor es una cadena opaca que el comando no
  abre. Sin `--en`, es el de la búsqueda juntada de la puerta (que lleva dentro el de cada app); con `--en` de **una** parte,
  el de esa parte; con `--en` de varias a la vez no tiene sentido (error de uso, 2). Cuando hay más, el cursor sale en
  `siguiente` con `--json` y, en la salida compacta, en un aviso por stderr (`hay más: repite con --despues …`).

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
| `leer` | `buscar`, `leer`, `usos`, `citar`, todos los `listar` y `buscar` de cada grupo, `archivos recientes`, `archivos id`, `archivos ruta`, `archivos carpetas`, `archivos bajar`. |
| `enviar` | `correo enviar`, `correo responder`, `correo reenviar`, `archivos compartir`. |
| `gestionar` | `correo marcar`, `correo mover`, `correo borrar`, `correo previsualizar-regla`, `archivos subir`, `archivos mover`, `archivos borrar`, `archivos vaciar-papelera`, `archivos carpeta`, `memoria crear`, `memoria escribir`, `memoria anexar`, `memoria editar`, `memoria mover`, `memoria borrar`. |

El comando pregunta a la puerta quién llama (`GET /api/v1/dispositivos/quien`, contrato §4.3, que devuelve
`{sujeto, tipo, nombre, permisos}` con los permisos en una cadena separada por comas) y, si no los tiene, falla con 5 **sin
mandar la petición**. Si la puerta no da `sujeto` (una anterior a la v0.6), se compone con el `tipo` y el `id`. Si la puerta no sabe decirlo, manda la petición y decide el 403 de la puerta.

`--si` hace falta en lo destructivo (`correo borrar`, `archivos borrar`, `archivos vaciar-papelera`, `memoria borrar`) y en lo que sale fuera
(`correo enviar`, `correo responder`, `correo reenviar`, `archivos compartir`). `--simular` no manda nada y enseña la
petición.

## Lo que el comando espera de la puerta y de las apps

El contrato fija la puerta (§3), la autenticación (§4), las convenciones (§5), los IDs y las citas (§6) y la búsqueda (§7).
Estas son las rutas reales de los cuatro servidores (`puerta`, `atenea-correo`, `atenea-archivos` y `atenea-memoria`); el
comando no inventa ninguna:

| Qué | Petición | Respuesta |
|---|---|---|
| Quién llama | `GET /api/v1/dispositivos/quien` | `{ "sujeto", "tipo", "nombre", "permisos" }` (contrato §4.3, v0.6), con los permisos en una cadena separada por comas (`"leer,enviar"`). `sujeto` es `agente:<id>`, `dispositivo:<id>` o `sesion:<id>`; si no viene, se compone con `tipo` e `id`. Si la ruta no está (404), el comando sigue y decide el 403 de la puerta. |
| Buscar en todas | `GET /api/v1/buscar?q=&limite=&despues=` | `{ "total", "resultados": [ { "app", "id", "tipo", "titulo", "resumen", "fecha", "ruta_web" } ], "siguiente", "caidas": [ … ] }` (contrato §7; `ruta_web` es `null` en la memoria y `caidas` son las apps que no contestaron). |
| Buscar en una parte | `GET /api/v1/<correo\|archivos\|memoria>/buscar?q=&limite=&despues=` | igual, dentro de su prefijo. |
| Resolver un ID | `GET /api/v1/<app>/resolver/<id>` | la ficha del §6 para citar. En archivos y correo **no trae el cuerpo**: para eso está `/leer` y `/correos/<id>`. |
| Usos | `GET /api/v1/memoria/usos/<id>` | `{ "id", "total", "usos": [ { "nota", "titulo", "linea", "texto", "cita" } ] }`. Las citas las lleva la memoria: es la única que sabe qué nota cita un `f_…` o un `c_…`. |
| Correo: listar | `GET /api/v1/correo/correos?carpeta=&cuenta=&limite=&despues=` | `{ "correos": [ … ], "siguiente" }` (§5 para la paginación). |
| Correo: leer | `GET /api/v1/correo/correos/<id>` | el correo entero, con `texto`, `adjuntos`, `carpetas` y su `cita`. |
| Correo: enviar | `POST /api/v1/correo/enviar` `{ "para": […], "asunto", "texto", "cc"?, "cco"? }` | `{ "id", "id_c", "envio", "estado", … }`. |
| Correo: responder / reenviar | `POST /api/v1/correo/responder` o `/reenviar` `{ "id", …lo de preparar, "texto"?, "para"? }` | igual que `enviar`. `preparar` (`POST /api/v1/correo/preparar` `{id, modo}`) da el destinatario, el asunto, el citado y las referencias; las personas (`para`, `cc`) las da como `{ name, address }` o como cadenas, y el comando las manda siempre como direcciones en cadena. **`reenviar` mete el original dentro del cuerpo** (lo que se dice, `---------- Mensaje reenviado ----------`, quién, asunto, adjuntos y el citado) y **con sus adjuntos** (`{ nombre, tipo, base64 }`, sacados con la acción `adjunto`; hasta 12 MiB en total, más no cabe en el cuerpo de la puerta y se dice sin mandar nada). |
| Correo: marcar / mover | `POST /api/v1/correo/marcar` `{ "ids": […], "leido"?, "destacado"? }`, `POST /api/v1/correo/mover` `{ "ids": […], "destino" }` | `{ "hechos": […], "errores": [] }`. |
| Correo: borrar | `POST /api/v1/correo/mover` `{ "ids": [<id>], "destino": "papelera" }` | Borrar es mover a la Papelera: la API no tiene `DELETE` de un correo. |
| Correo: previsualizar regla | `POST /api/v1/correo/previsualizar_regla` (acción `previsualizar_regla`) `{ "id", "simular": true, "limite"? }` | `{ "simulado": true, "revisados", "mirados", "coincidencias": [ { "id", "id_c", "cuenta", "fecha", "de", "asunto" } ], "mostrando", "total" }`: la misma regla, ventana y criterio que `aplicar_regla` con `simular: true`, sin aplicar nada; `limite` por cuenta es 300 por defecto y 2000 como mucho, `coincidencias` se acota a 50 y `total` cuenta todas las de la ventana. Si la acción no existe (servidor anterior), es 404: no se cae a `aplicar_regla`. |
| Archivos: listar | `GET /api/v1/archivos/archivos?carpeta=&limite=&despues=` | `{ "carpeta", "total", "truncado", "elementos", "siguiente" }`, con carpetas (`tipo: "carpeta"`) y archivos (`tipo: "archivo"`). |
| Archivos: recientes | `GET /api/v1/archivos/recientes?limite=&despues=` | `{ "total", "elementos", "siguiente" }`: los documentos vivos por fecha de modificación, el más reciente primero. |
| Archivos: leer | `GET /api/v1/archivos/leer?id=` | `{ "id", "ruta", "texto", "total", "desde", "siguiente" }`; 422 si no hay texto que sacar. |
| Archivos: id / ruta | `GET /api/v1/archivos/id?ruta=`, `GET /api/v1/archivos/ruta?id=` | el documento del §6. |
| Archivos: subir | Hasta 8 MiB, `POST /api/v1/archivos/subir?carpeta=&nombre=` con los **bytes crudos**; más, por trozos de 8 MiB: `POST /subidas` `{carpeta, nombre, bytes?}`, `PUT /subidas/<id>/trozos?desde=N`, `POST /subidas/<id>/cerrar` (y `DELETE /subidas/<id>` si se cancela) | `{ "id", "ruta", "tamano" }`. Nada de JSON con base64. 413 si la app tiene un tope menor. |
| Archivos: bajar | `GET /api/v1/archivos/descargar?id=` | los **bytes**, con `Content-Length` y `Content-Disposition` (de ahí el nombre). |
| Archivos: mover / borrar | `POST /api/v1/archivos/mover` `{ "id", "carpeta"?, "nombre"? }`, `POST /api/v1/archivos/papelera` `{ "id" }` | `{ "de", "a", "ruta", "id" }` y `{ "ruta", "id", "caduca" }`. |
| Archivos: vaciar papelera | `DELETE /api/v1/archivos/papelera` | `{ "eliminados" }`: borra definitivamente lo que hay en la papelera (pide `gestionar`). |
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
cd cli
npm install          # solo para comprobar tipos y lanzar las pruebas
npm test             # 120 pruebas, caja negra, contra la puerta de juguete (más las de verdad, si se pueden)
npm run comprobar    # tsc: los tipos
```

La puerta de juguete (`pruebas/puerta-juguete.ts`) es un servidor de 127.0.0.1 que imita la API del contrato y la de arriba,
con claves de juguete para cada permiso, idempotencia, paginación y errores, y con cortes inyectables en las subidas y en
las bajadas. Nada toca servicios reales.

**Contra la puerta y Archivos de verdad** (`pruebas/real.test.ts`): arranca los dos servidores de verdad, en 127.0.0.1 y en
puertos que da el sistema, con la clave compartida en un archivo 0600 y el tope de cuerpo de la puerta por defecto (25 MiB), y
prueba: 26 MiB subidos y bajados idénticos, 200 MiB con memoria acotada, una subida cortada de verdad (se para la puerta
a mitad) y reanudada, un fallo sin restos, y `buscar --despues` de punta a punta. Hacen falta los dos clones (la puerta,
construida con `npm install && npm run build`); sin ellos, esas pruebas se saltan:

```sh
ATENEA_PRUEBAS_PUERTA=<clon de atenea, rama fase-1> ATENEA_PRUEBAS_ARCHIVOS=<clon de atenea-archivos, rama fase-1-web> npm test
```

## Lo que no hace (todavía)

- No hay `atenea eventos` (los SSE del §8): un comando que se queda escuchando no encaja con que lo llame un agente; si hace
  falta, será otra orden.
- No empareja dispositivos ni registra passkeys: eso es de la web de la puerta (§4.1 y §4.2).
- Los reintentos son uno y solo para fallos de red o 502/503/504; no hay espera entre intentos.
- **El paquete no se publica** (`private`): se instala por ruta (`npm install -g ./cli`). El día que se publique, el MCP
  y él tendrán que ir en un paquete que lleve las dos carpetas (el MCP importa `../cli/src`).
