// El almacén que comparten las pantallas: avisos, refresco, el 401 y lo que se saca de las carpetas.

import { describe, expect, it, vi } from "vitest";
import { FalloApi } from "../src/api/cliente";
import {
    alFallo,
    avisar,
    cargarCarpetas,
    cerrarAviso,
    etiquetasDeCuenta,
    leerEstado,
    nombreCorto,
    noLeidosDeEntrada,
    noLeidosDeUso,
    poner,
    refrescar,
    suscribir
} from "../src/estado/almacen";
import { FECHA, simularApi } from "./ayuda";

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

describe("el almacén", () => {
    it("avisa cuando cambia, y los suscriptores se pueden ir", () => {
        const visto = vi.fn();
        const quitar = suscribir(visto);
        poner({ enVivo: true });
        expect(visto).toHaveBeenCalledTimes(1);
        expect(leerEstado().enVivo).toBe(true);
        quitar();
        poner({ enVivo: false });
        expect(visto).toHaveBeenCalledTimes(1);
    });

    it("los avisos se apuntan y se cierran", () => {
        const id = avisar("hecho");
        expect(leerEstado().avisos).toHaveLength(1);
        expect(leerEstado().avisos[0]?.texto).toBe("hecho");
        expect(leerEstado().avisos[0]?.error).toBeUndefined();
        cerrarAviso(id);
        expect(leerEstado().avisos).toHaveLength(0);
    });

    it("un aviso de error se marca como tal y puede llevar una acción", () => {
        const hacer = vi.fn();
        const id = avisar("no se pudo", { error: true, accion: { texto: "Deshacer", hacer } });
        const aviso = leerEstado().avisos[0];
        expect(aviso?.error).toBe(true);
        expect(aviso?.accion?.texto).toBe("Deshacer");
        cerrarAviso(id);
    });

    it("refrescar sube la versión (las listas se vuelven a pedir) y pide las carpetas", async () => {
        simularApi({ "GET /api/v1/correo/carpetas": CARPETAS });
        const antes = leerEstado().version;
        refrescar();
        expect(leerEstado().version).toBe(antes + 1);
        // El refresco pide las carpetas por su cuenta: se le da un turno al reloj.
        await new Promise((listo) => setTimeout(listo, 0));
        expect(leerEstado().carpetas).toHaveLength(2);
    });

    it("un 401 es que hay que volver a entrar (y no un aviso cualquiera)", () => {
        alFallo(new FalloApi(401, "sin_sesion", "hace falta sesión"));
        expect(leerEstado().sinSesion).toBe(true);
        expect(leerEstado().avisos).toHaveLength(0);
    });

    it("otros fallos se cuentan con su frase y su contexto", () => {
        alFallo(new FalloApi(403, "sin_permiso", "esta clave no puede marcar"), "no pude marcar");
        expect(leerEstado().avisos[0]?.texto).toBe("no pude marcar: esta clave no puede marcar");
        expect(leerEstado().avisos[0]?.error).toBe(true);
        expect(leerEstado().sinSesion).toBe(false);
    });

    it("cancelar una petición no es un fallo que contar", () => {
        const cancelado = new Error("abortado");
        cancelado.name = "AbortError";
        alFallo(cancelado);
        expect(leerEstado().avisos).toHaveLength(0);
    });

    it("las cuentas y sus carpetas, desde la API", async () => {
        simularApi({
            "GET /api/v1/correo/cuentas": { cuentas: [{ id: "a", correo: "ana@ejemplo.com", tipo: "imap", estado: "al día" }] },
            "GET /api/v1/correo/carpetas": CARPETAS
        });
        const { cargarCuentas } = await import("../src/estado/almacen");
        await cargarCuentas();
        await cargarCarpetas();
        expect(leerEstado().cuentas).toHaveLength(1);
        expect(leerEstado().carpetas).toHaveLength(2);
    });

    it("los no leídos: la bandeja de todas las cuentas, la de una y los de un uso", () => {
        expect(noLeidosDeEntrada(CARPETAS)).toBe(4);
        expect(noLeidosDeEntrada(CARPETAS, "ana@ejemplo.com")).toBe(3);
        expect(noLeidosDeUso(CARPETAS, "entrada")).toBe(4);
        expect(noLeidosDeUso(CARPETAS, "papelera")).toBe(0);
    });

    it("las etiquetas de una cuenta son las que no son de siempre", () => {
        expect(etiquetasDeCuenta(CARPETAS, "ana@ejemplo.com").map((c) => c.ruta)).toEqual(["Notas"]);
        expect(etiquetasDeCuenta(CARPETAS, "bea@ejemplo.com")).toEqual([]);
        expect(etiquetasDeCuenta(CARPETAS, "nadie@ejemplo.com")).toEqual([]);
    });

    it("el nombre corto de una cuenta", () => {
        expect(nombreCorto("ana@ejemplo.com")).toBe("ana");
        expect(nombreCorto("sin-arroba")).toBe("sin-arroba");
        expect(nombreCorto("")).toBe("");
    });

    it("las fechas de un correo no dependen del día (una fecha fija da lo mismo siempre)", () => {
        expect(FECHA).toBe("2026-11-26T09:15:00.000Z");
    });
});
