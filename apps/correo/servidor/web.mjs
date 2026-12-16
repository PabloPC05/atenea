// La web de Correo, servida por el mismo servidor que la API.
//
// La puerta es la única dirección pública (contrato §3) y quita el prefijo **igual** a la web que a la API: `/correo/x` y
// `/api/v1/correo/x` le llegan a esta app como `/x`, firmados (§4.4). Lo que distingue una cosa de la otra es
// `X-Atenea-Ruta-Original`, que la puerta pone con la ruta pública por la que se entró: si empieza por `/correo/`, la petición es de
// la web; si no, es de la API (que se atiende como siempre).
//
// Lo que hace esto:
//   1. sirve lo que hay de verdad en la carpeta de la web construida (`web/dist`), con su tipo, y nada que salga de ella: ni por
//      un `..` en la ruta ni por un enlace simbólico dentro de la carpeta;
//   2. para cualquier otra ruta de la web, `index.html` (los enlaces directos a una bandeja o a un correo se pueden recargar). La
//      ruta se mira **sin su consulta**: una dirección acaba en `.com` y una etiqueta en `.2`, y eso son páginas, no archivos;
//   3. le pone a `index.html` un `<base href="/correo/">` para que los estáticos (`./assets/…`, que van con `base: './'`) se
//      resuelvan bien también desde una ruta honda como `/correo/correo/c_3hq8z0v2k1ma`, y la ruta de la página de la puerta
//      (`X-Atenea-Portada`, v0.7, `/` si no viene) en un `<meta name="atenea-portada">`, validada: es a donde la web manda a quien
//      no tiene sesión;
//   4. manda las cabeceras que pide la suite con la web (CSP, `nosniff` y `Referrer-Policy`).
//
// No sabe ni escribe el dominio de la instalación: todo lo que devuelve son rutas del mismo origen (§3 y el documento de las webs).
// Sin dependencias.

import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";

/** El prefijo público de la web de esta app (contrato §3: `/<app>/`). */
export const PREFIJO = "/correo";

/**
 * Las cabeceras de la suite para la web, con **una diferencia propia de Correo**: su `img-src` deja `https:`.
 *
 * Es la única app de la suite que enseña imágenes que no son suyas (las de un correo) y solo cuando se pulsa «mostrar imágenes»
 * en ese correo; sin `https:` aquí, la CSP del padre se hereda en el `iframe` del correo y el botón no mostraría nada (auditoría
 * del PR #3, punto 2). La segunda valla es la del `iframe` (`web/src/modelo/correo-html.ts`), que sigue sin dejar entrar ninguna
 * imagen remota hasta que se pulsa, y ni una sola por `http:`. Lo demás de la CSP de la suite, igual.
 */
export const CABECERAS_SEGURIDAD = {
    "Content-Security-Policy": [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data: blob: https:",
        "connect-src 'self'",
        "frame-ancestors 'none'"
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin"
};

/**
 * Las mismas cabeceras, con `frame-ancestors 'self'` cuando la instalación permite enmarcar la web en un iframe del mismo
 * origen. Sin `X-Frame-Options`: la política de marco es la de la CSP.
 */
export function cabecerasDeSeguridad(permitirMarcoMismoOrigen = false) {
    if (!permitirMarcoMismoOrigen) return CABECERAS_SEGURIDAD;
    return {
        ...CABECERAS_SEGURIDAD,
        "Content-Security-Policy": CABECERAS_SEGURIDAD["Content-Security-Policy"].replace("frame-ancestors 'none'", "frame-ancestors 'self'")
    };
}

/** El tipo de cada cosa que se sirve. Lo que no esté aquí se manda como binario. */
const TIPOS = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".map": "application/json; charset=utf-8"
};

/**
 * Una ruta que se puede servir: sin `..`, sin separadores codificados (`%2f`, `%5c`), sin `%00` y sin segmentos vacíos. Es la
 * misma lista de rutas raras que tira la puerta (contrato §3): aquí se vuelve a mirar, que para eso está.
 */
export function rutaAdmitida(ruta) {
    const texto = String(ruta ?? "");
    if (!texto.startsWith("/")) return false;
    if (/%(2f|5c|00)/i.test(texto)) return false;
    if (/\/{2,}/.test(texto)) return false;
    if (texto.split("/").some(segmento => segmento === ".." || segmento === ".")) return false;
    return true;
}

/**
 * La ruta de una petición **sin su consulta**. La puerta manda en `X-Atenea-Ruta-Original` la ruta pública con la consulta, y
 * aquí la consulta no decide nada: sin cortarla, `/correo/cuenta/ana@ejemplo.com` parecía pedir un archivo `.com` y contestaba
 * 404 en vez del `index.html` (auditoría del PR #3, puntos 1 y 8).
 */
export function rutaSinConsulta(ruta) {
    const texto = String(ruta ?? "");
    const corte = texto.indexOf("?");
    return corte === -1 ? texto : texto.slice(0, corte);
}

/**
 * ¿La ruta pide un archivo de los que sirve la web? Se mira **solo** el texto de la ruta (ya sin consulta) y solo cuenta como
 * archivo lo que tiene la extensión de algo que esta web sirve (`.js`, `.css`, `.png`…) o lo que va dentro de `assets/`, que es lo
 * que pone Vite. Cualquier otra cosa es una página: una dirección acaba en `.com` y una etiqueta en `v1.2`, y las dos son la web.
 */
export function pideArchivo(ruta) {
    const pedido = String(ruta ?? "");
    return pedido.startsWith("/assets/") || TIPOS[extname(pedido).toLowerCase()] !== undefined;
}

/**
 * La ruta de la página de la puerta que manda `X-Atenea-Portada` (contrato §3, v0.7), o `/` si no manda ninguna o no vale.
 *
 * Es a donde la web manda a quien no tiene sesión, así que **solo es una ruta de este origen**: empieza por una sola `/` (nada de
 * `//otro.com`, que el navegador toma por otro origen, ni de `/\otro.com`, que algunos toman igual), sin esquema, sin `..` ni
 * `.`, sin barras invertidas, sin caracteres de control, espacios ni `<>"'` y sin `%` (una ruta de la puerta no los necesita).
 * Con la consulta o el fragmento tampoco vale: es una ruta, no una dirección.
 */
export function portadaValida(valor) {
    const texto = String(Array.isArray(valor) ? valor[0] : valor ?? "");
    if (texto.length === 0 || texto.length > 200) return "/";
    if (!/^\/[A-Za-z0-9._~\-/]*$/.test(texto)) return "/";
    if (texto.startsWith("//")) return "/";
    if (texto.split("/").some(segmento => segmento === ".." || segmento === ".")) return "/";
    return texto;
}

/**
 * El `index.html` con su `<base>` delante, para que los estáticos se resuelvan desde cualquier ruta, y la portada de la puerta
 * en un `<meta name="atenea-portada">` si no es `/` (la web la lee de ahí: el servidor no escribe más que una ruta ya validada).
 */
export function conBase(html, prefijo = PREFIJO, portada = "/") {
    const aSalvo = portadaValida(portada);
    // Con la portada en `/` (un solo origen, lo de siempre) el index queda exactamente como antes: la web usa `/` si no hay `<meta>`.
    const base = `<base href="${prefijo}/">${aSalvo === "/" ? "" : `<meta name="atenea-portada" content="${aSalvo}">`}`;
    const cabeza = /<head(\s[^>]*)?>/i.exec(html);
    if (!cabeza) return `${base}${html}`;
    const corte = cabeza.index + cabeza[0].length;
    return `${html.slice(0, corte)}${base}${html.slice(corte)}`;
}

/**
 * La web de la app. `carpeta` es donde está lo construido (`web/dist`); si no hay nada, `atender` no contesta nada y la API
 * sigue como siempre (con un aviso en el registro la primera vez).
 */
export function crearWeb({ carpeta, prefijo = PREFIJO, log = () => {}, permitirMarcoMismoOrigen = false } = {}) {
    const cabeceras = cabecerasDeSeguridad(permitirMarcoMismoOrigen === true);
    const carpetaWeb = String(carpeta ?? "").trim();
    const raiz = carpetaWeb ? normalize(carpetaWeb) : "";
    const indice = raiz ? join(raiz, "index.html") : "";
    let avisado = false;

    /** La carpeta con sus enlaces simbólicos resueltos: contra esta ruta real se compara lo que se sirve. */
    const raizReal = () => {
        try {
            return realpathSync(raiz);
        } catch {
            return "";
        }
    };

    /**
     * La ruta de verdad de un archivo de la web, o `null` si no es un archivo normal o si se sale de la carpeta.
     *
     * - `lstatSync` **no** sigue un enlace simbólico: uno colado en `dist/` no es un archivo normal y no se sirve;
     * - `realpathSync` resuelve los enlaces de las carpetas del medio (un `dist/dir/` que apunta fuera), y la ruta real tiene que
     *   seguir dentro de la carpeta: es la cerradura que prometía el comentario de antes y no estaba (auditoría del PR #3, punto 3).
     */
    const archivoDeLaWeb = fichero => {
        let ficha;
        try {
            ficha = lstatSync(fichero);
        } catch {
            return null;
        }
        if (!ficha.isFile()) return null;
        let real;
        try {
            real = realpathSync(fichero);
        } catch {
            return null;
        }
        const dentro = raizReal();
        if (!dentro) return null;
        return real === dentro || real.startsWith(`${dentro}${sep}`) ? real : null;
    };

    const hayWeb = () => {
        if (!raiz) return false;
        if (archivoDeLaWeb(indice)) return true;
        if (!avisado) {
            avisado = true;
            log(
                existsSync(indice)
                    ? "el index.html de la web no es un archivo normal (un enlace simbólico no se sirve): mira ATENEA_CORREO_WEB"
                    : "no hay la web construida: mira ATENEA_CORREO_WEB (por defecto, web/dist)",
                { carpeta: raiz }
            );
        }
        return false;
    };

    const responder = (res, codigo, cabecerasRespuesta, cuerpo, metodo) => {
        res.writeHead(codigo, { ...cabeceras, ...cabecerasRespuesta });
        if (metodo === "HEAD" || cuerpo === undefined) res.end();
        else res.end(cuerpo);
        return true;
    };

    const error = (res, codigo, texto, metodo) => responder(
        res, codigo, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        JSON.stringify({ error: { codigo: codigo === 404 ? "no_esta" : "metodo_no_permitido", mensaje: texto } }), metodo
    );

    /**
     * El `index.html` con su `<base>`. Se lee en cada petición (son unos pocos KiB y así un despliegue nuevo se ve sin reiniciar).
     */
    const servirIndice = (res, metodo, portada = "/") => {
        const real = archivoDeLaWeb(indice);
        if (!real) {
            log("no pude leer el index.html de la web (no está, o no es un archivo de la carpeta)", { carpeta: raiz });
            return error(res, 404, "la web no está construida en esta instalación", metodo);
        }
        let html;
        try {
            html = readFileSync(real, "utf8");
        } catch (e) {
            log("no pude leer el index.html de la web", { carpeta: raiz, error: e.message });
            return error(res, 404, "la web no está construida en esta instalación", metodo);
        }
        return responder(
            res, 200,
            { "Content-Type": TIPOS[".html"], "Cache-Control": "no-store" },
            metodo === "HEAD" ? undefined : conBase(html, prefijo, portada),
            metodo
        );
    };

    /**
     * Atiende la petición si es de la web. Devuelve `true` si ya está contestada (el que llama no hace nada más) y `false` si es
     * de la API o no hay web que servir.
     */
    function atender(req, res, { rutaOriginal } = {}) {
        const cabecera = req?.headers?.["x-atenea-ruta-original"];
        const deLaCabecera = String(Array.isArray(cabecera) ? cabecera[0] : cabecera ?? "");
        // La consulta no es parte de la ruta (la puerta la manda en la cabecera, con su `?`): se corta antes de mirar nada.
        const publica = rutaSinConsulta(rutaOriginal ?? deLaCabecera);
        if (!publica.startsWith(`${prefijo}/`) && publica !== prefijo) return false;
        if (!hayWeb()) return false;

        const metodo = String(req?.method ?? "GET").toUpperCase();
        if (metodo !== "GET" && metodo !== "HEAD") {
            return error(res, 405, `la web se pide con GET (no ${metodo})`, metodo);
        }

        // Lo que se pide, quitando el prefijo público: `/correo/x` → `/x`.
        const relativa = publica.slice(prefijo.length) || "/";
        if (!rutaAdmitida(relativa)) {
            return error(res, 404, `esa ruta no se sirve: ${relativa}`, metodo);
        }

        let pedido;
        try {
            pedido = decodeURIComponent(relativa);
        } catch {
            return error(res, 404, "la ruta no es válida", metodo);
        }
        if (pedido.includes("\0")) return error(res, 404, "la ruta no es válida", metodo);

        const fichero = normalize(join(raiz, pedido));
        // Nada fuera de la carpeta de la web ni por el texto de la ruta…
        if (fichero !== raiz && !fichero.startsWith(`${raiz}${sep}`)) {
            return error(res, 404, "esa ruta no se sirve", metodo);
        }

        const portada = portadaValida(req?.headers?.["x-atenea-portada"]);
        if (pedido === "/" || pedido === "") return servirIndice(res, metodo, portada);

        // …ni por el sistema de archivos, que es por donde se sale un enlace simbólico.
        const real = archivoDeLaWeb(fichero);
        if (!real) {
            // Los enlaces directos: una ruta que no es un archivo de la web es la web (y ella decide qué pintar). Solo es un 404
            // lo que pide un estático que no está: `assets/…` o algo con la extensión de lo que aquí se sirve.
            if (pideArchivo(pedido)) return error(res, 404, `no hay ese archivo: ${pedido}`, metodo);
            return servirIndice(res, metodo, portada);
        }

        const tipo = TIPOS[extname(real).toLowerCase()] ?? "application/octet-stream";
        // Los de `assets/` los pone Vite con su hash en el nombre: no cambian nunca y se pueden guardar un año. El resto, no.
        const conHash = pedido.startsWith("/assets/");
        let cuerpo;
        try {
            cuerpo = readFileSync(real);
        } catch (e) {
            log("no pude leer un estático de la web", { fichero: real, error: e.message });
            return error(res, 404, "no pude leer ese archivo", metodo);
        }
        return responder(
            res, 200,
            { "Content-Type": tipo, "Cache-Control": conHash ? "public, max-age=31536000, immutable" : "no-cache" },
            metodo === "HEAD" ? undefined : cuerpo,
            metodo
        );
    }

    return { atender, carpeta: raiz, prefijo, hay: () => Boolean(raiz && archivoDeLaWeb(indice)) };
}
