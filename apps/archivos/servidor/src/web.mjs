// La web de Archivos, servida por el mismo proceso que la API: los estáticos que deja `npm run build` en `web/dist`,
// el index.html para cualquier ruta (para que un enlace directo a una carpeta o a un archivo se pueda recargar) y las
// dos páginas que se ven sin sesión: la de un enlace para compartir y la vista previa de un documento.
//
// La puerta quita el prefijo de la app igual a la web que a la API: `/archivos/x` llega como `/x` con
// `X-Atenea-Ruta-Original: /archivos/x`. Por esa cabecera se sabe que la petición viene por la web (web-comun). La web
// nunca sabe su dominio: todo va en rutas relativas, y el `<base href>` que se pone aquí las deja bien también desde
// una ruta honda como `/archivos/Universidad/tasa.pdf`.
//
// Todo esto va **detrás de la firma de la puerta** (§3, §4.4), como el resto de la app: la comprueba `servidor.mjs`
// antes de llegar aquí, y la puerta firma también lo anónimo —la página de un enlace (en su ruta canónica,
// `/compartido/<token>`) y su hoja, con sujeto `anonimo` y sin permisos—, porque el token es la credencial. Aquí solo se
// pinta: la vista previa (`/ver/<id>`) se sirve después de comprobar la firma y el permiso «leer», porque el documento
// de otro no se enseña por llevar una cabecera cualquiera.
//
// Y solo se sirve en línea lo que el navegador puede enseñar sin ejecutar nada (PDF, imágenes y texto).

import { closeSync, createReadStream, readFileSync } from "node:fs";
import { extname } from "node:path";
import { pipeline } from "node:stream/promises";
import { noEsta } from "./errores.mjs";
import { disposicion, tipoDe } from "./http.mjs";
import { abrirDentro, lstatDentro, nombreDe } from "./rutas.mjs";

/** La política de seguridad de la suite (web-comun): nada de fuera y nada en línea. */
const CSP_SIN_MARCO = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'";

/** La de las páginas de la app: además, que nadie la enmarque. */
export const CSP = `${CSP_SIN_MARCO}; frame-ancestors 'none'`;

/** La misma política cuando la instalación permite enmarcar la web en un `iframe` del mismo origen. */
export const CSP_MISMO_ORIGEN = `${CSP_SIN_MARCO}; frame-ancestors 'self'`;

/**
 * La de la vista previa: la misma, salvo `frame-ancestors`, que pasa de «nadie» a «el mismo origen». La web enseña el
 * documento dentro de un `<iframe>` suyo, y con «nadie» Chromium se niega a pintarlo (el visor del PDF se queda en
 * blanco): lo más estricto que deja ver el documento es «el mismo origen», que sigue sin dejar que otra web lo enmarque.
 */
export const CSP_VISTA_PREVIA = `${CSP_SIN_MARCO}; frame-ancestors 'self'`;

/** El nombre de la app en las rutas públicas (`/<app>/…`, contrato §3). */
export const APP = "archivos";

/** La carpeta de los estáticos con el nombre que se pide (los de Vite, con su huella en el nombre). */
const CARPETA_ESTATICOS = "estaticos";

/** Los tipos de los estáticos de la web (los de los documentos ya los sabe `http.mjs`). */
const TIPOS_WEB = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Lo que se puede enseñar en línea en la vista previa. El resto se descarga: un HTML o un SVG servidos como documento
 * en el mismo origen serían un script con la sesión abierta del dueño (el SVG queda fuera a propósito).
 */
const EN_LINEA = new Set(["application/pdf", "text/plain; charset=utf-8", "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);

/**
 * La ruta de un enlace para compartir. La canónica es `/compartido/<token>` (la que da la API al crearlo); `/publico/`
 * se mantiene como alias de la primera versión y `/publico/<token>` es lo mismo.
 */
const ENLACE_PUBLICO = /^\/(?:compartido|publico)\/([^/]+)$/;

/** La hoja de la página pública: viaja con la página, en el mismo prefijo, porque la pide quien no tiene sesión. */
const HOJAS_PUBLICAS = new Set(["/compartido/compartido.css", "/publico/compartido.css"]);

/** La cabecera de la suite para los estáticos con huella: no cambian nunca, así que se guardan un año. */
const CACHE_ESTATICO = "public, max-age=31536000, immutable";

/** Lo que no se guarda (el index.html y lo que se genera). */
const SIN_CACHE = "no-store";

/**
 * La ruta de la página de la puerta que manda `X-Atenea-Portada` (contrato §3, v0.7), o `/` si no manda ninguna o no vale. Es a
 * donde la web manda a quien no tiene sesión, así que **solo es una ruta de este origen**: una sola `/` al principio (nada de
 * `//otro.com` ni `/\otro.com`, que el navegador toma por otro origen), sin esquema, sin `..` ni `.`, sin consulta ni
 * fragmento y sin nada que no sea de una ruta de la puerta (letras, cifras y `._~-/`).
 */
export function portadaValida(valor) {
  const texto = String(Array.isArray(valor) ? valor[0] : (valor ?? ""));
  if (texto.length === 0 || texto.length > 200) return "/";
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(texto)) return "/";
  if (texto.startsWith("//")) return "/";
  if (texto.split("/").some((tramo) => tramo === ".." || tramo === ".")) return "/";
  return texto;
}

/** Una cabecera de la petición como texto (puede llegar como lista). */
function cabecera(req, nombre) {
  const valor = req.headers[nombre];
  if (Array.isArray(valor)) return valor[0] ?? "";
  return valor ?? "";
}

/** Un tamaño en la forma en que se lee en una frase. */
export function tamanoLegible(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const unidades = ["KB", "MB", "GB", "TB"];
  let valor = bytes / 1024;
  let i = 0;
  while (valor >= 1024 && i < unidades.length - 1) {
    valor /= 1024;
    i += 1;
  }
  const redondeado = valor >= 10 ? Math.round(valor) : Math.round(valor * 10) / 10;
  return `${String(redondeado).replace(".", ",")} ${unidades[i]}`;
}

/** Una fecha del contrato (ISO, en UTC) como se lee en español. */
export function fechaLegible(iso) {
  const momento = new Date(iso);
  if (Number.isNaN(momento.getTime())) return "—";
  const texto = new Intl.DateTimeFormat("es-ES", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(momento);
  return `${texto} UTC`;
}

/** Se escapa lo que va a un HTML que se genera aquí (nombres de archivo de cualquiera, mensajes). */
export function escaparHtml(texto) {
  return String(texto).replace(/[&<>"']/g, (letra) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[letra]);
}

/**
 * Un archivo de la carpeta de la web, abierto **comprobando y abriendo en el mismo acto**: `abrirDentro`, el mismo
 * ayudante que abre un documento de la carpeta de archivos. Se abre con `O_NOFOLLOW` (un enlace simbólico plantado en
 * `web/dist` no se sigue) y lo que se comprueba es el descriptor, así que la respuesta no puede salir de la carpeta ni
 * por un enlace ni por una carrera entre comprobar y abrir. Devuelve `null` si no hay un archivo ahí; quien llama cierra
 * el descriptor.
 */
function abrirDeLaWeb(carpeta, rel) {
  try {
    return abrirDentro(carpeta, rel);
  } catch {
    return null;
  }
}

/** Un archivo de texto de la carpeta de la web, leído entero, o `null` si no está (o no se puede leer). */
function leerDeLaWeb(carpeta, rel) {
  const abierto = abrirDeLaWeb(carpeta, rel);
  if (abierto === null) return null;
  try {
    return readFileSync(abierto.fd, "utf8");
  } catch {
    return null;
  } finally {
    closeSync(abierto.fd);
  }
}

/** La hoja de la página pública, o una mínima si todavía no se ha construido la web (`web/dist`). */
function hojaDeEstilo(carpeta) {
  const css = leerDeLaWeb(carpeta, "compartido.css");
  if (css !== null && css.trim().length > 0) return css;
  // Sin la web construida la página se lee igual, con la letra y los colores del sistema.
  return ":root{color-scheme:light dark}body{margin:0;padding:2rem 1rem;font:16px/1.55 system-ui,sans-serif}";
}

/**
 * La plantilla de las páginas que genera el servidor: la misma hoja de la suite, que se pide a la propia carpeta
 * pública para que la pueda cargar quien no tiene sesión.
 */
function pagina({ titulo, cuerpo }) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escaparHtml(titulo)} · Archivos de Atenea</title>
<link rel="stylesheet" href="./compartido.css">
</head>
<body>
<main class="compartido">
${cuerpo}
</main>
</body>
</html>
`;
}

/**
 * La web: `atender` mira si la petición es de la web (los estáticos, el index.html, una vista previa o un enlace
 * público) y, si lo es, la contesta y devuelve `true`. Si no, devuelve `false` y la petición sigue su camino a la API.
 */
export function crearWeb({ carpeta, config, indice, enlaces, permitirMarcoMismoOrigen }) {
  const cspHtml = permitirMarcoMismoOrigen === true || config?.permitirMarcoMismoOrigen === true ? CSP_MISMO_ORIGEN : CSP;
  /** El index.html de la web, leído una vez y otra vez si cambia (si se reconstruye). */
  let html = null;
  let sello = 0;

  /**
   * El index.html, con el `<base href>` de la app delante de todo. Con `base: './'` (web-comun) los estáticos van en
   * rutas relativas: así cuadran desde `/archivos/` y desde `/archivos/Universidad/tasa.pdf`. Se lee como todo lo demás
   * de la carpeta de la web (`abrirDeLaWeb`): un enlace simbólico en `web/dist/index.html` no se sigue.
   */
  function index() {
    const abierto = abrirDeLaWeb(carpeta, "index.html");
    if (abierto === null) return null;
    try {
      if (html === null || abierto.mtimeMs !== sello) {
        const base = `<base href="/${APP}/">`;
        const leido = readFileSync(abierto.fd, "utf8");
        html = leido.includes("<head>") ? leido.replace("<head>", `<head>\n    ${base}`) : `${base}${leido}`;
        sello = abierto.mtimeMs;
      }
    } catch {
      return null;
    } finally {
      closeSync(abierto.fd);
    }
    return html;
  }

  /** Contesta un HTML con la política de la suite. */
  function responderHtml(res, estado, cuerpo, cabeceras = {}) {
    if (res.headersSent) return;
    res.writeHead(estado, {
      "content-type": "text/html; charset=utf-8",
      "content-length": Buffer.byteLength(cuerpo),
      "content-security-policy": cspHtml,
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "cache-control": SIN_CACHE,
      ...cabeceras,
    });
    res.end(cuerpo);
  }

  /**
   * Un trozo de la ruta decodificado, o `null` si viene mal (`%zz`, un `%` suelto). Una dirección rota es un 404 —o la
   * página que dice que no vale—, no un 500 con su traza en el registro: es el mismo cuidado que ya tiene
   * `servidor.mjs` con las rutas públicas, y aquí no puede haber uno distinto.
   */
  function trozoDecodificado(crudo) {
    try {
      return decodeURIComponent(crudo);
    } catch {
      return null;
    }
  }

  /**
   * Una ruta de la web troceada y decodificada (`/Notas/Idea%20con%20acentos.md` → `["Notas", "Idea con acentos.md"]`),
   * o `null` si algún trozo viene mal. Los estáticos se buscan con esto: la ruta no decodifica, y un nombre con
   * espacios o acentos llegaba tal cual (`%20`) y no se encontraba.
   */
  function trozosDecodificados(ruta) {
    const trozos = [];
    for (const trozo of ruta.split("/")) {
      if (trozo.length === 0) continue;
      const decodificado = trozoDecodificado(trozo);
      if (decodificado === null) return null;
      trozos.push(decodificado);
    }
    return trozos;
  }

  /**
   * Sirve un archivo de la web si está en `dist`; si no, devuelve `false`.
   *
   * Lo abre `abrirDeLaWeb` (`abrirDentro`, el mismo ayudante que abre un documento): rechaza `..`, no sigue un enlace
   * simbólico y comprueba el descriptor, así que un `ln -s /etc/hostname web/dist/fuga.txt` no sirve el de fuera. Antes
   * se comprobaba con cadenas (`startsWith`), que lo dejaba pasar. Los trozos se decodifican antes
   * (`/con%20espacio.js` es `con espacio.js`): sin eso, un nombre con espacios o acentos no se encontraba.
   */
  function estatico(req, res, ruta) {
    const trozos = trozosDecodificados(ruta);
    if (trozos === null) return false;
    const abierto = abrirDeLaWeb(carpeta, trozos.join("/"));
    if (abierto === null) return false;

    const tipo = TIPOS_WEB[extname(abierto.relativa).toLowerCase()] ?? tipoDe(abierto.relativa);
    res.writeHead(200, {
      "content-type": tipo,
      "content-length": abierto.tamano,
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      // Los de Vite llevan una huella en el nombre: no cambian, así que se pueden guardar. El resto, no.
      "cache-control": abierto.relativa.split("/")[0] === CARPETA_ESTATICOS ? CACHE_ESTATICO : SIN_CACHE,
    });
    if (req.method === "HEAD") {
      closeSync(abierto.fd);
      res.end();
      return true;
    }
    // Se sirve desde el descriptor comprobado (y se cierra al acabar): lo que se manda es lo que se comprobó.
    const flujo = createReadStream(null, { fd: abierto.fd });
    flujo.on("error", () => res.destroy());
    flujo.pipe(res);
    return true;
  }

  /** La hoja de la página pública (se pide desde la propia página, que se ve sin sesión). */
  function servirHoja(req, res) {
    const css = hojaDeEstilo(carpeta);
    res.writeHead(200, {
      "content-type": "text/css; charset=utf-8",
      "content-length": Buffer.byteLength(css),
      "x-content-type-options": "nosniff",
      "cache-control": SIN_CACHE,
    });
    res.end(css);
    return true;
  }

  /**
   * La página de un enlace para compartir, para quien lo abre en el navegador: sin sesión, con la firma de lo anónimo
   * que pone la puerta (`X-Atenea-Sujeto: anonimo` y sin permisos). Con `token` `null` (una dirección mal codificada) se
   * enseña la misma página de siempre: la que dice que ese enlace no vale.
   */
  function paginaDeEnlace(res, token) {
    const fila = token === null ? null : enlaces.porToken(token);
    const vale =
      fila !== null && fila.revocado === null && Date.parse(fila.caduca) > Date.now() && Number(fila.usos_hechos) < Number(fila.usos);

    if (!vale) {
      responderHtml(
        res,
        404,
        pagina({
          titulo: "Este enlace no vale",
          cuerpo: `<h1>Este enlace no vale</h1>
<p class="pista">No existe, ha caducado, ya se ha usado o se ha revocado. Pide uno nuevo.</p>`,
        }),
      );
      return true;
    }

    if (fila.tipo !== "descarga") {
      responderHtml(
        res,
        200,
        pagina({
          titulo: "Un enlace para subir",
          cuerpo: `<h1>Un enlace para subir un archivo</h1>
<p class="pista">${escaparHtml(fila.carpeta ? `A la carpeta «${fila.carpeta}».` : "A la carpeta raíz.")} Se quedará como
«${escaparHtml(fila.nombre)}». Caduca el ${escaparHtml(fechaLegible(fila.caduca))}.</p>
<p>Se sube con la app o con la API: un <code>PUT</code> a esta misma dirección, con los bytes en el cuerpo.</p>`,
        }),
      );
      return true;
    }

    // El documento, **por su ID** y no por la ruta que se guardó al crear el enlace: si se renombró, la página sigue
    // enseñando el nombre y el tamaño del suyo; si otro archivo ocupa la ruta vieja, no enseña el del otro. Es lo
    // mismo que hace la descarga (`documentoDelEnlace` en `servidor.mjs`).
    const documento = fila.archivo_id ? indice.porId(fila.archivo_id) : null;
    const vivo = documento !== null && documento.borrado === null;
    const nombre = nombreDe(vivo ? documento.ruta : fila.ruta);
    const tamano = vivo ? documento.tamano : null;
    const usos = Number(fila.usos);
    responderHtml(
      res,
      200,
      pagina({
        titulo: nombre,
        cuerpo: `<h1>${escaparHtml(nombre)}</h1>
<p class="pista">${tamano === null ? "Un archivo compartido contigo." : `${escaparHtml(tamanoLegible(tamano))} · un archivo compartido contigo.`}</p>
<p><a class="boton" href="?descargar=1">Descargar</a></p>
<p class="pista">Este enlace caduca el ${escaparHtml(fechaLegible(fila.caduca))}${
          usos === 1 ? " y vale una sola descarga." : ` y vale ${usos} descargas.`
        }</p>`,
      }),
    );
    return true;
  }

  /**
   * La vista previa de un documento: los mismos bytes que `/descargar`, pero en línea, para que el navegador los
   * enseñe dentro de la página (el PDF y las imágenes). Solo se sirve en línea lo que no ejecuta nada.
   */
  async function vistaPrevia(res, metodo, id) {
    const fila = indice.porId(id);
    if (!fila) throw noEsta(`No existe el documento ${id}.`);
    if (fila.borrado !== null) throw noEsta(`El documento ${id} está en la papelera: recupéralo para verlo.`);

    // El documento se abre como lo abre la API (`abrirDentro`): comprobando y abriendo en el mismo acto, sin seguir un
    // enlace simbólico. La ruta es la del índice (los bytes del disco), así que un nombre en NFD se encuentra.
    const abierto = abrirDeLaWeb(config.raiz, fila.ruta);
    if (abierto === null) throw noEsta(`No existe el archivo de ${id}.`);
    try {
      const tipo = tipoDe(fila.ruta);
      if (!EN_LINEA.has(tipo)) {
        responderHtml(
          res,
          415,
          pagina({
            titulo: "No se puede ver aquí",
            cuerpo: `<h1>Este archivo no se ve en el navegador</h1>
<p class="pista">«${escaparHtml(nombreDe(fila.ruta))}» se descarga, que es lo que se puede hacer con su tipo.</p>`,
          }),
        );
        return true;
      }

      res.writeHead(200, {
        "content-type": tipo,
        "content-length": abierto.tamano,
        "content-disposition": disposicion(nombreDe(fila.ruta), { enLinea: true }),
        "x-content-type-options": "nosniff",
        // La política de la suite, con el marco abierto a la propia web (es quien la enseña): ver `CSP_VISTA_PREVIA`.
        "content-security-policy": CSP_VISTA_PREVIA,
        "referrer-policy": "same-origin",
        "cache-control": "private, no-store",
        "x-atenea-id": fila.id,
      });
      if (metodo === "HEAD") {
        res.end();
        return true;
      }
      await pipeline(createReadStream(null, { fd: abierto.fd, autoClose: false }), res).catch(() => res.destroy());
      return true;
    } finally {
      closeSync(abierto.fd);
    }
  }

  /**
   * La ruta pública original dice si la petición entra por `/<app>/` (la web) o por `/api/v1/<app>/` (la API). Sin
   * puerta delante también vale pedir `/archivos/<algo>` a pelo; `/archivos` y `/archivos/` se dejan para la API, que
   * lista una carpeta con esa ruta.
   */
  function prefijoDeWeb(req, ruta) {
    const original = cabecera(req, "x-atenea-ruta-original");
    if (original === `/${APP}` || original.startsWith(`/${APP}/`)) return `/${APP}`;
    if (ruta.startsWith(`/${APP}/`) && ruta.length > APP.length + 2) return `/${APP}`;
    return null;
  }

  /**
   * Lo que el servidor ya sabe de la ruta de esta página: si es una carpeta, un archivo o no está. Se le dice a la web
   * en el `index.html`, porque una dirección (`/archivos/<ruta>`) no distingue una carpeta de un archivo y preguntarlo
   * por la API deja un 422 en la consola cada vez que se recarga una carpeta.
   *
   * Se mira con `lstatDentro`, que le pregunta a la carpeta abierta: un enlace simbólico no se sigue, así que un enlace
   * no es un archivo de la carpeta (para la web, no está: «nada»).
   */
  function queEs(relativa) {
    const trozos = trozosDecodificados(relativa);
    if (trozos === null) return "nada";
    if (trozos.length === 0) return "carpeta";
    let datos;
    try {
      datos = lstatDentro(config.raiz, trozos.join("/"));
    } catch {
      return "nada";
    }
    if (datos === null || datos.esEnlace) return "nada";
    return datos.esCarpeta ? "carpeta" : "archivo";
  }

  /**
   * El index.html con lo que ya se sabe de la ruta, en un `<meta>` del `<head>` (la web lo lee al arrancar), y la portada de la
   * puerta (`X-Atenea-Portada`, v0.7) en otro si no es `/`: es a donde la web manda a quien no tiene sesión. Con la portada en `/`
   * (un solo origen) el index queda como siempre.
   */
  function conLoQueEs(paginaWeb, tipo, portada = "/") {
    const aSalvo = portadaValida(portada);
    const meta = aSalvo === "/" ? "" : `<meta name="atenea-portada" content="${aSalvo}">\n`;
    return paginaWeb.replace("</head>", `<meta name="atenea-que-es" content="${tipo}">\n${meta}</head>`);
  }

  /** Atiende lo que es de la web. Devuelve `true` si lo ha contestado. */
  async function atender(req, res, { metodo, ruta, url }) {
    if (metodo !== "GET" && metodo !== "HEAD") return false;

    // Lo público se ve sin sesión y antes que nada: la hoja de la página del enlace y la página en sí. Va primero por
    // dos cosas: su prefijo canónico no lo puede contestar el `index.html` de la web, y la petición ya viene firmada
    // (la firma la comprueba `servidor.mjs` antes de llegar aquí; lo anónimo, con sujeto `anonimo` y sin permisos).
    if (HOJAS_PUBLICAS.has(ruta)) return servirHoja(req, res);
    const enlace = ENLACE_PUBLICO.exec(ruta);
    if (enlace !== null) {
      if (cabecera(req, "accept").includes("text/html") && url.searchParams.get("descargar") !== "1") {
        // Un `%zz` no es un token: la página de «este enlace no vale», no un 500.
        return paginaDeEnlace(res, trozoDecodificado(enlace[1]));
      }
      // Ni página ni bytes aquí: los bytes (y el `PUT` de un enlace de subida) los sirve el servidor, que es quien
      // sabe de enlaces. Lo que no puede pasar es que esta ruta acabe en el `index.html` de la web.
      return false;
    }

    const prefijo = prefijoDeWeb(req, ruta);
    if (prefijo === null) return false;
    const relativa = ruta.startsWith(prefijo) ? ruta.slice(prefijo.length) || "/" : ruta;

    // La vista previa (`/ver/<id>`) sí es de la web (es una página), pero **no** se contesta aquí: va firmada como el
    // resto de la API y pide el permiso «leer». La firma se comprueba en `servidor.mjs`, que es el único sitio donde se
    // comprueban las firmas, y luego pide a esta web que la pinte con `vistaPrevia`.
    if (/^\/ver\/[^/]+$/.test(relativa)) return false;

    // Un estático de los que deja la construcción (con su tipo y su caché).
    if (relativa !== "/" && estatico(req, res, relativa)) return true;

    // Un estático que no está es un 404, no el `index.html`: si un día falta un trozo del paquete (una caché rancia, un
    // despliegue a medias), el navegador tiene que ver que falta, y no recibir HTML donde espera un módulo. El resto de
    // las rutas sí vuelven a la web, que es lo que deja recargar un enlace a una carpeta o a un archivo.
    if (relativa.startsWith(`/${CARPETA_ESTATICOS}/`)) throw noEsta(`No existe el estático ${relativa}.`);

    // Cualquier otra ruta es la web: el index.html, para que un enlace directo a una carpeta o a un archivo se
    // pueda recargar y la web decida qué enseñar.
    const paginaWeb = index();
    if (paginaWeb === null) {
      responderHtml(res, 503, "<p>La web de Archivos no está construida todavía: compílala con «npm run build» en la carpeta web/.</p>");
      return true;
    }
    responderHtml(res, 200, conLoQueEs(paginaWeb, queEs(relativa), cabecera(req, "x-atenea-portada")));
    return true;
  }

  return { atender, vistaPrevia };
}
