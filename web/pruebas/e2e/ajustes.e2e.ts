// De punta a punta: los ajustes. Los envíos sin confirmar (que no hay), y una regla de las de verdad: crearla, editarla, aplicarla y
// borrarla. La regla que se crea no casa con nada (el asunto es inventado): así la prueba no mueve el correo de las demás.

import { expect, test } from "@playwright/test";

const INICIO = "/correo/";

test.describe("ajustes", () => {
    test("sin envíos sin confirmar se dice, y no hay nada que descartar", async ({ page }) => {
        await page.goto(`${INICIO}ajustes`);
        await expect(page.getByRole("heading", { name: "Ajustes" })).toBeVisible();
        await expect(page.getByText("Ninguno: todo lo que se envió, se sabe.")).toBeVisible();
        await expect(page.getByRole("button", { name: /Descartar los avisos/ })).toHaveCount(0);
    });

    test("crear una regla, verla en la tabla, editarla, aplicarla y borrarla", async ({ page }) => {
        await page.goto(`${INICIO}ajustes`);
        await expect(page.getByRole("heading", { name: "Nueva regla" })).toBeVisible();

        await page.getByLabel("Nombre").fill("Del boletín inventado");
        await page.getByLabel("Asunto").fill("no hay ningún correo así");
        await page.getByLabel("Mover a").fill("archivo");
        await page.getByRole("button", { name: "Crear la regla" }).click();
        await expect(page.getByText("Regla creada")).toBeVisible();

        const fila = page.getByRole("row").filter({ hasText: "Del boletín inventado" });
        await expect(fila).toBeVisible();
        await expect(fila).toContainText("asunto = no hay ningún correo así");
        await expect(fila).toContainText("mover: archivo");

        // Editar: el formulario se rellena con la regla y el botón pasa a «Guardar los cambios».
        await fila.getByRole("button", { name: "Editar" }).click();
        await expect(page.getByRole("heading", { name: "Editar «Del boletín inventado»" })).toBeVisible();
        await page.getByLabel("Nombre").fill("Del boletín inventado (2)");
        await page.getByRole("button", { name: "Guardar los cambios" }).click();
        await expect(page.getByText("Regla guardada")).toBeVisible();
        await expect(page.getByRole("row").filter({ hasText: "Del boletín inventado (2)" })).toBeVisible();

        // Aplicar: como no casa con ninguno, lo dice con un cero. Y no mueve nada de la bandeja.
        await page.getByRole("row").filter({ hasText: "Del boletín inventado (2)" }).getByRole("button", { name: "Aplicar" }).click();
        await expect(page.getByText(/Regla aplicada: \d+ correos/)).toBeVisible();
        await expect(page.getByText("Regla aplicada: 0 correos")).toBeVisible();

        // Y se borra: la tabla se queda sin ella.
        await page.getByRole("row").filter({ hasText: "Del boletín inventado (2)" }).getByRole("button", { name: "Borrar" }).click();
        await expect(page.getByText("Regla borrada")).toBeVisible();
        await expect(page.getByText("Todavía no hay reglas.")).toBeVisible();
    });

    test("una regla a medias se rechaza y se dice qué falta", async ({ page }) => {
        await page.goto(`${INICIO}ajustes`);
        await page.getByLabel("Nombre").fill("Sin nada dentro");
        await page.getByRole("button", { name: "Crear la regla" }).click();
        // El servidor contesta con lo que falta (§5): la web lo enseña tal cual.
        await expect(page.locator(".aviso--error")).toContainText("al menos una condición");
    });
});
