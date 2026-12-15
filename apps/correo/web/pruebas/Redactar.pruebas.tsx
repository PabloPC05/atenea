// Escribir: redactar, responder y reenviar; el borrador que se guarda solo **con su versión** (y avisa si se editó en otro sitio);
// y la retención del servidor al enviar, con su cuenta atrás y su «deshacer».

import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { FalloApi, api } from "../src/api/cliente";
import { leerEstado, poner } from "../src/estado/almacen";
import { MAXIMO_ADJUNTO, MAXIMO_ADJUNTOS, Redactar } from "../src/vistas/Redactar";

const CUENTAS = [{ id: "a", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" }];

const conCuenta = () => poner({ cuentas: CUENTAS, carpetas: [] });

afterEach(() => {
    vi.restoreAllMocks();
});

describe("escribir un correo", () => {
    it("desde qué cuenta, a quién y de qué: con la primera cuenta puesta", async () => {
        conCuenta();
        render(<Redactar modo="nuevo" />);
        expect(screen.getByRole("heading", { name: "Escribir" })).toBeTruthy();
        expect((screen.getByLabelText("Desde") as HTMLSelectElement).value).toBe("ana@ejemplo.com");
    });

    it("sin cuentas, lo dice y lleva a darlas de alta", () => {
        poner({ cuentas: [], carpetas: [] });
        render(<Redactar modo="nuevo" />);
        expect(screen.getByRole("heading", { name: "Todavía no hay ninguna cuenta" })).toBeTruthy();
        expect(screen.getByRole("link", { name: "Da una de alta" }).getAttribute("href")).toBe("/correo/cuentas");
    });

    it("no deja enviar sin «Para» ni «Asunto»", () => {
        conCuenta();
        render(<Redactar modo="nuevo" />);
        const enviar = screen.getByRole("button", { name: "Enviar" }) as HTMLButtonElement;
        expect(enviar.disabled).toBe(true);
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "bea@ejemplo.com" } });
        expect((screen.getByRole("button", { name: "Enviar" }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola" } });
        expect((screen.getByRole("button", { name: "Enviar" }) as HTMLButtonElement).disabled).toBe(false);
    });

    it("el borrador se guarda solo, y la segunda vez con su versión", async () => {
        conCuenta();
        const guardar = vi
            .spyOn(api, "guardarBorrador")
            .mockResolvedValueOnce({ id: "c_5", version: 1 })
            .mockResolvedValueOnce({ id: "c_5", version: 2 });
        render(<Redactar modo="nuevo" />);
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "bea@ejemplo.com" } });
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola" } });
        fireEvent.input(screen.getByLabelText("Mensaje"), { target: { value: "Qué tal" } });

        await waitFor(() => expect(guardar).toHaveBeenCalledTimes(1), { timeout: 4000 });
        const primera = guardar.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(primera.id).toBeUndefined();
        expect(primera.version).toBeUndefined();
        expect(primera.para).toEqual(["bea@ejemplo.com"]);
        expect(primera.asunto).toBe("Hola");
        expect(primera.texto).toBe("Qué tal");
        expect(primera.cuenta).toBe("ana@ejemplo.com");

        fireEvent.input(screen.getByLabelText("Mensaje"), { target: { value: "Qué tal, Ana" } });
        await waitFor(() => expect(guardar).toHaveBeenCalledTimes(2), { timeout: 4000 });
        const segunda = guardar.mock.calls[1]?.[0] as Record<string, unknown>;
        // Con la versión que devolvió la primera: así una edición vieja no pisa una nueva.
        expect(segunda.id).toBe("c_5");
        expect(segunda.version).toBe(1);
    });

    it("si el borrador se editó en otro sitio, avisa en vez de pisarlo", async () => {
        conCuenta();
        vi.spyOn(api, "guardarBorrador")
            .mockResolvedValueOnce({ id: "c_5", version: 1 })
            .mockRejectedValueOnce(new FalloApi(409, "conflicto_de_version", "el borrador se editó en otro sitio (versión 4)"));
        render(<Redactar modo="nuevo" />);
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "bea@ejemplo.com" } });
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola" } });
        await waitFor(() => expect(api.guardarBorrador).toHaveBeenCalledTimes(1), { timeout: 4000 });
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola otra vez" } });
        const aviso = await screen.findByRole("alert", {}, { timeout: 4000 });
        expect(aviso.textContent).toContain("se editó en otro sitio");
        expect(screen.getByRole("button", { name: "Volver a leerlo" })).toBeTruthy();
    });

    it("un borrador que se edita llega con su versión", async () => {
        conCuenta();
        vi.spyOn(api, "leerBorrador").mockResolvedValue({
            id: "c_9",
            version: 3,
            cuenta: "ana@ejemplo.com",
            de: "ana@ejemplo.com",
            para: ["bea@ejemplo.com"],
            cc: [],
            cco: [],
            asunto: "Ya empezado",
            texto: "lo que había",
            adjuntos: []
        });
        render(<Redactar modo="borrador" id="c_9" />);
        await screen.findByDisplayValue("Ya empezado");
        expect((screen.getByLabelText("Mensaje") as HTMLTextAreaElement).value).toBe("lo que había");
        expect((screen.getByLabelText("Para") as HTMLInputElement).value).toBe("bea@ejemplo.com");
        expect(screen.getByRole("heading", { name: "Borrador" })).toBeTruthy();
    });

    it("responder rellena con lo que monta `preparar`, y al enviar lleva el hilo", async () => {
        conCuenta();
        vi.spyOn(api, "preparar").mockResolvedValue({
            modo: "responder",
            para: ["bea@ejemplo.com"],
            cc: [],
            asunto: "RE: Presupuesto",
            citado: "> lo que decía",
            enRespuestaA: "<msg-1@ejemplo.com>",
            referencias: ["<msg-1@ejemplo.com>"],
            hilo: "hilo-1"
        });
        const enviar = vi.spyOn(api, "enviar").mockResolvedValue({ id: "c_10", envio: "e_1", estado: "enviado" });
        render(<Redactar modo="responder" id="c_1" />);
        await screen.findByDisplayValue("RE: Presupuesto");
        fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
        await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
        const datos = enviar.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(datos.en_respuesta_a).toBe("<msg-1@ejemplo.com>");
        expect(datos.referencias).toEqual(["<msg-1@ejemplo.com>"]);
        expect(datos.hilo).toBe("hilo-1");
        expect(datos.texto).toContain("> lo que decía");
    });

    it("responder desde la dirección tuya que recibió el correo, no la del remitente", async () => {
        poner({ cuentas: [{ id: "a", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día", remitentes: ["ana.alias@ejemplo.com"] }], carpetas: [] });
        vi.spyOn(api, "preparar").mockResolvedValue({
            modo: "responder", para: [{ name: "Luis", address: "luis@ejemplo.com" }], cc: [], cco: [], asunto: "RE: Hola", citado: "> hola",
            enRespuestaA: "<m@ejemplo.com>", referencias: [], hilo: "h", deSugerido: "ana@ejemplo.com", cuenta: "ana@ejemplo.com", adjuntos: []
        });
        const enviar = vi.spyOn(api, "enviar").mockResolvedValue({ id: "c_10", envio: "e_1", estado: "enviado" });
        render(<Redactar modo="responder" id="c_1" />);
        await screen.findByDisplayValue("RE: Hola");
        expect((screen.getByLabelText("Desde") as HTMLSelectElement).value).toBe("ana@ejemplo.com");
        fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
        await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
        const datos = enviar.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(datos.cuenta).toBe("ana@ejemplo.com");
        expect(datos.para).toEqual(["Luis <luis@ejemplo.com>"]);
    });

    it("un nombre con coma no parte la dirección: lo que `preparar` da vuelve igual al enviar", async () => {
        conCuenta();
        vi.spyOn(api, "preparar").mockResolvedValue({
            modo: "responder",
            para: [{ name: "Pérez, Luis", address: "luis@ejemplo.com" }, { name: "", address: "marta@ejemplo.com" }],
            cc: [{ name: "Gómez, Ana", address: "ana.g@ejemplo.com" }], cco: [], asunto: "RE: Coma", citado: "", enRespuestaA: null, referencias: [], hilo: null,
            deSugerido: "ana@ejemplo.com", adjuntos: []
        });
        const enviar = vi.spyOn(api, "enviar").mockResolvedValue({ id: "c_10", envio: "e_1", estado: "enviado" });
        render(<Redactar modo="todos" id="c_1" />);
        await screen.findByDisplayValue("RE: Coma");
        fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
        await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
        const datos = enviar.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(datos.para).toEqual(['"Pérez, Luis" <luis@ejemplo.com>', "marta@ejemplo.com"]);
        expect(datos.cc).toEqual(['"Gómez, Ana" <ana.g@ejemplo.com>']);
    });

    it("reenviar lleva el original dentro **con sus adjuntos**, por referencia, y se pueden quitar", async () => {
        conCuenta();
        vi.spyOn(api, "preparar").mockResolvedValue({
            modo: "reenviar", para: [], cc: [], cco: [], asunto: "RV: Informe", citado: "---------- Mensaje reenviado ----------\n> el informe",
            enRespuestaA: null, referencias: [], hilo: null, deSugerido: "ana@ejemplo.com", cuenta: "ana@ejemplo.com",
            adjuntos: [{ indice: 0, nombre: "informe.pdf", tipo: "application/pdf", tamano: 1234 }, { indice: 1, nombre: "foto.png", tipo: "image/png", tamano: 99 }]
        });
        const adjunto = vi.spyOn(api, "adjunto");
        const enviar = vi.spyOn(api, "enviar").mockResolvedValue({ id: "c_10", envio: "e_1", estado: "enviado" });
        render(<Redactar modo="reenviar" id="c_7" />);
        await screen.findByDisplayValue("RV: Informe");
        // Los adjuntos del original están en la lista, y quitar uno es quitarlo.
        await screen.findByRole("button", { name: "Quitar informe.pdf" });
        fireEvent.click(screen.getByRole("button", { name: "Quitar foto.png" }));
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "marta@ejemplo.com" } });
        fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
        await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
        const datos = enviar.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(datos.texto).toContain("> el informe");
        // Por referencia: ni se bajan los bytes al navegador ni se vuelven a subir.
        expect(datos.adjuntos).toEqual([{ de: "c_7", indice: 0, nombre: "informe.pdf", tipo: "application/pdf" }]);
        expect(adjunto).not.toHaveBeenCalled();
    });

    it("al enviar: la retención con su cuenta atrás y el «deshacer»", async () => {
        conCuenta();
        vi.spyOn(api, "enviar").mockResolvedValue({
            id: "c_10",
            envio: "e_1",
            estado: "retenido",
            retiene_hasta: new Date(Date.now() + 5000).toISOString(),
            deshacer: "/api/v1/correo/envios/e_1/deshacer"
        });
        const deshacer = vi.spyOn(api, "deshacerEnvio").mockResolvedValue({ deshecho: true, estado: "deshecho" });
        render(<Redactar modo="nuevo" />);
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "bea@ejemplo.com" } });
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola" } });
        fireEvent.click(screen.getByRole("button", { name: "Enviar" }));

        const franja = await screen.findByRole("status");
        expect(franja.textContent).toContain("Se manda en");
        expect(franja.textContent).toMatch(/Se manda en \d+ s/);
        fireEvent.click(screen.getByRole("button", { name: "Deshacer" }));
        await waitFor(() => expect(deshacer).toHaveBeenCalledWith("e_1"));
        await waitFor(() => expect(screen.queryByRole("button", { name: "Deshacer" })).toBeNull());
    });

    it("un envío ya hecho lo dice y lleva a Enviados", async () => {
        conCuenta();
        vi.spyOn(api, "enviar").mockResolvedValue({ id: "c_11", envio: "e_2", estado: "enviado" });
        render(<Redactar modo="nuevo" />);
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "bea@ejemplo.com" } });
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola" } });
        fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
        const franja = await screen.findByRole("status");
        expect(franja.textContent).toContain("Enviado");
        expect(screen.getByRole("link", { name: "Ver enviados" }).getAttribute("href")).toBe("/correo/c/enviados");
    });

    it("si el envío falla, se cuenta y no se pierde lo escrito", async () => {
        conCuenta();
        vi.spyOn(api, "enviar").mockRejectedValue(new FalloApi(502, "envio_fallido", "el proveedor lo rechazó"));
        render(<Redactar modo="nuevo" />);
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "bea@ejemplo.com" } });
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola" } });
        fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
        await waitFor(() => expect(api.enviar).toHaveBeenCalled());
        // El formulario sigue con lo escrito: no se ha perdido nada.
        expect((screen.getByLabelText("Asunto") as HTMLInputElement).value).toBe("Hola");
    });

    it("se puede adjuntar (y quitar) antes de enviar", async () => {
        conCuenta();
        render(<Redactar modo="nuevo" />);
        const entrada = screen.getByLabelText("Adjuntar archivos") as HTMLInputElement;
        const archivo = new File(["hola"], "nota.txt", { type: "text/plain" });
        fireEvent.change(entrada, { target: { files: [archivo] } });
        const quitar = await screen.findByRole("button", { name: "Quitar nota.txt" });
        fireEvent.click(quitar);
        await waitFor(() => expect(screen.queryByRole("button", { name: "Quitar nota.txt" })).toBeNull());
    });

    it("un adjunto se manda una vez en el borrador; los guardados siguientes no lo repiten", async () => {
        conCuenta();
        const guardar = vi
            .spyOn(api, "guardarBorrador")
            .mockResolvedValueOnce({ id: "c_5", version: 1 })
            .mockResolvedValueOnce({ id: "c_5", version: 2 });
        render(<Redactar modo="nuevo" />);

        // Primero el adjunto, y luego se escribe: el guardado que viene detrás ya lo lleva.
        const entrada = screen.getByLabelText("Adjuntar archivos") as HTMLInputElement;
        fireEvent.change(entrada, { target: { files: [new File(["hola"], "nota.txt", { type: "text/plain" })] } });
        await screen.findByRole("button", { name: "Quitar nota.txt" });
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "bea@ejemplo.com" } });
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola" } });

        await waitFor(() => expect(guardar).toHaveBeenCalledTimes(1), { timeout: 4000 });
        const primera = guardar.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(primera.adjuntos).toEqual([{ nombre: "nota.txt", tipo: "text/plain", base64: "aG9sYQ==" }]);

        // Y al seguir escribiendo, el guardado siguiente no los vuelve a mandar (el servidor ya los tiene): solo lo escrito.
        fireEvent.input(screen.getByLabelText("Mensaje"), { target: { value: "Una línea más" } });
        await waitFor(() => expect(guardar).toHaveBeenCalledTimes(2), { timeout: 4000 });
        const segunda = guardar.mock.calls[1]?.[0] as Record<string, unknown>;
        expect(segunda.id).toBe("c_5");
        expect(segunda.version).toBe(1);
        expect(segunda).not.toHaveProperty("adjuntos");
        expect(segunda.texto).toBe("Una línea más");
    });

    it("al enviar sí van los adjuntos, aunque el borrador ya no los mandase", async () => {
        conCuenta();
        vi.spyOn(api, "guardarBorrador").mockResolvedValue({ id: "c_5", version: 1 });
        const enviar = vi.spyOn(api, "enviar").mockResolvedValue({ id: "c_10", envio: "e_1", estado: "enviado" });
        render(<Redactar modo="nuevo" />);
        const entrada = screen.getByLabelText("Adjuntar archivos") as HTMLInputElement;
        fireEvent.change(entrada, { target: { files: [new File(["hola"], "nota.txt", { type: "text/plain" })] } });
        await screen.findByRole("button", { name: "Quitar nota.txt" });
        fireEvent.input(screen.getByLabelText("Para"), { target: { value: "bea@ejemplo.com" } });
        fireEvent.input(screen.getByLabelText("Asunto"), { target: { value: "Hola" } });
        await waitFor(() => expect(api.guardarBorrador).toHaveBeenCalledTimes(1), { timeout: 4000 });
        // El servidor ya los tiene en el borrador, pero el mensaje que sale los lleva igual.
        fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
        await waitFor(() => expect(enviar).toHaveBeenCalledTimes(1));
        expect((enviar.mock.calls[0]?.[0] as Record<string, unknown>).adjuntos).toEqual([
            { nombre: "nota.txt", tipo: "text/plain", base64: "aG9sYQ==" }
        ]);
    });

    it("un adjunto que pasa del tope no se adjunta, y se dice con la frase del tope", async () => {
        conCuenta();
        poner({ avisos: [] });
        render(<Redactar modo="nuevo" />);
        const entrada = screen.getByLabelText("Adjuntar archivos") as HTMLInputElement;
        const grande = new File([new Uint8Array(MAXIMO_ADJUNTO + 2 * 1024 * 1024)], "enorme.bin", { type: "application/octet-stream" });
        fireEvent.change(entrada, { target: { files: [grande] } });

        await waitFor(() =>
            expect(leerEstado().avisos.map((a) => a.texto).join(" · ")).toContain("el tope de un adjunto es 10 MiB")
        );
        expect(leerEstado().avisos[0]?.texto).toContain("«enorme.bin»");
        expect(screen.queryByRole("button", { name: "Quitar enorme.bin" })).toBeNull();
    });

    it("los adjuntos de un mensaje tienen un tope en total", async () => {
        conCuenta();
        poner({ avisos: [] });
        render(<Redactar modo="nuevo" />);
        const entrada = screen.getByLabelText("Adjuntar archivos") as HTMLInputElement;
        // Dos de 8 MiB: cada uno cabe (10 MiB), los dos juntos no (16 MiB, y el tope son 12).
        const uno = new File([new Uint8Array(8 * 1024 * 1024)], "uno.bin", { type: "application/octet-stream" });
        const otro = new File([new Uint8Array(8 * 1024 * 1024)], "otro.bin", { type: "application/octet-stream" });
        fireEvent.change(entrada, { target: { files: [uno, otro] } });

        await waitFor(() => expect(leerEstado().avisos.map((a) => a.texto).join(" · ")).toContain(`pasan de 12 MiB`));
        expect(MAXIMO_ADJUNTOS).toBe(12 * 1024 * 1024);
        expect(screen.queryByRole("button", { name: "Quitar uno.bin" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Quitar otro.bin" })).toBeNull();
    });
});
