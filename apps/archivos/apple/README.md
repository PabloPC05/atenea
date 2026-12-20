# Archivos de Atenea para iPhone y Mac

Un Drive propio, nativo: la app de **Archivos** de [Atenea](https://github.com/PabloPC05/atenea) para el iPhone y el Mac. En el
iPhone ves y ordenas las carpetas de tu instalación, abres cualquier documento en la vista previa, subes desde Archivos, Fotos o la
cámara, compartes con un enlace que caduca, copias la cita para la memoria y te llevas lo que quieras **sin conexión**. En el Mac
tienes el primer destino nativo de escritorio: barra lateral, navegador de carpetas y vista de detalle.

- **Un proyecto, tres destinos**: la app del iPhone (`AteneaArchivos`, que se llama «Archivos»), su extensión para compartir desde
  otras apps (`Compartir`) y la app nativa del Mac (`AteneaArchivosMac`). Lo común en `Fuentes/Comun`, lo del iPhone en
  `Fuentes/iOS`, la extensión en `Fuentes/Compartir` y lo del Mac en `Fuentes/macOS`.
- **SwiftUI**, iOS 26 y macOS 26 (las actuales menos una, contrato §10), Swift 6 con concurrencia estricta.
- Depende de **`AteneaKit`** (`../../../apple/AteneaKit` desde esta carpeta): el cliente de la puerta, el emparejamiento, el Llavero, los IDs y las citas, la
  copia local y la cola. La estructura, los guiones y el estilo son los de la app de Correo.
- Proyecto generado con **XcodeGen** y compilado con `xcodebuild` **sin firmar**.
- **El Mac, todavía sin File Provider**: no hay extensión del Mac, ni integración con Finder, ni dominio de File Provider; los archivos
  se abren con la app del sistema después de bajarlos. La app del iPhone y su extensión siguen siendo las de siempre.

## Cómo se compila y se prueba

`AteneaKit` se toma del monorepo (`../../../apple/AteneaKit` desde `apps/archivos/apple`); si está en otro sitio,
`ATENEAKIT_RUTA=…` (con comillas si la ruta tiene espacios). Si falta `Package.swift`, el guion lo dice y sale con error.
Todo va en el simulador **iPhone 17e** (`DESTINO_IOS=…` para otro) y en el Mac (`platform=macOS`).

```sh
./guion/generar-proyecto.sh     # deja AteneaArchivos.xcodeproj (no va en git)
./guion/compilar.sh             # iPhone (app y extensión) y Mac, sin firmar y con -jobs 2
./guion/pruebas.sh              # pruebas del iPhone contra el juguete (las reales y la de interfaz se saltan)
./guion/pruebas-mac.sh          # pruebas del Mac sin ventanas ni TEST_HOST, contra el juguete
./guion/pruebas-firmadas.sh     # lo mismo firmado ad-hoc (el Llavero y el grupo de apps de verdad)
pruebas-reales/arrancar.sh --limpio && ./guion/pruebas-reales.sh && pruebas-reales/parar.sh   # contra la puerta y Archivos de verdad
pruebas-reales/arrancar.sh --limpio && node pruebas-reales/muestras.mjs && ./guion/capturas.sh /ruta && pruebas-reales/parar.sh
                                # capturas de todas las pantallas en claro, oscuro y letra muy grande (ver «El diseño»)
./guion/pruebas-rutas.sh        # resuelve las rutas del generador y del arnés en Linux, sin Xcode
```

`DERIVADO=…` cambia la carpeta de `DerivedData` (por defecto, `apple/DerivedData`, fuera de git); iOS usa `$DERIVADO/ios` y el Mac
`$DERIVADO/mac`. `JOBS=…` cambia los trabajos de `xcodebuild` (por defecto 2, para no ahogar la máquina).

## Qué hay

| Dónde | Qué |
|---|---|
| `Fuentes/Comun/Modelo/ClienteArchivos.swift` | la API del servidor (`docs/API.md`) por la puerta: listar, buscar, `id`/`ruta`/`resolver`, descargar, carpetas, mover, copiar, papelera, recuperar, subidas por trozos y enlaces. El único sitio que sabe de rutas |
| `Fuentes/Comun/Modelo/TransporteBytes.swift` | los bytes: subir un trozo con su progreso y bajar un documento a un archivo (lo que `AteneaKit` no hace, ver abajo) |
| `Fuentes/Comun/Modelo/Subidor.swift` | la subida por trozos de 8 MiB que sigue donde se quedó y no duplica |
| `Fuentes/Comun/Modelo/CopiaArchivos.swift` | la copia del aparato: cada carpeta vista, lo marcado sin conexión (con sus bytes), recientes, favoritos y por dónde va cada subida |
| `Fuentes/Comun/Modelo/EstadoApp.swift` | todo lo que la app sabe y hace: navegar, abrir, operar, la cola sin conexión, las subidas, los enlaces, los eventos |
| `Fuentes/Comun/Buzon/BuzonCompartido.swift` | el buzón entre la extensión y la app (lo compilan los dos destinos) |
| `Fuentes/Comun/Vistas/` | la carpeta en lista y en cuadrícula (con orden, selección múltiple y «+»), la búsqueda en cápsula con sus filtros (`Buscador.swift`), las miniaturas (`Miniatura.swift`), las acciones (menú contextual, deslizar, VoiceOver y la hoja del «⋯»), elegir carpeta, compartir con enlace, compartidos, papelera, recientes, destacados, ajustes y emparejar |
| `Fuentes/iOS/` | la app del iPhone: pestañas, la vista previa (QuickLook), el lector de QR y la cámara |
| `Fuentes/macOS/` | la app del Mac: `NavegadorMac.swift` (secciones, historial de carpetas, selección y datos del detalle), `VistaRaizMac.swift` (tres columnas), `VistaLateralMac.swift`, `VistaNavegadorMac.swift` (migas de pan, listas y estados vacíos, de carga y error), `VistaDetalleMac.swift` (información y acciones) y `AppArchivosMac.swift` |
| `Fuentes/Comun/Vistas/Compatibilidad.swift` | los colores del sistema con su nombre en iOS y macOS y los modificadores de barra que solo existen en iOS, para que lo común compile en los dos destinos |
| `Fuentes/Compartir/` | la extensión «Guardar en Archivos» (solo iPhone) |
| `Pruebas/` | las pruebas del iPhone, el juguete (`Soporte/ArchivosJuguete.swift`) y las de verdad (`Soporte/ServidoresReales.swift`); `Pruebas/MacPruebas`, las del Mac; `Pruebas/UI`, la de interfaz |
| `pruebas-reales/` | el arnés que levanta la puerta y el servidor de Archivos de verdad (ver su [README](pruebas-reales/README.md)) |

## Decisiones

- **Navegar es por carpetas y rutas; operar es por ID.** Las carpetas no tienen ID (lo dice el servidor) y un archivo recién llegado
  tampoco lo tiene en el listado hasta que el escaneo lo ve (`id: null`): cuando hace falta (compartir, la cita, guardarlo sin
  conexión, un favorito) se pide con `GET /id?ruta=`, que lo registra. Mover, copiar y tirar un documento van por su `f_…`, que no
  cambia aunque otro lo mueva a la vez; una carpeta, por su ruta.
- **Toda subida pasa por la cola**, con red o sin ella: el archivo se **copia** a la copia de la app (el original de Fotos o de
  Archivos no se toca), se apunta como `CambioPendiente` y se manda en trozos de 8 MiB (contrato §5, v0.6). Lo que el servidor
  confirma (`recibidos`) se apunta después de cada trozo: si se corta (o se cierra la app), sigue desde ahí. Las claves de
  idempotencia salen del ID del cambio (`<cambio>-preparar-<vuelta>`, `-trozo-<vuelta>-<desde>`, `-cerrar-<vuelta>`): si se pierde la
  respuesta de preparar o de cerrar, el reintento recibe la misma subida o el mismo documento, y no aparece un `nombre (1).ext`. Un
  trozo reenviado no rompe nada (el servidor compara los bytes); un 409 que dice «va por N» se sigue desde N; una subida que ya no
  está en el servidor (caducó a las 24 h) se empieza otra vez con claves nuevas.
- **El progreso es lo que el servidor tiene**: la barra avanza con los bytes que salen y, si se corta, vuelve a lo confirmado.
- **Sin conexión**: lo hecho (carpeta nueva, renombrar, mover, copiar, papelera, recuperar, subir) se ve ya en la pantalla y en la
  copia, y va a la cola **con la misma clave de idempotencia que su primer intento** (si la petición llegó y se perdió la respuesta, el
  reintento no la repite). La cola sale al arrancar, al volver a primer plano, en cada carga que llega al servidor y, mientras quede
  algo, cada 15 s (doblando hasta 5 minutos). Un corte o un 5xx no gastan intentos; lo que el servidor rechaza siempre se aparta a los
  cinco y se ve en Ajustes. Compartir y revocar no se encolan: el enlace lo crea el servidor y su token solo existe en la respuesta.
- **Lo marcado «Disponible sin conexión» se guarda con sus bytes** (`Application Support/Atenea/Archivos/SinConexion/<id>/`) y se abre
  sin red. El servidor manda: al arrancar con red, lo que ha cambiado allí se vuelve a bajar y lo que se ha movido se apunta. Lo abierto
  sin marcar queda en una caché; sin red se abre esa copia y se dice. La carpeta entera va fuera de la copia de iCloud y, en iOS, con
  `completeUnlessOpen`.
- **Recientes y favoritos son del aparato** (el servidor no los tiene): un favorito de archivo va por su ID y sigue al archivo si se
  renombra o se mueve.
- **La búsqueda** es la del servidor (nombre y texto, §7); sin red, por el nombre en las carpetas que se han visto, sin acentos ni
  mayúsculas.
- **La extensión no habla con la puerta**: la clave está en el Llavero de la app y una subida larga no cabe en el tiempo de una
  extensión. Deja una copia de lo compartido y su carpeta de destino en el **buzón del grupo de apps** (`group.org.atenea.archivos`) y
  la app lo pasa a su cola al abrirse o al volver a primer plano. La app apunta en el buzón las carpetas que conoce para que la extensión
  las ofrezca. Sin firma no hay grupo de apps: la extensión lo dice y no deja guardar.
- **La vista previa es QuickLook** (lo que pide la HIG para los archivos que la app no abre por sí misma), dentro de una barra propia con
  «Hecho», el nombre y «Compartir el archivo». La de SwiftUI (`quickLookPreview`) no enseñaba su barra a VoiceOver ni a XCUITest.
- **HIG y accesibilidad**: lo del menú contextual está también en la hoja del **«⋯»** (que se abre con el botón de cada fila o tarjeta,
  desde el menú y deslizando «Más»), la papelera va la última y en rojo, con confirmación; cada fila es un solo elemento para VoiceOver
  con su tipo, fecha, tamaño y si está sin conexión o destacado, y lleva acciones de VoiceOver (más acciones, destacar, renombrar, mover,
  papelera). Fuentes y colores del sistema (claro, oscuro y más contraste), todo crece con la letra (`@ScaledMetric`) y los botones
  pequeños tienen 44×44 pt. El tipo de un archivo se dice con el símbolo, no solo con el color; un estado (destacado, sin conexión, un
  enlace activo o revocado, un filtro puesto), con símbolo y palabra.

- **El Mac reutiliza lo común**: `EstadoApp`, los modelos (`Elemento`, `RutaArchivos`, `Tamano`…), `VistaEmparejar`, `VistaAjustes`,
  `BandaDeEstado`, `FilaDeElemento` y `VistaVacia` son los mismos del iPhone. La barra lateral tiene Mi unidad, Recientes, Destacados,
  Compartidos y Papelera; el navegador enseña la carpeta con migas de pan e historial (atrás, adelante y subir) y el detalle los datos
  del elemento (tipo, ubicación, ruta, tamaño, fecha, ID y cita, con `GET /id?ruta=` si el archivo aún no traía ID) y sus acciones.
  Sin permiso `gestionar` no se ofrecen las que cambian algo; un error del servidor con la lista vacía se enseña como error con su
  mensaje y «Reintentar», y sin emparejar se ofrece «Emparejar…».
- **UIKit aislado**: lo común usa `#if os(iOS)` para lo que solo existe en iOS (títulos de barra, teclado, cámara, pestañas) y en el
  Mac usa AppKit para lo que era UIKit: `NSPasteboard` al copiar, `NSImage` en las miniaturas de QuickLook y `NSWorkspace` al abrir un
  archivo. Las pruebas del Mac compilan las fuentes en su propio paquete sin `TEST_HOST`, así que no se abre ninguna ventana.
- **Lo que aún no hace el Mac**: nada de File Provider, Finder ni extensión de compartir; la vista previa integrada (QuickLook) y la
  búsqueda en cápsula quedan para entregas siguientes. Sin firma, el Llavero del Mac se repliega a memoria como en el iPhone.

## El diseño

Organización de Google Drive con componentes, materiales, letra y color de Apple (la guía de diseño de Atenea y la HIG de iOS 26):

- **Cuatro pestañas** abajo, como Drive: Recientes, Destacados, Compartidos (los enlaces de este aparato) y Archivos (la raíz se llama
  «Mi unidad»; el nombre de la app no va de título). La barra se encoge al bajar (`tabBarMinimizeBehavior`).
- **Búsqueda en cápsula arriba** en cada pestaña (`searchable` en el cajón de la barra), con resultados según se escribe, el ámbito
  «Todo / En esta carpeta» dentro de una carpeta y **fichas de filtro** «Tipo» y «Modificado». Ya no hay pestaña de buscar.
- **Avatar de la cuenta** arriba a la derecha (la inicial de la instalación, con un color fijo para cada dirección): abre Ajustes.
- **Carpeta**: arriba el orden («Nombre ↑», «Modificado», «Tamaño»; las carpetas siempre primero) y el conmutador lista/cuadrícula;
  **filas de una línea con «⋯»**; en cuadrícula, **fichas** para las carpetas y **tarjetas con miniatura** para los archivos; **«+»
  flotante** (carpeta nueva, subir de Archivos, de Fotos o hacer una foto); vacío con su acción y filas grises mientras carga.
- **«⋯» abre una hoja desde abajo** (media altura, con asa): la miniatura, tres acciones rápidas (compartir, destacar, sin conexión),
  el resto de acciones, la información y la papelera la última.
- **Selección múltiple** («Seleccionar» en el menú «Más» o en el menú contextual): las barras de arriba y de pestañas dejan sitio a
  «Todo / Hecho» y a una barra de acciones (mover, destacar, sin conexión, papelera). Mantener pulsado sigue abriendo el menú contextual
  (lo de Apple) en vez de seleccionar (lo de Drive): en el menú está «Seleccionar».
- **Miniaturas de verdad** (QuickLook) de lo que ya está en el aparato (marcado sin conexión o abierto alguna vez); de lo demás, el
  símbolo de su tipo en su color. La app no baja nada para pintarlas: lo pide el servidor (ver abajo).
- **Compartir** en una hoja con un solo botón destacado abajo («Crear el enlace»), y luego «Copiar» y «Mandar…»; **emparejar** con su
  presentación, los campos y «Emparejar» abajo, siempre a la vista (`safeAreaBar`), y también con Intro.
- **Subidas y avisos** en tarjetas de cristal encima de la barra de pestañas.
- «Favoritos» pasa a llamarse **Destacados** (lo de Drive); lo que se guarda en el aparato es lo mismo.

Las capturas de antes y de después (claro, oscuro y letra muy grande) las saca `guion/capturas.sh` con `Pruebas/UI/CapturasUITests.swift`
sobre una unidad de muestra inventada (`pruebas-reales/muestras.mjs`), en el simulador y contra la puerta y Archivos de verdad.

### Lo que le pediría al servidor de Archivos

1. **Miniaturas** (`GET /miniatura?id=&lado=`): sin ellas, la cuadrícula solo enseña la miniatura de lo que ya está en el aparato.
2. **Destacados y recientes en el servidor**, para que sean los mismos en todos los aparatos y en la web (hoy son de cada aparato).
3. **El espacio usado y el total**, para enseñarlo como Drive (en Ajustes o debajo de «Mi unidad»).
4. **Compartido conmigo** no existe (una instalación es de una persona): «Compartidos» son los enlaces que se han creado. Si el servidor
   diera los enlaces de **todos** los aparatos (`GET /enlaces` sin filtrar por aparato), la pestaña sería completa.
5. **Quién y cuándo** (última apertura) por documento, para ordenar Recientes por uso real y no por lo abierto en este iPhone.
- **Permisos** (API §3): sin `gestionar` no hay botón de añadir ni acciones que cambien nada; sin `enviar` no se comparte. Un 401 borra la
  clave y pide emparejar (§4.2.4).
- **HTTP solo para `127.0.0.1`** (`NSAllowsLocalNetworking`, para el arnés); una instalación de verdad va por HTTPS.

## Lo que le falta a AteneaKit (y está en la app)

No se ha cambiado `AteneaKit`; esto vive en la app y convendría subirlo:

1. **Bytes y progreso.** `ClienteAtenea` codifica el cuerpo como JSON y espera JSON de vuelta, y `Transporte` no da progreso:
   Archivos necesita mandar bytes (`PUT /subidas/<id>/trozos`) con su progreso y bajar documentos a disco. Está en
   `TransporteBytes.swift`, con las mismas cabeceras y los mismos errores del contrato.
2. **Más «sin conexión».** `ClienteAtenea.enviar` solo traduce a `sinConexion` cuatro `URLError` (sin internet, no conecta, conexión
   perdida y tiempo agotado); no encontrar el nombre, un DNS que falla o una conexión segura que no se abre se quedaban como `URLError`
   y la cola los contaba como rechazos (gastando intentos). `ClienteArchivos` los traduce.
3. **El Llavero para una extensión.** `Llavero` no admite un grupo de acceso (`kSecAttrAccessGroup`), así que la extensión no puede leer
   la clave del aparato: por eso el buzón.

## Cómo cumple el contrato

- §3 y §4.2: todo por la puerta (`/api/v1/archivos/…`) con `Authorization: Bearer`; emparejar con el código (o su QR) y la dirección;
  la clave en el Llavero (con repliegue a memoria sin firmar, como Correo).
- §4.4: los permisos de la puerta deciden qué se ofrece; el servidor lo vuelve a comprobar (probado: con solo `leer`, un 403).
- §5: errores con `codigo` y `mensaje` (se enseñan tal cual), cursores opacos devueltos tal cual, fechas ISO 8601, `Idempotency-Key` en
  todas las escrituras (y la misma al reintentar), trozos de 8 MiB por debajo del tope de la puerta.
- §6: los `f_…` y la cita `[doc: f_… · ruta]` para la memoria, también de un archivo que aún no tenía ID.
- §7: la búsqueda de Archivos; §8: los eventos de la puerta recargan lo que se ve, con `Last-Event-ID` tal cual y espera creciente.
- §10: SwiftUI nativo, `AteneaKit`, copia local en la que el servidor manda y pruebas contra un juguete (y contra los de verdad).
- §11: español, AGPL-3.0, ningún dato personal, nada contra servicios reales.

## Pruebas

70 pruebas (XCTest) en el simulador iPhone 17e, más la de capturas (que solo corre con `guion/capturas.sh`):

- **Contra el juguete** (59, `./guion/pruebas.sh`): modelos y rutas (6), el buzón de la extensión (4), el cliente por HTTP de verdad en
  127.0.0.1 (9: rutas, idempotencia, mover/copiar/papelera/recuperar por ID, una carpeta entera, descargar, compartir y revocar, los
  errores del contrato y el «sin conexión» de los dos caminos), el subidor (4: trozos con progreso, **un corte y seguir sin reenviar**,
  **la respuesta de cerrar perdida sin duplicar** y un archivo vacío), el estado (30: navegar y la copia, abrir y recientes, **lo marcado
  se abre sin red** y se pone al día, escribir con red, los rechazos, los permisos, **la cola sin red que se ve ya y sale una vez al
  volver**, la clave repetida, la cola que sale al cargar y que sobrevive a cerrar la app, lo apartado, **subidas cortadas que siguen
  en otra sesión**, subir sin red, cancelar, **el buzón**, compartir, la cita, favoritos que siguen al archivo, buscar con y sin red,
  emparejar, el 401 y la copia fuera de iCloud) y las vistas (6: claro y oscuro, letra grande, lo que dice VoiceOver y cada pantalla
  montada en una ventana).
- **Contra la puerta y el servidor de verdad** (10, `./guion/pruebas-reales.sh`): la raíz, abrir el PDF y su cita; carpeta nueva,
  renombrar, mover, copiar, papelera y recuperar con el mismo ID (comprobado en el disco del servidor); **una subida de 3 MiB con la
  puerta tirada a mitad que sigue al volver y llega entera y una vez** (sha256 en el disco); una subida de 9 MiB en dos trozos de 8 MiB;
  **sin red**: carpeta y subida encoladas, seis pasadas sin perder nada y, al volver, una vez cada cosa; lo marcado abierto con la
  puerta caída; **un enlace de un solo uso** que se descarga sin cuenta y luego da 404, y uno revocado que da 404; buscar; un aparato
  revocado; y uno con solo `leer`.
- **Interfaz** (1, XCUITest, en el simulador iPhone 17e contra los de verdad): emparejar escribiendo la dirección y el código, entrar en
  una carpeta, abrir el PDF en la vista previa y cerrarla, crear una carpeta, renombrarla y tirarla a la papelera desde el menú
  contextual.

### Pruebas del Mac

12 pruebas (XCTest, `./guion/pruebas-mac.sh`) sin red ni ventanas: el navegador (secciones, historial, subir, abrir carpeta y archivo,
selección), los estados de la lista (sin emparejar, cargando, vacío, error y con elementos), los datos del detalle, el emparejamiento
con el juguete y el montaje con `NSHostingView` de la barra lateral, el navegador, el detalle, las pantallas comunes de emparejar y
ajustes y la raíz. No se abren ventanas ni se lanza la app: el destino de pruebas es un paquete lógico sin `TEST_HOST`.

## Lo que no se ha podido probar

- **La extensión de compartir en marcha**: sin firma no hay grupo de apps, y lanzar la hoja de compartir de otra app desde XCUITest no
  es fiable. Está probado el buzón (lo que escribe la extensión y lo que recoge la app); la extensión compila y se empotra en la app.
- **La cámara y el lector de QR**: el simulador no tiene cámara (la app no ofrece «Hacer una foto» si no la hay). Elegir de Fotos y de
  Archivos son los selectores del sistema y no se han automatizado; lo que hacen después (copiar y encolar) sí está probado.
- **El Llavero y el grupo de apps de verdad**: `guion/pruebas-firmadas.sh` firma ad-hoc para eso, pero la tanda de este PR es sin firmar.
- **El aspecto fino**: se comprueba que todo se pinta (claro, oscuro, letra de accesibilidad) y la interfaz funciona; las capturas se
  miran a ojo (no hay comparación automática de imágenes).
- **El Mac con ventana y con documentos reales**: como esta tanda es sin ventanas ni firma, no se ha abierto la app del Mac ni se ha
  probado a mano la apertura con `NSWorkspace` de documentos de verdad, ni el Llavero del Mac firmado; lo que hay son las pruebas de
  navegador, estados, datos y montaje de vistas, y la compilación sin firmar. Tampoco hay todavía File Provider, Finder ni extensión
  de compartir en el Mac.
