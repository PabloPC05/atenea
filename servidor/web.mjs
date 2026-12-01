// La web de Correo, servida por el mismo servidor que la API.
//
// La puerta es la única dirección pública (contrato §3) y quita el prefijo **igual** a la web que a la API: `/correo/x` y
// `/api/v1/correo/x` le llegan a esta app como `/x`, firmados (§4.4). Lo que distingue una cosa de la otra es
// `X-Atenea-Ruta-Original`, que la puerta pone con la ruta pública por la que se entró: si empieza por `/correo/`, la petición es de
// la web; si no, es de la API (que se atiende como siempre).
//
// Lo que hace esto:
//   1. sirve lo que hay en la carpeta de la web construida (`web/dist`), con su tipo;
//   2. para cualquier otra ruta de la web, `index.html` (los enlaces directos a una bandeja o a un correo se pueden recargar);
//   3. le pone a `index.html` un `<base href="/correo/">` para que los estáticos (`./assets/…`, que van con `base: './'`) se
//      resuelvan bien también desde una ruta honda como `/correo/correo/c_3hq8z0v2k1ma`;
//   4. manda las cabeceras que pide la suite con la web (CSP, `nosniff` y `Referrer-Policy`).
//
// No sabe ni escribe el dominio de la instalación: todo lo que devuelve son rutas del mismo origen (§3 y el documento de las webs).
// Sin dependencias.

import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";

/** El prefijo público de la web de esta app (contrato §3: `/<app>/`). */
export const PREFIJO = "/correo";

/** Las cabeceras de la suite para la web (las mismas en las dos webs de Atenea). */
export const CABECERAS_SEGURIDAD = {
    "Content-Security-Policy": [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data: blob:",
        "connect-src 'self'",
        "frame-ancestors 'none'"
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin"
};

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

/** El `index.html` con su `<base>` delante, para que los estáticos se resuelvan desde cualquier ruta. */
export function conBase(html, prefijo = PREFIJO) {
    const base = `<base href="${prefijo}/">`;
    const cabeza = /<head(\s[^>]*)?>/i.exec(html);
    if (!cabeza) return `${base}${html}`;
    const corte = cabeza.index + cabeza[0].length;
    return `${html.slice(0, corte)}${base}${html.slice(corte)}`;
}

/**
 * La web de la app. `carpeta` es donde está lo construido (`web/dist`); si no hay nada, `atender` no contesta nada y la API
 * sigue como siempre (con un aviso en el registro la primera vez).
 */
export function crearWeb({ carpeta, prefijo = PREFIJO, log = () => {} } = {}) {
    const carpetaWeb = String(carpeta ?? "").trim();
    const raiz = carpetaWeb ? normalize(carpetaWeb) : "";
    const indice = raiz ? join(raiz, "index.html") : "";
    let avisado = false;

    const hayWeb = () => {
        if (!raiz) return false;
        if (existsSync(indice)) return true;
        if (!avisado) {
            avisado = true;
            log("no hay la web construida: mira ATENEA_CORREO_WEB (por defecto, web/dist)", { carpeta: raiz });
        }
        return false;
    };

    /** La cabecera que dice por dónde se entró, sin consulta. */
    const rutaPublica = req => {
        const crudo = req?.headers?.["x-atenea-ruta-original"];
        const texto = String(Array.isArray(crudo) ? crudo[0] : crudo ?? "");
        const corte = texto.indexOf("?");
        return corte === -1 ? texto : texto.slice(0, corte);
    };

    const responder = (res, codigo, cabeceras, cuerpo, metodo) => {
        res.writeHead(codigo, { ...CABECERAS_SEGURIDAD, ...cabeceras });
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
    const servirIndice = (res, metodo) => {
        let html;
        try {
            html = readFileSync(indice, "utf8");
        } catch (e) {
            log("no pude leer el index.html de la web", { carpeta: raiz, error: e.message });
            return error(res, 404, "la web no está construida en esta instalación", metodo);
        }
        return responder(
            res, 200,
            { "Content-Type": TIPOS[".html"], "Cache-Control": "no-store" },
            metodo === "HEAD" ? undefined : conBase(html, prefijo),
            metodo
        );
    };

    /**
     * Atiende la petición si es de la web. Devuelve `true` si ya está contestada (el que llama no hace nada más) y `false` si es
     * de la API o no hay web que servir.
     */
    function atender(req, res, { rutaOriginal } = {}) {
        const publica = String(rutaOriginal ?? "");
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
        // Nada fuera de la carpeta de la web, ni siquiera si el sistema de archivos dice que sí (un enlace simbólico).
        if (fichero !== raiz && !fichero.startsWith(`${raiz}${sep}`)) {
            return error(res, 404, "esa ruta no se sirve", metodo);
        }

        if (pedido === "/" || pedido === "") return servirIndice(res, metodo);

        let ficha = null;
        try {
            ficha = statSync(fichero);
        } catch {
            ficha = null;
        }
        if (!ficha || !ficha.isFile()) {
            // Los enlaces directos: cualquier ruta que no sea un archivo es la web (y la web decide qué pintar).
            const pareceArchivo = /\.[A-Za-z0-9]{1,8}$/.test(pedido);
            if (pareceArchivo) return error(res, 404, `no hay ese archivo: ${pedido}`, metodo);
            return servirIndice(res, metodo);
        }

        const tipo = TIPOS[extname(fichero).toLowerCase()] ?? "application/octet-stream";
        // Los de `assets/` los pone Vite con su hash en el nombre: no cambian nunca y se pueden guardar un año. El resto, no.
        const conHash = fichero.startsWith(join(raiz, "assets") + sep);
        let cuerpo;
        try {
            cuerpo = readFileSync(fichero);
        } catch (e) {
            log("no pude leer un estático de la web", { fichero, error: e.message });
            return error(res, 404, "no pude leer ese archivo", metodo);
        }
        return responder(
            res, 200,
            { "Content-Type": tipo, "Cache-Control": conHash ? "public, max-age=31536000, immutable" : "no-cache" },
            metodo === "HEAD" ? undefined : cuerpo,
            metodo
        );
    }

    return { atender, carpeta: raiz, prefijo, hay: () => Boolean(raiz && existsSync(indice)) };
}
