// El lateral: la bandeja unificada, cada cuenta con su color, sus carpetas y etiquetas con los no leídos, y el filtro por cuenta.
// Los enlaces son de verdad y van bajo `/correo/`.

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/preact";
import { Lateral } from "../src/componentes/Lateral";
import { poner } from "../src/estado/almacen";
import type { Ruta } from "../src/modelo/rutas";

const CUENTAS = [
    { id: "a", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" },
    { id: "b", correo: "bea@ejemplo.com", tipo: "gmail", estado: "al día" }
];

const CARPETAS = [
    {
        cuenta: "ana@ejemplo.com",
        carpetas: [
            { ruta: "INBOX", nombre: "Recibidos", uso: "entrada", no_leidos: 3 },
            { ruta: "Sent", nombre: "Enviados", uso: "enviados" },
            { ruta: "Notas", nombre: "Notas", no_leidos: 2 }
        ]
    },
    {
        cuenta: "bea@ejemplo.com",
        carpetas: [
            { ruta: "INBOX", nombre: "Recibidos", uso: "entrada", no_leidos: 1 },
            { ruta: "Papelera", nombre: "Papelera", uso: "papelera" }
        ]
    }
];

const recibidos: Ruta = { tipo: "bandeja", contexto: { carpeta: "recibidos" } };

function pintar(ruta: Ruta = recibidos) {
    poner({ cuentas: CUENTAS, carpetas: CARPETAS });
    return render(<Lateral ruta={ruta} alBuscar={() => {}} />);
}

describe("el lateral", () => {
    it("la bandeja unificada, con los no leídos de todas las cuentas", () => {
        pintar();
        const enlace = screen.getByRole("link", { name: /Recibidos/ });
        expect(enlace.getAttribute("href")).toBe("/correo/");
        expect(enlace.getAttribute("aria-current")).toBe("page");
        expect(within(enlace).getByText("4")).toBeTruthy();
    });

    it("cada cuenta, con su color y su nombre", () => {
        pintar();
        const ana = screen.getByRole("link", { name: "ana" });
        expect(ana.getAttribute("href")).toBe("/correo/cuenta/ana%40ejemplo.com");
        // El color es el de la app: la primera cuenta el 0, la segunda el 1.
        expect(ana.getAttribute("class")).toContain("nav__nombre");
        const filaAna = ana.parentElement;
        expect(filaAna?.className).toContain("tono-0");
        expect(screen.getByRole("link", { name: "bea" }).parentElement?.className).toContain("tono-1");
    });

    it("el filtro por cuenta: plegada solo está la bandeja de todas; desplegada, las de cada cuenta", () => {
        pintar();
        expect(screen.getAllByRole("link", { name: /^Recibidos/ })).toHaveLength(1);
        fireEvent.click(screen.getByRole("button", { name: /Desplegar las carpetas de ana@ejemplo.com/ }));
        const deAna = screen.getAllByRole("link", { name: /^Recibidos/ }).map((e) => e.getAttribute("href"));
        // La de todas y la de la cuenta (que es la misma bandeja, filtrada).
        expect(deAna).toEqual(["/correo/", "/correo/cuenta/ana%40ejemplo.com"]);
        expect(screen.getAllByRole("link", { name: "Enviados" }).map((e) => e.getAttribute("href"))).toEqual([
            "/correo/c/enviados",
            "/correo/cuenta/ana%40ejemplo.com/c/enviados"
        ]);
    });

    it("al desplegar, sale la etiqueta con sus no leídos", () => {
        pintar();
        fireEvent.click(screen.getByRole("button", { name: /Desplegar las carpetas de ana@ejemplo.com/ }));
        const notas = screen.getByRole("link", { name: /Notas/ });
        expect(notas.getAttribute("href")).toBe("/correo/cuenta/ana%40ejemplo.com/etiqueta/Notas");
        expect(within(notas).getByText("2")).toBeTruthy();
    });

    it("las pantallas de la instalación están al pie, con su enlace", () => {
        pintar();
        expect(screen.getByRole("link", { name: "Cuentas" }).getAttribute("href")).toBe("/correo/cuentas");
        expect(screen.getByRole("link", { name: "Ajustes" }).getAttribute("href")).toBe("/correo/ajustes");
        expect(screen.getByRole("link", { name: /Atajos/ }).getAttribute("href")).toBe("/correo/ayuda");
    });

    it("escribir un correo, con su enlace y su atajo", () => {
        pintar();
        const escribir = screen.getByRole("link", { name: /Escribir/ });
        expect(escribir.getAttribute("href")).toBe("/correo/escribir");
        // El atajo se anuncia en la etiqueta accesible (lo que lee un lector de pantalla).
        expect(escribir.getAttribute("aria-label")).toBe("Escribir un correo (c)");
    });

    it("el buscador avisa a quien pinta la web (y en vivo no hace falta recargar)", () => {
        const alBuscar = vi.fn();
        poner({ cuentas: CUENTAS, carpetas: CARPETAS });
        render(<Lateral ruta={recibidos} alBuscar={alBuscar} />);
        const campo = screen.getByRole("searchbox", { name: /Buscar en todo el correo/ });
        fireEvent.input(campo, { target: { value: "factura" } });
        fireEvent.submit(campo.closest("form") as HTMLFormElement);
        expect(alBuscar).toHaveBeenCalledWith("factura");
    });

    it("sin cuentas no hay nada que enseñar de ellas, pero la bandeja sigue", () => {
        poner({ cuentas: [], carpetas: [] });
        render(<Lateral ruta={recibidos} alBuscar={() => {}} />);
        expect(screen.getByRole("link", { name: /Recibidos/ })).toBeTruthy();
        expect(screen.queryByRole("link", { name: "ana" })).toBeNull();
    });
});
