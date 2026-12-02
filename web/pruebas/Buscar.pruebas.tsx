// Buscar: los resultados con la ruta que manda la API (`ruta_web`, contrato §7), el remitente como en la lista y su cuenta. Y que
// el enlace que abre el correo es el de la API, no uno montado a mano (auditoría del PR #3, punto 9).

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/preact";
import { api } from "../src/api/cliente";
import { Buscar } from "../src/vistas/Buscar";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("buscar en todo el correo", () => {
    it("enseña el remitente (no el asunto en su sitio), el asunto, el extracto y la cuenta", async () => {
        vi.spyOn(api, "buscar").mockResolvedValue({
            total: 1,
            resultados: [
                {
                    id: "c_3hq8z0v2k1ma",
                    tipo: "correo",
                    titulo: "Presupuesto del trimestre",
                    resumen: "Te paso el presupuesto…",
                    fecha: "2026-11-26T09:15:00.000Z",
                    ruta_web: "/correo/correo/c_3hq8z0v2k1ma",
                    de: "Bea Ejemplo <bea@ejemplo.com>",
                    cuenta: "ana@ejemplo.com"
                }
            ]
        });

        render(<Buscar q="presupuesto" />);
        const fila = (await screen.findByRole("link", { name: /Presupuesto del trimestre/ })) as HTMLAnchorElement;

        // El destino lo manda la API (`ruta_web`); la web le pone su prefijo y su consulta, como a cualquier otra ruta.
        expect(fila.getAttribute("href")).toBe("/correo/correo/c_3hq8z0v2k1ma?c=recibidos");
        // Quien manda va donde la lista pone a quien manda; el asunto, en su línea.
        expect(fila.querySelector(".lista__quien")?.textContent).toBe("Bea Ejemplo");
        expect(fila.querySelector(".lista__asunto")?.textContent).toBe("Presupuesto del trimestre");
        expect(fila.querySelector(".lista__extracto")?.textContent).toBe("Te paso el presupuesto…");
        expect(fila.querySelector(".lista__cuentaNombre")?.textContent).toBe("ana");
    });

    it("si la API no manda `ruta_web`, el correo se abre igual por su id", async () => {
        vi.spyOn(api, "buscar").mockResolvedValue({
            total: 1,
            resultados: [
                {
                    id: "c_3hq8z0v2k1ma",
                    tipo: "correo",
                    titulo: "Sin ruta",
                    resumen: "",
                    fecha: "2026-11-26T09:15:00.000Z",
                    ruta_web: null
                }
            ]
        });
        render(<Buscar q="sin ruta" />);
        const fila = await screen.findByRole("link", { name: /Sin ruta/ });
        expect(fila.getAttribute("href")).toBe("/correo/correo/c_3hq8z0v2k1ma?c=recibidos");
    });
});
