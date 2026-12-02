// La cabecera común de la suite: el logo lleva a la puerta y, si hay más apps con web instaladas, un salto a cada una (contrato §3).
//
// La puerta dice qué apps hay en su `auth/sesion` (campo `apps`, solo con la sesión abierta: `[{ nombre, titulo, ruta }]`, rutas de
// este mismo origen). Aquí se vuelve a validar lo que llega, que la web no se fía de lo que lee: solo valen rutas de este origen y
// títulos cortos de texto (Preact los escapa; nunca se pintan como HTML).

import { esRutaDeEsteOrigen, portadaDeLaPuerta } from "./portada";

export type AppDeLaSuite = { nombre: string; titulo: string; ruta: string };

/** Dónde pregunta la web por las apps: la `auth/sesion` de la puerta, que cuelga de su portada (`/` o, por ejemplo, `/atenea/`). */
export function rutaDeSesion(portada: string = portadaDeLaPuerta()): string {
    return `${portada.endsWith("/") ? portada : `${portada}/`}auth/sesion`;
}

/**
 * Las otras apps de la suite, a partir de lo que contestó la puerta: solo las que traen nombre, título y una ruta de este origen,
 * sin repetir y sin contar Correo (esta misma). Cualquier otra cosa se ignora: con una sola app no queda nada (y no hay hueco).
 */
export function otrasApps(datos: unknown): AppDeLaSuite[] {
    const apps = (datos as { apps?: unknown } | null)?.apps;
    if (!Array.isArray(apps)) return [];
    const vistas = new Set<string>();
    const salida: AppDeLaSuite[] = [];
    for (const a of apps) {
        const { nombre, titulo, ruta } = (a ?? {}) as Record<string, unknown>;
        if (typeof nombre !== "string" || typeof titulo !== "string" || !esRutaDeEsteOrigen(typeof ruta === "string" ? ruta : null)) continue;
        if (nombre === "correo" || vistas.has(nombre) || titulo.trim() === "" || titulo.length > 40) continue;
        vistas.add(nombre);
        salida.push({ nombre, titulo: titulo.trim(), ruta: ruta as string });
    }
    return salida;
}

/** Le pregunta a la puerta qué apps hay. Si no contesta, no es JSON o no hay sesión, no hay más apps (nunca falla). */
export async function pedirOtrasApps(pedir: typeof fetch = fetch): Promise<AppDeLaSuite[]> {
    try {
        const r = await pedir(rutaDeSesion(), { headers: { Accept: "application/json" }, credentials: "same-origin", cache: "no-store" });
        if (!r.ok) return [];
        return otrasApps(await r.json());
    } catch {
        return [];
    }
}
