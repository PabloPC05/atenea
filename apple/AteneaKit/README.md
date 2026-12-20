# AteneaKit

La librería que comparten las apps de Apple de Atenea (contrato §10): el cliente de la API de la puerta, el emparejamiento del
aparato y su clave en el Llavero, los modelos comunes, los IDs y las citas, los errores y la idempotencia, los eventos y una base
para la copia local.

Swift Package, sin dependencias. Versiones mínimas: **iOS 26** y **macOS 26** (las actuales menos una, contrato §10).

```swift
// En el monorepo, desde una app en `apps/<app>/apple`:
.package(path: "../../../apple/AteneaKit")
```

## Qué hay dentro

| Archivo | Qué lleva |
|---|---|
| `ClienteAtenea.swift` | el cliente `async/await`: `/salud`, `/api/v1/buscar` (todas o una app), `resolver/<id>`, `usos/<id>`, dispositivos, una petición a cualquier app, y los eventos |
| `Transporte.swift` | `URLSession` detrás de un protocolo (`Transporte`), para poder probar sin red; y un transporte falso con memoria |
| `Emparejar.swift` | `CodigoEmparejamiento` (8 caracteres), `Invitacion` (lo que trae el QR), `Emparejador` (el `POST /api/v1/dispositivos/emparejar`) y `CredencialDispositivo` |
| `Llavero.swift` | la credencial en el Llavero del aparato (`Security`), y una versión en memoria para las pruebas |
| `Modelos.swift` | `Permisos`, `Sujeto`, `ResultadoBusqueda`, `Evento`, `Salud`, `Dispositivo` y `ValorJSON` |
| `Identificadores.swift` | `IdentificadorDocumento` (`f_` + 8), `IdentificadorCorreo` (`c_` + 12), `IdentificadorNota`, `Referencia` (las citas) y las fechas del contrato |
| `Errores.swift` | `ErrorAtenea` con `codigo`, `mensaje` y `estado`; `Idempotencia` |
| `CopiaLocal.swift` | la copia local en SQLite: elementos por colección, «el servidor manda», fechas en ISO 8601, estado (cursores) y la cola de lo escrito sin conexión, con sus intentos |
| `Sincronizador.swift` | bajar por páginas y subir lo pendiente, con el cursor apuntado y los rechazos apartados |

Además del paquete, hay un producto `AteneaKitJuguete` con los **juguetes de prueba** (`ServidorJuguete`: un HTTP/1.1 mínimo con
sockets POSIX en `127.0.0.1`; `PuertaJuguete`: la puerta del contrato encima). Las apps lo usan en sus pruebas para no repetir la
copia, que es lo que pasaba antes: dos archivos de 315 líneas que se iban a separar.

## Cómo se usa

```swift
// Emparejar: el QR (o el código de 8 caracteres) y a guardar la clave.
let invitacion = Invitacion(texto: loEscaneado)!
let credencial = try await Emparejador().emparejar(
    invitacion: invitacion,
    servidor: URL(string: "https://ejemplo.com")!,
    nombre: "iPhone de Ana"
)
try Llavero().guardar(credencial)

// A partir de aquí, todo va con la credencial guardada.
let cliente = credencial.cliente()
let correo = try await cliente.buscar(en: "correo", consulta: "factura", limite: 50)

// Los eventos, sin perder ninguno al reconectar.
for try await evento in cliente.eventos(desde: ultimoVisto) {
    ultimoVisto = evento.id
    // …
}

// La copia local: el servidor manda, y lo que se escribe sin conexión espera en la cola.
let copia = try CopiaLocal(ruta: rutaDeLaCopia)
let sincronizador = Sincronizador(copia: copia)
try await sincronizador.bajar(coleccion: "mensajes") { cursor in
    // pedir la página al servidor y devolverla como PaginaLocal
}
```

## Decisiones

- **El alfabeto de los IDs es base32 de Crockford en minúscula** (`0123456789abcdefghjkmnpqrstvwxyz`): los IDs del contrato
  (`f_7k2m9xqa`, `c_3hq8z0v2k1ma`) encajan, y de paso nadie confunde una `O` con un cero ni una `l` con un uno. Al leer, `O` se
  convierte en `0` y `I`/`L` en `1`; los separadores (espacios, guiones) se quitan. **El código de emparejamiento usa el mismo
  alfabeto, en mayúscula** (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`, los 32 del §4.2, sin `I`, `L`, `O` ni `U`), porque los dicta una
  persona: un código con `U` no es del contrato y se dice antes de molestar a la puerta.
- **La copia local es SQLite**, no SwiftData: se prueba sin un contenedor ni una app de por medio (que es lo que hay en
  `swift test`) y el contrato solo pide que la copia siga al servidor. El esquema es a propósito genérico (una colección por cosa:
  `mensajes`, `cuentas`, `carpetas`…) para que cada app guarde sus modelos `Codable` sin que AteneaKit sepa de correo ni de archivos.
- **«El servidor manda»** está en una regla de la copia: al aplicar lo que llega, solo se escribe si lo que trae el servidor no es
  más viejo que lo guardado. Lo que se hace sin conexión no se pisa: va a la cola de pendientes y se manda cuando se puede.
- **`Transporte` aparte del cliente**: la mitad de las pruebas no necesitan red, y las que la necesitan hablan HTTP de verdad contra
  un servidor de juguete en `127.0.0.1` (sin tocar nada de fuera).
- **Las fechas van en ISO 8601 y se leen con dos formateadores** (con y sin fracciones de segundo) detrás de un cerrojo, porque
  `DateFormatter` no es `Sendable`. Las citas se escriben con el día en UTC.
- **Las fechas de la copia van en ISO 8601**, como las de la API: una `Date` guardada con el codificador de serie se leía como
  1970 (los modelos de las apps esperan texto), así que la copia usa su propio codificador y decodificador, y el decodificador
  entiende además el número que escribían las copias de antes.
- **Un cambio que el servidor rechaza siempre se aparta** tras `CopiaLocal.intentosMaximos` intentos, con el último error
  apuntado: se puede mirar en `pendientesDescartados()` en vez de reintentarse en cada pasada para siempre. **Un corte de red o un
  error que el contrato manda reintentar (5xx, 408, 429) no gasta intentos**: corta la pasada y apunta qué pasó, pero el cambio
  sigue esperando lo que haga falta (antes, cinco pasadas sin red apartaban lo que se hizo sin conexión y no llegaba nunca).
- **Los errores son del contrato**, no de cada app: `codigo`, `mensaje` y el estado HTTP, con dos atajos (`esDeSesion`,
  `esDePermiso`) para que la app sepa si mandar a emparejar o a pedir permisos.
- **Las escrituras llevan `Idempotency-Key`**, no las lecturas (§5): en un `GET` solo ensucia y estorba a las cachés. Si quien
  llama da una, se manda la suya; quien reintenta, repite la misma.
- **La clave de la credencial no sale ni con `dump`**: `CredencialDispositivo` lleva `description`, `debugDescription` y un
  `customMirror` con la clave tapada. El `dump` va al reflejo del `struct` y no pasa por `debugDescription`, así que sin el espejo
  sacaba la clave; `clave` sigue estando para quien la pide a propósito.
- **Una fila de la copia que no se entiende se dice** (`ErrorCopiaLocal.ilegible`, con la colección y el número de fila), como en
  `Llavero.todas()`: una que desaparece en silencio deja la pantalla mintiendo y no hay forma de saber qué pasó.

## Cómo encaja con la puerta (PR #3 de `atenea`)

Lo que estaba abierto se ha cerrado leyendo la puerta, y es lo que se prueba aquí:

1. **El QR lleva el código y nada más** (§4.2 desde la v0.4): el de ocho caracteres, con o sin guion. La app ya sabe a qué puerta
   habla, así que la dirección la pone la pantalla. `Invitacion` sigue leyendo además lo que daba la puerta antes
   (`atenea://emparejar?codigo=…&servidor=…` y `https://…/emparejar?codigo=…`), para que un QR viejo no se quede sin valer.
2. **La respuesta del emparejamiento** es `{ id, tipo, nombre, sujeto, permisos, clave, creado }` con `201`; se sigue aceptando
   `dispositivo_id` por si algún servidor de la suite lo manda así.
3. **El cuerpo del emparejamiento** es `{ codigo, nombre }`: el tipo (`dispositivo` o `agente`) lo elige el dueño al crear el
   código (`POST /api/v1/dispositivos/parejas`) y no se manda aquí.
4. **`GET /salud`** contesta `{ estado: "ok", … }`; `Salud.ok` sale de ahí (`estado == "ok"`) y también entiende `ok: true`.
5. **`GET /api/v1/eventos`** manda un evento por bloque SSE y el `id:` es el de la puerta, `<app>:<id>` (`correo:12`). Ese es el
   que `Evento.id` devuelve, aunque dentro del `data` venga el de la app (`12`), y el que se manda de vuelta en `Last-Event-ID`
   **tal cual llegó** (§8). Si el `data:` no es un evento del contrato, se entrega igual (no se pierde el hilo).
6. **`usos/<id>`** se lee con `usos` (correo) o con `notas` (archivos), y también si llega como lista suelta.
7. **La búsqueda de la puerta** añade `app` a cada resultado y `caidas` con las apps que no contestaron (§7); `ResultadoBusqueda`
   los guarda (y sigue leyendo los `parciales` con detalle de la puerta de antes, cuyos nombres se suman a `caidas`).
8. **El cursor de la búsqueda es siempre una cadena** (§5), también en lo que junta la puerta: si llega como objeto por app (la
   forma de antes), se guarda en una sola cadena opaca y ordenada en vez de romper la búsqueda entera. Se devuelve en `despues`.
9. **Los IDs van escapados por segmento** (`Ruta.segmento`): un ID con `/` no puede cambiar de ruta. La puerta rechaza las rutas
   con separadores codificados, así que un ID así contesta `400` en vez de ir a otro sitio.

## Pruebas

```sh
swift test                       # macOS (incluye los juguetes); las de la puerta de verdad se saltan
xcodebuild -scheme AteneaKit -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

83 pruebas (Swift Testing) en once grupos. Las de siempre van contra un **servidor de juguete** de verdad: un HTTP/1.1 mínimo con
sockets POSIX en `127.0.0.1`, en el propio repo (`Fuentes/AteneaKitJuguete/ServidorJuguete.swift`) y una puerta de mentira encima
(`PuertaJuguete.swift`) que contesta como la puerta de verdad. No hace falta Node, ni internet, ni ninguna cuenta.

Las siete de `PuertaRealPruebas.swift` van contra **la puerta de verdad**, la de este mismo repo (`puerta/`) que arranca
`apps/correo/apple/pruebas-reales/arrancar.sh` en `127.0.0.1:8790`: la salud, el emparejamiento con un código que da la puerta y
`quien`, la clave revocada que deja de valer, la búsqueda juntada (con `app`, `caidas` y un cursor que es una cadena), los eventos
con su `Last-Event-ID`, los errores del contrato (`codigo_invalido`, `codigo_usado`) y la idempotencia de un envío con su deshacer.
Se saltan solas si no están las variables (`.enabled(if:)`), así que `swift test` sigue pasando sin servidores; para pasarlas:

```sh
apps/correo/apple/pruebas-reales/arrancar.sh --limpio
apps/correo/apple/guion/pruebas-reales.sh ateneakit   # pone ATENEA_REAL_SERVIDOR, ATENEA_REAL_CONTROL y ATENEA_REAL_TESTIGO
apps/correo/apple/pruebas-reales/parar.sh
```

Lo único que no es de verdad es el autenticador de WebAuthn con el que el arnés abre la sesión del dueño: es el de software que
usa la propia puerta en sus pruebas, porque aquí no hay un navegador con una passkey.
