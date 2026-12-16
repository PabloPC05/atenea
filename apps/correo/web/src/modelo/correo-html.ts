// Lo más peligroso de la web: el HTML de un correo.
//
// Un correo lo escribe cualquiera, así que aquí no se pinta tal cual: se sanea con DOMPurify (empaquetado, nada de CDN) y se mete
// en un `iframe` con `sandbox` **sin** `allow-scripts` (ver `componentes/CorreoHtml.tsx`). Encima lleva su propia CSP, que es la
// segunda valla: la de la suite se hereda en el `iframe` y la de aquí solo puede quitar, nunca añadir.
//
// Lo que se hace con lo que trae un correo:
//   · `script`, `iframe`, `object`, `embed`, `form`, `link`, `meta`, `base` y compañía: **fuera**, con su contenido si procede
//     (`KEEP_CONTENT`): un `<script>` se va entero, no se pinta su código;
//   · los manejadores `on*`, `javascript:`, `data:` en un enlace y cualquier `srcset`: fuera (DOMPurify no deja ninguno, y aquí
//     se vuelve a mirar cada enlace);
//   · las **imágenes remotas no se cargan** hasta que se pulse «mostrar imágenes» **en ese correo**: se les quita el `src` y se
//     deja su `alt`, así abrir un correo no avisa a nadie de que se ha abierto (ni la IP, ni la hora). Se cuentan para decirlo;
//     solo las `https:` (una `http:` no se enseña nunca: la CSP no la deja) y las que vienen dentro del propio correo
//     (`data:image/…`, que no piden nada a nadie) se pintan desde el principio;
//   · los enlaces se quedan con `target="_blank"` y `rel="noopener noreferrer"`, y además se le pasan a la ventana para que se
//     puedan abrir de verdad (dentro del `iframe` no hay permiso para abrir pestañas, a propósito).
//
// **El estilo del correo sí se ve** (sus `<style>` y sus `style="…"`), pero no por la puerta de siempre: la CSP de la suite es
// `style-src 'self'` y no se afloja. En su lugar:
//   1. antes de que nada lo lea el navegador, el texto del correo se despoja de sus `<style>` y de sus `style="…"` (se renombran a
//      `data-estilo`): así ni el `DOMParser` de DOMPurify ni el `iframe` ven un estilo en línea, y no hay avisos de CSP;
//   2. todo ese CSS pasa por `css-correo.ts`, que solo deja lo que no pide nada de fuera ni se sale de su sitio;
//   3. el CSS limpio no viaja en el HTML: se devuelve aparte (`estilos` por elemento y `hoja`) y la web lo pone con el CSSOM
//      (`style.cssText` y hojas adoptadas) cuando el `iframe` ha cargado. La CSP no controla el CSSOM, así que la de la suite
//      se queda tal cual.

import DOMPurify from "dompurify";
import { limpiarDeclaraciones, limpiarHoja } from "./css-correo";

/** Las etiquetas que sí: las de un correo de verdad, sin nada que ejecute ni que maquete por su cuenta. */
export const ETIQUETAS_PERMITIDAS = [
    "a", "abbr", "address", "article", "b", "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup",
    "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "hr", "i", "img", "ins", "kbd", "li", "main", "mark", "ol", "p", "pre", "q", "s", "section", "small", "span",
    "strike", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul", "font"
];

/**
 * Los atributos que sí. Los de maquetación de toda la vida (`align`, `bgcolor`, `width`…) se quedan: no ejecutan nada. `class` e
 * `id` también, que son por donde engancha el `<style>` del correo (sin `name`: sin él no hay forma de pisar propiedades del
 * documento). `style` no está: el de cada elemento llega renombrado a `data-estilo` y se limpia aparte.
 */
export const ATRIBUTOS_PERMITIDOS = [
    "href", "title", "alt", "src", "width", "height", "align", "valign", "bgcolor", "border", "cellpadding", "cellspacing",
    "colspan", "rowspan", "start", "reversed", "datetime", "lang", "dir", "role", "span", "scope", "class", "id", "color", "face",
    "size", "data-estilo"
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
    /** El CSS ya limpio de cada elemento con estilo propio: el elemento lleva `data-e="<posición>"`. */
    estilos: string[];
    /** Las reglas de los `<style>` del correo, ya limpias. */
    hoja: string;
    /** El estilo del `<body>` del correo (fondo y compañía), ya limpio: DOMPurify se queda sin el `body`. */
    cuerpo: string;
};

const SIN_CORREO: Saneado = { html: "", imagenesOcultas: 0, enlaces: [], estilos: [], hoja: "", cuerpo: "" };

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

/** Saca de un `<body …>` los atributos que pintan (`style` y `bgcolor`), que es lo único que DOMPurify se llevaría por delante. */
function atributosDelCuerpo(atributos: string): string {
    const valor = (nombre: string): string => {
        const hallado = new RegExp(`\\s${nombre}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(` ${atributos}`);
        return (hallado?.[1] ?? hallado?.[2] ?? hallado?.[3] ?? "").trim();
    };
    const fondo = valor("bgcolor");
    return [valor("style"), fondo ? `background-color: ${fondo}` : ""].filter(Boolean).join("; ");
}

/**
 * Lo que se le hace al texto del correo **antes de dárselo a nadie**, para que ni el `DOMParser` de DOMPurify ni el `iframe` vean
 * un estilo en línea (la CSP de la suite los avisaría uno a uno): se quitan los comentarios (incluidos los condicionales de Outlook),
 * se separan los `<style>` y se renombra cada `style="…"` a `data-estilo="…"`.
 */
function prepararTexto(crudo: string): { texto: string; hojas: string[]; cuerpo: string } {
    const hojas: string[] = [];
    let cuerpo = "";
    let texto = crudo.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
    texto = texto.replace(/<style\b[^>]*>([\s\S]*?)(?:<\/style\s*>|$)/gi, (_entero, css: string) => {
        hojas.push(css);
        return "";
    });
    texto = texto.replace(/<body\b([^>]*)>/i, (_entero, atributos: string) => {
        cuerpo = atributosDelCuerpo(atributos);
        return "<body>";
    });
    texto = texto.replace(/<[a-zA-Z][^>]*>/g, (etiqueta) => etiqueta.replace(/(\s)style(\s*=)/gi, "$1data-estilo$2"));
    return { texto, hojas, cuerpo };
}

/**
 * Sanea el HTML de un correo. `imagenes: true` es cuando el dueño ha pulsado «mostrar imágenes»: entonces se les deja su `src`
 * (solo `https:`) y se cuentan igual, para poder decirlo.
 */
export function sanearCorreo(crudo: string, { imagenes = false }: { imagenes?: boolean } = {}): Saneado {
    const entero = String(crudo ?? "");
    if (!entero.trim()) return SIN_CORREO;
    const { texto, hojas, cuerpo: cuerpoCrudo } = prepararTexto(entero);

    const limpio = DOMPurify.sanitize(texto, {
        ALLOWED_TAGS: ETIQUETAS_PERMITIDAS,
        ALLOWED_ATTR: ATRIBUTOS_PERMITIDOS,
        // `data-estilo` lleva CSS (`color: red`), que DOMPurify tomaría por un enlace raro: se le dice que no lo es.
        ADD_URI_SAFE_ATTR: ["data-estilo"],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
        FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "input", "button", "select", "textarea", "link", "meta", "base", "svg", "math", "audio", "video", "source", "track"],
        FORBID_ATTR: ["style", "srcset", "action", "formaction", "background", "poster", "ping", "name"],
        KEEP_CONTENT: true,
        RETURN_DOM: true,
        WHOLE_DOCUMENT: false,
        // Los `id` se quedan tal cual para que el `<style>` del correo los encuentre: dentro del `iframe` no corre ningún script
        // al que se le pueda pisar nada.
        SANITIZE_NAMED_PROPS: false
    }) as unknown as HTMLElement;

    if (!limpio) return SIN_CORREO;

    let imagenesOcultas = 0;
    const enlaces: EnlaceDelCorreo[] = [];
    const vistos = new Set<string>();
    const estilos: string[] = [];

    // El CSS de cada elemento, limpio y aparte (se pone con el CSSOM al cargar el `iframe`).
    for (const elemento of Array.from(limpio.querySelectorAll("[data-estilo]"))) {
        const crudoDelElemento = elemento.getAttribute("data-estilo") ?? "";
        elemento.removeAttribute("data-estilo");
        const { css, remotas } = limpiarDeclaraciones(crudoDelElemento, { imagenes });
        imagenesOcultas += remotas;
        if (css) {
            elemento.setAttribute("data-e", String(estilos.length));
            estilos.push(css);
        }
    }

    for (const img of Array.from(limpio.querySelectorAll("img"))) {
        const src = (img.getAttribute("src") ?? "").trim();
        img.removeAttribute("srcset");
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

    // Las hojas del correo y el estilo de su `<body>`, por el mismo filtro.
    const reglas = hojas.map((hoja) => limpiarHoja(hoja, { imagenes }));
    imagenesOcultas += reglas.reduce((total, r) => total + r.remotas, 0);
    const cuerpo = limpiarDeclaraciones(cuerpoCrudo, { imagenes });
    imagenesOcultas += cuerpo.remotas;

    return {
        html: limpio.innerHTML,
        imagenesOcultas,
        enlaces,
        estilos,
        hoja: reglas.map((r) => r.css).filter(Boolean).join("\n"),
        cuerpo: cuerpo.css
    };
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
): Omit<Saneado, "html"> & { documento: string } {
    const hayHtml = typeof mensaje.html === "string" && mensaje.html.trim().length > 0;
    const saneado: Saneado = hayHtml
        ? sanearCorreo(mensaje.html as string, { imagenes })
        : { ...SIN_CORREO, html: textoAHtml(mensaje.texto ?? "") };
    const { html, ...resto } = saneado;
    return { ...resto, documento: documentoCorreo({ cuerpo: html, imagenes, prefijo }) };
}
