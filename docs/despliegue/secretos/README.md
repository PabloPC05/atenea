# Los secretos de la instalación

Esta carpeta está vacía a propósito: los secretos son de cada instalación y no se publican (el `.gitignore` de aquí lo
impide).

- `clave-correo`, `clave-archivos` y `clave-memoria`: una clave por app (contrato §4.4), la que comparten la puerta y cada
  servidor para firmar lo que se hablan. Las crea `../generar-secretos.sh` con 32 bytes al azar cada una, y no
  sirven la una para la otra: si se filtra una, solo se rota esa.
- `apns-clave.p8`: la clave de APNs, si quieres avisos al iPhone (contrato §8). La bajas de tu cuenta de desarrollador de
  Apple y la dejas aquí. Es opcional: sin ella, no hay avisos y todo lo demás funciona.

**Permisos:** esta carpeta, en 0700 (solo tú entras), y cada archivo en 0644. Con Docker, los contenedores no corren con tu
usuario (la puerta y la memoria, con el 10001; el correo y los archivos, con el 1000 de `node`) y Docker monta cada archivo tal
cual, sin cambiarle dueño ni modo: con 0600 no lo podrían leer y la puerta quedaría en bucle de reinicio con un `EACCES`. Como
la carpeta es 0700, nadie más de la máquina llega a ellos. `../generar-secretos.sh` lo deja así (también con lo que ya hubiera).

Con Docker Compose, cada clave entra como secreto de Docker (`/run/secrets/clave_correo`, `/run/secrets/clave_archivos` y
`/run/secrets/clave_memoria`) y la `.p8` se monta sola, con `docker-compose.apns.yml` (no la carpeta entera: la puerta no
tiene por qué ver lo demás). Con NixOS, cada una es su opción (`services.atenea.claveCorreoArchivo`,
`claveArchivosArchivo` y `claveMemoriaArchivo`) y entra como credencial de systemd; la `.p8` es
`services.atenea.apns.claveArchivo`.
