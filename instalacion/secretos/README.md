# Los secretos de la instalación

Esta carpeta está vacía a propósito: los secretos son de cada instalación y no se publican (el `.gitignore` de aquí lo
impide).

- `clave-compartida`: la clave con la que la puerta firma lo que manda a las apps (contrato §4.4). La crea
  `../generar-secretos.sh` con 32 bytes al azar, en 0600. La usan la puerta y las cuatro apps, y nada más.
- `apns-clave.p8`: la clave de APNs, si quieres avisos al iPhone (contrato §8). La bajas de tu cuenta de desarrollador de
  Apple y la dejas aquí con permisos 600. Es opcional: sin ella, no hay avisos y todo lo demás funciona.

Con Docker Compose, la clave compartida entra como secreto de Docker (`/run/secrets/clave_compartida`) y la `.p8` se monta
sola, con `docker-compose.apns.yml` (no la carpeta entera: la puerta no tiene por qué ver lo demás). Con NixOS, la clave
compartida es `services.atenea.claveCompartidaArchivo` y la `.p8` es `services.atenea.apns.claveArchivo`; las dos entran
como credenciales de systemd.
