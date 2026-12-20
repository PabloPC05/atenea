# La API del servidor de correo

La API de Correo de Atenea: rutas en español y en minúsculas bajo `/api/v1/correo/…`, JSON en UTF-8, la firma y los permisos del
contrato común (§4.4 y §5) y las acciones del prototipo con sus nombres de siempre. Lo que se aparta del prototipo está al final,
en [Lo que cambia respecto al prototipo](#lo-que-cambia-respecto-al-prototipo).

## Cómo se llama

- **Quien llama es la puerta**, no la app: cada petición llega firmada. El servidor no mira ni guarda quién es; decide con los
  permisos que le llegan y, si no cuadra la firma, contesta `401` antes de mirar nada más.
- `Authorization` **no** se usa: la credencial de la app se queda en la puerta. Aquí llegan estas cabeceras:
  - `X-Atenea-Sujeto`: `sesion:<id>`, `dispositivo:<id>`, `agente:<id>` o `anonimo` (las rutas públicas del contrato §3);
  - `X-Atenea-Permisos`: `leer`, `enviar`, `gestionar` (separados por coma; `gestionar` incluye los otros dos);
  - `X-Atenea-Hora`: epoch en milisegundos;
  - `X-Atenea-Firma`: HMAC-SHA256 en hex (minúscula) de
    `<método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>`, con la clave que comparten la puerta y
    este servidor.
- La firma vale **±30 s** y **no vale dos veces**: una firma que ya se aceptó, repetida dentro de la ventana (60 s, contrato §4.4
  desde la v0.2), contesta `401 firma_repetida`. Sin clave configurada, el servidor **falla cerrado**: `503` y no atiende nada.
- La ruta de la firma es la que llega, con su barra de consulta tal cual (`/api/v1/correo/correos?limite=20`). El prefijo de la
  puerta puede venir entero, a medias o quitado: `/api/v1/correo/buscar`, `/api/v1/buscar` y `/buscar` son el mismo recurso,
  porque la puerta reparte por prefijo y no siempre quita los mismos trozos.
- `Idempotency-Key` en cualquier escritura: la misma clave, del mismo sujeto, en 24 h devuelve **la misma respuesta** sin repetir el
  efecto. Las respuestas repetidas llevan `idempotente: true`. Sin clave, cada petición es suya. La clave es de la **acción**, no de
  la ruta: `POST /enviar` y `POST /acciones/enviar` son la misma acción y comparten clave (con la ruta tal cual, la misma clave
  mandaba el correo dos veces: comprobación del PR #2, 3.1). Si la base está ocupada por otro proceso un momento, la petición
  contesta `503 ocupada` (no es culpa de quien llama: se reintenta con la misma clave).

```
GET /api/v1/correo/correos?limite=20
X-Atenea-Sujeto: agente:ordenador
X-Atenea-Permisos: leer
X-Atenea-Hora: 1790000000000
X-Atenea-Firma: 4f1c…9a
```

## Errores

El código HTTP que toque y:

```json
{ "error": { "codigo": "texto_corto", "mensaje": "frase en español" } }
```

Algunos se devuelven también dentro de una lista (cuando se piden varios correos y uno falla, el resto sigue valiendo).

### Una cuenta que no existe

Cualquier acción o ruta que acepte `cuenta` (`al_dia`, `correos`, `buscar`, `carpetas`, `borradores`, `envios`, `leer`, `hilo`,
`adjunto`, `resolver`, `usos`, `marcar`, `mover`, `etiquetar`, `enviar`, `responder`, `reenviar`, `guardar_borrador`, las de carpetas
y las de reglas) contesta **`404 no_esta`** si la cuenta no está, el mismo error que `GET /cuentas/<id>`, y **no hace nada**. Una
cuenta mal escrita nunca se cambia por «todas» ni por «la primera»: antes `al_dia` sincronizaba todas las cuentas, `mover` buscaba el
correo en todas y `enviar` lo mandaba desde la primera. Sin `cuenta` (o vacía), lo de siempre: todas, o la primera donde hace falta
una sola (`enviar`, `guardar_borrador`, las carpetas).

```json
{ "error": { "codigo": "no_esta", "mensaje": "no hay la cuenta «nadie@ejemplo.com». Mira «correo cuentas»" } }
```

### Una escritura que no hizo nada

`mover`, `etiquetar` y `marcar` (y lo que va por ellas: archivar, borrar, destacar, leído…) trabajan sobre varios correos y
contestan `{ hechos, errores }` (y `pendientes` si algo se quedó en la cola). Cada error lleva su `id`, su `error` (la frase) y su
`codigo`: `no_esta` si el correo no está en la copia, el del fallo si lo trae, o `no_se_hizo` si lo rechazó el proveedor.

- **Se hizo al menos uno** (o lo que no se hizo se quedó en la cola, en `pendientes`): `200` con `hechos` y `errores`, como siempre.
- **No se hizo ninguno**: es un error del §5, no un `200` con `hechos: []` (que quien no miraba `errores` daba por bueno). El
  detalle por correo va en `error.detalle`:
  - `404 no_esta` si ninguno de los correos estaba en la copia;
  - `422 no_se_hizo` si estaban y no se pudo (una carpeta que no existe, el proveedor que dice que no).

```json
{
  "error": {
    "codigo": "no_se_hizo",
    "mensaje": "«mover» no se hizo: El servidor rechazó «UID MOVE 1 \"Viejos\"»: NO ([TRYCREATE] No existe la carpeta de destino)",
    "detalle": {
      "hechos": [],
      "errores": [{ "id": "c_3hq8z0v2k1ma", "error": "El servidor rechazó «UID MOVE 1 \"Viejos\"»: NO ([TRYCREATE] No existe la carpeta de destino)", "codigo": "no_se_hizo" }]
    }
  }
}
```

Como no hubo efecto, la `Idempotency-Key` de esa petición **no se queda** con el error: repetirla con la misma clave lo vuelve a
intentar de verdad (cuando se arregle lo que fallaba, se hace).

## Rutas

Todas llevan el prefijo `/api/v1/correo` (o `/api/v1` o nada: ver arriba).

| Método | Ruta | Permiso | Qué hace |
|---|---|---|---|
| `GET` | `/salud` | **ninguno sin firma** (señal de vida) / `salud` (con firma) | sin firma, `{ ok, servicio, vivo }` y nada más: la señal de vida que pide la batería de la puerta. Con firma, cómo va: cuentas, sincronización, pendientes de metadatos, espera por cuota, cola y envíos |
| `GET` | `/buscar?q=&limite=&cuenta=&carpeta=&despues=` | `buscar` | búsqueda (§7): `{ total, resultados: [ { id, tipo, titulo, resumen, fecha, ruta_web } ], siguiente }`. Pagina como cualquier lista (§5): con el `siguiente` de una página se pide la siguiente |
| `GET` | `/correos?limite=&despues=&q=&carpeta=&cuenta=&desde=&hasta=&no_leidos=` | `correos` | la lista paginada: `{ correos, siguiente }` |
| `GET` | `/correos/<id>?marcar_leido=&cuenta=&copia=` | `leer`; con `marcar_leido` (`1`/`true`, o cualquier cosa menos `0`/`false`), `gestionar` | un correo entero (baja el cuerpo si no está en la copia); con `marcar_leido` lo marca como leído en el proveedor. `cuenta` elige entre dos buzones con el mismo `c_`, y `copia` entre dos correos que el §6 llama igual (ver [Un `c_`, dos correos](#un-c_-dos-correos)) |
| `GET` | `/correos/<id>/hilo?cuenta=&copia=` | `hilo` | la conversación, del más viejo al más nuevo |
| `GET` | `/correos/<id>/adjuntos/<n>?cuenta=&copia=` | `adjunto` | los bytes del adjunto `n` (0, 1, …), con su tipo y su nombre |
| `GET` | `/carpetas` | `carpetas` | las carpetas de cada cuenta y sus no leídos |
| `GET` | `/borradores` | `borradores` | los borradores que hay |
| `GET` | `/reglas` | `reglas` | las reglas y lo que hacen |
| `GET` | `/sin_confirmar` | `sin_confirmar` | envíos que pudieron salir y no se reintentan solos |
| `GET` | `/envios?estado=&cuenta=&limite=` | `envios` | los envíos con su estado (retenido, enviado, dudoso, deshecho, fallido) |
| `POST` | `/envios/<id>/deshacer` | `enviar` | deshace un envío **retenido** (si ya salió: `409 no_se_puede_deshacer`) |
| `POST` | `/envios/<id>/reenviar` | `enviar` | la decisión del dueño sobre un **dudoso**: lo manda otra vez (si no está dudoso: `409 no_esta_dudoso`) |
| `POST` | `/envios/<id>/descartar` | `enviar` | la otra decisión sobre un **dudoso**: no lo manda y tira el mensaje guardado |
| `GET` | `/resolver/<id>?cuenta=&copia=` | `resolver` | la ficha del correo para citarlo (§6): título, fecha, `cita`, `ruta_web` |
| `GET` | `/usos/<id>?cuenta=&copia=` | `usos` | qué notas de la memoria lo citan |
| `GET` | `/eventos` | `eventos` | el flujo SSE (§8), con `Last-Event-ID` |
| `GET` | `/cuentas` | `cuentas` | las cuentas dadas de alta (sin secretos) |
| `POST` | `/cuentas` | `crear_cuenta` | **alta** de una cuenta: `{ correo, tipo, preset, servidores, usuario, contrasena, oauth, nombre }` |
| `POST` | `/cuentas/<id>/probar` | `probar_cuenta` | abre IMAP y SMTP de verdad (se conecta y se autentica en los dos) y cuenta lo que pasa en `imap.ok` y `smtp.ok` (no manda nada). Un SMTP que no contesta o que no deja entrar es `smtp.ok: false` con su `error` |
| `POST` | `/cuentas/<id>/autorizar` | `crear_cuenta` | devuelve `{ url }` del consentimiento OAuth |
| `GET` | `/oauth/volver?code=&state=` | **pública** (§3: sin sesión, sin permisos, sujeto `anonimo`) | la vuelta del consentimiento: canjea el código con PKCE y guarda el refresco |
| `DELETE` | `/cuentas/<id>` | `borrar_cuenta` | **baja** de la cuenta aquí (el buzón del proveedor no se toca) |
| `GET` | `/correo/…` (fuera de `/api/v1/correo`) | — | **la web**, si la instalación la sirve (`ATENEA_CORREO_WEB`): ver [La web](#la-web) |

Las acciones del prototipo se llaman igual y se pueden pedir de dos formas: `POST /api/v1/correo/<accion>` (la de siempre) o
`POST /api/v1/correo/acciones/<accion>`. La respuesta es **el resultado de la acción tal cual**, sin envoltorio.

### La colisión de `cuentas`, resuelta

En el prototipo, `cuentas` era una acción que **listaba**. Con el alta por la API, `POST /api/v1/correo/cuentas` es el **alta** (es
un recurso, y se crea con `POST`). Para listar siguen valiendo las tres formas que ya usan las apps:

- `GET /api/v1/correo/cuentas`,
- `POST /api/v1/correo/acciones/cuentas`,
- `POST /api/v1/correo/cuentas` **no**: esa crea.

## Acciones

Las del prototipo, con su nombre, sus argumentos y su resultado. Los `ids` son los del contrato (§6), `c_…`; por dentro se acepta
también el id interno del prototipo (no sale en ninguna respuesta).

| Acción | Permiso | Obligatorios | Respuesta |
|---|---|---|---|
| `cuentas` | `leer` | — | la lista de cuentas |
| `buscar` | `leer` | — | `[correo]` o `{ total, mostrando, correos, siguiente }` con `con_total` (`despues` para la página siguiente) |
| `correos` | `leer` | — | `{ correos, siguiente }`; con `hilos: true`, cada correo lleva además `hilo` (la conversación), `mensajes_en_hilo` y `sin_leer_en_hilo`, para enseñar una fila por conversación |
| `leer` | `leer`¹ | `id` (o `ids`) | el correo entero (`{ id, id_c, cuenta, fecha, de, para, cc, asunto, texto, html, adjuntos, carpetas, destacado, mensajes_en_hilo, cita }`), o una lista con el de cada uno (hasta 20, con su error si falla); lleva `destacado`, como la lista (para que la vista de lectura sepa si ofrecer «Destacar» o «Quitar de destacados»), `html` y, si su `c_` está repetido en la cuenta, `copia` |
| `hilo` | `leer` | `id` | `[ { id, id_c, cuenta, fecha, de, para, asunto, texto } ]` |
| `adjunto` | `leer` | `id`, `indice` | un adjunto de texto (`text/*`, JSON, XML, CSV, calendario): `{ nombre, tipo, texto }`; cualquier otro: `{ nombre, tipo, tamano, base64 }` |
| `guardar_adjunto` | `gestionar` | `id`, `indice` | **no escribe nada**: da los bytes y dónde dejarlos, `{ nombre, tipo, tamano, base64, carpeta, para: "archivos" }`, y quien llama (la CLI) los guarda en Archivos |
| `mover` | `gestionar` | `ids`, `destino` | `{ hechos, errores }`; si no se hizo ninguno, un error (ver [Una escritura que no hizo nada](#una-escritura-que-no-hizo-nada)) |
| `etiquetar` | `gestionar` | `ids`, `carpeta` | igual que `mover` |
| `marcar` | `gestionar` | `ids` | igual que `mover`; un id que no está va en `errores` y no tira los demás |
| `carpetas` | `leer` | — | `[ { cuenta, carpetas } ]` |
| `crear_carpeta` | `gestionar` | `nombre` | `{ hechos, errores }` |
| `renombrar_carpeta` | `gestionar` | `carpeta`, `nombre` | `{ hechos, errores }` |
| `borrar_carpeta` | `gestionar` | `carpeta` | `{ hechos, errores }` |
| `enviar` | `enviar` | `para`, `asunto` | `{ id, id_c, envio, estado, de, para }`, y `retiene_hasta` y `deshacer` si queda retenido, y un `aviso` en español si hay algo que decir (ver [Envíos](#envíos)) |
| `guardar_borrador` | `enviar` | — | `{ id, id_c, version, borrador, de, para }` |
| `leer_borrador` | `leer` | `id` | el borrador entero, con `cco` y `version` |
| `enviar_borrador` | `enviar` | `id` | `{ id, id_c, estado: "enviado" }` (Gmail; por IMAP todavía no) |
| `borrar_borrador` | `enviar` | `id` | `{ hechos: [id_c], errores: [] }` |
| `preparar` | `leer` | `id` (y `modo`: `responder` —por defecto— o `reenviar`; `a_todos`: `true` para responder a todos) | la respuesta o el reenvío montados: `{ modo, para, cc, cco, asunto, citado, enRespuestaA, referencias, hilo, deSugerido, cuenta, adjuntos }`. `para`, `cc` y `cco` son **siempre** listas de `{ name, address }` (también vacías; `cco` siempre vacía). A quién va, en [Responder y reenviar](#responder-y-reenviar). `deSugerido` es **tu** dirección con la que contestar y `cuenta`, la de la cuenta del correo |
| `sin_confirmar` | `leer` | — | `{ cuantos, envios }` |
| `descartar_sin_confirmar` | `gestionar` | — | `{ descartados }` |
| `reglas` | `leer` | — | la lista de reglas |
| `crear_regla` | `gestionar` | — | la regla creada |
| `editar_regla` | `gestionar` | `id` | la regla editada |
| `borrar_regla` | `gestionar` | `id` | `{ borrada }` |
| `aplicar_regla` | `gestionar` | `id` (y `limite`: cuántos correos de Recibidos mira por cuenta, 300 por defecto y 2000 como mucho; y `simular`: `true` para una vista previa) | Sin `simular`: `{ revisados, aplicada_a, mirados, aplicados, errores? }`: `revisados` = `mirados` (los que ha mirado) y `aplicada_a` = `aplicados` (a cuántos se la aplicó de verdad; los dos nombres valen lo mismo). Lo que no se pudo (modo solo lectura, un rechazo del proveedor, una escritura que quedó en la cola) va en `errores: [ { id, error } ]`, que solo está si hay alguno. Con `simular: true`: `{ simulado, revisados, mirados, coincidencias, mostrando, total }`, la vista previa de esa misma regla con el mismo permiso (`gestionar`), la misma ventana (`limite`) y el mismo criterio de coincidencia, sin mover, etiquetar, encolar, enviar ni tocar mensajes, cola, eventos ni reglas; `revisados` = `mirados`, `coincidencias` es la lista acotada (como mucho 50) de `{ id, id_c, cuenta, fecha, de, asunto }`, `mostrando` es lo que trae esa lista y `total` cuántos correos casan en la ventana mirada |
| `previsualizar_regla` | `gestionar` | `id` (y `limite`, igual que `aplicar_regla`) | la vista previa exclusiva de una regla existente: la misma salida que `aplicar_regla` con `simular: true` (`{ simulado, revisados, mirados, coincidencias, mostrando, total }`). **Siempre** simula, aunque la petición mande `simular: false`, y no tiene ningún efecto sobre mensajes, colas, proveedores, eventos ni reglas. Si la regla no existe: `404 no_esta`; si `id` falta o no es válido: `400 peticion_mal`; sin permiso `gestionar`: `403 sin_permiso` |
| `responder` | `enviar` | `id` (y `a_todos`) | como `enviar`, pero lo que falta lo pone `preparar`: con solo `id` y `texto` contesta a quien toca, desde la cuenta que recibió el correo, con `RE:`, `In-Reply-To`, `References` y el hilo. Lo que la petición trae (`para`, `cc`, `asunto`…) manda sobre lo calculado |
| `reenviar` | `enviar` | `id`, `para` | como `enviar`, con el correo original **dentro** del texto (quién lo escribió, cuándo, de qué iba y su cuerpo) y **con sus adjuntos**. No lo mete dos veces si el `texto` ya lo trae (es lo que `preparar` da en `citado`). `sin_adjuntos: true` los deja fuera; con `adjuntos` propios (aunque sea `[]`) valen esos |
| `resolver` | `leer` | `id` | la ficha para citar |
| `usos` | `leer` | `id` | `{ id, cita, total, usos }` con `usos: [ { id, nota, titulo, cita } ]` (`id` y `nota` son la misma ruta de la nota en la memoria, §6: los dos nombres valen, como en la memoria), y un `aviso` si esta instalación no tiene la memoria conectada |
| `envios` | `leer` | — | la lista de envíos (`[ { envio, id, estado, cuenta, creado, retiene_hasta?, de, para, asunto, intentos } ]`; por `GET /envios`, la misma lista dentro de `{ envios }`) |
| `deshacer_envio` | `enviar` | `id` | `{ deshecho, envio, id, estado }` |
| `reenviar_envio` | `enviar` | `id` | `{ envio, id, estado }`: manda otra vez un envío **dudoso** (lo decide el dueño) |
| `descartar_envio` | `enviar` | `id` | `{ descartado, envio, id, estado: "descartado" }` |
| `borradores` | `leer` | — | la lista de borradores |
| `al_dia` | `gestionar` | — | `{ [cuenta]: { nuevos, error?, esperaMs? } }`: con `cuenta`, solo esa (si no existe, `404 no_esta` y no se sincroniza ninguna); sin ella, todas |
| `salud` | `leer` | — | como `GET /salud` |
| `eventos` | `leer` | — | **no es una acción**: solo existe como flujo SSE, `GET /eventos` (ver [Eventos](#eventos)) |

¹ `leer` con `marcar_leido` **escribe** en el buzón: pide `gestionar`, no `leer`. Es la única acción de lectura que cambia algo, y
el servidor decide con la misma función que comprueba el permiso, así que lo que se comprueba y lo que se hace no pueden discrepar.

### Vista previa de una regla

`aplicar_regla` con `simular: true` y `previsualizar_regla` enseñan qué correos casan con una regla **existente** sin aplicarla:
mismo permiso (`gestionar`), mismos argumentos (`id` y `limite` por cuenta) y el mismo criterio de coincidencia que la aplicación
normal. No mueven, etiquetan, marcan, encolan, envían, anotan eventos ni cambian contadores ni reglas (y por eso también se pueden
pedir en modo solo lectura).

`previsualizar_regla` es la forma exclusiva y segura para la vista previa: da exactamente la misma salida que `aplicar_regla` con
`simular: true` y **siempre** simula aunque la petición traiga `simular: false`; así un cliente (por ejemplo la CLI) puede usarla
sin depender de que el servidor haga caso a `simular`. `aplicar_regla` sin `simular` (o con un valor falso) sigue aplicando la
regla como antes. En `previsualizar_regla`, una regla inexistente contesta `404 no_esta` (el cliente le da el código 6 del
contrato); un `id` omitido, vacío o malformado (no es un texto sin espacios) sigue siendo `400 peticion_mal`, y la falta de
permiso `gestionar` se comprueba antes que la existencia (`403 sin_permiso`).

La respuesta cambia de forma a propósito para no confundirse con una aplicación real:

```json
{
  "simulado": true, "revisados": 300, "mirados": 300,
  "coincidencias": [ { "id": "c_…", "id_c": "c_…", "cuenta": "ana@ejemplo.com", "fecha": "…", "de": "Luis <luis@ejemplo.com>", "asunto": "Factura" } ],
  "mostrando": 1, "total": 12
}
```

`coincidencias` está acotada a 50 correos; `total` dice cuántos casan en toda la ventana mirada. Como no tiene efecto, la
simulación no se guarda con `Idempotency-Key` (una aplicación real posterior con la misma clave sí se hace). Sin `simular` (o con un
valor falso), la acción contesta exactamente como antes.

### Responder y reenviar

`preparar` decide a quién va cada cosa, siempre con `para`, `cc` y `cco` como `[ { name, address } ]` (también vacíos):

| | `para` | `cc` |
|---|---|---|
| **Responder** | `Reply-To` si lo hay (y no es una dirección tuya); si no, `From`. Nadie más | `[]` |
| **Responder a todos** (`a_todos: true`) | lo anterior, y los demás de `Para` del original | los de `Cc` del original |
| Un correo **que mandaste tú** (su `From` es una dirección tuya) | a quien se lo mandaste (su `Para`); no a ti | con `a_todos`, los de `Cc` |
| **Reenviar** | `[]`: lo pone quien reenvía | `[]` |

«Tuya» es **cualquier dirección de cualquier cuenta** (y sus remitentes: alias); se comparan sin mirar mayúsculas, pero cada dirección sale como vino. Nadie sale dos veces, y quien ya está en `para` no vuelve a salir en `cc`. Un `Reply-To` que eres tú se ignora (se responde a quien lo escribió). Los grupos de direcciones (`Amigos: a@x, b@y;`) se reparten en sus direcciones y los nombres con coma (`"Pérez, Luis" <luis@x>`) se respetan. Si no queda nadie a quien contestar (te lo mandaste a ti, o no tiene remitente), `para` va vacío y lo pone el dueño.

`enviar`, `responder` y `reenviar` aceptan en `para`, `cc` y `cco` cadenas (`a@x`, `Ana <a@x>`, `a@x, b@y`) y `{ name, address }` (también `{ nombre, correo }`), mezcladas: lo que sale de `preparar` se puede devolver tal cual. Una entrada que no es una dirección es un `400` (`peticion_mal`) con la entrada: el correo no sale a medias sin esa persona.

El `Reply-To` se guarda al sincronizar. Una copia de antes de guardarlo se lo pregunta al proveedor la primera vez que se responde (y se queda apuntado); si no hay conexión, se responde a quien lo escribió.

**Adjuntos por referencia.** En `adjuntos`, además de `{ nombre, tipo, base64 }`, vale `{ de, indice }` (y `nombre` o `tipo` si se quieren cambiar): el adjunto `indice` del correo `de`, leído por el servidor. Es lo que usa la web para reenviar sin bajar los bytes y volver a subirlos; en `enviar` y en `guardar_borrador` (que guarda los bytes). Una referencia a algo que no hay (un correo que no está, un adjunto que no existe, un `indice` que falta) es un error 4xx con el motivo, **antes** de mandar nada.

### Nombres y asuntos con acentos

Todo lo que sale de la API (`buscar`, `correos`, `leer`, `hilo`, `preparar`, los avisos y los eventos) lleva el asunto, los nombres de `de`, `para`, `cc` y `responder_a` y los nombres de los adjuntos **en claro**: las palabras codificadas del correo (RFC 2047: `=?UTF-8?B?TWFtw6E=?=` → «Mamá») y los parámetros extendidos (RFC 2231: `filename*=UTF-8''Informe%20a%C3%B1o.pdf`) se decodifican **al guardar la ficha**, antes de bajar el cuerpo, por IMAP (también el de Microsoft 365) y por Gmail. Aguanta B y Q, cualquier juego de caracteres, palabras partidas (también en mitad de un carácter), mezcladas con texto, mal formadas y UTF-8 sin codificar; una cabecera que no se entiende se queda como vino y nunca rompe la sincronización. La búsqueda encuentra «Mamá» escribiendo «Mamá» o «mama».

Lo decodificado sale **limpio**: sin saltos de línea ni controles (cada uno es un espacio), sin los caracteres invisibles o de dirección de escritura (`U+202E`…) y, en los nombres, sin `<` ni `>`: un nombre no puede parecer una dirección, que va siempre aparte (`Nombre <dirección>`).

La copia que ya estaba guardada se corrige con una migración del esquema (la 11), **sin volver a bajar el correo**; los `c_` no cambian.

### Envíos

`enviar` **retiene** el mensaje unos segundos (`ATENEA_CORREO_RETENCION`, 5 por defecto) para poder deshacerlo:

- `estado: "retenido"`: todavía no ha salido. Trae `retiene_hasta` y `deshacer` (`/envios/<id>/deshacer`).
- `estado: "enviado"`: ya salió. Si el proveedor rechazó a algún destinatario y a otros no, trae `rechazados` (la copia en Enviados
  se guarda igual).
- `estado: "dudoso"`: el proveedor no confirmó si lo recibió. **No se reenvía nunca solo**: se busca en Enviados por su
  `Message-ID` (Gmail `rfc822msgid:`, IMAP `UID SEARCH HEADER Message-ID`), varias veces y con espera, porque la copia tarda en
  aparecer. Si aparece, se da por enviado. Si no aparece —o si el proveedor no deja mirarlo—, la fila **se queda dudosa** con
  `datos.espera_al_dueno: true` y ya solo la mueve su dueño, con `POST /envios/<id>/reenviar` o `POST /envios/<id>/descartar`
  (`reenviar_envio` y `descartar_envio` como acciones). Es la garantía que el contrato llama imprescindible para enviar correo: un
  correo que pudo llegar al proveedor no sale dos veces por un reloj. Los dudosos se cuentan en `/salud` (`envios.dudosos`).
- Si el servidor de salida no responde, el envío se queda guardado y el reloj lo reintenta: `estado: "en_espera"` con su `envio`
  (200, nunca un 5xx: el envío existe y el reintento con la misma `Idempotency-Key` devuelve este mismo, no crea otro).
- La Cco: a Gmail se le manda **con** `Bcc:` (si no, se pierde), al SMTP sin ella (se manda a cada destinatario), y la copia de
  Enviados la conserva.
- **Una `Idempotency-Key` no se suelta**: el envío se crea **con** su clave, en la misma transacción (o quedan las dos cosas o
  ninguna), y la fila del envío se queda con ella. Si el proceso se muere después de mandarlo (el proveedor lo tiene y la respuesta no
  se guardó), repetir la misma clave —aunque la reserva se dé por abandonada, a los cinco minutos— devuelve **aquel** envío con su
  estado, no crea otro, también cuando la reserva no llegó a apuntarlo. Es la garantía del §5 para enviar correo: la misma clave, la
  misma respuesta; nunca dos `Message-ID` para el mismo correo (comprobación del PR #2, 3.2 y 3.4). Y si la reserva de la clave no
  está cuando toca crear el envío, la petición contesta `409 sin_reserva` y **no se crea el envío**: nunca queda un correo sin la
  clave que lo creó.
- Y **una sola pasada a la vez**: el reloj de los envíos no arranca otra pasada mientras la anterior sigue con el proveedor, y cada
  envío se reserva con una operación atómica en la base antes de hablar con él. Ni dos pasadas ni dos servicios sobre la misma base
  mandan el mismo correo dos veces.

### El cuerpo en HTML

`leer` devuelve `html` con el cuerpo HTML del correo **tal cual viene**, sin limpiarlo ni filtrarlo: el servidor no toca los bytes
del correo de nadie. `html` es `null` cuando el correo solo trae texto. Lo aísla quien lo pinta —la web, en un `iframe` con su CSP y
sin scripts, y las apps de Apple en su vista—, que es donde se decide qué se ejecuta; si un cliente no puede aislarlo, que pinte
`texto`. Ningún cliente puede dar por bueno el HTML sin aislarlo antes.

### Un `c_`, dos correos

El `c_` del contrato (§6) se deriva del `Message-ID`; si un correo no lo trae, de cuenta + fecha + remitente + asunto. Dos correos
distintos del mismo segundo, del mismo remitente y con el mismo asunto caen, por tanto, en el **mismo `c_`**, y eso no se puede
cambiar desde aquí sin salirse del contrato. Lo que hace el servidor es no perder ninguno: se quedan las dos copias, cada una con su
`id` de dentro. Las entradas de `/correos` y de `/buscar` llevan entonces `copia` (ese id de dentro), y `leer`, `hilo`, `adjunto`,
`marcar`, `mover` y `resolver` lo aceptan para decir de cuál de los dos se habla, y `leer` lo devuelve para saber cuál se está
leyendo. Sin `copia` manda la primera en el tiempo, como
siempre. Con datos normales (todo correo trae su `Message-ID`) esto no aparece nunca.

### El mismo correo en dos cuentas

El `c_` sale del `Message-ID`, así que **el mismo correo en dos buzones tiene el mismo `c_`** (un Cco, una lista): son dos copias,
una por cuenta, y ninguna borra a la otra. Donde hace falta decir cuál, se manda `cuenta`. El aviso de correo nuevo sale **una vez**
por correo, aunque llegue por dos cuentas.

### Borradores con versiones

`guardar_borrador` sin `id` crea (versión 1). Con `id`, **hace falta `version`** (la que devolvió `leer_borrador`):

- `400 falta_version` si no viene;
- `409 conflicto_de_version` si la que mandas no es la actual (con `detalle.version_actual`);
- `409 borrador_enviado` / `409 borrador_borrado` si mientras tanto se envió o se borró en otro sitio;
- `409 no_es_borrador` si el `id` es de un correo que no es un borrador (no se guarda encima de la copia de un recibido).

La versión se reserva **antes** de hablar con el proveedor, así que dos ediciones a la vez con la misma versión no pueden pasar las
dos (la segunda recibe el `409`).

Así una edición vieja no pisa una nueva.

### Cuentas

El alta (`POST /cuentas`) acepta:

```json
{ "correo": "ana@ejemplo.com", "tipo": "imap", "preset": "icloud" }
{ "correo": "ana@ejemplo.com", "tipo": "imap", "servidores": { "imap": { "host": "imap.ejemplo.com", "puerto": 993 }, "smtp": { "host": "smtp.ejemplo.com", "puerto": 587 } }, "usuario": "ana", "contrasena": "…" }
{ "correo": "ana@ejemplo.com", "tipo": "gmail", "oauth": { "proveedor": "google", "cliente": "…", "secreto": "…" } }
```

- Los **presets** (`icloud`, `gmail`, `google`, `microsoft`, `outlook`) traen los servidores.
- Con `contrasena` se guarda en un archivo de secretos (`<id>.clave`, `0600`).
- Con `oauth` la cuenta queda pendiente: se llama a `/cuentas/<id>/autorizar`, se abre la `url`, y la vuelta a
  `/oauth/volver?code=&state=` guarda el refresco.
- La cuenta nueva **entra en la sincronización al darla de alta**, sin reiniciar el servicio: una pasada en ese momento, su reloj
  (`ATENEA_CORREO_CADA_IMAP` o `ATENEA_CORREO_CADA_GMAIL`) y, si es IMAP, su IDLE. Antes solo se hacía al arrancar, y una cuenta dada
  de alta por la API no tenía ni reloj ni IDLE hasta reiniciar. La baja hace lo contrario: para su reloj y suelta su IDLE.

### La vuelta del consentimiento (`/oauth/volver`)

Es una **ruta pública** (contrato §3): la redirección llega del navegador, después de Google o de Microsoft, y no trae la cookie de
sesión de la puerta (que es `SameSite=Strict` y no viaja en una navegación desde otro sitio). La puerta la pasa con
`X-Atenea-Sujeto: anonimo` y **sin permisos**, y esta app la deja pasar sin mirar permisos. Lo que la protege es suyo:

- **`state` de un solo uso**: lo da `/cuentas/<id>/autorizar`, se guarda en la tabla `oauth_estados` y se **gasta** al volver (se
  borra antes de canjear nada, así que un enlace repetido contesta `400 estado_mal`).
- **Vida corta**: 10 minutos (`caduca_en_ms` en la respuesta de `autorizar`). Pasados, `400 estado_caducado`.
- **Atado a la cuenta** que empezó la autorización (y a su proveedor): el testigo guarda la cuenta, el proveedor y el verificador
  de PKCE; si la cuenta no existe o cambió de proveedor, no vale.
- **PKCE** (RFC 7636, `S256`): la `url` de `autorizar` lleva `code_challenge` y el canje manda el `code_verifier`. Un código que se
  robe por el camino no sirve sin el verificador, que no sale del servidor. Lo admiten Google y Microsoft.
- Si el proveedor vuelve con un `error` (el dueño dijo que no), se contesta `400 consentimiento_rechazado` y el testigo se gasta
  igual.

Esta ruta **viene sin `Idempotency-Key`**: la protege el `state`, no la clave.

**Qué contesta** (contrato v0.7: con dos orígenes, la vuelta vive en el de la web):

- A un **navegador** (`Accept: text/html`, que es como vuelve el dueño desde Google o Microsoft): una redirección `303` a la web de
  Correo, en una ruta relativa de este mismo origen y sin ningún dato de la cuenta, del proveedor ni del `state`:
  `/correo/cuentas?oauth=ok` si fue bien, o `/correo/cuentas?oauth=error&motivo=<codigo>` si no (el `<codigo>` es el código corto
  del error de arriba, nunca su texto). La web lo cuenta («Cuenta autorizada», o por qué no) y quita la consulta de la barra.
- A **cualquier otro cliente** (un script, una prueba): el JSON de siempre (`200` con `{ cuenta, correo, autorizada, proveedor }`, o el error).
- Errores: `400 falta_correo`, `400 cuenta_mal`, `409 cuenta_repetida`, `400 falta_servidor`, `400 falta_permiso`,
  `400 falta_cliente_oauth`, `400 falta_oauth`.

Guías: [`AUTORIZACION-GOOGLE.md`](AUTORIZACION-GOOGLE.md) y [`AUTORIZACION-MICROSOFT.md`](AUTORIZACION-MICROSOFT.md).

## La web

La web va en el mismo servidor, pero **no** es API: no lleva `/api/v1` ni se firma. La ruta pública del contrato §3 es `/correo/…`, y
la puerta pasa a este servidor la ruta tal y como la pidió el navegador en `X-Atenea-Ruta-Original` (que puede no ser la que llega,
porque la puerta quita su prefijo).

Si la página de la puerta no está en `/` (la web de Atenea vive dentro de otra web del mismo dominio, contrato v0.7), la puerta manda
`X-Atenea-Portada` con su ruta (por ejemplo `/atenea/`). El servidor la **valida** (solo vale una ruta de este origen: una sola `/` al
principio, sin `//`, esquema, `..`, consulta ni caracteres raros; si no, `/`) y la deja en el `index.html` como
`<meta name="atenea-portada" content="/atenea/">`; con la portada en `/` el `index.html` queda como siempre. La web la vuelve a validar
y es a donde lleva «Entrar de nuevo» cuando no hay sesión.

- `GET`/`HEAD` de `/correo/` y de cualquier ruta de la app (`/correo/c/enviados`, `/correo/correo/<id>`, `/correo/cuenta/<dirección>`,
  …) devuelve `index.html` (la app es de una sola página) con `<base href="/correo/">`. Se mira la ruta **sin su consulta**: una
  dirección acaba en `.com` y una etiqueta en `v1.2`, y eso son páginas, no archivos.
- `GET` de `/correo/assets/…` y del resto de lo construido, tal cual, con su tipo (también si la petición trae `?v=1`).
- Un `404` solo para un estático que no está: algo dentro de `assets/` o con la extensión de lo que la web sirve (`.js`, `.css`,
  `.png`…). Todo lo demás, `404`; los métodos que no son `GET`/`HEAD`, `405`. Las rutas con `..`, `%2f` o una barra doble, `404`, y
  nada se sirve desde fuera de la carpeta de la web, tampoco por un enlace simbólico que alguien meta dentro.
- Las cabeceras de seguridad de la suite (CSP, `X-Content-Type-Options`, `Referrer-Policy`) van también en la web. La CSP es la de
  la suite con **una diferencia, la de Correo**: `img-src 'self' data: blob: https:`, porque es la única app que enseña las
  imágenes de un correo, y solo cuando se pulsa «mostrar imágenes» en ese correo (su `iframe` lleva su propia CSP, que no deja
  entrar ninguna imagen remota hasta entonces ni ninguna por `http:`).

Si la web no está construida, esas rutas contestan `404` y la API funciona igual. La web habla con la API por `/api/v1/correo/…`
(su propia ruta pública), así que no depende de dónde esté.

## Paginación

`?limite=` (50 por defecto, **200 como mucho**; lo que pase se recorta) y `?despues=<cursor>`. El cursor es opaco (base64url de un
JSON `{ fecha, id }`) y no se interpreta: se manda tal cual vino en `siguiente`. Cuando no hay más, `siguiente` es `null`.

Vale para `/correos`, `/buscar` y las acciones `correos` y `buscar`. En la **bandeja unificada** (sin `cuenta`) el cursor va sobre la
lista ya mezclada, no sobre cada cuenta por separado: seguir los `siguiente` da todos los correos, una vez cada uno, sin saltarse
ninguno aunque las cuentas no tengan los mismos (comprobación de la web de Correo, hallazgo 7).

## Eventos

`GET /api/v1/correo/eventos` es un flujo SSE (§8):

```
id: 12
data: {"tipo":"correo_nuevo","id":12,"fecha":"2026-11-30T09:15:00.000Z","datos":{"ids":["c_3hq8z0v2k1ma"],"cuantos":1,"avisar":true,"aviso":{"titulo":"Luis","cuerpo":"Factura de la luz"}}}
```

- `Last-Event-ID` (o `?desde=`) pide los que ya pasaron: no se pierde nada al reconectar, y no se repite lo que ya llegó (cada
  evento va una sola vez).
- `correo_nuevo` lleva `datos.avisar: true` (se queda por compatibilidad) y `datos.aviso: { titulo, cuerpo }`, que es lo que la
  puerta necesita para interrumpir: su centinela solo manda el aviso al iPhone cuando los `datos` de un evento traen `aviso` con un
  `titulo`. Un correo nuevo: el título es el remitente y el cuerpo, el asunto (o el extracto si no tiene asunto). Varios: el título
  es «N correos nuevos» y el cuerpo, el asunto del más reciente.
- `correo_cambiado` es lo que **cambió o se borró en otro sitio** (leído o destacado en el móvil, un correo borrado desde otro
  cliente): `datos: { cuantos, borrados, cambiados }`. **No lleva `aviso`**: un borrado no es una noticia para el iPhone. Las
  ventanas lo usan para refrescar la lista y los no leídos. Sale una vez por cada cambio (es el estado el que cambia, no un reloj).
- Hay un cupo de flujos abiertos aparte del de peticiones: si se llena, `503 demasiados_flujos`.
- Un latido cada 25 s para que no se caiga la conexión. El latido **no** revalida la firma: el flujo vive hasta que la puerta
  cierra la conexión (es la única que sabe si un dispositivo o una sesión siguen valiendo).

### Cuándo llega

El correo nuevo —y lo borrado o marcado en otro sitio— se ve **en segundos**, con su evento y su aviso, una sola vez:

- **IMAP**: una sesión `IDLE` por cuenta vigila la entrada. En cuanto el servidor dice algo (`EXISTS`, `EXPUNGE`, `FETCH`) se hace una
  pasada de la entrada en otra conexión (las ráfagas se juntan en una sola pasada: 300 ms). No hace falta que acabe la ventana del
  IDLE (10 min, que se renueva sola). Al entrar en IDLE —también tras una caída— se hace una pasada, así que lo que llegó mientras no
  se escuchaba se ve igual. **Si la conexión se cae o se queda muda** (no contesta al `DONE` en 30 s), se corta y se reconecta con una
  espera creciente con azar (15 s, 30 s, 1 min… hasta 5 min; una sesión que dura un minuto empieza de cero): un servidor que no
  contesta no recibe una conexión nueva por segundo. Un servidor que **no anuncia IDLE** se sincroniza con un reloj corto de la entrada
  (`ATENEA_CORREO_CADA_SIN_IDLE`, 60 s) y nunca se intenta vigilar. Las demás carpetas las ve la pasada entera (`ATENEA_CORREO_CADA_IMAP`,
  5 min). `GET /salud` dice cómo se entera cada cuenta IMAP: `vigilancia: "idle" | "reloj" | "reconectando"`.
- **Gmail** (por API, que no tiene IDLE): se pregunta por el historial cada `ATENEA_CORREO_CADA_GMAIL` (15 s), una llamada barata
  que casi siempre vuelve vacía (y `al_dia` la fuerza al momento). Tarda, como mucho, eso; si Google pide esperar por cuota, la cuenta espera.
- Venga por IDLE o por el reloj, un correo es **un solo evento y un solo aviso**: lo que ya está en la copia no se vuelve a avisar, y dos
  pasadas nunca corren a la vez (lo que llega durante una pide otra después, no se pierde).

## Límites

- Cuerpo de la petición: **20 MB** (`413 cuerpo_enorme`).
- Trabajo por petición: **110 s** (`504`); los envíos retenidos y la sincronización van por su lado.
- Conexiones: 64; flujos de eventos: aparte.
- `Idempotency-Key` de más de 200 caracteres: `400 clave_larga`. La clave vale para **una acción** (clave + sujeto + acción, y su
  objeto si lo lleva: `deshacer_envio <envío>`): la misma clave en dos acciones distintas no devuelve la respuesta de la otra, y las
  dos formas de pedir la misma (`POST /<acción>` y `POST /acciones/<acción>`) son la misma clave. Si otra petición está usando esa
  clave en la misma acción, la segunda espera a la primera y contesta lo mismo.
- Base ocupada: `503 ocupada` si otro proceso la tiene un momento (se reintenta con la misma clave, que no repite el efecto).

## Lo que cambia respecto al prototipo

Conservadas las acciones con su nombre, sus argumentos y su resultado (las apps de Apple y otro agente ya están programados contra
esa lista), esto es lo que **no** es igual:

| Qué | Prototipo | Aquí |
|---|---|---|
| IDs | `cuenta.g.gid` / `cuenta.sha1.uid` | `c_` + 12 base32 del `Message-ID` normalizado (§6), fijo aunque se mueva; el de dentro se queda para hablar con el proveedor y no sale |
| Respuesta de una acción | `{ ok, resultado }` | el resultado tal cual; los errores, `{ error: { codigo, mensaje } }` (§5) |
| Errores | texto suelto | código corto, frase en español y el HTTP que toque |
| Paginación | `limite` y poco más | `limite`/`despues` con cursor opaco y `siguiente` |
| Idempotencia | no | `Idempotency-Key`, 24 h, por sujeto y por acción (las dos formas de la ruta comparten clave) |
| Envíos | directos | retenidos (configurable) con `deshacer_envio`; un dudoso se comprueba por `Message-ID` y, si no aparece, espera a que su dueño decida (`reenviar_envio`/`descartar_envio`): nunca se reenvía solo |
| Borradores | sin versión | con versiones: una edición vieja no pisa una nueva, y avisa si se envió o borró |
| Cuentas | cableadas en la instalación | alta, prueba, autorización y baja por la API, con presets y secretos en archivos |
| `cuentas` | acción que lista | el listado sigue (`GET /cuentas`, `POST /acciones/cuentas`); `POST /cuentas` es el alta |
| Prefijo | `/api/v1/correo/…` | el mismo, y también `/api/v1/…` y `/…` (la puerta quita lo que quiera) |
| Socket de la caja y claves TCP | sí | fuera: la puerta es la única que habla con las apps |
| Evento de correo nuevo | `nuevo` | `correo_nuevo`, con ids `c_`, `datos.avisar: true` y `datos.aviso: { titulo, cuerpo }` |
| Cambios en otro sitio | no | `correo_cambiado` (`datos: { cuantos, borrados, cambiados }`, sin aviso) |
| Llegada del correo | IDLE y relojes | IDLE que avisa según llega (segundos), reconexión con espera creciente y reloj corto sin IDLE (ver [Cuándo llega](#cuándo-llega)) |
| `buscar` | solo la copia | la copia, y `buscar --servidor` fuerza una pasada (salvo en solo lectura) |
| Modo solo lectura | sí | sí, y cubre también las carpetas y `buscar --servidor`; la cola no corre |
| Cuota de Gmail | cupo y espera | igual, y un 403 en los metadatos **para la cuenta** (no se apunta el `historyId`); la lista de pendientes se ve en `/salud` |
