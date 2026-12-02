// El CSS de un correo: lo que pasa y, sobre todo, lo que no. Es la valla del estilo, como DOMPurify lo es del HTML.

import { describe, expect, it } from "vitest";
import { limpiarDeclaraciones, limpiarHoja } from "../src/modelo/css-correo";

describe("las declaraciones de un correo", () => {
    it("deja lo de siempre: colores, márgenes, anchuras, tipos de letra, bordes", () => {
        const { css } = limpiarDeclaraciones("color: #c00; margin: 0 auto; width: 640px; font-family: Georgia, serif; border: 1px solid #ccc");
        expect(css).toBe("color: #c00; margin: 0 auto; width: 640px; font-family: Georgia, serif; border: 1px solid #ccc");
    });

    it("`position: fixed` y `sticky` se van: un correo no se pega a la pantalla", () => {
        expect(limpiarDeclaraciones("position: fixed; top: 0").css).toBe("top: 0");
        expect(limpiarDeclaraciones("position: STICKY").css).toBe("");
        expect(limpiarDeclaraciones("position: relative").css).toBe("position: relative");
    });

    it("los altos de la ventana se van (el correo se ajusta a su alto: un `100vh` lo haría crecer sin fin)", () => {
        expect(limpiarDeclaraciones("min-height: 100vh; height: 50dvh; max-height: 2vmin; width: 100vw").css).toBe("width: 100vw");
    });

    it("`url()` no pasa (salvo un fondo `https:` pedido), ni escrito con barras, ni en una variable", () => {
        for (const malo of [
            "list-style: url('https://avisar.example/x.png')",
            "cursor: url(https://avisar.example/x.cur), auto",
            "background: u\\72l(https://avisar.example/x.png)",
            "--x: url(https://avisar.example/x.png)",
            "background: image-set('https://avisar.example/x.png' 1x)",
            "background: -webkit-image-set(url(https://avisar.example/x.png) 1x)",
            "border-image: src('https://avisar.example/x.png')",
            "width: expression(alert(1))",
            "behavior: url(x.htc)",
            "-moz-binding: url(x.xml#a)",
            "background: url(javascript:alert(1))",
            "background: url(http://avisar.example/x.png)",
            "background: url(/api/v1/correo/acciones/marcar)"
        ]) {
            expect(limpiarDeclaraciones(malo, { imagenes: true }).css, malo).toBe("");
        }
    });

    it("un fondo `https:` solo pasa cuando se ha pedido «mostrar imágenes», y mientras tanto se cuenta", () => {
        const fondo = "background-image: url(https://ejemplo.com/cabecera.png)";
        const sin = limpiarDeclaraciones(fondo);
        expect(sin.css).toBe("");
        expect(sin.remotas).toBe(1);
        const con = limpiarDeclaraciones(fondo, { imagenes: true });
        expect(con.css).toBe(fondo);
        expect(con.remotas).toBe(0);
        // Ni pidiéndolo en cualquier otra propiedad.
        expect(limpiarDeclaraciones("content: url(https://ejemplo.com/a.png)", { imagenes: true }).css).toBe("");
    });

    it("una imagen que viene dentro del correo (`data:image/…`) pasa siempre", () => {
        const fondo = "background: url(data:image/png;base64,iVBORw0KGgo=)";
        expect(limpiarDeclaraciones(fondo).css).toBe(fondo);
        expect(limpiarDeclaraciones("background: url(data:text/html,<script>)").css).toBe("");
    });

    it("las barras invertidas no se admiten (es como se disfraza `url(`)", () => {
        expect(limpiarDeclaraciones("font-family: \\41rial").css).toBe("");
    });

    it("los comentarios no esconden nada, y `!important` se conserva", () => {
        expect(limpiarDeclaraciones("color: red /* url(https://avisar.example/x) */ !important").css).toBe("color: red !important");
        expect(limpiarDeclaraciones("back/**/ground: url(https://avisar.example/x)", { imagenes: true }).css).toBe("");
    });

    it("`zoom` lo manda la web, no el correo", () => {
        expect(limpiarDeclaraciones("zoom: 5; color: red").css).toBe("color: red");
    });

    it("una llave dentro de una declaración es un intento de salirse de la regla", () => {
        expect(limpiarDeclaraciones("color: red; } body { background: black").css).toBe("color: red");
    });
});

describe("las hojas de un correo", () => {
    it("pasan las reglas de estilo con sus declaraciones limpias", () => {
        const { css } = limpiarHoja("p { color: red; position: fixed } .a, .b { margin: 0 } h1 { background: url(https://avisar.example/x) }");
        expect(css).toBe("p { color: red }\n.a, .b { margin: 0 }");
    });

    it("`@import`, `@font-face`, `@keyframes` y compañía se van enteras", () => {
        const { css } = limpiarHoja(
            '@import url("https://avisar.example/a.css"); @charset "utf-8"; @font-face { font-family: X; src: url(https://avisar.example/f.woff) } ' +
                "@keyframes a { from { color: red } to { color: blue } } @page { margin: 0 } p { color: green }"
        );
        expect(css).toBe("p { color: green }");
        expect(css).not.toMatch(/avisar|@/);
    });

    it("`@media` de pantalla pasa limpio; la de imprimir, la del modo oscuro y la que lleva `url()` no", () => {
        const css = limpiarHoja(
            "@media only screen and (max-width: 600px) { .a { width: 100%; position: fixed } } " +
                "@media print { p { color: red } } @media (prefers-color-scheme: dark) { body { background: #000 } } " +
                "@media screen and (min-width: url(x)) { p { color: red } }"
        ).css;
        expect(css).toBe("@media only screen and (max-width: 600px) { .a { width: 100% } }");
    });

    it("una regla con una llave de más no deja colar otra detrás", () => {
        const { css } = limpiarHoja("p { color: red } } @import url(https://avisar.example/a.css); a { color: blue }");
        expect(css).not.toMatch(/avisar/);
    });

    it("un `<style>` vacío o roto no rompe nada", () => {
        expect(limpiarHoja("").css).toBe("");
        expect(limpiarHoja("p { color: red").css).toBe("p { color: red }");
        expect(limpiarHoja("{{{ ;;; }}}").css).toBe("");
    });
});
