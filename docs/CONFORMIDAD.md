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
`paquetes/contrato/` (`atenea-conformidad`). **Pasa entera contra este servidor**: 12 comprobaciones, 0 mal, 0 omitidas.

```sh
# 1. La batería (una vez, en el checkout de atenea):
cd paquetes/contrato && npm install && npm run build

# 2. Este servidor, con datos y clave de juguete en /tmp y una cuenta con un correo (ver «Lo que la batería …» abajo):
ATENEA_CORREO_DATOS=/tmp/correo ATENEA_CLAVE_PUERTA=/tmp/correo/clave-puerta node servidor/servidor.mjs

# 3. La batería, contra él:
node dist/conformidad-cli.js --url http://127.0.0.1:8791 --clave /tmp/correo/clave-puerta --app correo
```

```
Conformidad del contrato de Atenea: correo (http://127.0.0.1:8791)
  bien     está viva en /salud
  bien     rechaza una petición sin firma
  bien     rechaza una firma de otra clave
  bien     rechaza una firma de hace más de 30 s
  bien     rechaza un cuerpo que no es el que se firmó
  bien     no acepta una firma repetida dentro de la ventana
  bien     busca con la forma del contrato
  bien     la búsqueda exige el permiso «leer»
  bien     los IDs de la búsqueda son del contrato
  bien     resuelve un ID suyo
  bien     un ID que no existe no da un error de servidor
  bien     publica los eventos como Server-Sent Events
12 bien, 0 mal, 0 omitida(s). La app cumple lo que se puede comprobar desde fuera.
```

También está en el arnés: el último test de `prueba/conformidad.test.mjs` levanta esta API con su juguete y lanza la batería de
verdad, si le dices dónde está el checkout de atenea:

```sh
cd servidor
ATENEA_REPO=/ruta/al/checkout/de/atenea node --test prueba/conformidad.test.mjs
```

Sin `ATENEA_REPO` (o si la batería no está compilada) ese test sale **omitido** con el motivo, en vez de fingir que se pasó.

Dos cosas de la batería que se notan al pasarla:

- **`GET /salud` sin firma** contesta `{ ok, servicio, vivo }`: es la señal de vida que la batería pide sin firmar (como el servidor de
  juguete de la puerta). Con firma es la salud de verdad, con las cuentas, la cola y los envíos, y eso pide `leer`.
- **Los IDs son base32 de Crockford** (`0123456789abcdefghjkmnpqrstvwxyz`), el alfabeto del paquete del contrato: un `c_` con `i`,
  `l`, `o` o `u` no es del contrato. Antes se calculaban con el de la RFC 4648 y la batería los rechazaba.

## Lo que la batería de la puerta tendrá que poder hacer con este servidor

Para que no haya sorpresas, esto es lo que el servidor espera de una instalación de juguete:

- una **clave de la puerta** (`ATENEA_CLAVE_PUERTA`, o el archivo `clave-puerta` en la carpeta de secretos);
- una **cuenta** de juguete (IMAP/SMTP en `127.0.0.1` con contraseña de aplicación, o Gmail/Microsoft con su OAuth de juguete);
- la carpeta de datos (`ATENEA_CORREO_DATOS`) y la de secretos (`ATENEA_CORREO_SECRETOS`) en un directorio temporal;
- el modo **solo lectura** apagado para las pruebas que escriben, y encendido para las que comprueban que no se escribe.

Y lo que **no** va a pasar: hablar con un proveedor real. Todo el desarrollo y todas las pruebas van contra juguetes en
`127.0.0.1` (contrato §11).
