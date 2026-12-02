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
// Después se mide el correo y se ajusta el marco a su alto (sin scroll dentro del scroll de la página); si es más ancho que el
// marco (un boletín de 640 px en un móvil), se encoge entero para que quepa.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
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

/** Pone el CSS ya limpio del correo en su documento, por el CSSOM (que la CSP no controla). */
export function aplicarEstilos(doc: Document, { estilos, hoja, cuerpo }: Estilos): void {
    if (hoja) {
        try {
            const Hoja = doc.defaultView?.CSSStyleSheet;
            if (Hoja && "adoptedStyleSheets" in doc) {
                const nueva = new Hoja();
                nueva.replaceSync(hoja);
                doc.adoptedStyleSheets = [nueva];
            }
        } catch {
            // Un navegador sin hojas adoptadas se queda sin las reglas del `<style>`, y con el resto.
        }
    }
    const raiz = doc.querySelector("body");
    if (cuerpo && raiz) raiz.style.cssText = cuerpo;
    for (const elemento of Array.from(doc.querySelectorAll<HTMLElement>("[data-e]"))) {
        const css = estilos[Number(elemento.getAttribute("data-e"))];
        if (css) elemento.style.cssText = css;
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
        aplicarEstilos(doc, { estilos, hoja, cuerpo });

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
