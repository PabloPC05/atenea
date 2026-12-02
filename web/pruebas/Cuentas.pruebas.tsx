// Cuentas: la frase de «Probar» en español, sin JSON crudo en pantalla (auditoría del PR #3, punto 9).

import { describe, expect, it } from "vitest";
import { resumenDePrueba } from "../src/vistas/Cuentas";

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
