// La seguridad del HTML de un correo: lo que se tira, lo que se queda y lo que no se carga hasta que se pide.
//
// Es lo más importante de estas pruebas: un correo lo escribe cualquiera.

import { describe, expect, it } from "vitest";
import {
    cspDelCorreo,
    documentoCorreo,
    documentoDelMensaje,
    enlaceAdmitido,
    sanearCorreo,
    separarCita,
    textoAHtml
} from "../src/modelo/correo-html";

const MALICIOSO = `
<div onclick="robar()">
  <script>window.__ataca = true;</script>
  <style>body { background: url("https://avisar.example/x") }</style>
  <iframe src="https://avisar.example/marco"></iframe>
  <img src="https://avisar.example/pixel.gif" alt="logotipo">
  <img src="http://avisar.example/sin-cifrar.gif" alt="sin cifrar">
  <img src="data:image/png;base64,iVBORw0KGgo=" alt="dentro">
  <img src="x" onerror="window.__ataca = true">
  <a href="javascript:window.__ataca=true">pulsa</a>
  <a href="HTTPS://ejemplo.com/pagina" target="_top">una página</a>
  <form action="https://avisar.example/robar"><input name="x"><button>Enviar</button></form>
  <p>Hola</p>
</div>`;

describe("el HTML de un correo", () => {
    it("no deja nada que ejecute: ni script, ni manejadores, ni javascript:", () => {
        const { html } = sanearCorreo(MALICIOSO);
        expect(html).not.toMatch(/<script/i);
        expect(html).not.toMatch(/onerror|onclick/i);
        expect(html).not.toMatch(/javascript:/i);
        expect(html).not.toMatch(/window\.__ataca/);
        // Lo que sí se lee, se lee.
        expect(html).toMatch(/<p>Hola<\/p>/);
    });

    it("no deja marcos ni formularios, y el estilo no va en el HTML (se devuelve aparte, ya limpio)", () => {
        const { html } = sanearCorreo(MALICIOSO);
        expect(html).not.toMatch(/<iframe/i);
        expect(html).not.toMatch(/<form/i);
        expect(html).not.toMatch(/<input/i);
        expect(html).not.toMatch(/<style/i);
        expect(html).not.toMatch(/<button/i);
        expect(html).not.toMatch(/style="/i);
        expect(html).not.toMatch(/data-estilo/);
    });

    it("el estilo de cada elemento y sus `<style>` se limpian y salen aparte", () => {
        const saneado = sanearCorreo(
            '<style>.a { color: #c00; background: url(https://avisar.example/f.png) }</style>' +
                '<p class="a" style="margin: 0; position: fixed; width: 100%">hola</p>' +
                '<table bgcolor="#eee"><tr><td style="padding: 8px">x</td></tr></table>'
        );
        expect(saneado.estilos).toEqual(["margin: 0; width: 100%", "padding: 8px"]);
        expect(saneado.html).toMatch(/<p class="a" data-e="0">hola<\/p>/);
        expect(saneado.html).toMatch(/<td data-e="1">/);
        expect(saneado.hoja).toBe(".a { color: #c00 }");
        // El fondo remoto de la hoja es una imagen que se pedirá al pulsar el botón.
        expect(saneado.imagenesOcultas).toBe(1);
        expect(sanearCorreo('<p style="background: url(https://avisar.example/f.png)">x</p>', { imagenes: true }).estilos).toEqual([
            "background: url(https://avisar.example/f.png)"
        ]);
    });

    it("el estilo del `<body>` (fondo) también llega, aunque DOMPurify se quede sin el `body`", () => {
        const saneado = sanearCorreo('<html><body bgcolor="#f4f4f4" style="margin: 0"><p>hola</p></body></html>');
        expect(saneado.cuerpo).toBe("margin: 0; background-color: #f4f4f4");
        expect(saneado.html).toBe("<p>hola</p>");
    });

    it("los comentarios (también los condicionales de Outlook) se van con lo que llevan dentro", () => {
        const { html, hoja } = sanearCorreo("<!--[if mso]><style>p { color: red }</style><![endif]--><p>hola</p><!-- nota -->");
        expect(html).toBe("<p>hola</p>");
        expect(hoja).toBe("");
    });

    it("sin «mostrar imágenes», ninguna imagen remota tiene `src` (no se avisa a nadie al abrirlo)", () => {
        const saneado = sanearCorreo(MALICIOSO);
        // La que se puede enseñar al pulsar es la `https:` y el fondo `https:` del `<style>`. La `http:` no se enseña nunca (la CSP no
        // la deja), así que no se cuenta como «oculta»; se descarta y se ve el hueco.
        expect(saneado.imagenesOcultas).toBe(2);
        expect(saneado.hoja).not.toMatch(/avisar\.example/);
        expect(saneado.html).not.toMatch(/avisar\.example/);
        expect(saneado.html).toMatch(/data-imagen="oculta"/);
        expect(saneado.html).toMatch(/data-imagen="descartada"/);
        // El texto alternativo no se pierde: se ve que ahí había algo.
        expect(saneado.html).toMatch(/logotipo/);
    });

    it("una imagen que viene dentro del correo (`data:image/…`) se pinta siempre: no pide nada a nadie", () => {
        const saneado = sanearCorreo(MALICIOSO);
        expect(saneado.html).toMatch(/src="data:image\/png;base64,iVBORw0KGgo="/);
        // Y no engorda la cuenta del botón: el botón cuenta lo que va a pedir fuera.
        expect(saneado.imagenesOcultas).toBe(2);
    });

    it("con «mostrar imágenes», solo se dejan las `https:` (ni una `http:`, ni basura)", () => {
        const saneado = sanearCorreo(MALICIOSO, { imagenes: true });
        expect(saneado.html).toMatch(/src="https:\/\/avisar\.example\/pixel\.gif"/);
        expect(saneado.html).not.toMatch(/http:\/\/avisar\.example/);
        // Una imagen con basura de `src` no se carga ni pidiéndolo.
        expect(saneado.html).not.toMatch(/src="x"/);
    });

    it("los enlaces quedan con destino y `noopener noreferrer`, y se recogen para la ventana", () => {
        const saneado = sanearCorreo(MALICIOSO);
        const enlaces = saneado.html.match(/<a [^>]*>/g) ?? [];
        expect(enlaces.length).toBe(1);
        expect(enlaces[0]).toMatch(/target="_blank"/);
        expect(enlaces[0]).toMatch(/rel="noopener noreferrer"/);
        expect(saneado.enlaces).toEqual([{ href: "HTTPS://ejemplo.com/pagina", texto: "una página" }]);
    });

    it("un enlace que no vale se queda como texto, no como enlace", () => {
        const { html } = sanearCorreo('<a href="javascript:alert(1)">pulsa</a>');
        expect(html).not.toMatch(/<a /);
        expect(html).toMatch(/pulsa/);
    });

    it("los esquemas de un enlace: solo http(s) y mailto", () => {
        expect(enlaceAdmitido("https://ejemplo.com")).toBe(true);
        expect(enlaceAdmitido("http://ejemplo.com")).toBe(true);
        expect(enlaceAdmitido("mailto:ana@ejemplo.com")).toBe(true);
        expect(enlaceAdmitido("javascript:alert(1)")).toBe(false);
        expect(enlaceAdmitido("data:text/html,<script>")).toBe(false);
        expect(enlaceAdmitido("  java\tscript:alert(1)")).toBe(false);
        expect(enlaceAdmitido("file:///etc/passwd")).toBe(false);
        expect(enlaceAdmitido("")).toBe(false);
        // Una imagen, solo `https:`: ni `http:` ni ninguna otra cosa.
        expect(enlaceAdmitido("mailto:ana@ejemplo.com", { imagenes: true })).toBe(false);
        expect(enlaceAdmitido("http://ejemplo.com/a.gif", { imagenes: true })).toBe(false);
        expect(enlaceAdmitido("https://ejemplo.com/a.gif", { imagenes: true })).toBe(true);
    });

    it("un correo vacío no rompe nada", () => {
        expect(sanearCorreo("").html).toBe("");
        expect(sanearCorreo("   ").imagenesOcultas).toBe(0);
    });

    it("el documento del correo lleva su CSP y la hoja de estilo de la suite (nada en línea)", () => {
        const documento = documentoCorreo({ cuerpo: "<p>Hola</p>", prefijo: "/correo" });
        expect(documento.startsWith("<!doctype html>")).toBe(true);
        expect(documento).toMatch(/http-equiv="Content-Security-Policy"/);
        expect(documento).toMatch(/default-src 'none'/);
        expect(documento).toMatch(/img-src data:/);
        expect(documento).toMatch(/style-src 'self'/);
        // Con «mostrar imágenes», el documento nuevo lleva la CSP que las deja (la de la suite las admite).
        expect(documentoCorreo({ cuerpo: "<p>Hola</p>", imagenes: true, prefijo: "/correo" })).toMatch(/img-src data: https:/);
        expect(documento).toMatch(/<link rel="stylesheet" href="\/correo\/correo-email.css">/);
        // Ni un `<style>` propio: la CSP de la suite no lo dejaría.
        expect(documento).not.toMatch(/<style/i);
        expect(documento).not.toMatch(/style="/i);
    });

    it("la CSP del correo bloquea las imágenes remotas hasta que se piden, y al pedirlas solo añade `https:`", () => {
        const sinPedir = cspDelCorreo();
        const pedidas = cspDelCorreo({ imagenes: true });
        expect(sinPedir).toMatch(/img-src data:/);
        expect(sinPedir).not.toMatch(/https:/);
        // Lo único que cambia al pulsar «mostrar imágenes» es el `img-src`, y lo único que añade es `https:`.
        expect(pedidas).toMatch(/img-src data: https:/);
        expect(pedidas.replace("data: https:", "data:")).toBe(sinPedir);
        // Ni `http:`, ni nada que no sean imágenes, ni scripts.
        for (const imagenes of [false, true]) {
            expect(cspDelCorreo({ imagenes })).not.toMatch(/http:|script-src|unsafe/);
        }
    });

    it("lo que da la API hoy (texto) se pinta escapado, sin que el texto se vuelva HTML", () => {
        const html = textoAHtml('<script>alert(1)</script>\nHola & adiós');
        expect(html).toBe('<div class="texto-plano">&lt;script&gt;alert(1)&lt;/script&gt;\nHola &amp; adiós</div>');
    });

    it("el documento tiene el texto cuando no hay HTML, y ninguno de los dos deja scripts", () => {
        const sinHtml = documentoDelMensaje({ texto: "<img src=x onerror=alert(1)>" }, { prefijo: "/correo" });
        expect(sinHtml.documento).not.toMatch(/<img/i);
        expect(sinHtml.documento).toMatch(/&lt;img/);

        const conHtml = documentoDelMensaje({ texto: "da igual", html: "<b>hola</b><script>mal()</script>" }, { prefijo: "/correo" });
        expect(conHtml.documento).toMatch(/<b>hola<\/b>/);
        expect(conHtml.documento).not.toMatch(/<script/i);
        expect(conHtml.documento).not.toMatch(/mal\(\)/);
    });

    it("lo citado se recoge: la frase de la cita y las líneas con `>`", () => {
        const texto = [
            "Hola:",
            "",
            "Te paso lo del lunes.",
            "",
            "El jueves, 26 de noviembre de 2026, 9:15, Ana Ejemplo escribió:",
            "> ¿Quedamos?",
            "> Yo llevo el informe."
        ].join("\n");
        const { principal, cita } = separarCita(texto);
        expect(principal).toContain("Te paso lo del lunes.");
        expect(principal).not.toContain("escribió");
        expect(cita).toContain("escribió");
        expect(cita).toContain("¿Quedamos?");
    });

    it("sin cita, todo es lo principal", () => {
        const { principal, cita } = separarCita("Solo esto.\nY esto.");
        expect(cita).toBe("");
        expect(principal).toBe("Solo esto.\nY esto.");
        expect(separarCita("").principal).toBe("");
    });

    it("una cita que empieza el correo no se come el mensaje", () => {
        const { principal, cita } = separarCita("> todo citado\n> y más");
        expect(principal).toContain("todo citado");
        expect(cita).toBe("");
    });
});
