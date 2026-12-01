# La app de Correo de Atenea (iPhone y Mac)

Una app de correo para una instalación de [Atenea](https://github.com/PabloPC05/atenea), con todas las cuentas en una bandeja, la
conversación entera, búsqueda, redactar y responder, la copia en el aparato para poder leer sin conexión y los avisos de Apple.

- **Un proyecto, dos destinos**: `AteneaCorreo` (iPhone) y `AteneaCorreoMac` (Mac), con lo común en `Fuentes/Comun` y lo propio de
  cada plataforma en su carpeta.
- **SwiftUI**, iOS 26 y macOS 26 (las actuales menos una, contrato §10), Swift 6.
- Depende de **`AteneaKit`**, el paquete del repo `atenea` (`apple/AteneaKit`): el cliente de la puerta, el emparejamiento, el
  Llavero, los IDs y las citas y la copia local.
- Proyecto generado con **XcodeGen** y compilado con `xcodebuild` **sin firmar**. Nada de TestFlight ni de certificados.

## Cómo se compila y se prueba

El paquete `AteneaKit` se toma del repo de al lado (`../atenea/apple/AteneaKit`). Si está en otro sitio:

```sh
ATENEAKIT_RUTA=/ruta/a/atenea/apple/AteneaKit ./guion/compilar.sh
```

```sh
./guion/generar-proyecto.sh     # deja AteneaCorreo.xcodeproj (no va en git)
./guion/compilar.sh             # iPhone (simulador) y Mac, sin firmar
./guion/pruebas.sh              # las pruebas en el Mac y en el simulador
```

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
| `Fuentes/Comun/Vistas/` | la bandeja con el color de cada cuenta, la lectura con la conversación, redactar, los ajustes y el emparejamiento |
| `Fuentes/iOS/` | la app del iPhone: pestañas, deslizar para archivar o marcar, y el lector de QR |
| `Fuentes/macOS/` | la app del Mac: tres columnas y atajos de teclado |
| `Pruebas/` | las pruebas y el servidor de juguete (una puerta y un correo de mentira, en `127.0.0.1`) |

## Decisiones

- **La API del correo son las acciones del prototipo**, tal cual: sus argumentos y sus respuestas. Cada acción va a
  `POST /api/v1/correo/acciones/<accion>` con el objeto de argumentos en el cuerpo, y la app acepta que el resultado venga suelto o
  dentro de `{"resultado": …}`. Es el único sitio de la app que sabe de rutas (`ClienteCorreo`): si el servidor decide montarlo de
  otra manera, se cambia ahí y nada más. Está dicho también en el PR, porque es un acuerdo con la pieza del servidor.
- **El QR y el código** (§4.2): se aceptan el código de 8 caracteres escrito a mano, una URL con `codigo` y `servidor`, un JSON con
  las mismas claves o un `atenea://ABCD2345`. La app no impone el formato: se adapta al que decida la puerta.
- **La retención y el «deshacer»** del envío los da el servidor (§5, idempotencia): si la respuesta de `enviar` trae
  `retencion_segundos` (o `deshacer_hasta`), la app enseña el botón de deshacer ese tiempo y llama a `deshacer_envio`. Si no lo trae,
  no hay botón: la app no inventa un envío diferido que el servidor no hace.
- **Sin conexión**: se lee de la copia del aparato (`AteneaKit.CopiaLocal`) y lo que se escribe se queda en la cola
  (`CambioPendiente`) con su acción y sus argumentos; al volver la conexión, `Sincronizador` los manda en orden y con la misma clave
  de idempotencia, así que reintentar no duplica un envío.
- **El servidor manda**: cuando llega algo del servidor, la copia solo se actualiza si no es más viejo. Lo que se hizo sin conexión
  no se pisa: se manda.
- **Una bandeja, un color por cuenta**: el color sale del orden de las cuentas (el mismo en todas las pantallas) y se ve en el punto
  de la lista, en el nombre de la cuenta y en la cabecera del mensaje. Sin dos cuentas del mismo color.
- **La lectura enseña la conversación**: el mensaje, el citado recogido en un desplegable y, si el mensaje tiene hilo, los anteriores
  en orden. Debajo, la cita del contrato (`[correo: c_… · fecha · «asunto»]`) para copiarla a la memoria.
- **Adaptada a cada plataforma**: en el iPhone, pestañas, una lista que se lleva el ancho y deslizar para archivar (derecha) o marcar
  y destacar (izquierda); en el Mac, tres columnas (buzones, bandeja, lectura), selección con el teclado y atajos: ⌘N nuevo, ⌘R
  responder, ⇧⌘R reenviar, ⌫ archivar, ⇧⌘L no leído, ⌘, ajustes.
- **Los avisos, por la parte de la app**: se pide permiso, se registra en APNs y el token se manda a la puerta
  (`POST /api/v1/dispositivos/<id>/apns`). La app **no habla con Apple para mandar avisos** ni guarda ninguna clave de la instalación
  (§8).

## Cómo cumple el contrato

- §3: todo pasa por la puerta (`/api/v1/correo/…`), con la clave del dispositivo en `Authorization: Bearer`.
- §4.1 y §4.2: el emparejamiento con el código de un solo uso y la clave guardada en el **Llavero** del aparato, nunca en un archivo;
  los permisos que da la puerta deciden qué botones hay (sin `enviar`, no se redacta; sin `gestionar`, no se archiva).
- §5: fechas ISO 8601, errores con `codigo` y `mensaje` (se enseñan tal cual), `Idempotency-Key` en todas las escrituras y la misma
  clave al reintentar.
- §6: los IDs son `c_` + 12; la cita del mensaje se compone con el formato del contrato y se puede copiar.
- §8: los eventos llegan por SSE desde la puerta y la app los aplica (`correo.nuevo` recarga la bandeja); al reconectar sigue con
  `Last-Event-ID`.
- §10: SwiftUI nativo, versiones mínimas actuales menos una, `AteneaKit` como dependencia y pruebas contra un servidor de juguete.
- §11: español en código, comentarios, mensajes y commits; AGPL-3.0; ningún dato personal (todo es `ejemplo.com`); nada contra
  servicios reales (el juguete está en `127.0.0.1`).

## Pruebas

38 pruebas por plataforma, con XCTest, contra el servidor de juguete del repo:

```sh
./guion/pruebas.sh
```

- **Cliente del correo** (14): cuentas, carpetas, búsqueda con sus filtros, leer (y marcar leído), hilo, preparar respuesta y
  reenvío, enviar (con la idempotencia comprobada: la misma clave no manda dos veces), mover, marcar, adjuntos, deshacer, y los
  errores (sin clave, acción que no existe, falta el destinatario).
- **Estado de la app** (11): cargar, abrir y guardar en la copia, archivar, leer sin conexión de la copia, enviar y deshacer, el
  correo que se queda en la cola sin conexión, mandar lo pendiente, los permisos del contrato y el emparejamiento completo.
- **Redacción** (8): direcciones escritas de mil maneras, el borrador listo o no, responder y reenviar, las citas, las fechas y la
  cita del contrato.
- **Vistas** (5): las filas, las bandas de aviso, el hueco vacío, la barra lateral y la bandeja se pintan con `ImageRenderer` sin
  romperse; y el color de cada cuenta es siempre el mismo.

## Lo que no se ha podido probar (y habría que mirar)

- **Los avisos de verdad**: hacen falta un certificado y el alta en APNs, y aquí se compila **sin firmar** a propósito. El camino
  está escrito (permiso, registro, token a la puerta), pero no se ha visto un aviso llegar a un iPhone.
- **El lector de QR**: el simulador no tiene cámara, así que la parte de la cámara no se ha ejecutado nunca; el código se puede
  escribir a mano y el analizador del QR sí está probado con `Invitacion`.
- **La firma de la puerta y la clave compartida** (§4.4) son de la puerta y del servidor del correo: la app solo manda su clave de
  dispositivo. Las pruebas usan un juguete que comprueba esa clave y nada más.
- **La retención del envío**: el juguete contesta `retencion_segundos: 5`; cuánto aguanta el servidor de verdad y qué contesta al
  deshacer está por ver cuando exista.
- **El aspecto fino**: se ha comprobado que las vistas se pintan y que las dos apps compilan, pero no hay pruebas de interfaz
  (XCUITest) ni capturas de referencia.
