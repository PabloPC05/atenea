// Lo que dicen la lista, la lectura y los ajustes cuando una escritura no sale como se pedía (servidor, commit `b56a98e`):
//
//   · `404 no_esta`: el correo ya no está en la copia (se borró o se movió desde otro sitio) → se dice y la lista se refresca;
//   · `422 no_se_hizo`: estaba y no se pudo (una carpeta que no existe, el proveedor que rechaza) → se enseña su frase tal cual;
//   · un `200` con `hechos` y `errores`: se hizo una parte → se cuenta lo que se hizo, no «todos»;
//   · `pendientes`: quedó en la cola → no se da por hecho;
//   · `aplicar_regla` contesta `{ revisados, aplicada_a, mirados, aplicados }` (no `hechos`);
//   · y `correo_cambiado` (leído, borrado en otro sitio) refresca la lista, sin avisar de correo nuevo.

import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { FalloApi, api } from "../src/api/cliente";
import type { Correo, CorreoEntero } from "../src/api/tipos";
import { leerEstado, poner } from "../src/estado/almacen";
import { abrirEventos } from "../src/estado/eventos";
import { Ajustes } from "../src/vistas/Ajustes";
import { Bandeja } from "../src/vistas/Bandeja";
import { Lectura } from "../src/vistas/Lectura";
import type { Ruta } from "../src/modelo/rutas";

const CUENTAS = [{ id: "a", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" }];
const CARPETAS = [{ cuenta: "ana@ejemplo.com", carpetas: [{ ruta: "INBOX", nombre: "Recibidos", uso: "entrada", no_leidos: 2 }] }];
const recibidos = { tipo: "bandeja", contexto: { carpeta: "recibidos" } } as const satisfies Ruta;

const correo = (parcial: Partial<Correo>): Correo => ({
    id: "c_1", cuenta: "ana@ejemplo.com", fecha: "2026-11-26T09:15:00.000Z", de: "Ana <ana@ejemplo.com>",
    asunto: "Un asunto", extracto: "Un extracto", leido: true, ...parcial
});

const avisos = () => leerEstado().avisos;

function bandeja(correos: Correo[]) {
    poner({ cuentas: CUENTAS, carpetas: CARPETAS, avisos: [] });
    const lista = vi.spyOn(api, "correos").mockResolvedValue({ correos, siguiente: null });
    vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
    render(<Bandeja ruta={recibidos} />);
    return { lista };
}

async function archivarSeleccion(asuntos: string[]) {
    for (const a of asuntos) fireEvent.click(await screen.findByLabelText(`Seleccionar «${a}»`));
    fireEvent.click(screen.getByRole("button", { name: "Archivar" }));
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("la lista: lo que sale cuando una escritura no sale", () => {
    it("422 no_se_hizo: enseña la frase del servidor, no «archivados», y deja la selección", async () => {
        vi.spyOn(api, "mover").mockRejectedValue(
            new FalloApi(422, "no_se_hizo", "«mover» no se hizo: El servidor rechazó «UID MOVE 1 \"Viejos\"»: NO ([TRYCREATE] No existe la carpeta de destino)")
        );
        bandeja([correo({ id: "c_1", asunto: "Uno" })]);
        await archivarSeleccion(["Uno"]);
        await waitFor(() => expect(avisos().length).toBe(1));
        const aviso = avisos()[0];
        expect(aviso?.error).toBe(true);
        expect(aviso?.texto).toContain("«mover» no se hizo");
        expect(aviso?.texto).toContain("No existe la carpeta de destino");
        // El texto de lo que se quería hacer no se pega delante como si fuera el motivo («archivados: …»).
        expect(aviso?.texto).not.toMatch(/^archivados/);
        expect(screen.getByText("1 seleccionado")).toBeTruthy();
    });

    it("404 no_esta: dice que ya no está y vuelve a pedir la lista", async () => {
        vi.spyOn(api, "mover").mockRejectedValue(new FalloApi(404, "no_esta", "«mover» no se hizo: el correo c_1 no está en esta instalación"));
        const { lista } = bandeja([correo({ id: "c_1", asunto: "Uno" })]);
        await archivarSeleccion(["Uno"]);
        await waitFor(() => expect(avisos().length).toBe(1));
        expect(avisos()[0]?.error).toBe(true);
        expect(avisos()[0]?.texto).toMatch(/ya no está/i);
        // La lista se refresca: el correo que ya no está deja de verse (con la lista de antes seguiría ahí).
        await waitFor(() => expect(lista.mock.calls.length).toBeGreaterThanOrEqual(2));
    });

    it("200 con errores: cuenta los que se hicieron y los que no, sin dar por hechos todos", async () => {
        vi.spyOn(api, "mover").mockResolvedValue({
            hechos: ["c_1"],
            errores: [{ id: "c_2", error: "El servidor rechazó «UID MOVE 2»: NO (cuota llena)", codigo: "no_se_hizo" }]
        });
        bandeja([correo({ id: "c_1", asunto: "Uno" }), correo({ id: "c_2", asunto: "Dos" })]);
        await archivarSeleccion(["Uno", "Dos"]);
        await waitFor(() => expect(avisos().length).toBe(1));
        const aviso = avisos()[0];
        expect(aviso?.error).toBe(true);
        expect(aviso?.texto).toContain("1 de 2");
        expect(aviso?.texto).toContain("cuota llena");
        expect(aviso?.texto).not.toMatch(/^2 correos: archivados/);
    });

    it("lo que quedó en la cola no se da por hecho", async () => {
        vi.spyOn(api, "mover").mockResolvedValue({ hechos: [], pendientes: ["c_1"] });
        bandeja([correo({ id: "c_1", asunto: "Uno" })]);
        await archivarSeleccion(["Uno"]);
        await waitFor(() => expect(avisos().length).toBe(1));
        expect(avisos()[0]?.texto).toMatch(/cola|pendiente|cuando/i);
        expect(avisos()[0]?.texto).not.toBe("1 correo: archivados");
    });

    it("todo bien, como siempre: «2 correos: archivados»", async () => {
        vi.spyOn(api, "mover").mockResolvedValue({ hechos: ["c_1", "c_2"], errores: [] });
        bandeja([correo({ id: "c_1", asunto: "Uno" }), correo({ id: "c_2", asunto: "Dos" })]);
        await archivarSeleccion(["Uno", "Dos"]);
        await waitFor(() => expect(avisos().length).toBe(1));
        expect(avisos()[0]?.texto).toBe("2 correos: archivados");
        expect(avisos()[0]?.error).toBeUndefined();
    });
});

describe("la lectura: lo mismo, con el correo abierto", () => {
    const entero: CorreoEntero = {
        id: "c_1", cuenta: "ana@ejemplo.com", fecha: "2026-11-26T09:15:00.000Z", de: "Bea <bea@ejemplo.com>",
        para: "ana@ejemplo.com", asunto: "El presupuesto", texto: "Hola."
    };
    function abrir() {
        poner({ cuentas: [{ id: "aaaa1111", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" }], carpetas: [], avisos: [] });
        vi.spyOn(api, "leer").mockResolvedValue(entero);
        vi.spyOn(api, "hilo").mockResolvedValue([]);
        vi.spyOn(api, "carpetas").mockResolvedValue([]);
        vi.spyOn(api, "marcar").mockResolvedValue({ hechos: ["c_1"] });
        render(<Lectura id="c_1" contexto={{ carpeta: "recibidos" }} />);
    }

    it("archivar un correo que ya no está: lo dice con su motivo", async () => {
        abrir();
        vi.spyOn(api, "mover").mockRejectedValue(new FalloApi(404, "no_esta", "«mover» no se hizo: el correo c_1 no está en esta instalación"));
        fireEvent.click(await screen.findByRole("button", { name: "Archivar" }));
        await waitFor(() => expect(avisos().some(a => a.error)).toBe(true));
        const aviso = avisos().find(a => a.error);
        expect(aviso?.texto).toMatch(/ya no está/i);
        expect(aviso?.texto).not.toMatch(/^archivado:/);
    });

    it("archivar con el proveedor rechazando: su frase, sin «archivado:» delante", async () => {
        abrir();
        vi.spyOn(api, "mover").mockRejectedValue(new FalloApi(422, "no_se_hizo", "«mover» no se hizo: NO (carpeta llena)"));
        fireEvent.click(await screen.findByRole("button", { name: "Archivar" }));
        await waitFor(() => expect(avisos().some(a => a.error)).toBe(true));
        expect(avisos().find(a => a.error)?.texto).toBe("«mover» no se hizo: NO (carpeta llena)");
    });
});

describe("los ajustes: aplicar una regla", () => {
    it("cuenta a cuántos correos se aplicó (`aplicados`), no un `hechos` que no existe", async () => {
        poner({ cuentas: CUENTAS, carpetas: CARPETAS, avisos: [] });
        vi.spyOn(api, "reglas").mockResolvedValue([
            { id: "r1", nombre: "De Luis", activa: true, cuenta: null, si: { de: "luis" }, hacer: { leido: true }, orden: 1, creada: "2026-11-26T09:15:00.000Z" } as never
        ]);
        vi.spyOn(api, "sinConfirmar").mockResolvedValue({ cuantos: 0, envios: [] });
        vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
        vi.spyOn(api, "cuentas").mockResolvedValue(CUENTAS);
        vi.spyOn(api, "aplicarRegla").mockResolvedValue({ revisados: 5, aplicada_a: 2, mirados: 5, aplicados: 2 });
        render(<Ajustes />);
        fireEvent.click(await screen.findByRole("button", { name: "Aplicar" }));
        await waitFor(() => expect(avisos().length).toBe(1));
        expect(avisos()[0]?.texto).toBe("Regla aplicada: 2 correos (de 5 revisados)");
    });

    it("con errores, dice cuántos", async () => {
        poner({ cuentas: CUENTAS, carpetas: CARPETAS, avisos: [] });
        vi.spyOn(api, "reglas").mockResolvedValue([
            { id: "r1", nombre: "De Luis", activa: true, cuenta: null, si: { de: "luis" }, hacer: { leido: true }, orden: 1, creada: "2026-11-26T09:15:00.000Z" } as never
        ]);
        vi.spyOn(api, "sinConfirmar").mockResolvedValue({ cuantos: 0, envios: [] });
        vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
        vi.spyOn(api, "cuentas").mockResolvedValue(CUENTAS);
        vi.spyOn(api, "aplicarRegla").mockResolvedValue({
            revisados: 5, aplicada_a: 1, mirados: 5, aplicados: 1, errores: [{ id: "c_2", error: "cola" }]
        });
        render(<Ajustes />);
        fireEvent.click(await screen.findByRole("button", { name: "Aplicar" }));
        await waitFor(() => expect(avisos().length).toBe(1));
        expect(avisos()[0]?.texto).toBe("Regla aplicada: 1 correo (de 5 revisados), 1 con error");
    });
});

describe("los eventos: correo_cambiado", () => {
    /** Un `EventSource` de mentira que deja mandar mensajes a mano. */
    function fuenteFalsa() {
        const fuentes: { onmessage?: (m: { data: string }) => void; onopen?: () => void; onerror?: () => void; close: () => void }[] = [];
        vi.stubGlobal("EventSource", function () {
            const f = { close: () => {} } as (typeof fuentes)[number];
            fuentes.push(f);
            return f;
        });
        return fuentes;
    }

    it("refresca la lista y las carpetas, sin avisar de correo nuevo", async () => {
        const fuentes = fuenteFalsa();
        const carpetas = vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
        poner({ avisos: [], version: 0 });
        const cerrar = abrirEventos();
        fuentes[0]?.onmessage?.({ data: JSON.stringify({ tipo: "correo_cambiado", id: 7, fecha: "2026-12-02T10:00:00.000Z", datos: { cuantos: 2, borrados: 1, cambiados: 1 } }) });
        await waitFor(() => expect(carpetas).toHaveBeenCalled());
        expect(leerEstado().version).toBeGreaterThan(0);
        expect(avisos().length).toBe(0);
        cerrar();
    });

    it("correo_nuevo sigue avisando y refrescando", async () => {
        const fuentes = fuenteFalsa();
        vi.spyOn(api, "carpetas").mockResolvedValue(CARPETAS);
        poner({ avisos: [], version: 0 });
        const cerrar = abrirEventos();
        fuentes[0]?.onmessage?.({ data: JSON.stringify({ tipo: "correo_nuevo", id: 8, fecha: "2026-12-02T10:00:00.000Z", datos: { cuantos: 1 } }) });
        await waitFor(() => expect(avisos().length).toBe(1));
        expect(avisos()[0]?.texto).toBe("Correo nuevo");
        expect(leerEstado().version).toBeGreaterThan(0);
        cerrar();
    });
});
