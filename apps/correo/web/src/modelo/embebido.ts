// La web dentro de un marco del mismo origen: cómo se entera, cómo avisa a quien la enmarca y cómo comparte el tema.
//
// `?embebido=1` fuerza el modo embebido (útil detrás de un proxy que no deja mirar `window.top`); si no, basta con que
// la página no sea la ventana de arriba. El mensaje de tema solo vale si viene del mismo origen y con la forma acordada.

export type Tema = "claro" | "oscuro";

/** ¿La web se está viendo dentro de un marco (o se pidió `?embebido=1`)? */
export function estaEmbebido(): boolean {
    try {
        if (new URLSearchParams(window.location.search).get("embebido") === "1") return true;
    } catch {
        // Sin URL que leer: se mira el marco.
    }
    try {
        return window.self !== window.top;
    } catch {
        return true;
    }
}

/** Pone el tema claro u oscuro en la raíz del documento. Cualquier otro valor se ignora. */
export function aplicarTema(tema: unknown): boolean {
    if (tema !== "claro" && tema !== "oscuro") return false;
    document.documentElement.setAttribute("data-tema", tema);
    return true;
}

/** Acepta `?tema=claro|oscuro` al abrir y escucha `atenea:tema` de mensajes del mismo origen. */
export function iniciarTema(): void {
    try {
        aplicarTema(new URLSearchParams(window.location.search).get("tema"));
    } catch {
        // Sin consulta inicial.
    }
    window.addEventListener("message", (evento: MessageEvent) => {
        if (evento.origin !== window.location.origin) return;
        const datos = evento.data as { tipo?: unknown; tema?: unknown } | null;
        if (!datos || datos.tipo !== "atenea:tema") return;
        aplicarTema(datos.tema);
    });
}

/** Marca la raíz para que el CSS sepa que va embebida. */
export function marcarEmbebido(): void {
    if (!estaEmbebido()) return;
    document.documentElement.classList.add("embebido");
    document.documentElement.setAttribute("data-embebido", "1");
}

/** Arranque común: tema inicial, escucha de mensajes y marca de embebido. */
export function iniciarDisposicion(): void {
    marcarEmbebido();
    iniciarTema();
}

/**
 * Avisa a la web anfitriona de que la sesión ya no vale. Se manda siempre al mismo origen (el destino es una ruta, no
 * un dominio) y solo cuando la web va embebida.
 */
export function avisarSinSesionAlPadre(): void {
    if (!estaEmbebido()) return;
    try {
        if (!window.parent || typeof window.parent.postMessage !== "function") return;
        window.parent.postMessage({ tipo: "atenea:sin-sesion" }, window.location.origin);
    } catch {
        // Sin padre accesible: la web sigue con su aviso de siempre.
    }
}
