// Las direcciones de la web: cada bandeja y cada correo tiene su URL, así que se puede recargar, guardar y compartir (la puerta
// las sirve todas con el `index.html`, contrato §3 y `servidor/web.mjs`).
//
// Todo lo de aquí es **relativo al prefijo de la app** (`/correo`), que se lee del `<base>` que pone el servidor. Nunca se
// escribe el dominio de la instalación: la web no lo sabe.

/** Las carpetas de siempre, con su nombre en español. La clave es lo que entiende la API (`carpeta`). */
export const CARPETAS_DE_SIEMPRE = [
    { clave: "recibidos", nombre: "Recibidos", uso: "entrada" },
    { clave: "destacados", nombre: "Destacados", uso: "destacados" },
    { clave: "enviados", nombre: "Enviados", uso: "enviados" },
    { clave: "borradores", nombre: "Borradores", uso: "borradores" },
    { clave: "archivo", nombre: "Archivados", uso: "archivo" },
    { clave: "papelera", nombre: "Papelera", uso: "papelera" },
    { clave: "spam", nombre: "Spam", uso: "spam" }
] as const;

/** El nombre en español de una carpeta de siempre (o su ruta, si es una etiqueta). */
export function nombreDeCarpeta(clave: string): string {
    const sabida = CARPETAS_DE_SIEMPRE.find((c) => c.clave === clave.toLowerCase());
    if (sabida) return sabida.nombre;
    const partes = clave.split(/[/.]/).filter(Boolean);
    return partes.length > 0 ? (partes[partes.length - 1] as string) : "Correo";
}

/** El contexto de una lista: qué carpeta, de qué cuenta y, si es una etiqueta, su ruta. */
export type Contexto = { carpeta: string; cuenta?: string; etiqueta?: string };

export type Ruta =
    | { tipo: "bandeja"; contexto: Contexto }
    | { tipo: "correo"; id: string; contexto: Contexto }
    | { tipo: "buscar"; q: string }
    | { tipo: "redactar"; modo: "nuevo" | "responder" | "todos" | "reenviar" | "borrador"; id?: string }
    | { tipo: "cuentas" }
    | { tipo: "ajustes" }
    | { tipo: "ayuda" };

/** El prefijo público de la web: `/correo`, o `""` si se está sirviendo en la raíz (desarrollo). */
export function prefijoWeb(): string {
    try {
        return new URL(document.baseURI).pathname.replace(/\/+$/, "");
    } catch {
        return "";
    }
}

/** La ruta de la barra de direcciones, quitando el prefijo de la app. Siempre empieza por `/`. */
export function rutaActual(): { relativa: string; params: URLSearchParams; prefijo: string } {
    const prefijo = prefijoWeb();
    const ruta = document.location.pathname;
    let relativa = ruta;
    if (prefijo && (ruta === prefijo || ruta.startsWith(`${prefijo}/`))) relativa = ruta.slice(prefijo.length);
    if (!relativa.startsWith("/")) relativa = `/${relativa}`;
    if (relativa.length > 1 && relativa.endsWith("/")) relativa = relativa.slice(0, -1);
    return { relativa, params: new URLSearchParams(document.location.search), prefijo };
}

const segmento = (texto: string): string => encodeURIComponent(texto);

/** Un tramo de la dirección, de vuelta (`ana%40ejemplo.com` → `ana@ejemplo.com`). Si no está codificado, se queda igual. */
function deshacer(tramo: string): string {
    try {
        return decodeURIComponent(tramo);
    } catch {
        return tramo;
    }
}

/** La ruta de una etiqueta, con sus tramos codificados (`Notas/2026` → `Notas%2F2026` no: se dejan los `/`). */
const rutaDeEtiqueta = (ruta: string): string => ruta.split("/").map(segmento).join("/");

/** El contexto que viene en la consulta (al abrir un correo, la lista de la que se venía). */
function contextoDeParametros(params: URLSearchParams): Contexto {
    const carpeta = params.get("c") ?? undefined;
    const cuenta = params.get("cta") ?? undefined;
    const etiqueta = params.get("e") ?? undefined;
    return { carpeta: etiqueta ?? carpeta ?? "recibidos", ...(cuenta ? { cuenta } : {}), ...(etiqueta ? { etiqueta } : {}) };
}

/** La ruta de la web, a partir de la dirección. */
export function analizar(relativa: string, params: URLSearchParams): Ruta {
    const tramos = relativa.split("/").filter((t) => t.length > 0);
    const [primero, segundo, ...resto] = tramos;

    if (!primero) return { tipo: "bandeja", contexto: { carpeta: "recibidos" } };

    if (primero === "c" && segundo) return { tipo: "bandeja", contexto: { carpeta: deshacer(segundo) } };

    if (primero === "cuenta" && segundo) {
        const cuenta = deshacer(segundo);
        if (resto[0] === "c" && resto[1]) return { tipo: "bandeja", contexto: { carpeta: deshacer(resto[1]), cuenta } };
        if (resto[0] === "etiqueta" && resto.length > 1) {
            const etiqueta = resto.slice(1).map(deshacer).join("/").replace(/\/+$/, "");
            return { tipo: "bandeja", contexto: { carpeta: etiqueta, cuenta, etiqueta } };
        }
        return { tipo: "bandeja", contexto: { carpeta: "recibidos", cuenta } };
    }

    if (primero === "correo" && segundo) {
        return { tipo: "correo", id: deshacer(segundo), contexto: contextoDeParametros(params) };
    }

    if (primero === "buscar") return { tipo: "buscar", q: params.get("q") ?? "" };

    if (primero === "escribir") {
        const modo = params.get("modo") ?? "nuevo";
        const id = params.get("id") ?? undefined;
        if (modo === "responder" || modo === "todos" || modo === "reenviar") {
            return { tipo: "redactar", modo, ...(id ? { id } : {}) };
        }
        return { tipo: "redactar", modo: "nuevo" };
    }

    if (primero === "borrador" && segundo) return { tipo: "redactar", modo: "borrador", id: deshacer(segundo) };
    if (primero === "cuentas") return { tipo: "cuentas" };
    if (primero === "ajustes") return { tipo: "ajustes" };
    if (primero === "ayuda") return { tipo: "ayuda" };

    // Cualquier otra cosa es la bandeja unificada (un enlace viejo no rompe la web).
    return { tipo: "bandeja", contexto: { carpeta: "recibidos" } };
}

/** La dirección de una ruta, sin el prefijo de la app y con su consulta. */
export function aUrl(ruta: Ruta): string {
    switch (ruta.tipo) {
        case "bandeja": {
            const { carpeta, cuenta, etiqueta } = ruta.contexto;
            if (cuenta) {
                if (etiqueta) return `/cuenta/${segmento(cuenta)}/etiqueta/${rutaDeEtiqueta(etiqueta)}`;
                if (carpeta === "recibidos") return `/cuenta/${segmento(cuenta)}`;
                return `/cuenta/${segmento(cuenta)}/c/${segmento(carpeta)}`;
            }
            if (carpeta === "recibidos") return "/";
            if (etiqueta) return `/c/${rutaDeEtiqueta(etiqueta)}`;
            return `/c/${segmento(carpeta)}`;
        }
        case "correo": {
            const params = new URLSearchParams();
            params.set("c", ruta.contexto.carpeta);
            if (ruta.contexto.cuenta) params.set("cta", ruta.contexto.cuenta);
            if (ruta.contexto.etiqueta) params.set("e", ruta.contexto.etiqueta);
            return `/correo/${segmento(ruta.id)}?${params.toString()}`;
        }
        case "buscar":
            return `/buscar?q=${encodeURIComponent(ruta.q)}`;
        case "redactar":
            if (ruta.modo === "borrador" && ruta.id) return `/borrador/${segmento(ruta.id)}`;
            if (ruta.modo === "nuevo") return "/escribir";
            return `/escribir?modo=${ruta.modo}${ruta.id ? `&id=${segmento(ruta.id)}` : ""}`;
        case "cuentas":
            return "/cuentas";
        case "ajustes":
            return "/ajustes";
        case "ayuda":
            return "/ayuda";
    }
}

/**
 * La ruta de la web a partir del `ruta_web` de la API (contrato §7: la ruta pública, `/<app>/…`, o `null` si la app no tiene web).
 * Se acepta como venga, con su prefijo y su consulta, y se lee con el mismo analizador que la barra de direcciones: así, el día
 * que la API cambie la forma de sus rutas, esto sigue funcionando (auditoría del PR #3, punto 9).
 */
export function desdeRutaWeb(rutaWeb: string | null | undefined): Ruta | null {
    const texto = String(rutaWeb ?? "").trim();
    if (!texto) return null;
    const prefijo = prefijoWeb();
    let relativa = texto;
    if (prefijo && (relativa === prefijo || relativa.startsWith(`${prefijo}/`))) relativa = relativa.slice(prefijo.length);
    if (!relativa.startsWith("/")) relativa = `/${relativa}`;
    const corte = relativa.indexOf("?");
    const camino = corte === -1 ? relativa : relativa.slice(0, corte);
    const params = new URLSearchParams(corte === -1 ? "" : relativa.slice(corte + 1));
    return analizar(camino.length > 1 && camino.endsWith("/") ? camino.slice(0, -1) : camino, params);
}

/** La dirección completa (con el prefijo de la app) de una ruta. */
export function enlace(ruta: Ruta): string {
    const prefijo = prefijoWeb();
    const url = aUrl(ruta);
    if (!prefijo) return url;
    return url === "/" ? `${prefijo}/` : `${prefijo}${url}`;
}

/** Navega sin recargar (y sin salirse de la app). */
export function navegar(ruta: Ruta, { reemplazar = false } = {}): void {
    const url = enlace(ruta);
    if (url === `${document.location.pathname}${document.location.search}`) return;
    if (reemplazar) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
    window.dispatchEvent(new Event("atenea:navegar"));
}

/** ¿Se está viendo esta ruta? (para marcar el lateral). */
export function esLaMisma(actual: Ruta, otra: Ruta): boolean {
    if (actual.tipo !== otra.tipo) return false;
    if (actual.tipo === "bandeja" && otra.tipo === "bandeja") {
        return actual.contexto.carpeta === otra.contexto.carpeta && (actual.contexto.cuenta ?? "") === (otra.contexto.cuenta ?? "");
    }
    if (actual.tipo === "correo" && otra.tipo === "correo") return actual.id === otra.id;
    if (actual.tipo === "redactar" && otra.tipo === "redactar") return actual.id === otra.id;
    return true;
}

/** El tipo de una ruta (`bandeja`, `correo`, `buscar`…), para marcar el lateral sin repetir el `if` por todas partes. */
export function tipoDeRuta(ruta: Ruta): Ruta["tipo"] {
    return ruta.tipo;
}
