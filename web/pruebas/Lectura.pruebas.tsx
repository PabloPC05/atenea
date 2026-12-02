// Leer: el correo abierto por su enlace, con el cuerpo que manda el servidor (`html` o, si no lo trae, su texto) y sus acciones.
//
// El caso que importa aquí: abrir un correo **sin** la fila de la lista delante (un enlace directo, o una carpeta que no es la que
// se está viendo). Entonces lo único que dice si está destacado es el `leer` de la API, que lo manda desde `fase-1`.

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { FalloApi, api } from "../src/api/cliente";
import type { CorreoEntero } from "../src/api/tipos";
import { poner } from "../src/estado/almacen";
import type { Contexto } from "../src/modelo/rutas";
import { Lectura } from "../src/vistas/Lectura";

const CONTEXTO: Contexto = { carpeta: "recibidos" };

const entero = (parcial: Partial<CorreoEntero> = {}): CorreoEntero => ({
    id: "c_1",
    cuenta: "ana@ejemplo.com",
    fecha: "2026-11-26T09:15:00.000Z",
    de: "Bea Ejemplo <bea@ejemplo.com>",
    para: "ana@ejemplo.com",
    asunto: "El presupuesto",
    texto: "Hola Ana:\n\nTe paso el presupuesto.",
    ...parcial
});

/** Abre el correo como un enlace directo: sin la fila de la lista, que es la que le pasaba el `destacado`. */
function abrir(datos: CorreoEntero) {
    poner({ cuentas: [{ id: "aaaa1111", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" }], carpetas: [] });
    vi.spyOn(api, "leer").mockResolvedValue(datos);
    vi.spyOn(api, "hilo").mockResolvedValue([]);
    const marcar = vi.spyOn(api, "marcar").mockResolvedValue({ hechos: [datos.id] });
    // `refrescar()` vuelve a pedir las carpetas: en la prueba, ninguna.
    vi.spyOn(api, "carpetas").mockResolvedValue([]);
    render(<Lectura id={datos.id} contexto={CONTEXTO} />);
    return { marcar };
}

describe("el correo abierto", () => {
    it("sabe si está destacado por lo que dice `leer`, aunque no esté en la lista", async () => {
        abrir(entero({ destacado: true }));
        expect(await screen.findByRole("button", { name: "Quitar destacado" })).toBeTruthy();
    });

    it("al destacarlo lo dice él mismo, sin esperar a que vuelva la lista", async () => {
        const { marcar } = abrir(entero({ destacado: false }));
        fireEvent.click(await screen.findByRole("button", { name: "Destacar" }));
        expect(await screen.findByRole("button", { name: "Quitar destacado" })).toBeTruthy();
        expect(marcar).toHaveBeenCalledWith(["c_1"], { destacado: true });
    });

    it("pinta el cuerpo en HTML en su `iframe` (lo manda `leer` desde `fase-1`)", async () => {
        abrir(entero({ html: "<p>Hola <b>Ana</b>:</p><p>Te paso el presupuesto.</p>" }));
        const marco = await screen.findByTitle("Mensaje de Bea Ejemplo");
        await waitFor(() => expect(marco.getAttribute("srcdoc")).toContain("<b>Ana</b>"));
    });

    it("sin `html`, el cuerpo es el texto del correo, sin inventar nada", async () => {
        abrir(entero({ html: null }));
        // Un correo de solo texto no lleva marco: se pinta como texto, escapado, con los colores de la web.
        const cuerpo = await screen.findByText(/Te paso el presupuesto\./);
        expect(cuerpo.getAttribute("data-prueba")).toBe("correo-texto");
        expect(document.querySelector("iframe")).toBeNull();
    });

    it("el remitente se ve con su dirección, y la cuenta propia es una etiqueta «en: …», no el remitente", async () => {
        abrir(entero());
        await screen.findByText("<bea@ejemplo.com>");
        expect(screen.getByText("en: ana")).toBeTruthy();
    });

    it("una conversación: los otros mensajes van plegados en una fila (quién, extracto y fecha corta) y se abren al pulsarla", async () => {
        poner({ cuentas: [{ id: "aaaa1111", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" }], carpetas: [] });
        vi.spyOn(api, "leer").mockResolvedValue(entero({ id: "c_2", texto: "Perfecto, nos vemos." }));
        vi.spyOn(api, "hilo").mockResolvedValue([
            { id: "c_1", cuenta: "ana@ejemplo.com", fecha: "2026-11-25T09:15:00.000Z", de: "Luis <luis@ejemplo.com>", para: ["ana@ejemplo.com"], asunto: "Quedada", texto: "¿Quedamos el martes?\n\n> antes" },
            { id: "c_2", cuenta: "ana@ejemplo.com", fecha: "2026-11-26T09:15:00.000Z", de: "Bea Ejemplo <bea@ejemplo.com>", para: ["ana@ejemplo.com"], asunto: "Re: Quedada", texto: "Perfecto, nos vemos." }
        ]);
        vi.spyOn(api, "marcar").mockResolvedValue({ hechos: ["c_2"] });
        vi.spyOn(api, "carpetas").mockResolvedValue([]);
        render(<Lectura id="c_2" contexto={CONTEXTO} />);

        const fila = await screen.findByRole("button", { name: /Luis.*¿Quedamos el martes\?/ });
        expect(fila.getAttribute("aria-expanded")).toBe("false");
        // El extracto no lleva lo citado, y el mensaje plegado no enseña su cuerpo.
        expect(fila.textContent).not.toContain("antes");
        expect(document.querySelectorAll(".mensaje__cuerpo")).toHaveLength(1);

        fireEvent.click(fila);
        expect(await screen.findByText("<luis@ejemplo.com>")).toBeTruthy();
        expect(document.querySelectorAll(".mensaje__cuerpo")).toHaveLength(2);
        fireEvent.click(screen.getByRole("button", { name: "Recoger" }));
        expect(await screen.findByRole("button", { name: /Luis.*¿Quedamos el martes\?/ })).toBeTruthy();
    });

    it("un correo que ya no está lo dice con palabras de persona, y deja reintentar o volver", async () => {
        poner({ cuentas: [], carpetas: [] });
        vi.spyOn(api, "leer").mockRejectedValue(new FalloApi(404, "no_esta", "no hay el correo c_1 en la copia. Búscalo con «correo buscar»"));
        vi.spyOn(api, "hilo").mockResolvedValue([]);
        vi.spyOn(api, "marcar").mockResolvedValue({});
        render(<Lectura id="c_1" contexto={CONTEXTO} />);
        expect(await screen.findByText(/Este correo ya no está disponible/)).toBeTruthy();
        expect(screen.queryByText(/correo buscar/)).toBeNull();
        expect(screen.getByRole("link", { name: "Volver a la lista" })).toBeTruthy();
    });
});
