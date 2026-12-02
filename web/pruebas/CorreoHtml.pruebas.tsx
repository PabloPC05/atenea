// El cuerpo del correo, en su `iframe`: `sandbox` sin `allow-scripts` (ni formularios, ni ventanas, ni navegación), el HTML ya
// saneado, y las imágenes remotas quietas hasta que se piden. Es lo que no puede fallar.

import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/preact";
import { CorreoHtml, altoEstimado } from "../src/componentes/CorreoHtml";

const CON_IMAGEN = '<p>Hola</p><img src="https://avisar.example/pixel.gif" alt="logotipo">';

/** El `srcdoc` del `iframe` que hay en pantalla. */
function elDocumento(): string {
    const marco = document.querySelector("iframe[data-prueba='correo-iframe']") as HTMLIFrameElement | null;
    expect(marco).toBeTruthy();
    return marco?.getAttribute("srcdoc") ?? "";
}

describe("el cuerpo de un correo", () => {
    it("va en un iframe con `sandbox`: solo `allow-same-origin` (para medirlo), ni scripts, ni formularios, ni ventanas", () => {
        render(<CorreoHtml texto="hola" html="<p>hola</p>" />);
        const marco = document.querySelector("iframe") as HTMLIFrameElement;
        const sandbox = marco.getAttribute("sandbox") ?? "";
        expect(marco.hasAttribute("sandbox")).toBe(true);
        // Sin `allow-scripts`, ser del mismo origen no deja tocar nada: no corre ni una línea dentro del marco.
        expect(sandbox).toBe("allow-same-origin");
        expect(sandbox).not.toContain("allow-scripts");
        expect(sandbox).not.toContain("allow-forms");
        expect(sandbox).not.toContain("allow-popups");
        expect(sandbox).not.toContain("allow-top-navigation");
        expect(marco.getAttribute("referrerpolicy")).toBe("no-referrer");
        expect(marco.getAttribute("title")).toBe("Contenido del correo");
    });

    it("el documento lleva su propia CSP y no scripts", () => {
        render(<CorreoHtml texto="hola" html={'<p>hola</p><script>window.__ataca = 1</script>'} />);
        const documento = elDocumento();
        expect(documento).toMatch(/Content-Security-Policy/);
        expect(documento).toMatch(/default-src 'none'/);
        expect(documento).not.toMatch(/<script/i);
        expect(documento).not.toMatch(/__ataca/);
    });

    it("sin pedirlo, ninguna imagen remota se carga (no se avisa a nadie al abrir el correo)", () => {
        render(<CorreoHtml texto="hola" html={CON_IMAGEN} />);
        const documento = elDocumento();
        expect(documento).not.toContain("avisar.example");
        expect(documento).toMatch(/<p>Hola<\/p>/);
    });

    it("el botón de «mostrar imágenes» dice cuántas y, al pulsarlo, las deja", () => {
        render(<CorreoHtml texto="hola" html={CON_IMAGEN} />);
        const boton = screen.getByRole("button", { name: /Mostrar imágenes \(1\)/ });
        expect(elDocumento()).not.toContain("avisar.example");
        fireEvent.click(boton);
        expect(elDocumento()).toContain("https://avisar.example/pixel.gif");
        expect(screen.queryByRole("button", { name: /Mostrar imágenes/ })).toBeNull();
    });

    it("la CSP del iframe es la segunda valla: sin pulsar no deja ninguna imagen remota, y al pulsar solo añade `https:`", () => {
        render(<CorreoHtml texto="hola" html={CON_IMAGEN} />);
        // Sin pulsar: `img-src data:` y nada de `https:` (la de la suite deja `https:`, pero esta no).
        expect(elDocumento()).toMatch(/img-src data:;/);
        expect(elDocumento()).not.toMatch(/https:/);
        fireEvent.click(screen.getByRole("button", { name: /Mostrar imágenes/ }));
        expect(elDocumento()).toMatch(/img-src data: https:;/);
        expect(elDocumento()).toMatch(/default-src 'none'/);
        expect(elDocumento()).not.toMatch(/http:/);
    });

    it("una imagen por `http:` no se pinta ni se ofrece: la CSP no la deja, y el botón no promete lo que no puede", () => {
        render(<CorreoHtml texto="hola" html={'<p>Hola</p><img src="http://avisar.example/sin-cifrar.gif" alt="sin cifrar">'} />);
        expect(screen.queryByRole("button", { name: /Mostrar imágenes/ })).toBeNull();
        expect(elDocumento()).not.toContain("sin-cifrar.gif");
        expect(elDocumento()).toMatch(/data-imagen="descartada"/);
    });

    it("una imagen incrustada por el correo (`data:image/…`) se pinta desde el principio", () => {
        render(<CorreoHtml texto="hola" html={'<p>Hola</p><img src="data:image/png;base64,iVBORw0KGgo=" alt="dentro">'} />);
        expect(elDocumento()).toContain("data:image/png;base64,iVBORw0KGgo=");
        expect(screen.queryByRole("button", { name: /Mostrar imágenes/ })).toBeNull();
    });

    it("los enlaces del correo se abren desde la ventana, con `noopener noreferrer`", () => {
        render(<CorreoHtml texto="hola" html={'<p>Mira <a href="https://ejemplo.com/pagina">esto</a></p>'} />);
        const enlace = screen.getByRole("link", { name: "esto" });
        expect(enlace.getAttribute("href")).toBe("https://ejemplo.com/pagina");
        expect(enlace.getAttribute("target")).toBe("_blank");
        expect(enlace.getAttribute("rel")).toBe("noopener noreferrer");
        // Y dentro del `iframe` también queda con destino (aunque el sandbox no le deje abrirlo).
        expect(elDocumento()).toMatch(/target="_blank" rel="noopener noreferrer"/);
    });

    it("un enlace con `javascript:` no se convierte en enlace en la ventana", () => {
        render(<CorreoHtml texto="hola" html={'<p><a href="javascript:alert(1)">pulsa</a></p>'} />);
        expect(screen.queryByRole("link")).toBeNull();
        expect(elDocumento()).not.toMatch(/javascript:/i);
    });

    it("un correo sin HTML se pinta como texto, sin marco y escapado", () => {
        render(<CorreoHtml texto={"<b>no soy negrita</b>\nlínea 2"} />);
        expect(document.querySelector("iframe")).toBeNull();
        const texto = document.querySelector("[data-prueba='correo-texto']") as HTMLElement;
        expect(texto.textContent).toBe("<b>no soy negrita</b>\nlínea 2");
        expect(texto.querySelector("b")).toBeNull();
    });

    it("el estilo del correo no viaja en el documento: ni `<style>` ni `style=\"…\"` (la CSP de la suite no los deja)", () => {
        render(<CorreoHtml texto="hola" html={'<style>p { color: red }</style><p style="color: blue">hola</p>'} />);
        const documento = elDocumento();
        expect(documento).not.toMatch(/<style/i);
        expect(documento).not.toMatch(/style="/i);
        expect(documento).not.toMatch(/data-estilo/);
        // Lo que sí lleva es la marca para ponérselo por el CSSOM al cargar.
        expect(documento).toMatch(/data-e="0"/);
    });

    it("cambiar de correo vuelve a esconder las imágenes", () => {
        const { rerender } = render(<CorreoHtml texto="uno" html={CON_IMAGEN} />);
        fireEvent.click(screen.getByRole("button", { name: /Mostrar imágenes/ }));
        expect(elDocumento()).toContain("avisar.example");
        rerender(<CorreoHtml texto="otro" html={'<p>otro<img src="https://otro.example/p.gif"></p>'} />);
        expect(elDocumento()).not.toContain("otro.example");
        expect(screen.getByRole("button", { name: /Mostrar imágenes/ })).toBeTruthy();
    });

    it("el alto del hueco se calcula sin poder medir el contenido (es de otro origen)", () => {
        expect(altoEstimado("")).toBe(140);
        expect(altoEstimado("x".repeat(2000))).toBeLessThanOrEqual(760);
        expect(altoEstimado("x".repeat(2000))).toBeGreaterThan(altoEstimado("corto"));
    });
});
