# El servidor MCP de `atenea`

Las mismas capacidades que el comando `atenea` (buscar, leer, correo, archivos y memoria), como **herramientas de MCP** para
que las use un agente: Claude, Cursor, cualquier cliente de MCP. Habla con la puerta igual que el comando y **respeta los
permisos de la clave**: lo que la clave no puede hacer, no se le ofrece al modelo.

- Sin dependencias: solo Node 22.18 o posterior y la biblioteca estándar.
- Dos transportes: **stdio** (por defecto; el que usan los clientes de escritorio) y **HTTP** (`POST /mcp`).
- Las herramientas salen de la misma tabla que las órdenes del comando (`../comando/src/capacidades.ts`): una capacidad se
  declara una vez y aparece en los dos con el mismo permiso y las mismas comprobaciones.

## Arrancar

```sh
ATENEA_URL=https://atenea.ejemplo.com node mcp/bin/atenea-mcp            # stdio
ATENEA_URL=https://atenea.ejemplo.com node mcp/bin/atenea-mcp --http     # HTTP en 127.0.0.1:8793/mcp
```

La configuración es la misma que la del comando (`../comando/README.md`): `ATENEA_URL` y la clave en `ATENEA_CLAVE` o en
`~/.config/atenea/clave` (0600). Además:

| Variable | Qué es |
|---|---|
| `ATENEA_MCP_TRANSPORTE` | `stdio` (por defecto) o `http`. `--http` hace lo mismo. |
| `ATENEA_MCP_HOST` | Dónde escucha el HTTP. Por defecto `127.0.0.1`. |
| `ATENEA_MCP_PUERTO` | Puerto del HTTP. Por defecto 8793 (la puerta es 8790, correo 8791, archivos 8792, memoria 8781). |
| `ATENEA_MCP_TOKEN` | El token que exige el HTTP. Si no se da, **se genera uno al arrancar y se dice por stderr**: el transporte nunca escucha sin token. |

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
| `atenea_correo_enviar`, `atenea_correo_responder`, `atenea_correo_reenviar` | enviar | Mandar correo. **`confirmar: true`** obligatorio. |
| `atenea_correo_marcar`, `atenea_correo_mover`, `atenea_correo_borrar` | gestionar | Marcar, mover, borrar (`borrar` pide **`confirmar: true`**). |
| `atenea_archivos_listar`, `atenea_archivos_leer`, `atenea_archivos_id`, `atenea_archivos_ruta`, `atenea_archivos_carpetas` | leer | Documentos y carpetas. |
| `atenea_archivos_subir`, `atenea_archivos_mover`, `atenea_archivos_borrar`, `atenea_archivos_carpeta` | gestionar | Cambiar archivos (`borrar` pide **`confirmar: true`**). |
| `atenea_archivos_compartir` | enviar | Enlace público. **`confirmar: true`** obligatorio. |
| `atenea_memoria_listar`, `atenea_memoria_leer`, `atenea_memoria_buscar` | leer | Notas de la memoria. |
| `atenea_memoria_crear`, `atenea_memoria_escribir`, `atenea_memoria_anexar`, `atenea_memoria_editar`, `atenea_memoria_mover`, `atenea_memoria_borrar` | gestionar | Escribir la memoria (`crear` para una nota nueva, `escribir` sobre la que ya está — pide su `hash`—, `editar` para trozos exactos; `borrar` pide **`confirmar: true`**). |

Cada herramienta tiene su esquema JSON (los mismos parámetros que las opciones del comando), y las escrituras aceptan
`simular: true` (enseña la petición y no hace nada) y `clave_idempotencia` (contrato §5).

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

JSON-RPC 2.0, versión `2025-06-18`. Se implementa lo que usa un cliente: `initialize`, `notifications/initialized`, `ping`,
`tools/list` y `tools/call`. Cualquier otro método contesta `-32601`.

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
npm test             # 35 pruebas: protocolo, permisos, herramientas, stdio, HTTP (token, navegadores y clave revocada) y arranque
npm run comprobar    # tsc: los tipos
```

Se prueban contra la puerta de juguete de `../comando/pruebas/puerta-juguete.ts` (en 127.0.0.1, sin servicios reales).

**El paquete no se publica** (`private`): se instala por ruta (`npm install ./mcp`), que deja un enlace al repo y así encuentra
`../comando/src`. Publicarlo tal cual no funcionaría: `npm pack` solo lleva `mcp/`, y sus módulos importan de `comando/`.
