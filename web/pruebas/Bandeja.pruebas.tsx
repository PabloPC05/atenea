// La lista: los correos con su remitente, asunto, extracto, fecha y cuenta; los no leídos (en negrita y destacados); la selección
// múltiple con sus acciones en bloque; la paginación al bajar; y los atajos `j`/`k`/`x`.

import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import { api } from "../src/api/cliente";
import type { Correo } from "../src/api/tipos";
import { poner } from "../src/estado/almacen";
import { Bandeja } from "../src/vistas/Bandeja";
import type { Ruta } from "../src/modelo/rutas";

const CUENTAS = [
    { id: "a", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" },
    { id: "b", correo: "bea@ejemplo.com", tipo: "gmail", estado: "al día" }
];

const CARPETAS = CUENTAS.map((cuenta) => ({
    cuenta: cuenta.correo,
    carpetas: [{ ruta: "INBOX", nombre: "Recibidos", uso: "entrada", no_leidos: 2 }]
}));

const correo = (parcial: Partial<Correo>): Correo => ({
    id: "c_1",
    cuenta: "ana@ejemplo.com",
    fecha: "2026-11-26T09:15:00.000Z",
    de: "Ana Ejemplo <ana@ejemplo.com>",
    asunto: "Un asunto",
    extracto: "Un extracto",
    leido: true,
    ...parcial
});

const recibidos = { tipo: "bandeja", contexto: { carpeta: "recibidos" } } as const satisfies Ruta;

function preparar(correos: Correo[], siguiente: string | null = null) {
    poner({ cuentas: CUENTAS, carpetas: CARPETAS });
    vi.spyOn(api, "correos").mockResolvedValue({ correos, siguiente });
    return render(<Bandeja ruta={recibidos} />);
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("la lista de correos", () => {
    it("pinta remitente, asunto, extracto, fecha y la cuenta de cada uno", async () => {
        preparar([
            correo({ id: "c_1", asunto: "Primero", extracto: "lo primero", leido: false }),
            correo({ id: "c_2", asunto: "Segundo", de: "Bea <bea@ejemplo.com>", cuenta: "bea@ejemplo.com" })
        ]);
        await screen.findByText("Primero");
        expect(screen.getByText("Ana Ejemplo")).toBeTruthy();
        expect(screen.getByText("lo primero")).toBeTruthy();
        expect(screen.getByRole("link", { name: /Segundo/ })).toBeTruthy();
        // La cuenta, con su color (es la segunda: tono-1).
        expect(screen.getByRole("link", { name: /Segundo/ }).className).toContain("tono-1");
    });

    it("los no leídos van en negrita y marcados; los leídos, no", async () => {
        preparar([correo({ id: "c_1", asunto: "Nuevo", leido: false }), correo({ id: "c_2", asunto: "Viejo", leido: true })]);
        const nuevo = await screen.findByRole("link", { name: /Nuevo/ });
        const viejo = screen.getByRole("link", { name: /Viejo/ });
        expect(nuevo.className).toContain("lista__enlace--noLeido");
        expect(viejo.className).not.toContain("lista__enlace--noLeido");
    });

    it("cada correo tiene su dirección, con la lista de la que viene", async () => {
        preparar([correo({ id: "c_7", asunto: "Con enlace" })]);
        const enlace = await screen.findByRole("link", { name: /Con enlace/ });
        expect(enlace.getAttribute("href")).toBe("/correo/correo/c_7?c=recibidos");
    });

    it("los adjuntos se ven en la fila", async () => {
        preparar([correo({ adjuntos: [{ indice: 0, nombre: "informe.pdf", tipo: "application/pdf", tamano: 1234 }] })]);
        expect(await screen.findByLabelText(/con 1 adjuntos/)).toBeTruthy();
    });

    it("sin correos, lo dice", async () => {
        preparar([]);
        expect(await screen.findByText("No hay correos aquí")).toBeTruthy();
    });

    it("marcar y archivar en bloque: la selección manda los ids a la API", async () => {
        const mover = vi.spyOn(api, "mover").mockResolvedValue({ hechos: ["c_1", "c_2"] });
        vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
        preparar([correo({ id: "c_1", asunto: "Uno" }), correo({ id: "c_2", asunto: "Dos" })]);
        await screen.findByText("Uno");

        fireEvent.click(screen.getByLabelText("Seleccionar «Uno»"));
        fireEvent.click(screen.getByLabelText("Seleccionar «Dos»"));
        expect(screen.getByText("2 seleccionados")).toBeTruthy();

        fireEvent.click(screen.getByRole("button", { name: "Archivar" }));
        await waitFor(() => expect(mover).toHaveBeenCalledTimes(1));
        expect(mover.mock.calls[0]?.[0]).toEqual(["c_1", "c_2"]);
        expect(mover.mock.calls[0]?.[1]).toBe("archivo");
    });

    it("mover a una carpeta concreta y etiquetar, desde la selección", async () => {
        const mover = vi.spyOn(api, "mover").mockResolvedValue({ hechos: ["c_1"] });
        const etiquetar = vi.spyOn(api, "etiquetar").mockResolvedValue({ hechos: ["c_1"] });
        vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
        preparar([correo({ id: "c_1", asunto: "Uno" })]);
        await screen.findByText("Uno");
        fireEvent.click(screen.getByLabelText("Seleccionar «Uno»"));

        fireEvent.change(screen.getByLabelText("Mover a una carpeta"), { target: { value: "INBOX" } });
        await waitFor(() => expect(mover).toHaveBeenCalled());
        fireEvent.click(screen.getByLabelText("Seleccionar «Uno»"));
        fireEvent.change(screen.getByLabelText("Etiquetar con una carpeta o etiqueta"), { target: { value: "INBOX" } });
        await waitFor(() => expect(etiquetar).toHaveBeenCalled());
    });

    it("la paginación al bajar: pide la página siguiente con su cursor", async () => {
        const paginas = [
            { correos: [correo({ id: "c_1", asunto: "Uno" })], siguiente: "cursor-2" },
            { correos: [correo({ id: "c_2", asunto: "Dos" })], siguiente: null }
        ];
        const correos = vi.spyOn(api, "correos").mockImplementation(async () => paginas.shift() as { correos: Correo[]; siguiente: string | null });
        poner({ cuentas: CUENTAS, carpetas: CARPETAS });
        render(<Bandeja ruta={recibidos} />);
        await screen.findByText("Uno");
        fireEvent.click(screen.getByRole("button", { name: "Más correos" }));
        await screen.findByText("Dos");
        expect(correos).toHaveBeenCalledTimes(2);
        expect(correos.mock.calls[1]?.[0]?.despues).toBe("cursor-2");
    });

    it("los atajos: `j` baja, `x` selecciona y `k` vuelve a subir", async () => {
        preparar([correo({ id: "c_1", asunto: "Uno" }), correo({ id: "c_2", asunto: "Dos" })]);
        await screen.findByText("Uno");
        fireEvent.keyDown(window, { key: "j" });
        await waitFor(() => expect(document.querySelector('[data-foco="true"]')).toBeTruthy());
        expect(document.querySelector('[data-foco="true"]')?.getAttribute("data-id")).toBe("c_1");
        fireEvent.keyDown(window, { key: "x" });
        expect((screen.getByLabelText("Seleccionar «Uno»") as HTMLInputElement).checked).toBe(true);
        fireEvent.keyDown(window, { key: "j" });
        expect(document.querySelector('[data-foco="true"]')?.getAttribute("data-id")).toBe("c_2");
        fireEvent.keyDown(window, { key: "k" });
        expect(document.querySelector('[data-foco="true"]')?.getAttribute("data-id")).toBe("c_1");
    });

    it("`e` archiva lo que está abierto", async () => {
        const mover = vi.spyOn(api, "mover").mockResolvedValue({ hechos: ["c_1"] });
        vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
        poner({ cuentas: CUENTAS, carpetas: CARPETAS });
        vi.spyOn(api, "correos").mockResolvedValue({ correos: [correo({ id: "c_1", asunto: "Uno" })], siguiente: null });
        vi.spyOn(api, "leer").mockResolvedValue({
            id: "c_1",
            cuenta: "ana@ejemplo.com",
            fecha: "2026-11-26T09:15:00.000Z",
            de: "Ana <ana@ejemplo.com>",
            para: "bea@ejemplo.com",
            asunto: "Uno",
            texto: "hola",
            adjuntos: [],
            carpetas: []
        });
        vi.spyOn(api, "hilo").mockResolvedValue([]);
        vi.spyOn(api, "marcar").mockResolvedValue({ hechos: ["c_1"] });
        render(<Bandeja ruta={{ tipo: "correo", id: "c_1", contexto: { carpeta: "recibidos" } }} />);
        await screen.findByRole("heading", { name: "Uno" });
        fireEvent.keyDown(window, { key: "e" });
        await waitFor(() => expect(mover).toHaveBeenCalledWith(["c_1"], "archivo"));
    });

    it("el título de la bandeja y el filtro por cuenta", async () => {
        poner({ cuentas: CUENTAS, carpetas: CARPETAS });
        vi.spyOn(api, "correos").mockResolvedValue({ correos: [], siguiente: null });
        render(<Bandeja ruta={{ tipo: "bandeja", contexto: { carpeta: "enviados", cuenta: "ana@ejemplo.com" } }} />);
        expect(screen.getByRole("heading", { name: "Enviados" })).toBeTruthy();
        expect(screen.getByText("ana@ejemplo.com")).toBeTruthy();
        await screen.findByText(/Nada en Enviados de ana@ejemplo.com/);
    });

    it("los destacados se piden a la búsqueda (no hay filtro en la lista)", async () => {
        const destacados = vi.spyOn(api, "destacados").mockResolvedValue([correo({ id: "c_9", asunto: "Guardado", destacado: true })]);
        poner({ cuentas: CUENTAS, carpetas: CARPETAS });
        render(<Bandeja ruta={{ tipo: "bandeja", contexto: { carpeta: "destacados" } }} />);
        await screen.findByText("Guardado");
        expect(destacados).toHaveBeenCalled();
        // La estrella sale encendida.
        const fila = document.querySelector('[data-id="c_9"]');
        const estrella = within(fila as HTMLElement).getByRole("button", { name: "Quitar destacado" });
        expect(estrella.getAttribute("aria-pressed")).toBe("true");
    });

    it("un error de la API se enseña con su frase, y se puede reintentar", async () => {
        poner({ cuentas: CUENTAS, carpetas: CARPETAS });
        const correos = vi.spyOn(api, "correos").mockRejectedValueOnce(new Error("no se pudo leer")).mockResolvedValueOnce({ correos: [], siguiente: null });
        vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
        render(<Bandeja ruta={recibidos} />);
        await screen.findByRole("alert");
        expect(screen.getByRole("alert").textContent).toContain("no se pudo leer");
        fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
        await waitFor(() => expect(correos).toHaveBeenCalledTimes(2));
    });
});
