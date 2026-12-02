// Las direcciones de la web: cada bandeja y cada correo con su URL, que se puede recargar. Y siempre bajo el prefijo de la app,
// sin escribir nunca el dominio de la instalación.

import { describe, expect, it } from "vitest";
import { analizar, aUrl, desdeRutaWeb, enlace, esLaMisma, nombreDeCarpeta, prefijoWeb } from "../src/modelo/rutas";

const params = (texto = "") => new URLSearchParams(texto);

describe("las direcciones de la web", () => {
    it("el prefijo sale del <base> que pone el servidor, nunca del dominio", () => {
        expect(prefijoWeb()).toBe("/correo");
    });

    it("la raíz es la bandeja unificada de Recibidos", () => {
        expect(analizar("/", params())).toEqual({ tipo: "bandeja", contexto: { carpeta: "recibidos" } });
        expect(analizar("", params())).toEqual({ tipo: "bandeja", contexto: { carpeta: "recibidos" } });
        expect(aUrl({ tipo: "bandeja", contexto: { carpeta: "recibidos" } })).toBe("/");
        expect(enlace({ tipo: "bandeja", contexto: { carpeta: "recibidos" } })).toBe("/correo/");
    });

    it("cada bandeja de siempre tiene su ruta, y va y vuelve igual", () => {
        for (const carpeta of ["recibidos", "enviados", "borradores", "papelera", "spam", "archivo", "destacados"]) {
            const url = `/${carpeta === "recibidos" ? "" : `c/${carpeta}`}`.replace(/\/$/, "") || "/";
            const leida = analizar(url, params());
            expect(leida).toEqual({ tipo: "bandeja", contexto: { carpeta } });
            expect(analizar(aUrl(leida), params())).toEqual(leida);
        }
    });

    it("una cuenta y sus carpetas y etiquetas", () => {
        const cuenta = { tipo: "bandeja", contexto: { carpeta: "recibidos", cuenta: "ana@ejemplo.com" } } as const;
        expect(aUrl(cuenta)).toBe("/cuenta/ana%40ejemplo.com");
        expect(analizar("/cuenta/ana%40ejemplo.com", params())).toEqual(cuenta);

        const enviados = { tipo: "bandeja", contexto: { carpeta: "enviados", cuenta: "ana@ejemplo.com" } } as const;
        expect(aUrl(enviados)).toBe("/cuenta/ana%40ejemplo.com/c/enviados");
        expect(analizar("/cuenta/ana%40ejemplo.com/c/enviados", params())).toEqual(enviados);

        const etiqueta = { tipo: "bandeja", contexto: { carpeta: "Recibos/2026", cuenta: "ana@ejemplo.com", etiqueta: "Recibos/2026" } } as const;
        expect(aUrl(etiqueta)).toBe("/cuenta/ana%40ejemplo.com/etiqueta/Recibos/2026");
        expect(analizar("/cuenta/ana%40ejemplo.com/etiqueta/Recibos/2026", params())).toEqual(etiqueta);
    });

    it("un correo, con la lista de la que se viene (para poder recargar)", () => {
        const correo = { tipo: "correo", id: "c_3hq8z0v2k1ma", contexto: { carpeta: "enviados", cuenta: "ana@ejemplo.com" } } as const;
        const url = aUrl(correo);
        expect(url.startsWith("/correo/c_3hq8z0v2k1ma?")).toBe(true);
        expect(analizar(url.split("?")[0] as string, new URLSearchParams(url.split("?")[1]))).toEqual(correo);
        // Sin contexto, la lista de siempre.
        expect(analizar("/correo/c_1", params())).toEqual({ tipo: "correo", id: "c_1", contexto: { carpeta: "recibidos" } });
    });

    it("la dirección de un correo es la que da el servidor en `ruta_web`", () => {
        // `/api/v1/correo/resolver/<id>` contesta `ruta_web: /correo/correo/<id>`: con el prefijo quitado, esto es lo que llega.
        expect(analizar("/correo/c_3hq8z0v2k1ma", params())).toMatchObject({ tipo: "correo", id: "c_3hq8z0v2k1ma" });
        expect(enlace({ tipo: "correo", id: "c_3hq8z0v2k1ma", contexto: { carpeta: "recibidos" } })).toBe(
            "/correo/correo/c_3hq8z0v2k1ma?c=recibidos"
        );
    });

    it("buscar, escribir, responder, reenviar y editar un borrador", () => {
        expect(analizar("/buscar", new URLSearchParams("q=factura"))).toEqual({ tipo: "buscar", q: "factura" });
        expect(aUrl({ tipo: "buscar", q: "factura de luz" })).toBe("/buscar?q=factura%20de%20luz");

        expect(analizar("/escribir", params())).toEqual({ tipo: "redactar", modo: "nuevo" });
        expect(analizar("/escribir", new URLSearchParams("modo=responder&id=c_1"))).toEqual({ tipo: "redactar", modo: "responder", id: "c_1" });
        expect(analizar("/escribir", new URLSearchParams("modo=todos&id=c_1"))).toEqual({ tipo: "redactar", modo: "todos", id: "c_1" });
        expect(analizar("/escribir", new URLSearchParams("modo=reenviar&id=c_1"))).toEqual({ tipo: "redactar", modo: "reenviar", id: "c_1" });
        expect(analizar("/borrador/c_9", params())).toEqual({ tipo: "redactar", modo: "borrador", id: "c_9" });
        expect(aUrl({ tipo: "redactar", modo: "borrador", id: "c_9" })).toBe("/borrador/c_9");
    });

    it("las pantallas de la instalación", () => {
        expect(analizar("/cuentas", params())).toEqual({ tipo: "cuentas" });
        expect(analizar("/ajustes", params())).toEqual({ tipo: "ajustes" });
        expect(analizar("/ayuda", params())).toEqual({ tipo: "ayuda" });
    });

    it("una dirección vieja o rara no rompe la web: es la bandeja", () => {
        expect(analizar("/lo/que/sea", params())).toMatchObject({ tipo: "bandeja" });
        expect(analizar("/", new URLSearchParams("c=enviados"))).toMatchObject({ tipo: "bandeja" });
    });

    it("marca el lateral con la bandeja que se está viendo", () => {
        const recibidos = { tipo: "bandeja", contexto: { carpeta: "recibidos" } } as const;
        expect(esLaMisma(recibidos, { tipo: "bandeja", contexto: { carpeta: "recibidos" } })).toBe(true);
        expect(esLaMisma(recibidos, { tipo: "bandeja", contexto: { carpeta: "enviados" } })).toBe(false);
        expect(esLaMisma(recibidos, { tipo: "cuentas" })).toBe(false);
        // Con una cuenta, la bandeja unificada no es la misma que la de la cuenta.
        expect(esLaMisma(recibidos, { tipo: "bandeja", contexto: { carpeta: "recibidos", cuenta: "ana@ejemplo.com" } })).toBe(false);
    });

    it("el `ruta_web` de la API (§7) se abre como una ruta más, venga con prefijo o sin él", () => {
        // Lo que manda `buscar` del servidor: la ruta pública del correo, sin consulta.
        expect(desdeRutaWeb("/correo/correo/c_3hq8z0v2k1ma")).toEqual({
            tipo: "correo",
            id: "c_3hq8z0v2k1ma",
            contexto: { carpeta: "recibidos" }
        });
        // Con consulta, con la barra del final y sin el prefijo: lo mismo.
        expect(desdeRutaWeb("/correo/correo/c_3hq8z0v2k1ma?c=enviados")).toMatchObject({ tipo: "correo", contexto: { carpeta: "enviados" } });
        expect(desdeRutaWeb("/correo/c/enviados/")).toEqual({ tipo: "bandeja", contexto: { carpeta: "enviados" } });
        expect(desdeRutaWeb("c/enviados")).toEqual({ tipo: "bandeja", contexto: { carpeta: "enviados" } });
        // Sin web (la memoria, §7: `null`) no hay ruta.
        expect(desdeRutaWeb(null)).toBeNull();
        expect(desdeRutaWeb("")).toBeNull();
    });

    it("el nombre de una carpeta, en español", () => {
        expect(nombreDeCarpeta("recibidos")).toBe("Recibidos");
        expect(nombreDeCarpeta("papelera")).toBe("Papelera");
        expect(nombreDeCarpeta("Recibos/2026")).toBe("2026");
        expect(nombreDeCarpeta("Etiqueta")).toBe("Etiqueta");
    });
});
