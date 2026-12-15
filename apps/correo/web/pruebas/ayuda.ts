// Lo que comparten las pruebas: un `fetch` de mentira que contesta lo que se le diga y apunta lo que se le pidió (para comprobar
// las cabeceras, la `Idempotency-Key` y el método).

import { vi } from "vitest";

export type Llamada = {
    metodo: string;
    ruta: string;
    consulta: string;
    cuerpo: unknown;
    cabeceras: Record<string, string>;
};

type Respuesta = unknown | ((url: URL, llamada: Llamada) => { estado?: number; datos?: unknown; texto?: string });

/**
 * Sustituye `fetch`. `respuestas` va por `"MÉTODO /ruta/que/sea"` (sin consulta, para no pelearse con los parámetros); lo que no
 * esté, contesta 404 con el error del contrato.
 */
export function simularApi(respuestas: Record<string, Respuesta>): { llamadas: Llamada[] } {
    const llamadas: Llamada[] = [];
    vi.stubGlobal("fetch", async (entrada: RequestInfo | URL, init: RequestInit = {}) => {
        const url = new URL(String(entrada), "http://localhost:3000");
        const metodo = String(init.method ?? "GET").toUpperCase();
        const cabeceras: Record<string, string> = {};
        for (const [nombre, valor] of Object.entries((init.headers ?? {}) as Record<string, string>)) cabeceras[nombre.toLowerCase()] = String(valor);
        const llamada: Llamada = {
            metodo,
            ruta: url.pathname,
            consulta: url.search,
            cuerpo: init.body ? JSON.parse(String(init.body)) : undefined,
            cabeceras
        };
        llamadas.push(llamada);

        const clave = `${metodo} ${url.pathname}`;
        const receta = respuestas[clave] ?? respuestas[`${metodo} ${url.pathname.replace("/api/v1/correo", "")}`];
        let estado = 200;
        let datos: unknown = null;
        let texto: string | null = null;
        if (receta === undefined) {
            estado = 404;
            datos = { error: { codigo: "no_esta", mensaje: `no hay ${clave} en la prueba` } };
        } else if (typeof receta === "function") {
            const r = (receta as (u: URL, l: Llamada) => { estado?: number; datos?: unknown; texto?: string })(url, llamada);
            estado = r.estado ?? 200;
            datos = r.datos ?? null;
            texto = r.texto ?? null;
        } else {
            datos = receta;
        }

        return {
            ok: estado >= 200 && estado < 300,
            status: estado,
            text: async () => (texto !== null ? texto : JSON.stringify(datos))
        } as unknown as Response;
    });
    return { llamadas };
}

/** El cuerpo de un error del contrato (§5). */
export const errorDelContrato = (codigo: string, mensaje: string) => ({ error: { codigo, mensaje } });

/** Una fecha fija, para que las pruebas no dependan del día en que se pasan. */
export const FECHA = "2026-11-26T09:15:00.000Z";
