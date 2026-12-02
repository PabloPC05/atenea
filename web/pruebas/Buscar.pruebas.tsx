// Buscar: quién manda cada correo (se pide por la lista, que lo dice, y no por el resultado genérico de la búsqueda de la suite),
// su cuenta, una sola fila por conversación y el enlace que abre el correo.

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/preact";
import { api } from "../src/api/cliente";
import type { Correo } from "../src/api/tipos";
import { poner } from "../src/estado/almacen";
import { Buscar } from "../src/vistas/Buscar";

afterEach(() => {
    vi.restoreAllMocks();
});

const correo = (parcial: Partial<Correo> = {}): Correo => ({
    id: "c_3hq8z0v2k1ma",
    cuenta: "ana@ejemplo.com",
    fecha: "2026-11-26T09:15:00.000Z",
    de: "Bea Ejemplo <bea@ejemplo.com>",
    asunto: "Presupuesto del trimestre",
    extracto: "Te paso el presupuesto…",
    leido: true,
    ...parcial
});

describe("buscar en todo el correo", () => {
    it("enseña quién manda (no «sin remitente»), el asunto, el extracto y la cuenta", async () => {
        poner({ cuentas: [{ id: "aaaa1111", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" }] });
        const pedir = vi.spyOn(api, "correos").mockResolvedValue({ correos: [correo()], siguiente: null });

        render(<Buscar q="presupuesto" />);
        const fila = (await screen.findByRole("link", { name: /Presupuesto del trimestre/ })) as HTMLAnchorElement;

        expect(pedir.mock.calls[0]?.[0]).toMatchObject({ q: "presupuesto" });
        expect(fila.getAttribute("href")).toBe("/correo/correo/c_3hq8z0v2k1ma?c=recibidos");
        expect(fila.querySelector(".lista__nombre")?.textContent).toBe("Bea Ejemplo");
        expect(fila.textContent).not.toMatch(/sin remitente/i);
        expect(fila.querySelector(".lista__asunto")?.textContent).toBe("Presupuesto del trimestre");
        expect(fila.querySelector(".lista__extracto")?.textContent).toBe("Te paso el presupuesto…");
        expect(fila.querySelector(".lista__cuentaNombre")?.textContent).toBe("ana");
    });

    it("los resultados de una misma conversación son una sola fila, con su contador", async () => {
        const hilo = { hilo: "<h@ejemplo.com>", mensajes_en_hilo: 3 };
        vi.spyOn(api, "correos").mockResolvedValue({
            correos: [
                correo({ id: "c_3", asunto: "Re: Reunión", fecha: "2026-11-26T11:00:00.000Z", ...hilo }),
                correo({ id: "c_2", asunto: "Re: Reunión", fecha: "2026-11-26T10:00:00.000Z", ...hilo }),
                correo({ id: "c_1", asunto: "Reunión", fecha: "2026-11-26T09:00:00.000Z", ...hilo })
            ],
            siguiente: null
        });
        render(<Buscar q="reunión" />);
        await screen.findAllByRole("link", { name: /Reunión/ });
        expect(screen.getAllByRole("link", { name: /Reunión/ })).toHaveLength(1);
        expect(screen.getByLabelText("3 mensajes")).toBeTruthy();
    });

    it("un fallo se cuenta una vez, con su «Reintentar»", async () => {
        const pedir = vi.spyOn(api, "correos").mockRejectedValueOnce(new Error("No se pudo leer la copia local."));
        pedir.mockResolvedValue({ correos: [correo()], siguiente: null });
        render(<Buscar q="algo" />);
        expect(await screen.findByText("No se pudo leer la copia local.")).toBeTruthy();
        (screen.getByRole("button", { name: "Reintentar" }) as HTMLButtonElement).click();
        expect(await screen.findByRole("link", { name: /Presupuesto del trimestre/ })).toBeTruthy();
    });
});
