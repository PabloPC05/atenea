// Una fila por conversación, con su contador; y las fechas cortas de la cabecera de un mensaje.

import { describe, expect, it } from "vitest";
import type { Correo } from "../src/api/tipos";
import { agrupar } from "../src/modelo/conversaciones";
import { fechaDeMensaje } from "../src/modelo/fechas";
import { extractoDe } from "../src/vistas/Lectura";

const correo = (parcial: Partial<Correo>): Correo => ({
    id: "c_1",
    cuenta: "ana@ejemplo.com",
    fecha: "2026-11-26T09:15:00.000Z",
    de: "Ana <ana@ejemplo.com>",
    asunto: "Asunto",
    extracto: "",
    leido: true,
    ...parcial
});

describe("agrupar la lista por conversaciones", () => {
    it("los correos de un mismo hilo son una sola fila, con el más nuevo delante y el contador del servidor", () => {
        const filas = agrupar([
            correo({ id: "c_3", hilo: "<h>", mensajes_en_hilo: 9, sin_leer_en_hilo: 0 }),
            correo({ id: "c_otro", hilo: "<otro>" }),
            correo({ id: "c_2", hilo: "<h>", mensajes_en_hilo: 9 }),
            correo({ id: "c_1", hilo: "<h>", mensajes_en_hilo: 9 })
        ]);
        expect(filas.map((f) => f.principal.id)).toEqual(["c_3", "c_otro"]);
        expect(filas[0]?.ids).toEqual(["c_3", "c_2", "c_1"]);
        expect(filas[0]?.mensajes).toBe(9);
        expect(filas[1]?.mensajes).toBe(1);
    });

    it("sin lo que dice el servidor, el contador son los que hay en la lista", () => {
        const [fila] = agrupar([correo({ id: "c_2", hilo: "<h>" }), correo({ id: "c_1", hilo: "<h>" })]);
        expect(fila?.mensajes).toBe(2);
    });

    it("está sin leer si lo está algún mensaje de la conversación, aunque el último esté leído", () => {
        expect(agrupar([correo({ id: "c_2", hilo: "<h>" }), correo({ id: "c_1", hilo: "<h>", leido: false })])[0]?.sinLeer).toBe(true);
        expect(agrupar([correo({ id: "c_2", hilo: "<h>", sin_leer_en_hilo: 1 })])[0]?.sinLeer).toBe(true);
        expect(agrupar([correo({ id: "c_2", hilo: "<h>" })])[0]?.sinLeer).toBe(false);
    });

    it("el mismo hilo en dos cuentas son dos conversaciones, y sin hilo cada correo es la suya", () => {
        const filas = agrupar([
            correo({ id: "c_1", hilo: "<h>", cuenta: "ana@ejemplo.com" }),
            correo({ id: "c_2", hilo: "<h>", cuenta: "bea@ejemplo.com" }),
            correo({ id: "c_3" }),
            correo({ id: "c_4" })
        ]);
        expect(filas).toHaveLength(4);
    });

    it("la estrella y el clip salen si los lleva alguno", () => {
        const [fila] = agrupar([
            correo({ id: "c_2", hilo: "<h>" }),
            correo({ id: "c_1", hilo: "<h>", destacado: true, adjuntos: [{ indice: 0, nombre: "a.pdf", tipo: "application/pdf", tamano: 1 }] })
        ]);
        expect(fila?.destacada).toBe(true);
        expect(fila?.conAdjuntos).toBe(true);
    });
});

describe("la fecha de un mensaje", () => {
    it("hoy y ayer, con su hora; este año, con día y mes; y de otro año, la fecha", () => {
        const ahora = new Date();
        const hoy = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate(), 19, 32);
        const ayer = new Date(hoy.getTime() - 24 * 3600_000);
        expect(fechaDeMensaje(hoy)).toBe("hoy 19:32");
        expect(fechaDeMensaje(ayer)).toBe("ayer 19:32");
        expect(fechaDeMensaje(new Date(ahora.getFullYear() - 2, 4, 3, 10, 0))).toMatch(/^03\/05\/\d{4}$/);
        const esteAnio = new Date(ahora.getFullYear(), 0, 2, 8, 5);
        const hace = (ahora.getTime() - esteAnio.getTime()) / 86_400_000;
        if (hace > 2) expect(fechaDeMensaje(esteAnio)).toMatch(/2 ene.*08:05/);
        expect(fechaDeMensaje("basura")).toBe("");
    });
});

describe("el extracto de un mensaje plegado", () => {
    it("es lo primero que dice, en una línea, sin lo citado y cortado", () => {
        expect(extractoDe("Hola a todos:\n\npropongo el martes.\n\nEl lunes, Ana escribió:\n> ¿Y el lunes?")).toBe("Hola a todos: propongo el martes.");
        expect(extractoDe("x".repeat(300)).length).toBeLessThanOrEqual(141);
        expect(extractoDe("")).toBe("");
    });
});
