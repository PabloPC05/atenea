// El modo embebido de la web: detección, tema compartido por `postMessage` y aviso al padre ante un 401.

import { afterEach, describe, expect, it, vi } from "vitest";

import { FalloApi } from "../src/api/cliente";
import { alFallo, poner } from "../src/estado/almacen";
import { avisarSinSesionAlPadre, estaEmbebido, iniciarTema } from "../src/modelo/embebido";

const consulta = (search: string) => {
    window.history.replaceState(null, "", `/correo/${search}`);
};

afterEach(() => {
    consulta("");
    document.documentElement.removeAttribute("data-tema");
    document.documentElement.classList.remove("embebido");
    document.documentElement.removeAttribute("data-embebido");
    poner({ sinSesion: false });
    vi.restoreAllMocks();
});

describe("modo embebido", () => {
    it("se detecta con ?embebido=1 o dentro de un marco", () => {
        expect(estaEmbebido()).toBe(false);
        consulta("?embebido=1");
        expect(estaEmbebido()).toBe(true);
    });

    it("acepta ?tema=claro|oscuro y escucha atenea:tema solo del mismo origen", () => {
        consulta("?tema=oscuro");
        iniciarTema();
        expect(document.documentElement.getAttribute("data-tema")).toBe("oscuro");

        window.dispatchEvent(new MessageEvent("message", { data: { tipo: "atenea:tema", tema: "claro" }, origin: window.location.origin }));
        expect(document.documentElement.getAttribute("data-tema")).toBe("claro");

        window.dispatchEvent(new MessageEvent("message", { data: { tipo: "atenea:tema", tema: "oscuro" }, origin: "https://otro.ejemplo" }));
        expect(document.documentElement.getAttribute("data-tema")).toBe("claro");

        window.dispatchEvent(new MessageEvent("message", { data: { tipo: "atenea:tema", tema: "morado" }, origin: window.location.origin }));
        expect(document.documentElement.getAttribute("data-tema")).toBe("claro");
    });

    it("ante un 401 avisa al padre con atenea:sin-sesion y el origen propio", () => {
        consulta("?embebido=1");
        const enviar = vi.spyOn(window.parent, "postMessage").mockImplementation(() => {});
        alFallo(new FalloApi(401, "sin_sesion", "hace falta sesión"));
        expect(enviar).toHaveBeenCalledWith({ tipo: "atenea:sin-sesion" }, window.location.origin);
        // Fuera del marco no manda nada a nadie.
        enviar.mockClear();
        consulta("");
        avisarSinSesionAlPadre();
        expect(enviar).not.toHaveBeenCalled();
    });
});
