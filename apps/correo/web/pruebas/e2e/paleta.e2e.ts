// De punta a punta: la paleta de comandos. Abre con Ctrl+K, enfoca el filtro, filtra, se mueve con flechas, navega con Intro,
// cierra con Escape devolviendo el foco, no ofrece acciones destructivas y no se mete en medio al redactar.

import { expect, test } from "@playwright/test";

const INICIO = "/correo/";

test.describe("la paleta de comandos", () => {
    test("Ctrl+K la abre, filtra, recorre con flechas, navega con Intro y cierra con Escape devolviendo el foco", async ({ page }) => {
        await page.goto(INICIO);
        const recibidos = page.getByRole("navigation", { name: "Carpetas" }).getByRole("link", { name: /Recibidos/ });
        await expect(recibidos).toBeVisible();
        await recibidos.focus();
        await page.keyboard.press("Control+K");

        const dialogo = page.getByRole("dialog", { name: "Paleta de comandos" });
        await expect(dialogo).toBeVisible();
        const campo = page.getByRole("combobox", { name: "Filtrar comandos" });
        await expect(campo).toBeFocused();

        // Filtrar y moverse por las opciones.
        await campo.fill("ir a");
        const opciones = dialogo.getByRole("option");
        await expect(opciones.first()).toHaveAttribute("aria-selected", "true");
        await page.keyboard.press("ArrowDown");
        await expect(opciones.nth(1)).toHaveAttribute("aria-selected", "true");
        await expect(opciones.nth(1)).toContainText("Destacados");
        await page.keyboard.press("ArrowUp");
        await expect(opciones.first()).toHaveAttribute("aria-selected", "true");

        // Escape cierra y devuelve el foco al enlace desde el que se abrió.
        await page.keyboard.press("Escape");
        await expect(dialogo).toHaveCount(0);
        await expect(recibidos).toBeFocused();

        // Otra vez: filtrar y abrir con Intro.
        await page.keyboard.press("Control+K");
        await expect(page.getByRole("combobox", { name: "Filtrar comandos" })).toBeFocused();
        await page.getByRole("combobox", { name: "Filtrar comandos" }).fill("enviad");
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(/\/correo\/c\/enviados$/);
        await expect(page.getByRole("heading", { name: "Enviados" })).toBeVisible();
        await expect(page.getByRole("dialog", { name: "Paleta de comandos" })).toHaveCount(0);
    });

    test("regresión: clic en el título no deja el foco en BODY; Tab y Mayús+Tab se quedan dentro y Escape lo restaura", async ({ page }) => {
        await page.goto(INICIO);
        const recibidos = page.getByRole("navigation", { name: "Carpetas" }).getByRole("link", { name: /Recibidos/ });
        await expect(recibidos).toBeVisible();
        await recibidos.focus();
        await page.keyboard.press("Control+K");

        const dialogo = page.getByRole("dialog", { name: "Paleta de comandos" });
        const campo = page.getByRole("combobox", { name: "Filtrar comandos" });
        await expect(dialogo).toBeVisible();
        await expect(campo).toBeFocused();

        // Clic en el título no interactivo: el foco sigue dentro del modal (no en BODY).
        await dialogo.getByRole("heading", { name: "Paleta de comandos" }).click();
        await expect(campo).toBeFocused();
        expect(await page.evaluate(() => document.querySelector('[role="dialog"]')?.contains(document.activeElement))).toBe(true);

        // Tab y Mayús+Tab no salen al fondo.
        await page.keyboard.press("Shift+Tab");
        await expect(campo).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(campo).toBeFocused();

        // Se puede seguir escribiendo; Escape cierra y devuelve el foco al enlace original.
        await page.keyboard.type("ir a");
        await expect(campo).toHaveValue("ir a");
        await page.keyboard.press("Escape");
        await expect(dialogo).toHaveCount(0);
        await expect(recibidos).toBeFocused();

        // La interacción con opciones por clic sigue funcionando.
        await page.keyboard.press("Control+K");
        await expect(page.getByRole("combobox", { name: "Filtrar comandos" })).toBeFocused();
        await page.getByRole("combobox", { name: "Filtrar comandos" }).fill("enviad");
        await page.getByRole("dialog", { name: "Paleta de comandos" }).getByRole("option", { name: /Enviados/ }).click();
        await expect(page).toHaveURL(/\/correo\/c\/enviados$/);
        await expect(page.getByRole("dialog", { name: "Paleta de comandos" })).toHaveCount(0);
    });

    test("sin acciones destructivas: no hay comando para archivar, borrar ni enviar", async ({ page }) => {
        await page.goto(INICIO);
        await page.getByRole("heading", { name: "Recibidos" }).click();
        await page.keyboard.press("Control+K");
        const campo = page.getByRole("combobox", { name: "Filtrar comandos" });
        await campo.fill("papelera");
        await expect(page.getByRole("option")).toHaveCount(0);
        await campo.fill("archivar");
        await expect(page.getByRole("option")).toHaveCount(0);
        await campo.fill("eliminar");
        await expect(page.getByRole("option")).toHaveCount(0);
        await campo.fill("enviar");
        await expect(page.getByRole("option")).toHaveCount(0);
        await page.keyboard.press("Escape");
    });

    test("al redactar no interfiere: Ctrl+K en los campos no abre la paleta ni cambia el texto", async ({ page }) => {
        await page.goto(`${INICIO}escribir`);
        await expect(page.getByRole("heading", { name: "Escribir" })).toBeVisible();
        const mensaje = page.getByLabel("Mensaje");
        await mensaje.fill("Hola, Ana");
        await mensaje.focus();
        await page.keyboard.press("Control+K");
        await expect(page.getByRole("dialog", { name: "Paleta de comandos" })).toHaveCount(0);
        await expect(mensaje).toHaveValue("Hola, Ana");
        await expect(mensaje).toBeFocused();
    });
});
