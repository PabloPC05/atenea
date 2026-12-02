// Lo más peligroso de la web: el HTML de un correo.
//
// Un correo lo escribe cualquiera, así que aquí no se pinta: se sanea con DOMPurify (empaquetado, nada de CDN) y se mete en un
// `iframe` con `sandbox` **sin** `allow-scripts` ni `allow-same-origin` (ver `componentes/CorreoHtml.tsx`). Encima lleva su
// propia CSP, que es la segunda valla: la de la suite se hereda en el `iframe` y la de aquí solo puede quitar, nunca añadir.
//
// Lo que se hace con lo que trae un correo:
//   · `script`, `style`, `iframe`, `object`, `embed`, `form`, `link`, `meta`, `base` y compañía: **fuera**, con su contenido si
//     procede (`KEEP_CONTENT`): un `<script>` se va entero, no se pinta su código;
//   · los manejadores `on*`, `javascript:`, `data:` en un enlace y cualquier `srcset`: fuera (DOMPurify no deja ninguno, y aquí
//     se vuelve a mirar cada enlace);
//   · las **imágenes remotas no se cargan** hasta que se pulse «mostrar imágenes» **en ese correo**: se les quita el `src` y se
//     deja su `alt`, así abrir un correo no avisa a nadie de que se ha abierto (ni la IP, ni la hora). Se cuentan para decirlo;
//     solo las `https:` (una `http:` no se enseña nunca: la CSP no la deja) y las que vienen dentro del propio correo
//     (`data:image/…`, que no piden nada a nadie) se pintan desde el principio;
//   · los enlaces se quedan con `target="_blank"` y `rel="noopener noreferrer"`, y además se le pasan a la ventana para que se
//     puedan abrir de verdad (dentro del `iframe` no hay permiso para abrir pestañas, a propósito).
//
// Lo que no se puede llevar (y se dice en el PR): el `style="…"` del correo y sus `<style>`, porque la CSP de la suite es
// `style-src 'self'` y se hereda en el `iframe`. El correo se lee con la hoja de estilo de la suite (`correo-email.css`).

import DOMPurify from "dompurify";

/** Las etiquetas que sí: las de un correo de verdad, sin nada que ejecute ni que maquete por su cuenta. */
export const ETIQUETAS_PERMITIDAS = [
    "a", "abbr", "address", "article", "b", "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup",
    "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "ol", "p", "pre", "q", "s", "section", "small", "span",
    "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul"
];

/**
 * Los atributos que sí. Los de maquetación de toda la vida (`align`, `bgcolor`, `width`…) se quedan: no ejecutan nada y son lo
 * único que le queda a un correo para parecerse a sí mismo sin CSS. `style` no está.
 */
export const ATRIBUTOS_PERMITIDOS = [
    "href", "title", "alt", "src", "width", "height", "align", "valign", "bgcolor", "border", "cellpadding", "cellspacing",
    "colspan", "rowspan", "start", "reversed", "datetime", "lang", "dir", "role", "span", "scope"
];

const ESQUEMAS_DE_ENLACE = [/^https?:/i, /^mailto:/i];

export type EnlaceDelCorreo = { href: string; texto: string };

export type Saneado = {
    /** El HTML del correo, ya sin nada que ejecute y sin imágenes remotas (salvo que se pidan). */
    html: string;
    /** Cuántas imágenes remotas se han dejado sin cargar. */
    imagenesOcultas: number;
    /** Los enlaces, únicos, para poder abrirlos desde la ventana (dentro del `iframe` no se puede). */
    enlaces: EnlaceDelCorreo[];
};

/** Para un valor de atributo entre comillas dobles: solo `&`, `"`, `<` y `>` (las comillas simples se quedan). */
const escaparAtributo = (texto: string): string =>
    texto.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapar = (texto: string): string =>
    texto
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

/**
 * ¿Se puede pedir ese `src`/`href`? Para un enlace, solo `http`, `https` y `mailto` (contrato: nada de `javascript:` ni de
 * `data:`). Para una imagen (`imagenes: true`), solo `https:`: la CSP de la web no deja entrar ninguna imagen por `http:`.
 */
export function enlaceAdmitido(url: string, { imagenes = false }: { imagenes?: boolean } = {}): boolean {
    const limpia = String(url ?? "").trim();
    if (!limpia) return false;
    // Sin espacios ni caracteres de control por el medio (un `java\tscript:` no cuela).
    if (/[\u0000-\u001f\u007f]/.test(limpia)) return false;
    if (imagenes) return /^https:/i.test(limpia);
    return ESQUEMAS_DE_ENLACE.some((re) => re.test(limpia));
}

/**
 * Una imagen que viene dentro del propio correo (`data:image/…`): no pide nada a nadie, así que se pinta siempre y no cuenta
 * como oculta. Es lo que admite el `img-src` del `iframe` desde el principio.
 */
const esImagenDentro = (url: string): boolean => /^data:image\//i.test(String(url ?? "").trim());

/**
 * Sanea el HTML de un correo. `imagenes: true` es cuando el dueño ha pulsado «mostrar imágenes»: entonces se les deja su `src`
 * (solo `http(s)`) y se cuentan igual, para poder decirlo.
 */
export function sanearCorreo(crudo: string, { imagenes = false }: { imagenes?: boolean } = {}): Saneado {
    const texto = String(crudo ?? "");
    if (!texto.trim()) return { html: "", imagenesOcultas: 0, enlaces: [] };

    const limpio = DOMPurify.sanitize(texto, {
        ALLOWED_TAGS: ETIQUETAS_PERMITIDAS,
        ALLOWED_ATTR: ATRIBUTOS_PERMITIDOS,
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "input", "button", "select", "textarea", "link", "meta", "base", "svg", "math", "audio", "video", "source", "track"],
        FORBID_ATTR: ["style", "srcset", "action", "formaction", "background", "poster", "ping"],
        KEEP_CONTENT: true,
        RETURN_DOM: true,
        WHOLE_DOCUMENT: false,
        SANITIZE_NAMED_PROPS: true
    }) as unknown as HTMLElement;

    if (!limpio) return { html: "", imagenesOcultas: 0, enlaces: [] };

    let imagenesOcultas = 0;
    const enlaces: EnlaceDelCorreo[] = [];
    const vistos = new Set<string>();

    for (const img of Array.from(limpio.querySelectorAll("img"))) {
        const src = (img.getAttribute("src") ?? "").trim();
        img.removeAttribute("srcset");
        img.removeAttribute("style");
        // Lo que viene dentro del propio correo se pinta siempre (no avisa a nadie); lo remoto, solo si se ha pulsado el botón.
        if (esImagenDentro(src)) {
            img.setAttribute("src", src);
            continue;
        }
        const remota = enlaceAdmitido(src, { imagenes: true });
        if (remota && imagenes) {
            img.setAttribute("src", src);
            continue;
        }
        img.removeAttribute("src");
        if (remota) imagenesOcultas += 1;
        img.setAttribute("data-imagen", remota ? "oculta" : "descartada");
        // Un hueco con el texto alternativo, para que se vea que ahí había algo.
        const alt = img.getAttribute("alt") ?? "";
        if (alt.trim()) img.setAttribute("title", alt.trim());
    }

    for (const a of Array.from(limpio.querySelectorAll("a"))) {
        const href = (a.getAttribute("href") ?? "").trim();
        a.removeAttribute("style");
        if (!enlaceAdmitido(href)) {
            a.removeAttribute("href");
            a.removeAttribute("target");
            a.removeAttribute("rel");
            // Un enlace que no vale se queda como texto, pero no como enlace.
            continue;
        }
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
        if (!vistos.has(href)) {
            vistos.add(href);
            enlaces.push({ href, texto: (a.textContent ?? "").trim() || href });
        }
    }

    return { html: limpio.innerHTML, imagenesOcultas, enlaces };
}

/**
 * Un texto sin formato (el `texto` de `leer`, que se usa cuando el correo no trae `html`) a HTML seguro: escapado y con sus
 * saltos, sin inventar estructura.
 */
export function textoAHtml(texto: string): string {
    const limpio = String(texto ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!limpio) return "";
    return `<div class="texto-plano">${escapar(limpio)}</div>`;
}

/** Separa lo que escribió quien manda de lo citado (`>` y la línea «El … escribió:»). */
export function separarCita(texto: string): { principal: string; cita: string } {
    const limpio = String(texto ?? "").replace(/\r\n/g, "\n");
    const lineas = limpio.split("\n");
    let corte = -1;
    for (let i = 0; i < lineas.length; i += 1) {
        const linea = lineas[i] ?? "";
        if (!/^\s*>/.test(linea)) continue;
        corte = i;
        // La frase que introduce la cita («El …, … escribió:») se va con ella.
        const antes = i > 0 ? (lineas[i - 1] ?? "") : "";
        if (/(escribió|escribio|wrote|escribía)\s*:?\s*$/i.test(antes.trim()) || /:\s*$/.test(antes.trim())) corte = i - 1;
        break;
    }
    if (corte <= 0) return { principal: limpio, cita: "" };
    return {
        principal: lineas.slice(0, corte).join("\n").replace(/\n+$/, ""),
        cita: lineas.slice(corte).join("\n").replace(/^\n+/, "")
    };
}

/**
 * La CSP del documento del correo (se suma a la de la suite, que se hereda: la de las dos tiene que dejar pasar algo para que se
 * cargue). Es la segunda valla de «mostrar imágenes»: mientras no se pulse, `img-src data:` no deja entrar **ninguna** imagen
 * remota; al pulsar, se vuelve a pintar el documento con `img-src data: https:`, que solo añade `https:`. Nunca `http:`, y nunca
 * nada que no sean imágenes.
 */
export function cspDelCorreo({ imagenes = false }: { imagenes?: boolean } = {}): string {
    return [
        "default-src 'none'",
        `img-src ${imagenes ? "data: https:" : "data:"}`,
        "style-src 'self'",
        "font-src 'none'",
        "media-src 'none'",
        "frame-src 'none'",
        "base-uri 'none'",
        "form-action 'none'"
    ].join("; ");
}

/**
 * El documento entero que se le da al `iframe`: su CSP, su hoja de estilo (la de la suite, del mismo origen: la CSP no deja
 * estilos en línea) y el cuerpo ya saneado.
 */
export function documentoCorreo({
    cuerpo,
    imagenes = false,
    prefijo = ""
}: {
    cuerpo: string;
    imagenes?: boolean;
    prefijo?: string;
}): string {
    const hoja = `${prefijo}/correo-email.css`.replace(/\/{2,}/g, "/");
    return [
        "<!doctype html>",
        '<html lang="es">',
        "<head>",
        '<meta charset="utf-8">',
        `<meta http-equiv="Content-Security-Policy" content="${escaparAtributo(cspDelCorreo({ imagenes }))}">`,
        '<meta name="referrer" content="no-referrer">',
        '<meta name="color-scheme" content="light">',
        `<link rel="stylesheet" href="${escaparAtributo(hoja)}">`,
        "</head>",
        "<body>",
        cuerpo,
        "</body>",
        "</html>"
    ].join("");
}

/**
 * El documento del correo, a partir de lo que da la API: su `html` si lo manda (todavía no: `leer` solo trae `texto`) o su texto.
 * Devuelve también lo que hay que enseñar fuera del `iframe` (imágenes ocultas y enlaces).
 */
export function documentoDelMensaje(
    mensaje: { texto?: string; html?: string | null },
    { imagenes = false, prefijo = "" }: { imagenes?: boolean; prefijo?: string } = {}
): { documento: string; imagenesOcultas: number; enlaces: EnlaceDelCorreo[] } {
    const hayHtml = typeof mensaje.html === "string" && mensaje.html.trim().length > 0;
    const saneado = hayHtml
        ? sanearCorreo(mensaje.html as string, { imagenes })
        : { html: textoAHtml(mensaje.texto ?? ""), imagenesOcultas: 0, enlaces: [] };
    return {
        documento: documentoCorreo({ cuerpo: saneado.html, imagenes, prefijo }),
        imagenesOcultas: saneado.imagenesOcultas,
        enlaces: saneado.enlaces
    };
}
