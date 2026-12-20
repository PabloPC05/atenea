# Pruebas reales de la app de Correo

Aquí se levanta **de verdad** lo que la app necesita para probarse: los servidores del contrato (§3), en `127.0.0.1` y sin tocar
nada de fuera. Nada de juguetes en el mismo proceso de la prueba: la puerta y el servidor del correo son los del monorepo y se
compilan desde aquí.

```
juguetes.mjs   IMAP y SMTP de mentira, en procesos propios (el servidor del correo habla con ellos por TCP)
control.mjs    el dueño de la instalación: passkey de software, sesión, las dos cuentas, la sincronización y los códigos
comun.sh       lo que comparten los guiones: arrancar y parar **solo** lo que se lanza aquí, por su PID
arrancar.sh    todo arriba: juguetes, servidor del correo, puerta y control (y deja `trabajo/estado.json`)
parar.sh       para todo lo de arriba, por su PID
arrancar-puerta.sh / parar-puerta.sh   la puerta sola (para probar que la app aguanta que se caiga)
```

## Lo que hace falta

- La puerta y el servidor de este monorepo, sin clones hermanos: `puerta/` en la raíz y `apps/correo/servidor/`. Solo se leen y se
  compilan; no se tocan. Se pueden cambiar con `ATENEA_REPO=…` (raíz de la puerta) y `ATENEA_CORREO_REPO=…` (carpeta que contiene
  `servidor/`), entre comillas si la ruta tiene espacios. `ATENEA_SERVIDORES=…` sigue valiendo si apunta a clones `atenea/` y
  `atenea-correo/` (o al monorepo).
- Node (el de casa, `/opt/homebrew/bin/node`, o `NODE=…`).
- Nada de red: todo escucha en `127.0.0.1`, en los puertos 8790 (puerta), 8791 (correo), 8798 (inspector) y 8799 (control).

## Cómo se pasa

```sh
./arrancar.sh --limpio     # borra trabajo/ y levanta todo (la primera vez compila la puerta: tarda)
../guion/pruebas-reales.sh # AteneaKit, la app del Mac y la app del simulador contra lo que está arriba
./parar.sh                 # para todo y deja trabajo/ como estaba
```

`--limpio` no es un capricho: el servidor del correo guarda los UID de IMAP de cada cuenta y el juguete los reparte al sembrar. Si
se reinicia el juguete con la copia del servidor intacta, los UID se desalinean y un correo recién inyectado puede no verse. Para
una tanda fiable, `--limpio`.

`control.mjs` escucha en 8799 y es lo que usan las pruebas (con el testigo de `trabajo/testigo`, que no sale de aquí):

| Ruta | Qué hace |
|---|---|
| `GET /listo`, `GET /estado` | si está todo arriba, y el estado que leen las pruebas |
| `POST /codigo` | un código de emparejamiento nuevo (el que se escribe en la app) |
| `POST /canjear`, `POST /revocar` | canjearlo o revocar el aparato, para probar el 401 |
| `POST /sincronizar` | pedirle al servidor del correo que baje el buzón (`POST /acciones/al_dia`) |
| `POST /nuevo` | inyectar un correo por IMAP (`de`, `para`, `cc`, `responderA`, `asunto`, `cuerpo`, `html`, `adjuntos: [{ nombre, tipo, contenido }]`, `cuenta`) y sincronizar; con `sincronizar: false`, solo el IMAP (sirve con la puerta caída) |
| `POST /puerta/pausar`, `POST /puerta/seguir` | la puerta en pausa (SIGSTOP a su PID) y otra vez en marcha: las peticiones se quedan colgadas, como con un servidor lento |
| `GET /enviados` | lo que ha llegado al SMTP de juguete (`total` y `recibidos`, con su asunto); con `?detalle=1`, además `cabeceraDe`, `cabeceraCc`, `texto` y `adjuntos` de cada uno, leídos con el `mime.mjs` del propio servidor |
| `POST /puerta/parar`, `POST /puerta/arrancar` | la puerta se cae y vuelve, para la prueba sin conexión |

El inspector de los juguetes (8798) enseña lo que ha entrado por SMTP, vacía el buzón y siembra correos por IMAP.

## Reglas

- **Nada de `pkill`, `killall` ni `pgrep -f`.** Cada componente guarda su PID en `trabajo/pids/` y solo se para ese, y solo si el PID
  sigue siendo suyo.
- **Nada de datos personales**: las cuentas son `ana@ejemplo.test` y `leo@ejemplo.test`, y todo lo que se inyecta lleva un UUID para
  que la tanda se pueda repetir sin que las pruebas dependan de lo que dejó la anterior.
- **`trabajo/` no va en git** (datos, copia, claves y registros): lo crea `arrancar.sh` y lo borra `--limpio`.
