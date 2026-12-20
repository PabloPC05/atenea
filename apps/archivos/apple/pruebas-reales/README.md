# Pruebas reales de la app de Archivos

Aquí se levanta **de verdad** lo que la app necesita para probarse: la puerta del contrato (§3) y el servidor de Archivos, en
`127.0.0.1` y sin tocar nada de fuera. Nada de juguetes en el mismo proceso de la prueba: la puerta es la de este mismo repo
(`puerta/` en la raíz del monorepo) y el servidor es el de este repo (`servidor/`).

```
control.mjs          el dueño de la instalación: passkey de software, sesión, archivos sembrados, códigos y la puerta que cae y vuelve
comun.sh             lo que comparten los guiones: arrancar y parar **solo** lo que se lanza aquí, por su PID
arrancar.sh          todo arriba: el servidor de Archivos, la puerta y el control (y deja `trabajo/estado.json`)
parar.sh             para todo lo de arriba, por su PID
arrancar-puerta.sh / parar-puerta.sh   la puerta sola (para probar que la app aguanta que se caiga)
```

## Lo que hace falta

- La puerta de este mismo repo (`puerta/` en la raíz del monorepo, o `ATENEA_REPO=…`, entre comillas si la ruta tiene espacios).
  Se saca de `ATENEA_RAMA_PUERTA` (por defecto `HEAD`) con `git archive` (ni se cambia de rama ni se toca la copia de trabajo), se
  instala con `npm ci` y se compila una vez en `trabajo/puerta-fuente`.
- Node 22.5 o más nuevo (el de casa, `/opt/homebrew/bin/node`, o `NODE=…`).
- Nada de red: todo escucha en `127.0.0.1`, en **8890** (puerta), **8891** (Archivos) y **8899** (control).

## Cómo se pasa

```sh
./arrancar.sh --limpio      # datos nuevos (la puerta compilada se queda)
../guion/pruebas-reales.sh  # la app contra lo que está arriba, en el simulador (las de integración y la de interfaz)
./parar.sh                  # para todo; con --limpio borra también trabajo/
```

El servidor de Archivos escanea cada 2 s (`ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS=2`), da los enlaces con
`ATENEA_ARCHIVOS_URL_PUBLICA=http://127.0.0.1:8890` y la puerta declara pública `/api/v1/archivos/compartido/*` (GET, HEAD y PUT), como
en `puerta.ejemplo.json`: así se prueba de verdad que un enlace de un solo uso se gasta y que uno revocado deja de valer.

`control.mjs` escucha en 8899 y todo (menos `/listo`) pide el testigo de `trabajo/testigo`:

| Ruta | Qué hace |
|---|---|
| `GET /listo`, `GET /estado` | si está todo arriba, y lo que leen las pruebas (la dirección de la puerta y el ID del PDF sembrado) |
| `POST /codigo` | un código de emparejamiento nuevo, con los permisos pedidos (lo crea la puerta con la sesión del dueño) |
| `POST /revocar` | revoca un aparato, para probar el 401 |
| `POST /sembrar` | deja un archivo en la carpeta del servidor, por fuera de la API (como si llegara por Syncthing) |
| `POST /disco` | lo que hay en el disco del servidor en una ruta: si existe, sus bytes y su sha256, o los nombres de una carpeta |
| `POST /puerta/parar`, `POST /puerta/arrancar` | la puerta cae y vuelve, para las pruebas sin conexión y la subida cortada a mitad |

## Reglas

- **Nada de `pkill`, `killall` ni `pgrep -f`.** Cada componente guarda su PID en `trabajo/pids/` y solo se para ese, y solo si sigue
  siendo un `node`.
- **Nada de datos personales**: todo lo sembrado es inventado y cada prueba trabaja en su carpeta con un UUID, para que la tanda se
  pueda repetir sin depender de la anterior.
- **`trabajo/` no va en git** (datos, claves, la puerta compilada y registros).
