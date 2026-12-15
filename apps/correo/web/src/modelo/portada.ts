// La portada de la puerta: a dónde se manda a quien no tiene sesión (contrato §3 y §4.4, v0.7).
//
// Casi siempre es `/`, pero si la web de Atenea vive dentro de otra web del mismo dominio, la página de la puerta está en otra ruta
// (por ejemplo `/atenea/`) y la puerta se la dice al servidor en `X-Atenea-Portada`. El servidor la valida y la deja en el
// `index.html` como `<meta name="atenea-portada" content="…">`; aquí se lee y se vuelve a validar, que la web no se fía de lo que
// lee: solo vale una ruta **de este origen**.

/** ¿Es una ruta de este mismo origen y nada más (`/`, `/atenea/`)? Nunca `//otro.com`, `/\otro.com`, un esquema ni una consulta. */
export function esRutaDeEsteOrigen(valor: string | null | undefined): valor is string {
    if (typeof valor !== "string" || valor.length === 0 || valor.length > 200) return false;
    if (!/^\/[A-Za-z0-9._~\-/]*$/.test(valor)) return false;
    if (valor.startsWith("//")) return false;
    return !valor.split("/").some((tramo) => tramo === ".." || tramo === ".");
}

/** La portada de la puerta: la del `<meta>` que puso el servidor si es una ruta de este origen, y `/` en cualquier otro caso. */
export function portadaDeLaPuerta(): string {
    try {
        const contenido = document.querySelector('meta[name="atenea-portada"]')?.getAttribute("content");
        return esRutaDeEsteOrigen(contenido) ? contenido : "/";
    } catch {
        return "/";
    }
}
