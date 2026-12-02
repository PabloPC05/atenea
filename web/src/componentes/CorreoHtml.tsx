// El cuerpo de un correo, dentro de su `iframe` con `sandbox`.
//
// Por qué así (es lo más peligroso de la web):
//   · `sandbox` **vacío**: sin `allow-scripts` (no ejecuta javascript ni un `onerror`), sin `allow-same-origin` (no puede tocar la
//     ventana, ni las cookies, ni el `localStorage`), sin `allow-forms`, sin `allow-top-navigation` y sin `allow-popups`;
//   · el HTML llega saneado (`modelo/correo-html.ts`, DOMPurify) y las imágenes remotas sin `src` hasta que se pida **en este
//     correo**: el botón es de aquí, así que cada mensaje tiene el suyo y lo que se enseña en uno no se carga en el otro;
//   · el documento lleva su propia CSP, además de la de la suite, que se hereda: la de aquí no deja ninguna imagen remota hasta
//     que se pulsa (y entonces solo `https:`), así que hace falta pulsar y que la de la suite también las admita;
//   · fuera del `iframe` se enseñan los enlaces del correo, que sí se pueden abrir (dentro no hay permiso a propósito).
//
// Ni un `style="…"` en el marcado: la CSP de la suite es `style-src 'self'`.

import { useEffect, useMemo, useState } from "preact/hooks";
import { documentoDelMensaje } from "../modelo/correo-html";
import { prefijoWeb } from "../modelo/rutas";

/** Un alto razonable para el hueco del correo, sin poder medirlo (el `iframe` es de otro origen a propósito). */
export function altoEstimado(texto: string, lineas = 1): number {
    const largo = (texto ?? "").length;
    const calculado = Math.ceil(largo / 78) * 24 + 90 + (lineas - 1) * 30;
    return Math.min(760, Math.max(140, calculado));
}

export function CorreoHtml({
    texto,
    html,
    alto,
    etiqueta = "Contenido del correo"
}: {
    texto: string;
    html?: string | null;
    alto?: number;
    etiqueta?: string;
}) {
    const [imagenes, setImagenes] = useState(false);
    const prefijo = prefijoWeb();
    const { documento, imagenesOcultas, enlaces } = useMemo(
        () => documentoDelMensaje({ texto, html }, { imagenes, prefijo }),
        [texto, html, imagenes, prefijo]
    );

    // Si cambia el correo, se vuelve a ocultar todo (no se arrastra «mostrar imágenes» de uno a otro).
    useEffect(() => setImagenes(false), [texto, html]);

    return (
        <div class="cuerpo-correo">
            {imagenesOcultas > 0 && !imagenes ? (
                <button type="button" class="boton--secundario" onClick={() => setImagenes(true)}>
                    Mostrar imágenes ({imagenesOcultas})
                </button>
            ) : null}
            <iframe
                class="iframe-correo"
                title={etiqueta}
                sandbox=""
                referrerpolicy="no-referrer"
                loading="lazy"
                srcdoc={documento}
                height={alto ?? altoEstimado(texto, (texto.match(/\n/g)?.length ?? 0) + 1)}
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
