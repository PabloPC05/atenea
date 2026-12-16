# El servidor MCP de `atenea`

Las mismas capacidades que el comando `atenea` (buscar, leer, correo, archivos y memoria), como **herramientas de MCP** para
que las use un agente: Claude, Cursor, cualquier cliente de MCP. Habla con la puerta igual que el comando y **respeta los
permisos de la clave**: lo que la clave no puede hacer, no se le ofrece al modelo.

- Sin dependencias en el servidor: solo Node 22.18 o posterior y la biblioteca estándar. (El cliente del SDK oficial de MCP es
  dependencia **solo de las pruebas**, con la versión fijada.)
- Dos transportes: **stdio** (por defecto; el que usan los clientes de escritorio) y **HTTP** (`POST /mcp`).
- Las herramientas salen de la misma tabla que las órdenes del comando (`../src/capacidades.ts`): una capacidad se
  declara una vez y aparece en los dos con el mismo permiso y las mismas comprobaciones.

## Arrancar

```sh
ATENEA_URL=https://atenea.ejemplo.com node mcp/bin/atenea-mcp            # stdio
ATENEA_URL=https://atenea.ejemplo.com node mcp/bin/atenea-mcp --http     # HTTP en 127.0.0.1:8793/mcp
```

La configuración es la misma que la del comando (`../README.md`): `ATENEA_URL` y la clave en `ATENEA_CLAVE` o en
`~/.config/atenea/clave` (0600). Además:

| Variable | Qué es |
|---|---|
| `ATENEA_MCP_TRANSPORTE` | `stdio` (por defecto) o `http`. `--http` hace lo mismo. |
| `ATENEA_MCP_HOST` | Dónde escucha el HTTP. Por defecto `127.0.0.1`. |
| `ATENEA_MCP_PUERTO` | Puerto del HTTP. Por defecto 8793 (la puerta es 8790, correo 8791, archivos 8792, memoria 8781). |
| `ATENEA_MCP_TOKEN` | El token que exige el HTTP. Si no se da, **se genera uno al arrancar y se dice por stderr**: el transporte nunca escucha sin token. |
| `ATENEA_MCP_ARCHIVOS_LOCALES` | Si las herramientas pueden **tocar archivos de la máquina del servidor**: leerlos (`archivo` de `atenea_archivos_subir` y de `atenea_memoria_crear`/`escribir`) y escribirlos (`atenea_archivos_bajar` deja el documento en el disco de aquí). Por stdio, sí (`0` lo apaga): el cliente es un proceso que lanzó el dueño. Por HTTP, no (`1` lo enciende): quien llama puede no ser de esta máquina, y si no, un agente podría subir a Atenea cualquier archivo legible por el servidor o escribir donde el servidor pueda. Apagado, `atenea_archivos_bajar` ni se lista y, si se llama, falla (uso) sin pedir nada a la puerta; para leer un documento sin tocar el disco está `atenea_leer`. |

Si la configuración está mal, el servidor no arranca y lo dice por stderr con el código 3 (configuración).

## Conectarlo

Un cliente de MCP por stdio (el `claude_desktop_config.json` o el `mcp.json` de Cursor, por ejemplo):

```json
{
  "mcpServers": {
    "atenea": {
      "command": "node",
      "args": ["/ruta/a/atenea/mcp/bin/atenea-mcp"],
      "env": {
        "ATENEA_URL": "https://atenea.ejemplo.com",
        "ATENEA_CLAVE_ARCHIVO": "/home/tu-usuario/.config/atenea/clave"
      }
    }
  }
}
```

Por HTTP, la dirección es `http://127.0.0.1:8793/mcp` y **hace falta el token** en `Authorization: Bearer <token>` (el de
`ATENEA_MCP_TOKEN`, o el que salga en el stderr del servidor si no lo pusiste). Además, el servidor solo habla con clientes de
verdad: **rechaza las peticiones con cabecera `Origin`** (son de un navegador) y las que no lleven `Content-Type:
application/json`. Así una página web cualquiera no puede llamar a `127.0.0.1` con una petición «simple» y escribir en la
memoria: el navegador no puede quitarse la cabecera de encima.

## Las herramientas

| Herramienta | Permiso | Hace |
|---|---|---|
| `atenea_buscar` | leer | Busca en el correo, los archivos y la memoria (o en `en`). |
| `atenea_leer` | leer | Un `f_…`, un `c_…` o una nota: ficha y texto. |
| `atenea_usos` | leer | Qué notas citan un documento o un correo. |
| `atenea_citar` | leer | La cita del contrato (§6): `[doc: …]`, `[correo: …]` o `[[nota]]`. |
| `atenea_permisos` | leer | Quién es la clave y qué puede. |
| `atenea_salud` | ninguno | Si la puerta está en pie. |
| `atenea_correo_listar`, `atenea_correo_leer` | leer | Bandeja y mensajes. |
| `atenea_correo_enviar`, `atenea_correo_responder`, `atenea_correo_reenviar` | enviar | Mandar correo. Hace falta **`confirmar: true`** (el resultado dice su `estado`: `enviado`, `retenido` o `dudoso`). |
| `atenea_correo_marcar`, `atenea_correo_mover`, `atenea_correo_borrar` | gestionar | Marcar, mover, borrar (`borrar` pide **`confirmar: true`**). |
| `atenea_archivos_listar`, `atenea_archivos_recientes`, `atenea_archivos_leer`, `atenea_archivos_id`, `atenea_archivos_ruta`, `atenea_archivos_carpetas` | leer | Documentos y carpetas (`recientes`, lo último tocado en cualquier carpeta). |
| `atenea_archivos_bajar` | leer | Baja un documento a un archivo **de la máquina del servidor MCP**, según llega (sin tope de tamaño). Solo por stdio, o por HTTP con `ATENEA_MCP_ARCHIVOS_LOCALES=1`. |
| `atenea_archivos_subir`, `atenea_archivos_mover`, `atenea_archivos_borrar`, `atenea_archivos_vaciar_papelera`, `atenea_archivos_carpeta` | gestionar | Cambiar archivos (`borrar` y `vaciar_papelera` piden **`confirmar: true`**). `subir` lee un archivo del disco del servidor MCP: mismas condiciones que `bajar`. |
| `atenea_archivos_compartir` | enviar | Enlace público. **`confirmar: true`** obligatorio. |
| `atenea_memoria_listar`, `atenea_memoria_leer`, `atenea_memoria_buscar` | leer | Notas de la memoria. |
| `atenea_memoria_crear`, `atenea_memoria_escribir`, `atenea_memoria_anexar`, `atenea_memoria_editar`, `atenea_memoria_mover`, `atenea_memoria_borrar` | gestionar | Escribir la memoria (`crear` para una nota nueva, `escribir` sobre la que ya está — pide su `hash`—, `editar` para trozos exactos; `borrar` pide **`confirmar: true`**). |

Cada herramienta tiene su esquema JSON (los mismos parámetros que las opciones del comando, dichos para un agente: sin `--`
ni «entrada estándar»), un `title`, y las **anotaciones** de MCP (`readOnlyHint`, `destructiveHint`, `idempotentHint`,
`openWorldHint`) para que el cliente sepa, sin llamar, cuáles solo leen, cuáles destruyen y cuáles sacan algo de la
instalación (un correo, un enlace público). Las escrituras aceptan `simular: true` (enseña la petición y no hace nada) y
`clave_idempotencia` (contrato §5). `confirmar` no es obligatorio en el esquema (con `simular` no hace falta), pero sin él
las que salen fuera o destruyen no hacen nada y lo dicen (código 8).

Lo que un modelo suele tropezar, escrito en las descripciones: una nota de la memoria **lleva frontmatter** (`name` y
`description`) o se rechaza; `atenea_archivos_carpeta` no crea la de arriba; `hash` evita pisar un cambio ajeno; y `-` no
vale como «leer la entrada estándar» (el servidor no tiene: es el propio protocolo).

**Permisos.** Al arrancar, el servidor pregunta a la puerta quién llama (`GET /api/v1/dispositivos/quien`, contrato §4.3, que da
los permisos en una cadena separada por comas) y solo lista las
herramientas que puede usar: a una clave de solo lectura no se le ofrece `atenea_correo_borrar`, ni siquiera aparece. **Vuelve
a preguntarlo en cada `tools/list`**, así que si el dueño cambia los permisos o revoca la clave, la lista cambia sin reiniciar
(el servidor no guarda una idea vieja de lo que puedes). Si la puerta no dice los permisos (404, un 500, un 429) o no
contesta, se ofrecen todas y decide ella con su 403. Un 403 llega como `isError: true` con el permiso que faltaba. Si la
clave ya no vale (401: revocada o caducada), `tools/list` contesta un error de JSON-RPC `-32603` con el mensaje de la puerta y
`data["atenea/codigo"]` a `4`, y el servidor sigue atendiendo a los demás clientes: revocar una clave no puede tumbar el
proceso.

El `limite` de las herramientas es de 1 a 200 (contrato §5): el esquema JSON lo dice y el servidor lo comprueba también, por
si el cliente se salta el esquema.

## El protocolo

JSON-RPC 2.0. Versiones `2025-06-18` (la de siempre), `2025-03-26` y `2024-11-05`: se contesta con la que pide el cliente si es
una de estas y, si no, con la última. Se implementa lo que usa un cliente: `initialize`, `notifications/initialized`,
`notifications/cancelled`, `ping`, `tools/list` y `tools/call`. Cualquier otro método contesta `-32601`, y una herramienta que
no existe, `-32602` (como dice el protocolo); una que existe pero la clave no puede usar es un fallo de la herramienta
(`isError`, código 5: el permiso que falta).

- **Cancelar.** Por stdio, `notifications/cancelled` con el `requestId` corta la llamada; por HTTP, el cliente cierra la
  conexión de la petición (es lo que hace el del SDK). Lo cancelado **no se contesta**. Límite: la petición que ya salió hacia
  la puerta no se puede parar (el cliente HTTP del comando no admite abortar), así que una escritura que ya había salido puede
  completarse aunque nadie espere su respuesta; para repetirla sin duplicar, `clave_idempotencia`.
- **A la vez.** Por stdio, cada mensaje se atiende sin esperar al anterior (una llamada lenta no deja sin respuesta a un `ping`
  ni impide leer el `notifications/cancelled` que la cancela); las respuestas salen cuando están y el `id` dice de quién son.

- **stdio**: un mensaje por línea, una respuesta por línea, y nada más en la salida estándar (lo demás rompería el cliente).
  Los registros van por stderr.
- **HTTP**: `POST /mcp` con el mensaje y la respuesta en JSON. Este servidor no tiene sesiones: si el cliente manda
  `Mcp-Session-Id`, se le devuelve la misma, y si no, no se inventa ninguna. Sin flujo de servidor a cliente: `GET /mcp`
  contesta 405, porque este servidor no empuja nada. `GET /salud` contesta si está en pie.
- Un fallo de una herramienta **no** es un error de JSON-RPC: se devuelve `isError: true` con el texto y el código de
  Atenea en `_meta["atenea/codigo"]`, que es lo que esperan los clientes.

Escuchar en `127.0.0.1` por defecto es a propósito: el MCP no se expone. El transporte HTTP exige token se ponga donde se
ponga, y no atiende a navegadores (`Origin` o un `Content-Type` que no sea `application/json` es un 403 o un 415).

## Pruebas

```sh
cd mcp
npm install
npm test             # sin ATENEA_PIEZAS: las de siempre (contra la puerta de juguete del comando) y las reales, saltadas
npm run comprobar    # tsc: los tipos
```

Las de siempre (`pruebas/mcp.test.ts`) son contra la puerta de juguete de `../pruebas/puerta-juguete.ts` (en 127.0.0.1, sin
servicios reales).

**Con un cliente de verdad y las piezas de verdad** (`pruebas/real.test.ts`): el cliente del SDK oficial de MCP (`@modelcontextprotocol/sdk`,
versión fijada, solo para pruebas), por **stdio y por HTTP**, contra la **puerta, Correo, Archivos y la memoria reales** en
`127.0.0.1` (cada una arrancada como su paquete: Node, su entrada, claves en archivos 0600 y puertos pedidos al sistema), con el IMAP
y el SMTP de juguete del repo de Correo como único «exterior». El dueño se da de alta con una passkey de juguete y empareja a los
agentes con el código de un solo uso, como en la web. Cubren: iniciar y listar, **cada herramienta de punta a punta**, permisos (`leer`
no ve lo demás y la puerta además da 403), confirmaciones, idempotencia, errores, clave revocada a mitad, cancelar, reconectar,
concurrencia, un archivo de 20 MiB por trozos y lo que no deja pasar el HTTP. Además miran que cada descripción y cada esquema los
entienda un agente (JSON Schema válido, parámetros explicados, anotaciones).

```sh
mcp/pruebas/preparar-piezas.sh /una/carpeta/tuya        # clona (puerta: atenea@fase-1; correo y archivos: fase-1-web; memoria: fase-1) y construye
ATENEA_PIEZAS=/una/carpeta/tuya npm test                  # ~25 s
```

**El paquete no se publica** (`private`): se instala por ruta (`npm install ./mcp`), que deja un enlace al repo y así encuentra
`../src`. Publicarlo tal cual no funcionaría: `npm pack` solo lleva `mcp/`, y sus módulos importan de `../src`.
