# La app de Correo de Atenea (iPhone y Mac)

Una app de correo para una instalación de [Atenea](https://github.com/PabloPC05/atenea), con todas las cuentas en una bandeja, la
conversación entera, búsqueda, redactar y responder, la copia en el aparato para poder leer sin conexión y los avisos de Apple.

- **Un proyecto, dos destinos**: `AteneaCorreo` (iPhone) y `AteneaCorreoMac` (Mac), con lo común en `Fuentes/Comun` y lo propio de
  cada plataforma en su carpeta.
- **SwiftUI**, iOS 26 y macOS 26 (las actuales menos una, contrato §10), Swift 6.
- Depende de **`AteneaKit`**, el paquete del monorepo (`../../../apple/AteneaKit` desde esta carpeta): el cliente de la puerta, el emparejamiento, el
  Llavero, los IDs y las citas y la copia local.
- Proyecto generado con **XcodeGen** y compilado con `xcodebuild` **sin firmar**. Nada de TestFlight ni de certificados.
- Las pruebas van **dentro de la app** (`@testable import`), no compilando otra vez su código; el servidor de juguete es el producto
  `AteneaKitJuguete` del paquete, el mismo que usan las pruebas de `AteneaKit`.

## Cómo se compila y se prueba

El paquete `AteneaKit` se toma del monorepo (`../../../apple/AteneaKit` desde `apps/correo/apple`). Si está en otro sitio:

```sh
ATENEAKIT_RUTA="/ruta/a/atenea/apple/AteneaKit" ./guion/compilar.sh
```

Se respetan las rutas con espacios y las rutas relativas o absolutas; si falta `Package.swift`, el guion lo dice y sale con error.

```sh
./guion/generar-proyecto.sh     # deja AteneaCorreo.xcodeproj (no va en git)
./guion/compilar.sh             # iPhone (simulador) y Mac, sin firmar
./guion/pruebas.sh              # las pruebas en el Mac y en el simulador
./guion/pruebas-firmadas.sh     # lo mismo en el simulador, firmado ad-hoc (para el Llavero de verdad)
./guion/pruebas-reales.sh       # contra la puerta y el correo de verdad (antes: pruebas-reales/arrancar.sh --limpio)
./guion/capturas.sh <carpeta>   # cada pantalla con el correo de muestra, en claro, oscuro y letra grande (iPhone y Mac)
./guion/pruebas-rutas.sh        # resuelve las rutas del generador y del arnés en Linux, sin Xcode
```

Sin firmar no hay derecho al Llavero: emparejar fallaría en el último paso. Para que se pueda probar igual, la app usa
`LlaveroConRespaldo` (el del sistema y, si no deja, uno en memoria) y `guion/pruebas-firmadas.sh` firma ad-hoc con
`Entitlements/AteneaCorreo-adhoc.entitlements`.

Lo que hacen a mano los guiones:

```sh
xcodebuild -project AteneaCorreo.xcodeproj -scheme AteneaCorreo \
  -destination 'platform=iOS Simulator,name=iPhone 17' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project AteneaCorreo.xcodeproj -scheme AteneaCorreoMac \
  -destination 'platform=macOS' CODE_SIGNING_ALLOWED=NO build
```

## Qué hay

| Dónde | Qué |
|---|---|
| `Fuentes/Comun/Modelo/ClienteCorreo.swift` | las acciones del prototipo del correo, por la puerta: `cuentas`, `carpetas`, `buscar`, `leer`, `hilo`, `preparar`, `enviar`, `marcar`, `mover`, `etiquetar`, `adjunto`, `borradores`… |
| `Fuentes/Comun/Modelo/EstadoApp.swift` | todo lo que la app sabe y hace: la bandeja, el mensaje abierto, el envío, la cola sin conexión, los eventos |
| `Fuentes/Comun/Modelo/Redaccion.swift` | el borrador, responder y reenviar, las direcciones, las citas y las fechas |
| `Fuentes/Comun/Modelo/CopiaCorreo.swift` | la copia del correo en el aparato (sobre la copia local de AteneaKit) |
| `Fuentes/Comun/Vistas/` | la bandeja (una fila por conversación si el servidor las dice), la lectura en tarjetas con el HTML aislado (`VistaCuerpoHTML`), redactar con fichas, los ajustes y el emparejamiento; las piezas comunes en `EstiloAtenea.swift` |
| `Fuentes/iOS/` | la app del iPhone: búsqueda arriba, buzones en una hoja, deslizar, «Redactar» flotante y el lector de QR |
| `Fuentes/macOS/` | la app del Mac: tres columnas, acciones al pasar el ratón, el menú «Mensaje» con sus atajos, redactar en su ventana y Ajustes en la suya |
| `Pruebas/` | las pruebas, el servidor de juguete (una puerta y un correo de mentira, en `127.0.0.1`) y las de verdad (`Soporte/ServidoresReales.swift`) |
| `Pruebas/UI/` | las XCUITest: la del iPhone empareja, abre y archiva contra los servidores de verdad; la del Mac, escrita y saltada aquí |
| `pruebas-reales/` | el arnés: los juguetes de IMAP y SMTP, el dueño de la instalación y los guiones para levantar la puerta y el correo de verdad (ver [`pruebas-reales/README.md`](pruebas-reales/README.md)) |

## Decisiones

- **La API del correo son las acciones del prototipo**, tal cual: sus argumentos y sus respuestas. Cada acción va a
  `POST /api/v1/correo/acciones/<accion>` (el servidor acepta también `POST /api/v1/correo/<accion>`) con el objeto de argumentos en
  el cuerpo, y la app acepta que el resultado venga suelto o dentro de `{"resultado": …}`. Es el único sitio de la app que sabe de
  rutas (`ClienteCorreo`): si el servidor decide montarlo de otra manera, se cambia ahí y nada más.
- **La bandeja se pide por páginas**: `GET /api/v1/correo/correos` con `cuenta`, `carpeta`, `consulta`, `limite` y el cursor opaco
  que devuelve la página anterior, en vez de `buscar` para todo. De ahí sale `PaginaDeCorreos` (`correos`, `siguiente`), que la
  bandeja usa de 50 en 50 con el botón «Cargar más»; al añadir la página siguiente se descarta lo que ya estaba (ni duplicados ni
  huecos). El `siguiente` **no** se guarda como cursor de la copia: es la posición de una consulta concreta, no la de la colección.
- **«Archivar» se manda como `archivo`**: la app dice «archivar» en sus acciones y el cliente lo traduce al nombre de carpeta que
  entiende el servidor (`destinoParaElServidor`). Si el servidor aprende a llamarlo de otra forma, se cambia en un sitio.
- **Una escritura que el servidor no hace es un error**: `mover` y `marcar` contestan con `hechos` y `errores`; si no hay ni un
  hecho y sí errores, el cliente lanza el `ErrorAtenea` del primer error en vez de dar el cambio por bueno y dejar la pantalla
  mintiendo.
- **HTTP solo para `127.0.0.1`**: las dos `Info.plist` llevan `NSAllowsLocalNetworking` y nada de `NSAllowsArbitraryLoads`; una
  instalación de verdad se habla por HTTPS (§4.4). Es lo que deja probar contra la puerta y el correo reales en esta máquina.
- **El código y el QR** (§4.2, v0.4): el QR es **el código y nada más**, los ocho caracteres del alfabeto de Crockford
  (`ABCD2345`); la dirección de la instalación se escribe en la pantalla, que la app ya sabe a quién habla. El código se puede
  escribir a mano y se lee como dice el contrato: da igual mayúsculas o minúsculas, `I` y `L` valen por `1`, `O` por `0`, y los
  espacios y los guiones se ignoran (un `U` no es del alfabeto y se dice antes de llamar a la puerta). `Invitacion`, en `AteneaKit`,
  sigue leyendo el `atenea://…` de una puerta de antes; una dirección sin HTTPS solo vale en `127.0.0.1`.
- **La retención y el «deshacer»** del envío los da el servidor: `enviar` contesta `{ id, envio, estado, retiene_hasta, deshacer }`.
  El `id` es el `c_…` del correo y **`envio` es el que pide `deshacer_envio`**; la app usa ese, y solo ofrece «deshacer» si el estado
  es `retenido`. Un `estado: "dudoso"` (`sin_confirmar`) no se ofrece para deshacer y se dice con un aviso que no se va solo: pudo
  salir, hay que mirarlo en Enviados y no se vuelve a mandar el mismo borrador sin mirar. **Y tiene salida**: en Redactar, un
  «Ya lo he mirado: volver a mandarlo» desbloquea ese borrador cuando se ha comprobado que no salió.
- **Sin conexión**: se lee de la copia del aparato (`AteneaKit.CopiaLocal`) y lo que se escribe se queda en la cola
  (`CambioPendiente`) con su acción y sus argumentos; se manda **al arrancar la app, cada vez que una recarga de la bandeja llega
  al servidor** (es la señal de que la conexión ha vuelto) y a mano (el botón de Ajustes y el aviso de «N por mandar» de la bandeja),
  en orden y una pasada a la vez. Un envío encolado lleva **la misma clave de idempotencia que su primer intento**: si aquella
  petición llegó y lo que se perdió fue la respuesta, el reintento devuelve aquel envío en vez de mandar el correo otra vez. Solo
  cuenta como «sin conexión» no llegar a la puerta (una respuesta que no se entiende no lo es). No hay monitor de red. Lo que el
  servidor rechaza siempre se aparta tras cinco intentos y se puede ver en Ajustes; un corte de red no gasta intentos.
- **Archivar sin conexión no se deshace a la vista**: si el cambio se ha encolado, el mensaje se queda fuera de la lista y la copia
  lo apunta, para que al reabrir la app no vuelva a Recibidos.
- **Abrir un mensaje solo lo marca leído si hay `gestionar`**: `leer` con `marcar_leido` escribe en el buzón y el servidor pide
  `gestionar`, no `leer`.
- **Un 401 (el dueño revocó el aparato) borra la clave y abre el emparejamiento** (§4.2.4), en vez de seguir con la copia.
- **El servidor manda**: cuando llega algo del servidor, la copia solo se actualiza si no es más viejo. Lo que se hizo sin conexión
  no se pisa: se manda.
- **Una bandeja, un color por cuenta**: el color sale del orden de las cuentas (el mismo en todas las pantallas) y se ve en el punto
  de la lista, en el nombre de la cuenta y en la cabecera del mensaje. Sin dos cuentas del mismo color.
- **La lectura enseña la conversación**: el mensaje, el citado recogido en un desplegable y, si el mensaje tiene hilo, los anteriores
  en orden. Debajo, la cita del contrato (`[correo: c_… · fecha · «asunto»]`) para copiarla a la memoria.
- **El HTML del mensaje se pinta aislado** (`VistaCuerpoHTML`): un `WKWebView` con un `WKContentWorld` sin JavaScript, sin almacén
  de datos, con `default-src 'none'` en la política de contenido (ni imágenes remotas ni fuentes ni marcos: nada sale del aparato al
  abrir un correo) y sin navegar a ningún sitio: los enlaces se enseñan, no se siguen. Si el mensaje trae `html`, se ve el HTML y el
  texto queda en un desplegable; si no, solo el texto.
- **Adaptada a cada plataforma**: en el iPhone, pestañas, una lista que se lleva el ancho y deslizar para archivar (derecha) o marcar
  y destacar (izquierda); en el Mac, tres columnas (buzones, bandeja, lectura), selección con el teclado y atajos: ⌘N nuevo, ⌘R
  responder, ⇧⌘R reenviar, ⌫ archivar, ⇧⌘L no leído, ⌘, ajustes.
- **Los avisos, por la parte de la app**: se pide permiso, se registra en APNs y el token se manda a la puerta
  (`POST /api/v1/dispositivos/avisos` con `{ token, entorno }`; el dispositivo sale de la clave). El destino lleva el derecho
  `aps-environment` en `Entitlements/AteneaCorreo.entitlements`. La app **no habla con Apple para mandar avisos** ni guarda ninguna
  clave de la instalación (§8).
- **La copia del correo está protegida**: la carpeta `Application Support/Atenea/Correo` queda fuera de la copia de iCloud y, en
  iOS, con `NSFileProtectionCompleteUnlessOpen`; son cuerpos de correo y se pueden volver a bajar del servidor.

## El diseño

Sigue la guía de diseño de Atenea: la organización de un cliente de correo de siempre (dónde está cada cosa) con los componentes,
la letra, el color y los materiales del sistema y SF Symbols. Nada dibujado a mano que el sistema ya dé.

- **iPhone.** Arriba, los buzones (hoja), el título y Ajustes; debajo, la búsqueda en cápsula, con resultados según se escribe y
  con ámbito (este buzón o todo el correo). Filas con avatar de iniciales (color estable por dirección), remitente con el número
  de mensajes de la conversación, hora, asunto, extracto, adjuntos en fichas, la estrella y la cuenta. Deslizar: leído a la
  izquierda; archivar y papelera a la derecha. «Redactar» flota abajo a la derecha y se queda en el lápiz al bajar. La lectura,
  a pantalla completa: asunto grande con sus etiquetas, la conversación en tarjetas plegables con «para mí» desplegable y, al
  final, Responder · Responder a todos · Reenviar. Redactar es una hoja con De, Para con fichas, Cc/Cco, asunto y el original
  plegado.
- **Mac.** `NavigationSplitView` de tres columnas (la barra lateral con «Redactar» en cápsula, los buzones y las cuentas),
  la búsqueda en la barra, acciones al pasar el ratón por una fila, menú contextual, el menú «Mensaje» con todo lo de la barra
  y sus atajos, cada correo que se redacta en su ventana y Ajustes en la ventana de Ajustes (⌘,).
- **Avisos abajo**, en una cápsula opaca: «Enviando… Deshacer», lo que no se pudo (con «Reintentar» si fue al traer el correo,
  y quieto mientras siga fallando) y que no hay conexión. En el Mac, en la columna de lectura.
- **Al abrir un correo** se ve al momento lo que trae la lista de **ese** correo (nunca el que estaba abierto), con un indicador
  hasta que llega el cuerpo; si falla, el motivo y «Reintentar». El HTML crece hasta su alto (un solo scroll) y va sobre blanco,
  también en oscuro, como en Mail. Los nombres y asuntos los da el servidor ya decodificados (RFC 2047): la app no los toca.
- **Accesibilidad.** Dynamic Type hasta los tamaños de accesibilidad (las filas, las tarjetas y la redacción se ponen en
  columna), VoiceOver con etiquetas que dicen lo que se ve (sin leer, destacado, adjuntos, cuenta), claro y oscuro, menos
  movimiento (sin animaciones) y nada dicho solo con color (lo no leído va en negrita).

Las capturas (`guion/capturas.sh`) pintan cada pantalla con el correo de muestra del juguete: en el iPhone, la ventana entera;
en el Mac, una ventana que no se lleva el foco ni el ratón. macOS no pinta una ventana tapada (pantalla bloqueada) ni casi
transparente, que es como va para no molestar a quien usa el Mac: entonces la prueba del Mac se salta (y lo dice) en vez de dejar
imágenes en blanco. Con nadie delante, `CAPTURAS_MAC_A_LA_VISTA=1 guion/capturas.sh <carpeta>` la enseña de verdad unos segundos.

## Al día con el servidor

- **`correo_cambiado`** (algo cambió o se borró en otro sitio) vuelve a pedir la bandeja, como `correo_nuevo`.
- **Lo que no se hizo no se da por hecho.** `404 no_esta` y `422 no_se_hizo` se dicen con su motivo y la bandeja vuelve a ser la
  del servidor (no se encolan: no son cortes de red). Un `200` parcial devuelve a la lista lo que no se movió (o le quita la
  estrella que no se puso) y dice «No se ha podido con 1 de 2: …»; lo que quedó en la cola del servidor (`pendientes`) se dice
  como pendiente.
- **`preparar`**: `para`, `cc` y `cco` se leen como `[{ name, address }]` (y como cadenas, las de antes). Responder, responder a
  todos y reenviar salen **desde la cuenta del correo** (`cuenta`) y con **tu** dirección (`deSugerido`, que deja de mandarse si
  se cambia la cuenta de salida). Reenviar lleva el original citado una vez y sus adjuntos **por referencia**
  (`adjuntos: [{ de, indice }]`), que se pueden quitar antes de mandarlo. Todo sigue yendo por `enviar`, con su clave de
  idempotencia, su «deshacer» y la cola sin conexión.
- **Conversaciones.** La bandeja pide `GET /correos?hilos=true`; si el servidor pone a cada correo su `hilo`,
  `mensajes_en_hilo` y `sin_leer_en_hilo`, enseña una fila por conversación (la de su correo más reciente) y archivar o marcar
  la fila lo hace con todos los suyos que hay en la lista. Si no, una fila por correo, como antes.

## Cómo cumple el contrato

- §3: todo pasa por la puerta (`/api/v1/correo/…`), con la clave del dispositivo en `Authorization: Bearer`.
- §4.1 y §4.2: el emparejamiento con el código de un solo uso y la clave guardada en el **Llavero** del aparato, nunca en un archivo;
  los permisos que da la puerta deciden qué botones hay (sin `enviar`, no se redacta; sin `gestionar`, no se archiva).
- §5: fechas ISO 8601 (también en la copia local), errores con `codigo` y `mensaje` (se enseñan tal cual), `Idempotency-Key` en las
  escrituras y la misma clave al reintentar.
- §6: los IDs son `c_` + 12; la cita del mensaje se compone con el formato del contrato y se puede copiar.
- §8: los eventos llegan por SSE desde la puerta (`/api/v1/eventos`) y la app los aplica (`correo_nuevo` recarga la bandeja). El
  flujo se abre **al arrancar con la clave ya guardada y al emparejar**, no solo al reiniciar; al reconectar devuelve el
  `Last-Event-ID` tal cual llegó (`<app>:<id>`, `correo:12`), y entre intentos espera (15 s, doblando hasta 5 minutos), también
  cuando el flujo se cierra bien: no se martillea el servidor.
- §10: SwiftUI nativo, versiones mínimas actuales menos una, `AteneaKit` como dependencia y pruebas contra un servidor de juguete.
- §11: español en código, comentarios, mensajes y commits; AGPL-3.0; ningún dato personal (todo es `ejemplo.com`); nada contra
  servicios reales (el juguete está en `127.0.0.1`).

## Pruebas

84 pruebas por plataforma, con XCTest. Las de siempre van contra un servidor de juguete (el producto `AteneaKitJuguete` y
`Pruebas/Soporte`); las de integración, contra la puerta y el servidor del correo de verdad, y esas se saltan solas si no están
arriba:

```sh
./guion/pruebas.sh              # 68 pasan y 16 se saltan (no hay servidores)
./guion/pruebas-reales.sh       # las 84, las 16 contra la puerta y el correo de verdad
```

- **Cliente del correo** (18): cuentas, carpetas, búsqueda con sus filtros de carpeta, límite y destacados, leer (y marcar leído),
  hilo, preparar respuesta y reenvío, enviar (idempotencia comprobada, `envio` y `estado`), un envío dudoso, mover, marcar, adjuntos,
  deshacer por el `envio`, la salud, los usos y los errores (sin clave, acción que no existe, falta el destinatario).
- **Estado de la app** (30): cargar, abrir y guardar en la copia, archivar, leer sin conexión **con la fecha y la cita bien**,
  enviar y deshacer, la cola sin conexión **sin revertir la vista**, el vaciado automático al arrancar **y al recargar**, el envío
  encolado **con la clave de su primer intento**, el envío dudoso y su salida
  («ya lo he mirado»), el 401 que pide emparejar, los eventos sin martillear, **el flujo que se abre al emparejar**, el código del
  §4.2 leído como dice el contrato, `correo_nuevo`, no marcar leído sin `gestionar`, el token de avisos, el color estable, la copia
  fuera de las copias de seguridad y **la bandeja por páginas** (el «cargar más» sin duplicados y la búsqueda sin cursor).
- **Redacción** (8): direcciones escritas de mil maneras, el borrador listo o no (con asunto), responder y reenviar, las citas, las
  fechas y la cita del contrato; **«hoy» se mide contra la fecha que se pasa**, no contra el reloj.
- **Vistas** (7): las filas, las bandas de aviso, el hueco vacío, la barra lateral, la bandeja y la **banda de estado de la raíz** se
  pintan con `ImageRenderer` sin romperse; y el color de cada cuenta es siempre el mismo.
- **Cuerpo HTML** (5): el HTML se pinta en un mundo sin JavaScript, con la política `default-src 'none'`, sin almacén y sin seguir
  enlaces; y `html` se lee y se escribe en el modelo (también cuando el servidor no lo manda).
- **Integración real** (16, se saltan sin `ATENEA_REAL_*`): la bandeja de las dos cuentas, la paginación sin huecos ni repetidos
  (también con un correo que llega entre una página y la siguiente), el hilo con el HTML aislado, destacar y archivar, responder con
  su deshacer y reenviar sin él (sale una vez, con su `RV:`), un envío que llega al SMTP una vez, los eventos (y que vuelven solos
  tras caerse la puerta), un aparato revocado que pide emparejar, y sin conexión con la puerta caída: encolar y mandar al volver,
  un envío que sale **una** vez al volver, muchas pasadas sin red que no pierden nada, la recarga que vacía la cola y la bandeja
  que, al volver, es la del servidor (con lo que llegó entretanto). Cada una inyecta sus propios correos con un
  UUID para poder repetirse.
- **Interfaz del iPhone** (`Pruebas/UI`, XCUITest): empareja escribiendo el servidor y el código, comprueba que están las dos
  cuentas, abre un mensaje con HTML (y que hay un `webView`) y archiva. Se pasa en el simulador contra los servidores de verdad
  (`guion/pruebas-reales.sh`); `guion/pruebas.sh` la salta porque sin servidores no hay a quién emparejar.

## Lo que no se ha podido probar (y habría que mirar)

- **Los avisos de verdad**: hacen falta un certificado y el alta en APNs, y aquí se compila **sin firmar** a propósito. El camino
  está escrito (permiso, registro, token a la puerta), pero no se ha visto un aviso llegar a un iPhone.
- **El lector de QR**: el simulador no tiene cámara, así que la parte de la cámara no se ha ejecutado nunca; el código se puede
  escribir a mano y el analizador del QR sí está probado con `Invitacion`.
- **La interfaz en el Mac**: `Pruebas/UI` tiene también la versión de macOS, pero en esta máquina no se puede pasar: sin sesión
  gráfica, el `xcodebuild` arranca la app como «Disabled» y la prueba no encuentra ventana. Se salta sola (y `guion/pruebas.sh` la
  salta siempre) y queda escrita para pasarla en una máquina con sesión.
- **La firma de la puerta y la clave compartida** (§4.4) son de la puerta y del servidor del correo, no de la app: se prueban de
  punta a punta contra los servidores de verdad (el arnés firma las peticiones como la puerta), pero la app solo manda su clave de
  dispositivo.
- **Gmail y Microsoft**: el servidor habla IMAP y SMTP contra un juguete; no se ha probado contra un buzón de verdad, que es lo que
  haría falta para ver cómo se porta con las rarezas de cada proveedor.
- **El aspecto fino**: se comprueba que las vistas se pintan (`ImageRenderer`) y que la interfaz del iPhone funciona de verdad, pero
  no hay capturas de referencia ni pruebas de contraste.
