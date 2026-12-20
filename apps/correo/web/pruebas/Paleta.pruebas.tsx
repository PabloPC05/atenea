// La paleta de comandos: abrir con Cmd/Ctrl+K, filtrar, recorrer con flechas, abrir con Intro, cerrar con Escape o fuera,
// devolver el foco y no meterse en medio mientras se escribe un correo. Solo navegación, sin acciones destructivas.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { App } from "../src/app";
import { Paleta } from "../src/componentes/Paleta";
import { poner } from "../src/estado/almacen";
import { comandosDePaleta, filtrarComandos } from "../src/modelo/paleta";
import { simularApi } from "./ayuda";

const CUENTAS = [
    { id: "a", correo: "ana@ejemplo.com", nombre: "Ana", tipo: "imap", estado: "al día" },
    { id: "b", correo: "bea@ejemplo.com", nombre: "Bea", tipo: "gmail", estado: "al día" }
];

const CARPETAS = [
    {
        cuenta: "ana@ejemplo.com",
        carpetas: [
            { ruta: "INBOX", nombre: "Recibidos", uso: "entrada", no_leidos: 3 },
            { ruta: "Enviados", nombre: "Enviados", uso: "enviados" },
            { ruta: "Notas", nombre: "Notas", no_leidos: 2 }
        ]
    },
    { cuenta: "bea@ejemplo.com", carpetas: [{ ruta: "INBOX", nombre: "Recibidos", uso: "entrada", no_leidos: 1 }] }
];

const comandos = comandosDePaleta(CUENTAS, CARPETAS);

beforeEach(() => {
    history.replaceState(null, "", "/correo/");
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("los comandos de la paleta", () => {
    it("ofrecen navegación de carpetas, cuentas, etiquetas y pantallas, sin acciones destructivas", () => {
        const etiquetas = comandos.map((c) => c.etiqueta);
        expect(etiquetas).toContain("Ir a Recibidos");
        expect(etiquetas).toContain("Ir a Enviados");
        expect(etiquetas).toContain("Bandeja de Ana");
        expect(etiquetas).toContain("Etiqueta «Notas»");
        expect(etiquetas).toContain("Ajustes");
        expect(etiquetas).toContain("Atajos de teclado");
        // Nada que borre, mueva o mande correo.
        expect(etiquetas.some((e) => /Papelera|Archivar|Borrar|Eliminar|Mover|Enviar|Responder|Reenviar|Marcar/i.test(e))).toBe(false);
        expect(comandos.every((c) => ["bandeja", "redactar", "cuentas", "ajustes", "ayuda"].includes(c.ruta.tipo))).toBe(true);
    });

    it("filtran por palabras, sin mayúsculas ni acentos", () => {
        expect(filtrarComandos(comandos, "AJUST").map((c) => c.etiqueta)).toEqual(["Ajustes"]);
        expect(filtrarComandos(comandos, "etiqueta notas").map((c) => c.etiqueta)).toEqual(["Etiqueta «Notas»"]);
        expect(filtrarComandos(comandos, "ana enviad")).toEqual([]);
        expect(filtrarComandos(comandos, "  ")).toHaveLength(comandos.length);
        expect(filtrarComandos(comandos, "no existe")).toEqual([]);
    });
});

describe("el diálogo de la paleta", () => {
    it("enfoca el filtro, filtra, recorre con flechas e Intro navega y cierra", () => {
        const cerrar = vi.fn();
        render(<Paleta comandos={comandos} alCerrar={cerrar} />);
        const dialogo = screen.getByRole("dialog", { name: "Paleta de comandos" });
        expect(dialogo.getAttribute("aria-modal")).toBe("true");
        const campo = screen.getByRole("combobox", { name: "Filtrar comandos" });
        expect(document.activeElement).toBe(campo);
        expect(screen.getAllByRole("option")).toHaveLength(comandos.length);

        fireEvent.input(campo, { target: { value: "ir a" } });
        const opciones = screen.getAllByRole("option");
        expect(opciones.length).toBeGreaterThan(1);
        expect(campo.getAttribute("aria-activedescendant")).toBe(opciones[0]?.id);
        expect(opciones[0]?.getAttribute("aria-selected")).toBe("true");

        fireEvent.keyDown(campo, { key: "ArrowDown" });
        expect(opciones[1]?.getAttribute("aria-selected")).toBe("true");
        expect(campo.getAttribute("aria-activedescendant")).toBe(opciones[1]?.id);
        fireEvent.keyDown(campo, { key: "ArrowUp" });
        expect(opciones[0]?.getAttribute("aria-selected")).toBe("true");

        fireEvent.keyDown(campo, { key: "ArrowDown" });
        fireEvent.keyDown(campo, { key: "Enter" });
        expect(window.location.pathname).toBe("/correo/c/destacados");
        expect(cerrar).toHaveBeenCalledTimes(1);
    });

    it("Enter con un único resultado abre su ruta; el filtro es accesible con `role=option`", () => {
        const cerrar = vi.fn();
        render(<Paleta comandos={comandos} alCerrar={cerrar} />);
        const campo = screen.getByRole("combobox", { name: "Filtrar comandos" });
        fireEvent.input(campo, { target: { value: "ajust" } });
        const opciones = screen.getAllByRole("option");
        expect(opciones).toHaveLength(1);
        expect(opciones[0]?.textContent).toContain("Ajustes");
        fireEvent.keyDown(campo, { key: "Enter" });
        expect(window.location.pathname).toBe("/correo/ajustes");
        expect(cerrar).toHaveBeenCalledTimes(1);
    });

    it("sin coincidencias lo dice y no ejecuta nada; Escape y pulsar fuera cierran", () => {
        const cerrar = vi.fn();
        const { unmount } = render(<Paleta comandos={comandos} alCerrar={cerrar} />);
        const campo = screen.getByRole("combobox", { name: "Filtrar comandos" });
        fireEvent.input(campo, { target: { value: "zzzz" } });
        expect(screen.queryAllByRole("option")).toHaveLength(0);
        expect(screen.getByText(/con «zzzz»/)).toBeTruthy();
        fireEvent.keyDown(campo, { key: "Enter" });
        expect(window.location.pathname).toBe("/correo/");
        expect(cerrar).not.toHaveBeenCalled();

        fireEvent.keyDown(campo, { key: "Escape" });
        expect(cerrar).toHaveBeenCalledTimes(1);
        unmount();

        render(<Paleta comandos={comandos} alCerrar={cerrar} />);
        const overlay = screen.getByRole("dialog", { name: "Paleta de comandos" }).parentElement as HTMLElement;
        fireEvent.click(overlay);
        expect(cerrar).toHaveBeenCalledTimes(2);
    });

    it("al pulsar una opción también navega y cierra", () => {
        const cerrar = vi.fn();
        render(<Paleta comandos={comandos} alCerrar={cerrar} />);
        fireEvent.click(screen.getByRole("option", { name: /Cuentas/ }));
        expect(window.location.pathname).toBe("/correo/cuentas");
        expect(cerrar).toHaveBeenCalledTimes(1);
    });
});

describe("la paleta en la app", () => {
    const montar = (ruta: string) => {
        history.replaceState(null, "", ruta);
        poner({
            cuentas: CUENTAS,
            carpetas: CARPETAS,
            avisos: [],
            sinSesion: false,
            version: 0,
            enVivo: false,
            menuAbierto: false,
            otrasApps: []
        });
        simularApi({
            "GET /api/v1/correo/cuentas": { cuentas: CUENTAS },
            "GET /api/v1/correo/carpetas": CARPETAS,
            "GET /auth/sesion": { sesion: { id: "s" }, apps: [] },
            "POST /api/v1/correo/acciones/correos": { correos: [], siguiente: null }
        });
        return render(<App />);
    };

    it("Ctrl+K abre la paleta y Escape la cierra devolviendo el foco a donde estaba", async () => {
        montar("/correo/ayuda");
        const boton = await screen.findByRole("button", { name: "Carpetas y cuentas" });
        boton.focus();
        expect(document.activeElement).toBe(boton);

        fireEvent.keyDown(boton, { key: "k", ctrlKey: true });
        const campo = await screen.findByRole("combobox", { name: "Filtrar comandos" });
        expect(document.activeElement).toBe(campo);

        fireEvent.keyDown(campo, { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Paleta de comandos" })).toBeNull());
        expect(document.activeElement).toBe(boton);
    });

    it("Cmd+K abre la paleta, filtrar y pulsar Intro navega y la cierra", async () => {
        montar("/correo/ayuda");
        fireEvent.keyDown(window, { key: "k", metaKey: true });
        const campo = await screen.findByRole("combobox", { name: "Filtrar comandos" });
        fireEvent.input(campo, { target: { value: "enviad" } });
        fireEvent.keyDown(campo, { key: "Enter" });
        await waitFor(() => expect(window.location.pathname).toBe("/correo/c/enviados"));
        expect(screen.queryByRole("dialog", { name: "Paleta de comandos" })).toBeNull();
    });

    it("regresión: clic en el título mantiene el foco dentro y Tab/Mayús+Tab no salen al fondo", async () => {
        montar("/correo/ayuda");
        const boton = await screen.findByRole("button", { name: "Carpetas y cuentas" });
        boton.focus();
        fireEvent.keyDown(boton, { key: "k", ctrlKey: true });
        const campo = await screen.findByRole("combobox", { name: "Filtrar comandos" });
        const titulo = screen.getByRole("heading", { name: "Paleta de comandos" });

        // Un clic en el título (no interactivo) no deja el foco en <body>.
        fireEvent.mouseDown(titulo);
        fireEvent.click(titulo);
        expect(document.activeElement).toBe(campo);

        // Si otro elemento del fondo intenta llevarse el foco, vuelve al filtro.
        const recibidos = screen.getByRole("link", { name: /Recibidos/ });
        recibidos.focus();
        expect(document.activeElement).toBe(campo);

        // Aunque el foco esté en <body>, Tab y Mayús+Tab se quedan dentro del modal.
        campo.blur();
        expect(document.activeElement).toBe(document.body);
        fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true });
        expect(document.activeElement).toBe(campo);
        campo.blur();
        fireEvent.keyDown(document.body, { key: "Tab" });
        expect(document.activeElement).toBe(campo);

        // Escribir sigue funcionando y Escape devuelve el foco a quien abrió la paleta.
        fireEvent.input(campo, { target: { value: "enviad" } });
        expect((campo as HTMLInputElement).value).toBe("enviad");
        fireEvent.keyDown(campo, { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Paleta de comandos" })).toBeNull());
        expect(document.activeElement).toBe(boton);
    });

    it("al redactar no interfiere: Ctrl/Cmd+K dentro de los campos no abre la paleta ni toca el texto", async () => {
        montar("/correo/escribir?modo=nuevo");
        const mensaje = (await screen.findByLabelText("Mensaje")) as HTMLTextAreaElement;
        const asunto = screen.getByLabelText("Asunto") as HTMLInputElement;
        fireEvent.input(mensaje, { target: { value: "Hola, Ana" } });
        fireEvent.input(asunto, { target: { value: "Saludo" } });
        mensaje.focus();

        fireEvent.keyDown(mensaje, { key: "k", ctrlKey: true });
        fireEvent.keyDown(mensaje, { key: "k", metaKey: true });
        fireEvent.keyDown(asunto, { key: "k", ctrlKey: true });
        expect(screen.queryByRole("dialog", { name: "Paleta de comandos" })).toBeNull();
        expect(mensaje.value).toBe("Hola, Ana");
        expect(asunto.value).toBe("Saludo");
        expect(document.activeElement).toBe(mensaje);
        expect(window.location.pathname).toBe("/correo/escribir");

        // Letras de atajos escribiendo: siguen siendo del campo, no navegan.
        fireEvent.keyDown(mensaje, { key: "c" });
        fireEvent.keyDown(mensaje, { key: "?" });
        expect(window.location.pathname).toBe("/correo/escribir");
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});
