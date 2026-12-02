# Los secretos de la instalación

Esta carpeta está vacía a propósito: los secretos son de cada instalación y no se publican (el `.gitignore` de aquí lo
impide).

- `clave-correo`, `clave-archivos` y `clave-memoria`: una clave por app (contrato §4.4), la que comparten la puerta y cada
  servidor para firmar lo que se hablan. Las crea `../generar-secretos.sh` con 32 bytes al azar cada una, en 0600, y no
  sirven la una para la otra: si se filtra una, solo se rota esa.
- `apns-clave.p8`: la clave de APNs, si quieres avisos al iPhone (contrato §8). La bajas de tu cuenta de desarrollador de
  Apple y la dejas aquí con permisos 600. Es opcional: sin ella, no hay avisos y todo lo demás funciona.

Con Docker Compose, cada clave entra como secreto de Docker (`/run/secrets/clave_correo`, `/run/secrets/clave_archivos` y
`/run/secrets/clave_memoria`) y la `.p8` se monta sola, con `docker-compose.apns.yml` (no la carpeta entera: la puerta no
tiene por qué ver lo demás). Con NixOS, cada una es su opción (`services.atenea.claveCorreoArchivo`,
`claveArchivosArchivo` y `claveMemoriaArchivo`) y entra como credencial de systemd; la `.p8` es
`services.atenea.apns.claveArchivo`.
