// Cuentas: la frase de «Probar» en español, sin JSON crudo en pantalla (auditoría del PR #3, punto 9).

import { describe, expect, it } from "vitest";
import { altaVacia, cuerpoDeAlta, resumenDePrueba } from "../src/vistas/Cuentas";

describe("la prueba de una cuenta", () => {
    it("cuando va todo: una frase con el IMAP, sus carpetas y el SMTP", () => {
        const frase = resumenDePrueba({
            id: "a",
            correo: "ana@ejemplo.com",
            imap: { ok: true, usuario: "ana", carpetas: 12, entrada: "INBOX" },
            smtp: { ok: true, host: "127.0.0.1" },
            ok: true
        });
        expect(frase).toBe("bien: IMAP contesta (12 carpetas) · SMTP contesta");
        expect(frase).not.toContain("{");
    });

    it("cuando algo falla: lo dice, con el motivo del servidor", () => {
        const frase = resumenDePrueba({
            imap: { ok: false, error: "la contraseña no vale" },
            smtp: { ok: true },
            ok: false
        });
        expect(frase).toBe("mal: IMAP falla: la contraseña no vale · SMTP contesta");
    });

    it("una respuesta de otra forma (otro servidor) se cuenta como frase, nunca como JSON", () => {
        expect(resumenDePrueba({ mensaje: "todo bien" })).toBe("bien: todo bien");
        expect(resumenDePrueba({})).toBe("bien");
        expect(resumenDePrueba({ imap: { ok: true }, smtp: { ok: true }, ok: true })).toBe("bien: IMAP contesta · SMTP contesta");
    });
});

describe("el alta de una cuenta", () => {
    it("Gmail y Microsoft mandan siempre OAuth; en blanco, el cliente y el secreto son los de la instalación", () => {
        expect(cuerpoDeAlta({ ...altaVacia, correo: " ana@uni.ejemplo ", tipo: "microsoft" })).toEqual({
            correo: "ana@uni.ejemplo",
            tipo: "imap",
            preset: "microsoft",
            oauth: { proveedor: "microsoft" }
        });
        expect(cuerpoDeAlta({ ...altaVacia, correo: "ana@gmail.ejemplo", tipo: "gmail" })).toEqual({
            correo: "ana@gmail.ejemplo",
            tipo: "gmail",
            oauth: { proveedor: "google" }
        });
    });

    it("si se escriben cliente y secreto, van en OAuth sin tocar el secreto", () => {
        expect(cuerpoDeAlta({
            ...altaVacia,
            correo: "ana@uni.ejemplo",
            tipo: "microsoft",
            cliente: " 00000000-0000-0000-0000-000000000000 ",
            secreto: "el-secreto con espacio "
        })).toEqual({
            correo: "ana@uni.ejemplo",
            tipo: "imap",
            preset: "microsoft",
            oauth: {
                proveedor: "microsoft",
                cliente: "00000000-0000-0000-0000-000000000000",
                secreto: "el-secreto con espacio "
            }
        });
    });

    it("IMAP sigue mandando preset o servidores, usuario y contraseña", () => {
        expect(cuerpoDeAlta({ ...altaVacia, correo: "ana@ejemplo.com", tipo: "imap", preset: "icloud", usuario: " ana ", contrasena: "clave" })).toEqual({
            correo: "ana@ejemplo.com",
            tipo: "imap",
            preset: "icloud",
            usuario: "ana",
            contrasena: "clave"
        });
        expect(cuerpoDeAlta({ ...altaVacia, correo: "ana@ejemplo.com", tipo: "imap", imapHost: "imap.ejemplo.com", smtpHost: "smtp.ejemplo.com" })).toEqual({
            correo: "ana@ejemplo.com",
            tipo: "imap",
            servidores: {
                imap: { host: "imap.ejemplo.com", puerto: 993 },
                smtp: { host: "smtp.ejemplo.com", puerto: 587 }
            }
        });
    });
});
