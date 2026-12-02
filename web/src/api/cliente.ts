// El cliente de la API del correo, por la puerta y del mismo origen (contrato §3 y §5).
//
// - La ruta nunca lleva el dominio de la instalación: `/api/v1/correo/…`, que es el prefijo de la app en la puerta.
// - La sesión la pone la puerta (cookie) y la manda el navegador sola (`credentials: same-origin`).
// - Las escrituras llevan `Idempotency-Key`: una por acción del usuario, **la misma** si se reintenta. Así un envío que se corta
//   por la red no se manda dos veces.
// - Los errores del §5 llegan como `{ error: { codigo, mensaje } }` y se enseñan con su mensaje (nunca «error 500» a secas).
// - Un 401 es que la sesión ya no vale: eso lo lleva a la página de entrar de la puerta (lo mira `estado/sesion.ts`).

import type {
    Borrador,
    CarpetasDeCuenta,
    ContenidoAdjunto,
    Correo,
    CorreoEntero,
    Cuenta,
    Envio,
    EnvioSinConfirmar,
    MensajeDeHilo,
    Preparado,
    Regla,
    ResultadoAccion,
    ResultadoBusqueda,
    ResultadoEnvio
} from "./tipos";

/** El prefijo de la app en la puerta (contrato §3). Siempre el mismo origen: aquí no se escribe ningún dominio. */
export const PREFIJO_API = "/api/v1/correo";

/** El error del contrato (§5): su código, su frase en español y el estado HTTP. */
export class FalloApi extends Error {
    readonly estado: number;
    readonly codigo: string;
    readonly detalle?: unknown;

    constructor(estado: number, codigo: string, mensaje: string, detalle?: unknown) {
        super(mensaje);
        this.name = "FalloApi";
        this.estado = estado;
        this.codigo = codigo;
        this.detalle = detalle;
    }
}

/** Una clave de idempotencia nueva. `crypto.randomUUID` está en todos los navegadores que se usan aquí. */
export function claveIdempotencia(): string {
    const cripto = globalThis.crypto;
    if (cripto && typeof cripto.randomUUID === "function") return cripto.randomUUID();
    // Sin `randomUUID` (un navegador viejo): 16 bytes al azar en hex, que para esto vale.
    const bytes = new Uint8Array(16);
    if (cripto && typeof cripto.getRandomValues === "function") cripto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type Opciones = {
    metodo?: string;
    cuerpo?: unknown;
    clave?: string;
    /** Para poder cancelar (al cambiar de vista, por ejemplo). */
    senal?: AbortSignal;
};

/** Una petición a la API. Devuelve el JSON (o el texto si no era JSON) y lanza `FalloApi` con lo del contrato. */
async function peticion<T>(ruta: string, { metodo = "GET", cuerpo, clave, senal }: Opciones = {}): Promise<T> {
    const cabeceras: Record<string, string> = { Accept: "application/json" };
    let carga: BodyInit | undefined;
    if (cuerpo !== undefined) {
        cabeceras["Content-Type"] = "application/json; charset=utf-8";
        carga = JSON.stringify(cuerpo);
    }
    if (clave) cabeceras["Idempotency-Key"] = clave;

    let respuesta: Response;
    try {
        respuesta = await fetch(`${PREFIJO_API}${ruta}`, {
            method: metodo,
            headers: cabeceras,
            body: carga,
            credentials: "same-origin",
            cache: "no-store",
            ...(senal ? { signal: senal } : {})
        });
    } catch (e) {
        if ((e as Error)?.name === "AbortError") throw e;
        throw new FalloApi(0, "sin_red", "No hay conexión con tu servidor. Mira tu conexión a internet e inténtalo de nuevo.", e);
    }

    const texto = await respuesta.text();
    let datos: unknown = null;
    if (texto.length > 0) {
        try {
            datos = JSON.parse(texto);
        } catch {
            datos = texto;
        }
    }

    if (!respuesta.ok) {
        const error = (datos as { error?: { codigo?: string; mensaje?: string; detalle?: unknown } } | null)?.error;
        throw new FalloApi(
            respuesta.status,
            error?.codigo ?? `http_${respuesta.status}`,
            error?.mensaje ?? (typeof datos === "string" ? datos : `el servidor contestó ${respuesta.status}`),
            error?.detalle
        );
    }
    return datos as T;
}

/** El parámetro `cuenta` (la dirección o el `id`: la API entiende los dos). */
const conCuenta = (cuenta?: string) => (cuenta ? { cuenta } : {});

/**
 * La lista paginada: `{ correos, siguiente }`. El cursor es lo que devolvió la vez anterior, tal cual (no se interpreta: §5).
 *
 * La lista, un correo, su conversación y sus adjuntos se piden por las **acciones** (`acciones/correos`, `acciones/leer`…) y no
 * por las rutas `GET /correos…`: la puerta quita el prefijo entero, y al servidor le llega `/correos…`, que su `restoDe` confunde
 * con el prefijo `/correo` y deja en `/s…` (lo cuenta el PR). Las acciones están documentadas en `docs/API.md` y hacen lo mismo.
 */
export type Pagina = { correos: Correo[]; siguiente: unknown };

export type FiltroLista = {
    carpeta?: string;
    cuenta?: string;
    q?: string;
    limite?: number;
    despues?: unknown;
    /** Que cada correo diga su conversación y cuántos mensajes tiene (para una fila por conversación). */
    hilos?: boolean;
};

export const api = {
    /** `GET /salud` (con firma): cómo va el servicio. */
    salud: () => peticion<Record<string, unknown>>("/salud"),

    cuentas: async (): Promise<Cuenta[]> => {
        const r = await peticion<{ cuentas?: Cuenta[] } | Cuenta[]>("/cuentas");
        return Array.isArray(r) ? r : (r.cuentas ?? []);
    },

    carpetas: () => peticion<CarpetasDeCuenta[]>("/carpetas"),

    /** La lista paginada de una bandeja o de una cuenta (la acción `correos`). */
    async correos({ carpeta, cuenta, q, limite = 50, despues = null, hilos = true }: FiltroLista, senal?: AbortSignal): Promise<Pagina> {
        const r = await peticion<Pagina>("/acciones/correos", {
            metodo: "POST",
            cuerpo: {
                limite,
                hilos,
                ...(carpeta ? { carpeta } : {}),
                ...(cuenta ? { cuenta } : {}),
                ...(q ? { q } : {}),
                ...(despues ? { despues } : {})
            },
            senal
        });
        return { correos: r.correos ?? [], siguiente: r.siguiente ?? null };
    },

    /** Los destacados: la lista no tiene filtro por destacado, la búsqueda sí. */
    async destacados(cuenta: string | undefined, senal?: AbortSignal): Promise<Correo[]> {
        const r = await peticion<Correo[] | { correos: Correo[] }>("/acciones/buscar", {
            metodo: "POST",
            cuerpo: { destacados: true, limite: 100, ...conCuenta(cuenta) },
            senal
        });
        return Array.isArray(r) ? r : (r.correos ?? []);
    },

    /** El correo entero (la acción `leer`). Si el servidor trae el error del correo, se lanza como 404 del contrato (§5). */
    async leer(id: string, senal?: AbortSignal): Promise<CorreoEntero> {
        const r = await peticion<CorreoEntero | { id: string; error?: string }>("/acciones/leer", { metodo: "POST", cuerpo: { id }, senal });
        if (r && typeof r === "object" && "error" in r && r.error) {
            throw new FalloApi(404, "no_esta", String(r.error));
        }
        return r as CorreoEntero;
    },

    hilo: (id: string, senal?: AbortSignal) => peticion<MensajeDeHilo[]>("/acciones/hilo", { metodo: "POST", cuerpo: { id }, senal }),

    adjunto: (id: string, indice: number, senal?: AbortSignal) =>
        peticion<ContenidoAdjunto>("/acciones/adjunto", { metodo: "POST", cuerpo: { id, indice }, senal }),

    buscar: (q: string, limite = 50, senal?: AbortSignal) =>
        peticion<ResultadoBusqueda>(`/buscar?q=${encodeURIComponent(q)}&limite=${limite}`, { senal }),

    preparar: (id: string, modo: "responder" | "reenviar", aTodos = false, senal?: AbortSignal) =>
        peticion<Preparado>("/acciones/preparar", { metodo: "POST", cuerpo: { id, modo, a_todos: aTodos }, senal }),

    borradores: async (cuenta?: string): Promise<Correo[]> => {
        const r = await peticion<Correo[]>("/borradores", { senal: undefined });
        return r.filter((b) => !cuenta || b.cuenta === cuenta);
    },

    leerBorrador: (id: string) => peticion<Borrador>(`/acciones/leer_borrador`, { metodo: "POST", cuerpo: { id } }),

    envios: async (opciones: { estado?: string; cuenta?: string } = {}): Promise<Envio[]> => {
        const params = new URLSearchParams();
        if (opciones.estado) params.set("estado", opciones.estado);
        if (opciones.cuenta) params.set("cuenta", opciones.cuenta);
        const r = await peticion<{ envios?: Envio[] } | Envio[]>(`/envios?${params.toString()}`);
        return Array.isArray(r) ? r : (r.envios ?? []);
    },

    sinConfirmar: () =>
        peticion<{ cuantos?: number; envios?: EnvioSinConfirmar[] }>("/sin_confirmar"),

    descartarSinConfirmar: (todas = true, clave = claveIdempotencia()) =>
        peticion<{ descartados?: number }>("/acciones/descartar_sin_confirmar", {
            metodo: "POST",
            cuerpo: { todas },
            clave
        }),

    reglas: () => peticion<Regla[]>("/reglas"),

    crearRegla: (datos: Record<string, unknown>, clave = claveIdempotencia()) =>
        peticion<Regla>("/acciones/crear_regla", { metodo: "POST", cuerpo: datos, clave }),

    editarRegla: (datos: Record<string, unknown>, clave = claveIdempotencia()) =>
        peticion<Regla>("/acciones/editar_regla", { metodo: "POST", cuerpo: datos, clave }),

    borrarRegla: (id: string, clave = claveIdempotencia()) =>
        peticion<{ borrada?: boolean }>("/acciones/borrar_regla", { metodo: "POST", cuerpo: { id }, clave }),

    aplicarRegla: (id: string, clave = claveIdempotencia()) =>
        peticion<{ aplicada?: boolean; hechos?: number; errores?: unknown[] }>("/acciones/aplicar_regla", {
            metodo: "POST",
            cuerpo: { id },
            clave
        }),

    /** Las acciones del buzón: `mover`, `etiquetar`, `marcar`. */
    mover: (ids: string[], destino: string, cuenta?: string, clave = claveIdempotencia()) =>
        peticion<ResultadoAccion>("/acciones/mover", { metodo: "POST", cuerpo: { ids, destino, ...conCuenta(cuenta) }, clave }),

    etiquetar: (ids: string[], carpeta: string, quitar = false, cuenta?: string, clave = claveIdempotencia()) =>
        peticion<ResultadoAccion>("/acciones/etiquetar", {
            metodo: "POST",
            cuerpo: { ids, carpeta, quitar, ...conCuenta(cuenta) },
            clave
        }),

    marcar: (ids: string[], cambios: { leido?: boolean; destacado?: boolean }, clave = claveIdempotencia()) =>
        peticion<ResultadoAccion>("/acciones/marcar", { metodo: "POST", cuerpo: { ids, ...cambios }, clave }),

    /** Enviar. La `clave` la guarda quien llama: reintentar **con la misma** no manda dos veces. */
    enviar: (datos: Record<string, unknown>, clave = claveIdempotencia()) =>
        peticion<ResultadoEnvio>("/acciones/enviar", { metodo: "POST", cuerpo: datos, clave }),

    guardarBorrador: (datos: Record<string, unknown>, clave = claveIdempotencia()) =>
        peticion<{ id: string; id_c?: string; version: number; borrador?: string }>("/acciones/guardar_borrador", {
            metodo: "POST",
            cuerpo: datos,
            clave
        }),

    enviarBorrador: (id: string, clave = claveIdempotencia()) =>
        peticion<ResultadoEnvio>("/acciones/enviar_borrador", { metodo: "POST", cuerpo: { id }, clave }),

    borrarBorrador: (id: string, clave = claveIdempotencia()) =>
        peticion<ResultadoAccion>("/acciones/borrar_borrador", { metodo: "POST", cuerpo: { id }, clave }),

    deshacerEnvio: (id: string, clave = claveIdempotencia()) =>
        peticion<{ deshecho?: boolean; estado?: string }>(`/envios/${encodeURIComponent(id)}/deshacer`, {
            metodo: "POST",
            clave
        }),

    /** Las cuentas: alta, prueba, autorización de OAuth y baja. */
    altaCuenta: (datos: Record<string, unknown>, clave = claveIdempotencia()) =>
        peticion<Cuenta>("/cuentas", { metodo: "POST", cuerpo: datos, clave }),

    probarCuenta: (id: string) =>
        peticion<Record<string, unknown>>(`/cuentas/${encodeURIComponent(id)}/probar`, { metodo: "POST", cuerpo: {} }),

    autorizarCuenta: (id: string) =>
        peticion<{ url?: string }>(`/cuentas/${encodeURIComponent(id)}/autorizar`, { metodo: "POST", cuerpo: {} }),

    bajaCuenta: (id: string, clave = claveIdempotencia()) =>
        peticion<{ borrada?: boolean }>(`/cuentas/${encodeURIComponent(id)}`, { metodo: "DELETE", clave })
};

/** El mensaje de un fallo, para enseñarlo tal cual (§5). */
export function mensajeDe(e: unknown): string {
    if (e instanceof FalloApi) return e.message;
    if (e instanceof Error) return e.message;
    return String(e);
}

/** ¿El fallo es que la puerta ya no da la sesión por buena (401)? Entonces toca volver a entrar, no reintentar. */
export function esSinSesion(e: unknown): boolean {
    return e instanceof FalloApi && e.estado === 401;
}
