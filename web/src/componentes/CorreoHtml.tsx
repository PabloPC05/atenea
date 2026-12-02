// El cuerpo de un correo.
//
// Un correo **sin HTML** (solo texto) se pinta aquí mismo, como texto: Preact lo escapa y no hay nada que aislar, y así sigue los
// colores de la web (claro y oscuro) y no necesita ningún marco.
//
// Un correo **con HTML** va en un `iframe` con `sandbox`. Por qué así (es lo más peligroso de la web):
//   · el `sandbox` **no** lleva `allow-scripts` (no ejecuta javascript ni un `onerror`), ni `allow-forms`, ni `allow-popups`, ni
//     `allow-top-navigation`: no manda formularios, no abre ventanas y no navega ni a sí mismo ni a la web;
//   · lleva `allow-same-origin` y **solo eso**: sin él, la web no podría medir el correo para ajustar el marco a su alto (sería una
//     caja de alto adivinado, con scroll por dentro) ni ponerle su estilo. Con `allow-scripts` sería una puerta abierta; sin él,
//     dentro del marco no corre ni una línea de código —y aunque algo se colara en el HTML, la CSP lo para dos veces más—, así
//     que ser del mismo origen no le da nada que tocar. Lo que cambia es que la web puede mirar dentro, no al revés;
//   · el HTML llega saneado (`modelo/correo-html.ts`, DOMPurify) y las imágenes remotas sin `src` hasta que se pida **en este
//     correo**: el botón es de aquí, así que cada mensaje tiene el suyo y lo que se enseña en uno no se carga en el otro;
//   · el documento lleva su propia CSP, además de la de la suite, que se hereda: la de aquí no deja ninguna imagen remota hasta
//     que se pulsa (y entonces solo `https:`), así que hace falta pulsar y que la de la suite también las admita;
//   · fuera del `iframe` se enseñan los enlaces del correo, que sí se pueden abrir (dentro no hay permiso a propósito).
//
// El estilo del correo (sus `<style>` y sus `style="…"`) ya viene limpio de `modelo/css-correo.ts`, y se pone **por el CSSOM**
// cuando el marco ha cargado (`style.cssText` y una hoja adoptada): la CSP de la suite (`style-src 'self'`) no controla el CSSOM,
// así que no hizo falta aflojarla. Sin ningún `style="…"` en el marcado, el navegador no avisa de nada.
//
// Y antes de ponerlo, **el navegador lo vuelve a leer** y se le pasa de nuevo el filtro a lo que él ha entendido (no al texto): las
// reglas en una hoja que aún no está en ningún documento (no pide nada a nadie), el `style` en un elemento suelto. Es la segunda
// valla del CSS, por si un filtro de texto y un navegador leyeran algo distinto (con el banco hostil de `pruebas/hostil/` salió uno:
// un selector con `\"` que para el navegador era una declaración con `image-set()` y que **salía a la red** sin la CSP).
//
// Después se mide el correo y se ajusta el marco a su alto (sin scroll dentro del scroll de la página); si es más ancho que el
// marco (un boletín de 640 px en un móvil), se encoge entero para que quepa.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { declaracionAdmitida } from "../modelo/css-correo";
import { documentoDelMensaje } from "../modelo/correo-html";
import { prefijoWeb } from "../modelo/rutas";

/** El alto del marco hasta que se mide el correo, y el que nunca se pasa (por si un correo pide un alto absurdo). */
export const ALTO_MINIMO = 48;
export const ALTO_MAXIMO = 30_000;

/** Un alto razonable para el hueco del correo mientras carga. */
export function altoEstimado(texto: string, lineas = 1): number {
    const largo = (texto ?? "").length;
    const calculado = Math.ceil(largo / 78) * 24 + 90 + (lineas - 1) * 30;
    return Math.min(760, Math.max(140, calculado));
}

type Estilos = { estilos: string[]; hoja: string; cuerpo: string };

/** Quita de un estilo (de una regla o de un elemento) lo que el filtro no admite tal como el navegador lo ha entendido. */
function vetarEstilo(estilo: CSSStyleDeclaration, imagenes: boolean): void {
    for (let i = estilo.length - 1; i >= 0; i -= 1) {
        const propiedad = estilo[i] as string;
        if (!declaracionAdmitida(propiedad, estilo.getPropertyValue(propiedad), imagenes)) estilo.removeProperty(propiedad);
    }
}

/**
 * La segunda mirada a las reglas de una hoja, ya leídas por el navegador (una hoja que aún no está puesta en ningún documento no
 * pide nada a nadie): solo se quedan reglas de estilo y `@media`, sin reglas anidadas y con las declaraciones que el filtro admite.
 */
function vetarReglas(lista: { length: number; [i: number]: CSSRule | undefined }, borrar: (i: number) => void, imagenes: boolean): void {
    for (let i = lista.length - 1; i >= 0; i -= 1) {
        const regla = lista[i] as CSSRule;
        const tipo = regla.constructor.name;
        if (tipo === "CSSStyleRule") {
            const estilo = regla as CSSStyleRule;
            while (estilo.cssRules && estilo.cssRules.length > 0) estilo.deleteRule(0);
            vetarEstilo(estilo.style, imagenes);
            if (estilo.style.length === 0) borrar(i);
        } else if (tipo === "CSSMediaRule") {
            const media = regla as CSSMediaRule;
            vetarReglas(media.cssRules, (j) => media.deleteRule(j), imagenes);
            if (media.cssRules.length === 0) borrar(i);
        } else {
            borrar(i);
        }
    }
}

/** El estilo de un elemento: se lee en uno que no está en ningún documento, se vetan sus declaraciones y solo entonces se copia. */
function ponerEstilo(doc: Document, elemento: HTMLElement, css: string, imagenes: boolean): void {
    const aparte = doc.createElement("div");
    aparte.style.cssText = css;
    vetarEstilo(aparte.style, imagenes);
    elemento.style.cssText = aparte.style.cssText;
}

/**
 * Pone el CSS ya limpio del correo en su documento, por el CSSOM (que la CSP no controla). Antes de ponerlo, el navegador lo
 * vuelve a leer y se vuelve a pasar por el filtro **lo que el navegador ha entendido** (no el texto): ni una declaración, ni una
 * regla que el filtro de texto no viera llega al marco.
 */
export function aplicarEstilos(doc: Document, { estilos, hoja, cuerpo }: Estilos, { imagenes = false }: { imagenes?: boolean } = {}): void {
    if (hoja) {
        try {
            const Hoja = doc.defaultView?.CSSStyleSheet;
            if (Hoja && "adoptedStyleSheets" in doc) {
                const nueva = new Hoja();
                nueva.replaceSync(hoja);
                vetarReglas(nueva.cssRules, (i) => nueva.deleteRule(i), imagenes);
                doc.adoptedStyleSheets = [nueva];
            }
        } catch {
            // Un navegador sin hojas adoptadas se queda sin las reglas del `<style>`, y con el resto.
        }
    }
    const raiz = doc.querySelector("body");
    if (cuerpo && raiz) ponerEstilo(doc, raiz, cuerpo, imagenes);
    for (const elemento of Array.from(doc.querySelectorAll<HTMLElement>("[data-e]"))) {
        const css = estilos[Number(elemento.getAttribute("data-e"))];
        if (css) ponerEstilo(doc, elemento, css, imagenes);
    }
}

/**
 * Ajusta el marco al correo: si es más ancho que el marco, lo encoge entero (sin pasar de .35); después le da su alto exacto.
 * Mide con el marco a cero de alto para que el alto de antes no cuente.
 */
export function ajustarMarco(marco: HTMLIFrameElement, doc: Document): void {
    const raiz = doc.documentElement;
    if (!raiz) return;
    raiz.style.removeProperty("transform");
    raiz.style.removeProperty("width");
    const disponible = marco.clientWidth;
    marco.style.height = "0px";
    const ancho = raiz.scrollWidth;
    const alto = raiz.scrollHeight;
    let final = alto;
    if (disponible > 0 && ancho > disponible + 1) {
        const escala = Math.max(0.35, disponible / ancho);
        raiz.style.width = `${ancho}px`;
        raiz.style.transformOrigin = "0 0";
        raiz.style.transform = `scale(${escala})`;
        final = Math.ceil(alto * escala);
    }
    marco.style.height = `${Math.min(ALTO_MAXIMO, Math.max(ALTO_MINIMO, Math.ceil(final)))}px`;
}

export function CorreoHtml({
    texto,
    html,
    etiqueta = "Contenido del correo"
}: {
    texto: string;
    html?: string | null;
    etiqueta?: string;
}) {
    const hayHtml = typeof html === "string" && html.trim().length > 0;
    if (!hayHtml) {
        return (
            <div class="cuerpo-correo">
                <div class="texto-plano" data-prueba="correo-texto">
                    {texto}
                </div>
            </div>
        );
    }
    return <CorreoEnMarco texto={texto} html={html as string} etiqueta={etiqueta} />;
}

function CorreoEnMarco({ texto, html, etiqueta }: { texto: string; html: string; etiqueta: string }) {
    const [imagenes, setImagenes] = useState(false);
    const [listo, setListo] = useState(false);
    const marco = useRef<HTMLIFrameElement | null>(null);
    const observador = useRef<ResizeObserver | null>(null);
    const prefijo = prefijoWeb();
    const { documento, imagenesOcultas, enlaces, estilos, hoja, cuerpo } = useMemo(
        () => documentoDelMensaje({ texto, html }, { imagenes, prefijo }),
        [texto, html, imagenes, prefijo]
    );

    // Si cambia el correo, se vuelve a ocultar todo (no se arrastra «mostrar imágenes» de uno a otro).
    useEffect(() => setImagenes(false), [texto, html]);

    // Cada documento nuevo (otro correo, o el mismo con imágenes) vuelve a cargar: hasta entonces no se enseña. Si algo falla y
    // no llega a cargar, a los dos segundos se enseña igualmente.
    useEffect(() => {
        setListo(false);
        const plazo = setTimeout(() => setListo(true), 2000);
        return () => {
            clearTimeout(plazo);
            observador.current?.disconnect();
        };
    }, [documento]);

    const alCargar = () => {
        const elemento = marco.current;
        const doc = elemento?.contentDocument;
        if (!elemento || !doc?.documentElement) return;
        aplicarEstilos(doc, { estilos, hoja, cuerpo }, { imagenes });

        let pendiente = false;
        const ajustar = () => {
            if (pendiente) return;
            pendiente = true;
            const hacer = () => {
                pendiente = false;
                ajustarMarco(elemento, doc);
            };
            if (typeof requestAnimationFrame === "function") requestAnimationFrame(hacer);
            else hacer();
        };
        ajustarMarco(elemento, doc);
        setListo(true);

        observador.current?.disconnect();
        if (typeof ResizeObserver === "function") {
            observador.current = new ResizeObserver(ajustar);
            observador.current.observe(doc.documentElement);
            observador.current.observe(elemento);
        }
        // Las imágenes que tardan en llegar cambian el alto cuando llegan.
        for (const imagen of Array.from(doc.images)) {
            if (!imagen.complete) imagen.addEventListener("load", ajustar, { once: true });
        }
    };

    return (
        <div class="cuerpo-correo">
            {imagenesOcultas > 0 && !imagenes ? (
                <div class="aviso-imagenes">
                    <span>Este correo trae imágenes que no se han cargado.</span>
                    <button type="button" class="boton--secundario" onClick={() => setImagenes(true)}>
                        Mostrar imágenes ({imagenesOcultas})
                    </button>
                </div>
            ) : null}
            <iframe
                ref={marco}
                class={`iframe-correo${listo ? "" : " iframe-correo--esperando"}`}
                title={etiqueta}
                sandbox="allow-same-origin"
                referrerpolicy="no-referrer"
                srcdoc={documento}
                onLoad={alCargar}
                data-prueba="correo-iframe"
            />
            {enlaces.length > 0 ? (
                <div class="enlaces-correo">
                    <span>Enlaces del correo (se abren en otra pestaña):</span>
                    <ul>
                        {enlaces.slice(0, 20).map((enlace) => (
                            <li key={enlace.href}>
                                <a href={enlace.href} target="_blank" rel="noopener noreferrer">
                                    {enlace.texto}
                                </a>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </div>
    );
}
