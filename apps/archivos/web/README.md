# La web de Archivos

El Drive de Archivos: navegar por las carpetas, buscar (por nombre y por el texto de los documentos), subir con
arrastrar y soltar y por trozos reanudables, organizar (crear, renombrar, mover, copiar, papelera), ver una vista previa,
leer los detalles de un archivo con su cita `[doc: f_… · ruta]` y compartir con enlaces. Se actualiza sola cuando algo
cambia en otro sitio (los eventos del servidor).

Es una aplicación de una sola página: **la sirve el mismo servidor de Archivos**, en el mismo puerto que la API. La web
no sabe su dominio: todo va en rutas relativas y el servidor le pone un `<base href="/archivos/">`, así que un enlace
directo a una carpeta o a un archivo (`/archivos/Universidad/tasa.pdf`) se puede recargar y abrir.

La puerta sigue delante: quita el prefijo de la app, firma la petición y le deja al servidor la cabecera
`X-Atenea-Ruta-Original`. Por esa cabecera el servidor sabe que la petición viene por la web (y no por la API). **Todo va
firmado** (contrato §3), también la web y la página de un enlace: la puerta firma las rutas públicas con sujeto `anonimo`
y sin permisos, y solo `/salud` se mira sin firma. La sesión es la de la puerta: si la API contesta 401, la web manda al
navegador a la **portada de la puerta**, que es donde se entra: `/` casi siempre y, si la web de Atenea vive dentro de otra web del
mismo dominio (contrato v0.7), la ruta que la puerta manda en `X-Atenea-Portada` (por ejemplo `/atenea/`), que el servidor valida y deja
en el `index.html` como `<meta name="atenea-portada">`. La **vista previa** (`/ver/<id>`, la del `<iframe>` del PDF y el `<img>` de una
imagen) va firmada como el resto de la API y pide el permiso `leer`.

El servidor pone en el `index.html` lo que ya sabe de la ruta (`<meta name="atenea-que-es">`: `carpeta`, `archivo` o
`nada`), porque una dirección no distingue una carpeta de un archivo: así recargar una carpeta no pregunta por lo que ya
está escrito. Y los **usos** de un documento —qué notas lo citan— se le piden a la memoria (`GET
/api/v1/memoria/usos/<id>`, contrato §6), no a Archivos: si no está instalada o no contesta, la web lo dice.

La página de un enlace para compartir la sirve el servidor en `/compartido/<token>` —la misma dirección que da la API al
crear el enlace—, y se ve sin sesión: el token es la credencial.

## Construirla

```bash
cd web
npm install
npm run build     # deja los estáticos en web/dist
```

Hace falta Node 22.5 o más nuevo. Las versiones de todo están fijas en `package.json` y en `package-lock.json`.

Para el servidor: `ATENEA_ARCHIVOS_WEB` dice dónde está `web/dist` (por defecto, la del repositorio). Con eso,
`npm start` en `servidor/` sirve la web y la API juntas.

## Probarla

```bash
cd web
npm run pruebas   # las pruebas de las piezas, con Vitest y happy-dom (75)
npm run tipos     # TypeScript, sin emitir nada
npm run e2e       # de punta a punta, con Playwright (20 de escritorio y 3 de móvil: 23 en total)
```

Las de punta a punta levantan un servidor de verdad y una **puerta de juguete** (`e2e/puerta-juguete.mjs`, la firma del
§4.4 con una clave inventada) en `127.0.0.1`; no tocan nada de fuera. Necesitan la web construida antes (`npm run build`).
Con `ATENEA_PRUEBAS_SERVIDOR` se puede apuntar a otra copia del servidor.

Si el sistema no tiene las bibliotecas que pide el Chromium de Playwright en la ruta de siempre, se le pasan solo a él:

```bash
ATENEA_PRUEBAS_LD_LIBRARY_PATH=/ruta/a/las/bibliotecas npm run e2e
```

## Las capturas

```bash
npm run capturas   # deja los PNG en web/capturas/
```

Son cinco: escritorio en claro y en oscuro, los detalles de un archivo y móvil en claro y en oscuro. Salen de los mismos
servidores de prueba, así que enseñan datos inventados (`Universidad/tasa.pdf`, `f_…`).

## Cómo está hecha

- `src/principal.tsx`, `src/app.tsx` — la aplicación: la ruta, la carga de cada vista y el estado.
- `src/rutas.ts` — de una dirección a una vista (y al revés): `/archivos/<ruta>`, `?q=`, `/recientes`, `/compartidos`,
  `/papelera`.
- `src/api.ts` — el cliente de la API del servidor (las rutas de `docs/API.md`), con los errores del contrato.
- `src/subidas.ts` — las subidas: en flujo y por trozos de 8 MB, con reintentos y reanudación.
- `src/piezas.tsx`, `src/seleccion.ts` — las piezas de la interfaz y la selección múltiple con el teclado.
- `public/compartido.css` — la hoja común de la suite (los mismos tokens que la puerta), que también usan las páginas que
  sirve el servidor: la de un enlace para compartir y la vista previa.

La hoja común no se toca a la ligera: es la de `web-comun.md`. Los estilos propios de la web están en `src/estilos.css`.

## Lo que aún no hay

- **Recientes**: la API todavía no tiene una ruta de «lo último que se ha tocado»; la vista lo dice en vez de inventarlo.
- **Vaciar la papelera**: tampoco hay ruta; se puede recuperar y borrar de uno en uno.
- Un formulario para subir por un enlace público (los bytes van por la API, pero la página del enlace solo descarga).
