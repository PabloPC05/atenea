// Los enlaces de la web: son `<a href>` de verdad (se pueden abrir en otra pestaña, copiar y leer con un lector de pantalla) y, al
// pulsarlos, navegan sin recargar (la dirección cambia, que es lo que pide el encargo).

import type { ComponentChildren } from "preact";
import { enlace, navegar, type Ruta } from "../modelo/rutas";

export function Enlace({
    ruta,
    children,
    clase,
    actual,
    etiqueta,
    titulo
}: {
    ruta: Ruta;
    children: ComponentChildren;
    clase?: string;
    actual?: boolean;
    etiqueta?: string;
    titulo?: string;
}) {
    return (
        <a
            href={enlace(ruta)}
            class={clase}
            {...(actual ? { "aria-current": "page" as const } : {})}
            {...(etiqueta ? { "aria-label": etiqueta } : {})}
            {...(titulo ? { title: titulo } : {})}
            onClick={(e) => {
                // Con Ctrl/Cmd, con el botón del medio o con Shift, que haga el navegador lo suyo (otra pestaña, otra ventana).
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                navegar(ruta);
            }}
        >
            {children}
        </a>
    );
}
