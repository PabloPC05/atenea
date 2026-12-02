// La cabecera común de la suite: el logo a la portada de la puerta y el salto a las demás apps que ella dice (contrato §3).

import { cleanup, render, screen, within } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Lateral } from "../src/componentes/Lateral";
import { poner } from "../src/estado/almacen";
import { otrasApps, pedirOtrasApps, rutaDeSesion } from "../src/modelo/suite";

const ponerPortada = (contenido: string | null) => {
    document.head.querySelectorAll('meta[name="atenea-portada"]').forEach((m) => m.remove());
    if (contenido === null) return;
    const meta = document.createElement("meta");
    meta.setAttribute("name", "atenea-portada");
    meta.setAttribute("content", contenido);
    document.head.appendChild(meta);
};

const respuesta = (cuerpo: unknown, estado = 200) => new Response(JSON.stringify(cuerpo), { status: estado, headers: { "Content-Type": "application/json" } });

afterEach(() => {
    cleanup();
    ponerPortada(null);
    poner({ otrasApps: [], cuentas: [], carpetas: [] });
});

describe("las otras apps de la suite", () => {
    it("deja Archivos y quita Correo, que es esta", () => {
        const apps = otrasApps({ apps: [{ nombre: "correo", titulo: "Correo", ruta: "/correo/" }, { nombre: "archivos", titulo: "Archivos", ruta: "/archivos/" }] });
        expect(apps).toEqual([{ nombre: "archivos", titulo: "Archivos", ruta: "/archivos/" }]);
    });

    it("con una sola app, nada (y sin sesión la puerta no manda `apps`)", () => {
        expect(otrasApps({ apps: [{ nombre: "correo", titulo: "Correo", ruta: "/correo/" }] })).toEqual([]);
        expect(otrasApps({ sesion: null })).toEqual([]);
        expect(otrasApps(null)).toEqual([]);
        expect(otrasApps("hola")).toEqual([]);
        expect(otrasApps({ apps: "x" })).toEqual([]);
    });

    it("no se fía de lo que llega: ni rutas de otro origen, ni títulos raros, ni repetidas", () => {
        const apps = otrasApps({
            apps: [
                { nombre: "a", titulo: "Mala", ruta: "https://otro.example/" },
                { nombre: "b", titulo: "Mala", ruta: "//otro.example/" },
                { nombre: "c", titulo: "Mala", ruta: "javascript:alert(1)" },
                { nombre: "d", titulo: "", ruta: "/d/" },
                { nombre: "e", titulo: "x".repeat(41), ruta: "/e/" },
                { nombre: "f", titulo: 3, ruta: "/f/" },
                { nombre: "archivos", titulo: "Archivos", ruta: "/archivos/" },
                { nombre: "archivos", titulo: "Otra vez", ruta: "/archivos/" },
                null
            ]
        });
        expect(apps).toEqual([{ nombre: "archivos", titulo: "Archivos", ruta: "/archivos/" }]);
    });

    it("la sesión se pregunta en la puerta: `/auth/sesion`, o la de su portada", () => {
        expect(rutaDeSesion("/")).toBe("/auth/sesion");
        expect(rutaDeSesion("/atenea/")).toBe("/atenea/auth/sesion");
        expect(rutaDeSesion("/atenea")).toBe("/atenea/auth/sesion");
        ponerPortada("/atenea/");
        expect(rutaDeSesion()).toBe("/atenea/auth/sesion");
    });

    it("pedirlas: con sesión salen; sin sesión, sin JSON o sin red, no sale ninguna y no falla", async () => {
        const pedir = vi.fn(async () => respuesta({ apps: [{ nombre: "archivos", titulo: "Archivos", ruta: "/archivos/" }] }));
        expect(await pedirOtrasApps(pedir as unknown as typeof fetch)).toHaveLength(1);
        expect((pedir.mock.calls[0] as unknown[])[0]).toBe("/auth/sesion");
        expect(await pedirOtrasApps((async () => respuesta({ error: "no" }, 401)) as unknown as typeof fetch)).toEqual([]);
        expect(await pedirOtrasApps((async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch)).toEqual([]);
        expect(await pedirOtrasApps((async () => { throw new TypeError("sin red"); }) as unknown as typeof fetch)).toEqual([]);
    });
});

describe("la cabecera del lateral", () => {
    const pintar = () => render(<Lateral ruta={{ tipo: "bandeja", contexto: { carpeta: "recibidos" } }} alBuscar={() => {}} />);

    it("el logo lleva a la puerta: a `/` por defecto y a la portada que dijo el servidor", () => {
        pintar();
        expect(screen.getByRole("link", { name: /Atenea: ir a la portada/ }).getAttribute("href")).toBe("/");
        cleanup();
        ponerPortada("/atenea/");
        pintar();
        expect(screen.getByRole("link", { name: /Atenea: ir a la portada/ }).getAttribute("href")).toBe("/atenea/");
    });

    it("con Archivos instalado, hay un salto a Archivos", () => {
        poner({ otrasApps: [{ nombre: "archivos", titulo: "Archivos", ruta: "/archivos/" }] });
        pintar();
        const apps = screen.getByRole("navigation", { name: "Otras apps de Atenea" });
        expect(within(apps).getByRole("link", { name: "Archivos" }).getAttribute("href")).toBe("/archivos/");
    });

    it("con una sola app, sin hueco: no hay ni la navegación", () => {
        pintar();
        expect(screen.queryByRole("navigation", { name: "Otras apps de Atenea" })).toBeNull();
    });
});
