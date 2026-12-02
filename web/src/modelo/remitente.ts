// Quién manda: de «Ana Ejemplo <ana@ejemplo.com>» salen el nombre (para la lista) y la dirección (para responder).

/** El nombre de quien manda, sin la dirección. Si no hay nombre, la dirección. */
export function nombreDe(de: string): string {
    const texto = String(de ?? "").trim();
    const corte = texto.indexOf("<");
    if (corte > 0) {
        const nombre = texto.slice(0, corte).trim().replace(/^["']|["']$/g, "");
        if (nombre) return nombre;
    }
    return direccionDe(texto) || texto;
}

/** La dirección de quien manda, sin el nombre. */
export function direccionDe(de: string): string {
    const texto = String(de ?? "").trim();
    const inicio = texto.indexOf("<");
    const fin = texto.lastIndexOf(">");
    if (inicio >= 0 && fin > inicio) return texto.slice(inicio + 1, fin).trim();
    return texto.replace(/^["']|["']$/g, "").trim();
}

/** Las direcciones de una cabecera («Ana <a@x>, b@y») como lista. */
export function direccionesDe(cabecera: string | undefined | null): string[] {
    const texto = String(cabecera ?? "").trim();
    if (!texto) return [];
    return texto
        .split(/,\s*(?![^<]*>)/)
        .map((x) => direccionDe(x))
        .filter(Boolean);
}

/**
 * Las direcciones de lo que manda el servidor, siempre como textos: `preparar` las devuelve como `[{name, address}]` y
 * `leer_borrador` como textos, así que aquí se aceptan las dos formas (y la cabecera escrita a mano, que además puede traer varias
 * separadas por comas).
 */
export function comoDirecciones(valor: unknown): string[] {
    const trozos = Array.isArray(valor) ? valor : [valor];
    const salida: string[] = [];
    for (const trozo of trozos) {
        if (trozo === null || trozo === undefined) continue;
        if (typeof trozo === "string") {
            salida.push(...direccionesDe(trozo));
            continue;
        }
        if (typeof trozo !== "object") continue;
        const con = trozo as { name?: unknown; address?: unknown; nombre?: unknown; correo?: unknown };
        const correo = String(con.address ?? con.correo ?? "").trim();
        const nombre = String(con.name ?? con.nombre ?? "").trim();
        // Un nombre con coma, punto y coma o comillas va entre comillas, o la dirección se partiría al volver a leerla.
        const nombreEscrito = /[,;"<>]/.test(nombre) ? `"${nombre.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : nombre;
        if (correo) salida.push(nombre ? `${nombreEscrito} <${correo}>` : correo);
    }
    return salida;
}

/** Las direcciones, de vuelta a una cabecera («a@x, b@y»). */
export function cabeceraDe(direcciones: readonly string[]): string {
    return direcciones.map((d) => d.trim()).filter(Boolean).join(", ");
}

/** La inicial para el avatar (la primera letra del nombre, en mayúscula). */
export function inicialDe(nombre: string): string {
    const limpio = String(nombre ?? "").trim();
    return limpio ? (limpio[0] as string).toUpperCase() : "?";
}
