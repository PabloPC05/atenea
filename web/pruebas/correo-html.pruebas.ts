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

    it("no deja marcos, ni formularios, ni estilos del correo", () => {
        const { html } = sanearCorreo(MALICIOSO);
        expect(html).not.toMatch(/<iframe/i);
        expect(html).not.toMatch(/<form/i);
        expect(html).not.toMatch(/<input/i);
        expect(html).not.toMatch(/<style/i);
        expect(html).not.toMatch(/<button/i);
        expect(html).not.toMatch(/style="/i);
    });

    it("sin «mostrar imágenes», ninguna imagen remota tiene `src` (no se avisa a nadie al abrirlo)", () => {
        const saneado = sanearCorreo(MALICIOSO);
        expect(saneado.imagenesOcultas).toBe(1);
        expect(saneado.html).not.toMatch(/avisar\.example/);
        expect(saneado.html).toMatch(/data-imagen="oculta"/);
        // El texto alternativo no se pierde: se ve que ahí había algo.
        expect(saneado.html).toMatch(/logotipo/);
    });

    it("con «mostrar imágenes», solo se dejan las `http(s)`", () => {
        const saneado = sanearCorreo(MALICIOSO, { imagenes: true });
        expect(saneado.html).toMatch(/src="https:\/\/avisar\.example\/pixel\.gif"/);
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
        // Una imagen solo `http(s)`.
        expect(enlaceAdmitido("mailto:ana@ejemplo.com", { imagenes: true })).toBe(false);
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
        expect(documento).toMatch(/<link rel="stylesheet" href="\/correo\/correo-email.css">/);
        // Ni un `<style>` propio: la CSP de la suite no lo dejaría.
        expect(documento).not.toMatch(/<style/i);
        expect(documento).not.toMatch(/style="/i);
    });

    it("la CSP del correo pide las imágenes cuando se piden, y nunca scripts", () => {
        expect(cspDelCorreo()).not.toMatch(/img-src https:/);
        expect(cspDelCorreo({ imagenes: true })).toMatch(/img-src https: data:/);
        for (const imagenes of [false, true]) {
            expect(cspDelCorreo({ imagenes })).not.toMatch(/script-src|unsafe/);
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
