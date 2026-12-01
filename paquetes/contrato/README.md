# `@atenea/contrato`

Las utilidades del contrato de Atenea que comparten la puerta y las apps, y la batería de conformidad con la
que cualquiera puede comprobar que su app cumple lo que se puede ver desde fuera.

Sin dependencias. Node 22 o posterior.

## Qué trae

- **La firma** de la puerta hacia las apps (§4.4): `firmarPeticion`, `verificarFirma`, `cabecerasFirmadas`,
  `peticionDesdeCabeceras`, `huellaCuerpo` y los permisos (`permisosCanonicos`, `tienePermiso`). Con
  `FirmasVistas`, la memoria de las firmas ya aceptadas que pide la v0.2: una petición capturada no se repite.
- **Los IDs** del §6: `generarIdDocumento` (`f_` + 8), `generarIdCorreo` (`c_` + 12, del `Message-ID`
  normalizado o, si no lo hay, de cuenta + fecha + remitente), `normalizarMessageId`, `esIdDocumento`,
  `esIdCorreo` y `esId`.
- **Las citas** del §6: `citarDocumento`, `citarCorreo`, `citarNota`.
- **Los eventos** del §8: `formatearEvento`, `formatearLatido`, `leerEventos` y `leerEventosDeRespuesta`.
- **La clave** compartida, leída de su archivo: `leerClaveDeArchivo`.

```ts
import {
  FirmasVistas,
  peticionDesdeCabeceras,
  verificarFirma,
  leerClaveDeArchivo,
  tienePermiso,
} from '@atenea/contrato';

const clave = leerClaveDeArchivo('/run/credenciales/correo.clave');
// Una sola memoria por proceso (y por app): guarda las firmas aceptadas 60 s.
const firmasVistas = new FirmasVistas();

// En la app, en cada petición:
const peticion = peticionDesdeCabeceras(req.method, req.url, req.headers, cuerpo);
const resultado = verificarFirma(peticion, clave, { repetidas: firmasVistas });
if (!resultado.ok) return responder(401, { error: { codigo: resultado.codigo, mensaje: resultado.mensaje } });
if (!tienePermiso(peticion.permisos, 'gestionar')) return responder(403, …);
```

`resultado.codigo` es `sin_firma`, `firma_invalida`, `fuera_de_plazo` o `firma_repetida`. Sin la opción
`repetidas` la comprobación es la de la v0.1 y **no** protege de una repetición: es lo que hay que usar en cada
app (el servidor de juguete y la batería ya lo hacen).

La cadena que se firma es `<método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>`,
y la ruta es **la que recibe la app**, con el prefijo de la puerta ya quitado.

## El servidor de juguete

Una app que cumple el contrato, para que las apps de verdad (y las de Apple) tengan contra qué probarse:

```sh
atenea-juguete --clave archivos.clave --puerto 8792 --nombre archivos
```

Tiene `/salud`, `/buscar`, `/resolver/<id>`, `/usos/<id>`, `/eventos` (SSE con `Last-Event-ID`), `/enviar`
(permiso `enviar`), `/subir` (permiso `gestionar`) y un enlace compartido de ejemplo en `/compartido/<token>`.
Comprueba la firma de verdad —incluida la repetición— y contesta 401 si no vale. La búsqueda pagina como dice
el §5: `?despues=<cursor>` y `siguiente` cuando hay más.

## La batería de conformidad

```sh
atenea-conformidad --url http://127.0.0.1:8792 --clave archivos.clave --app archivos
```

Comprueba, contra cualquier app: que está viva, que rechaza una petición sin firma, con otra clave, con más de
30 s, con el cuerpo cambiado o **repetida** (la misma firma dos veces, como en la v0.2); que la búsqueda tiene
la forma del contrato y pide `leer`; que los IDs son del contrato —un `f_…`, un `c_…` **o la ruta de una nota**,
como `proyectos/atenea.md` (§6, v0.5)—; que `/resolver` resuelve y que un ID inventado no da un 500; y que `/eventos` publica Server-Sent Events aceptando `Last-Event-ID`. Lo que una app no tiene (por ejemplo, `/enviar`) sale como *omitida*, no
como fallo. Sale con código 1 si algo va mal, para poder usarla en un CI.

La forma de la búsqueda es la del §7: `id`, `tipo`, `titulo`, `resumen` y `fecha` son cadenas, y `ruta_web` es
una cadena **o `null`** cuando la app no tiene web, como la memoria (v0.5).

## Las dos decisiones que conviene saber

- **El alfabeto de los IDs** es base32 de Crockford en minúscula (`0123456789abcdefghjkmnpqrstvwxyz`). El
  contrato dice «base32 en minúscula» y sus ejemplos llevan `0` y `1`; la RFC 4648 no los tiene, así que se elige
  el alfabeto que encaja con los ejemplos y no confunde letras con números.
- **La firma cubre la ruta que ve la app**, no la pública. El motivo: la app tiene que poder comprobarla con lo
  que tiene delante. Si una app necesita saber por dónde entró, la puerta manda `X-Atenea-Ruta-Original`, que es
  informativa y no autoriza nada.
