// La portada de la puerta (contrato v0.7): a dónde manda «Entrar por la puerta», y cómo se cuenta la vuelta del OAuth.

import { render, screen } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import { App } from "../src/app";
import { poner } from "../src/estado/almacen";
import { esRutaDeEsteOrigen, portadaDeLaPuerta } from "../src/modelo/portada";
import { resultadoDeOauth } from "../src/vistas/Cuentas";

const ponerPortada = (contenido: string | null) => {
    document.head.querySelectorAll('meta[name="atenea-portada"]').forEach((m) => m.remove());
    if (contenido === null) return;
    const meta = document.createElement("meta");
    meta.setAttribute("name", "atenea-portada");
    meta.setAttribute("content", contenido);
    document.head.appendChild(meta);
};

describe("la portada de la puerta", () => {
    it("sin <meta>, es `/`", () => {
        expect(portadaDeLaPuerta()).toBe("/");
    });

    it("con la que puso el servidor, esa", () => {
        ponerPortada("/atenea/");
        expect(portadaDeLaPuerta()).toBe("/atenea/");
    });

    it("solo vale una ruta de este origen", () => {
        for (const mala of ["//otro.example", "/\\otro.example", "https://otro.example/", "javascript:alert(1)", "atenea/", "", "/a/../b", "/a?x=1", "/a b"]) {
            expect(esRutaDeEsteOrigen(mala), mala).toBe(false);
            ponerPortada(mala);
            expect(portadaDeLaPuerta(), mala).toBe("/");
        }
        expect(esRutaDeEsteOrigen("/")).toBe(true);
        expect(esRutaDeEsteOrigen("/atenea/auth")).toBe(true);
    });

    it("«Entrar por la puerta», sin sesión, va a la portada de la puerta", () => {
        poner({ sinSesion: true });
        ponerPortada("/atenea/");
        render(<App />);
        expect(screen.getByRole("link", { name: "Entrar por la puerta" }).getAttribute("href")).toBe("/atenea/");
    });

    it("y con la portada en `/` (un solo origen), a `/` como siempre", () => {
        poner({ sinSesion: true });
        render(<App />);
        expect(screen.getByRole("link", { name: "Entrar por la puerta" }).getAttribute("href")).toBe("/");
    });

    it("una portada rara en el <meta> no saca a nadie del origen", () => {
        poner({ sinSesion: true });
        ponerPortada("//otro.example/");
        render(<App />);
        expect(screen.getByRole("link", { name: "Entrar por la puerta" }).getAttribute("href")).toBe("/");
    });
});

describe("la vuelta del consentimiento, en la web", () => {
    it("`?oauth=ok` es que fue bien", () => {
        expect(resultadoDeOauth(new URLSearchParams("oauth=ok"))).toEqual({ bien: true, texto: "Cuenta autorizada" });
    });

    it("`?oauth=error` es que fue mal, con el motivo si se sabe", () => {
        const sabido = resultadoDeOauth(new URLSearchParams("oauth=error&motivo=estado_caducado"));
        expect(sabido?.bien).toBe(false);
        expect(sabido?.texto).toContain("tardó demasiado");
        const raro = resultadoDeOauth(new URLSearchParams("oauth=error&motivo=<script>"));
        expect(raro?.bien).toBe(false);
        expect(raro?.texto).not.toContain("script");
    });

    it("sin `oauth` (o con otra cosa) no es una vuelta", () => {
        expect(resultadoDeOauth(new URLSearchParams(""))).toBeNull();
        expect(resultadoDeOauth(new URLSearchParams("oauth=quizas"))).toBeNull();
    });
});
