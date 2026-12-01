# Conformidad: cómo se sabe que este servidor cumple el contrato

El contrato común de Atenea (`docs/CONTRATO.md` en `PabloPC05/atenea`) tiene una parte que una app puede comprobarse sola y otra
que solo puede comprobar la puerta, porque necesita las sesiones, los dispositivos y el reparto. Aquí está lo primero, y el enganche
para lo segundo.

## La batería propia

```sh
cd servidor
node --test prueba/conformidad.test.mjs
```

Recorre las cláusulas del contrato que esta app puede cumplir sola, contra la API de verdad (en `127.0.0.1`, con una clave de
juguete y sin ningún proveedor), y saca un informe como este:

```
  cláusula  comprobación                                                 resultado
  -----------------------------------------------------------------------------------
  §4.4      sin firma no se pasa                                          pasa
  §4.4      una firma de otra clave no se pasa                            pasa
  §4.4      más de 30 s de diferencia no se pasa                          pasa
  §4.4      una firma que ya se aceptó no se pasa dos veces (v0.2)        pasa
  §4.4      el permiso manda: sin gestionar no se escribe                 pasa
  §5        los errores son { error: { codigo, mensaje } } con su estado  pasa
  §5        paginación con limite y despues, y el cursor es opaco         pasa
  §5        Idempotency-Key: la misma clave no repite el efecto           pasa
  §6        los ids son c_ + 12 base32 y no cambian al releer             pasa
  §6        usos: qué notas citan un correo                               pasa
  §7        buscar devuelve total y resultados con la forma del contrato  pasa
  §8        eventos: SSE con { tipo, id, fecha, datos } y Last-Event-ID   pasa
  §9        nada de secretos en las respuestas                            pasa
```

Si alguna falla, el test falla y dice cuál y por qué, con lo que llegó.

## La batería de la puerta

La batería buena —la que dice si la puerta puede hablar con esta app sin sorpresas— vive en `PabloPC05/atenea`,
`paquetes/contrato/`, y **todavía no existe** (la rama `fase-1` de ese repo solo tiene `LICENSE`, `README.md` y
`docs/CONTRATO.md`). Por eso el último test de `prueba/conformidad.test.mjs` sale **omitido** con el motivo, en vez de fingir que se
pasó.

Cuando esté, se pasa así:

```sh
cd servidor
ATENEA_REPO=/ruta/al/checkout/de/atenea node --test prueba/conformidad.test.mjs
```

Con `ATENEA_REPO` puesto y `paquetes/contrato/package.json` en su sitio, el test deja de omitirse y lanza la batería. Lo que haga
falta para que la batería arranque este servidor (una instalación de juguete, un `docker compose` o un `nix run`) lo dirá la propia
batería: aquí no se inventa.

## Lo que la batería de la puerta tendrá que poder hacer con este servidor

Para que no haya sorpresas, esto es lo que el servidor espera de una instalación de juguete:

- una **clave de la puerta** (`ATENEA_CLAVE_PUERTA`, o el archivo `clave-puerta` en la carpeta de secretos);
- una **cuenta** de juguete (IMAP/SMTP en `127.0.0.1` con contraseña de aplicación, o Gmail/Microsoft con su OAuth de juguete);
- la carpeta de datos (`ATENEA_CORREO_DATOS`) y la de secretos (`ATENEA_CORREO_SECRETOS`) en un directorio temporal;
- el modo **solo lectura** apagado para las pruebas que escriben, y encendido para las que comprueban que no se escribe.

Y lo que **no** va a pasar: hablar con un proveedor real. Todo el desarrollo y todas las pruebas van contra juguetes en
`127.0.0.1` (contrato §11).
