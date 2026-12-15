// El color de cada cuenta: los mismos que la app de iPhone y Mac. Si esto cambia, una cuenta se ve de un color en la web y de
// otro en el móvil, que es justo lo que no puede pasar.

import { describe, expect, it } from "vitest";
import { PALETA, colorDeTono, hashEstable, indiceDeCuenta, tonoDeCuenta } from "../src/modelo/colores";

describe("los colores de las cuentas", () => {
    it("la paleta es la de la app de Apple, en el mismo orden y con los mismos valores", () => {
        // Los tres números de cada color, como están en `apple/Fuentes/Comun/Vistas/EstiloAtenea.swift`.
        expect(PALETA).toEqual([
            [0.16, 0.47, 0.86],
            [0.1, 0.6, 0.45],
            [0.82, 0.35, 0.12],
            [0.55, 0.25, 0.72],
            [0.8, 0.18, 0.35],
            [0.35, 0.45, 0.2],
            [0.12, 0.55, 0.65],
            [0.45, 0.45, 0.55]
        ]);
    });

    it("cada tono sale de su color, en hex", () => {
        expect(colorDeTono(0)).toBe("#2978db");
        expect(colorDeTono(1)).toBe("#1a9973");
        expect(colorDeTono(7)).toBe("#73738c");
        // Los índices dan la vuelta (como `abs(indice) % count` en Swift).
        expect(colorDeTono(8)).toBe(colorDeTono(0));
        expect(colorDeTono(-1)).toBe(colorDeTono(1));
    });

    it("el color de una cuenta es su sitio en la lista", () => {
        const cuentas = ["ana@ejemplo.com", "bea@ejemplo.com", "carla@ejemplo.com"];
        expect(indiceDeCuenta(cuentas, "ana@ejemplo.com")).toBe(0);
        expect(indiceDeCuenta(cuentas, "bea@ejemplo.com")).toBe(1);
        expect(tonoDeCuenta(cuentas, "carla@ejemplo.com")).toBe("tono-2");
    });

    it("una cuenta que no está (un correo viejo) tiene un color estable, del hash de su dirección", () => {
        const cuentas = ["ana@ejemplo.com"];
        const primera = indiceDeCuenta(cuentas, "vieja@ejemplo.com");
        expect(primera).toBeGreaterThanOrEqual(0);
        expect(primera).toBeLessThan(8);
        // El mismo siempre (el de Swift es FNV-1a de 64 bits: el mismo texto, el mismo número en cada arranque).
        expect(indiceDeCuenta(cuentas, "vieja@ejemplo.com")).toBe(primera);
        expect(tonoDeCuenta(cuentas, "vieja@ejemplo.com")).toBe(`tono-${primera}`);
        // Y da igual el orden en que se pregunte.
        expect(indiceDeCuenta(["otra@ejemplo.com"], "vieja@ejemplo.com")).toBe(primera);
    });

    it("el hash es FNV-1a de 64 bits (los valores de siempre)", () => {
        // Los vectores conocidos de FNV-1a de 64 bits.
        expect(hashEstable("")).toBe(14695981039346656037n);
        expect(hashEstable("a")).toBe(0xaf63dc4c8601ec8cn);
        expect(hashEstable("hola")).toBe(hashEstable("hola"));
        expect(hashEstable("hola")).not.toBe(hashEstable("hola "));
    });

    it("dos cuentas distintas pueden repetir color, pero no cambian de color entre pantallas", () => {
        const cuentas = ["ana@ejemplo.com", "bea@ejemplo.com"];
        expect(tonoDeCuenta(cuentas, "ana@ejemplo.com")).toBe("tono-0");
        expect(tonoDeCuenta(cuentas, "ana@ejemplo.com")).toBe("tono-0");
        // Con nueve cuentas, la novena repite el tono de la primera.
        const nueve = Array.from({ length: 9 }, (_, i) => `c${i}@ejemplo.com`);
        expect(tonoDeCuenta(nueve, "c8@ejemplo.com")).toBe(tonoDeCuenta(nueve, "c0@ejemplo.com"));
    });
});
