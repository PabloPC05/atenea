// De punta a punta, en Chromium: la vista de lectura con lo que manda el servidor de la rama.
//
// Dos cosas que la web no puede inventarse y que llegan en el `leer` de la API (contrato §6, y lo trae `fase-1`):
//
//   · el cuerpo en **HTML** del correo, que se pinta saneado en su `iframe` (si no viniera, se pintaría el texto);
//   · si el correo está **destacado**, que hace falta cuando se abre por su enlace y no está en la lista que hay cargada (un
//     `ruta_web` que llega de fuera, una carpeta que no es la que se está viendo, una página que ya no está en pantalla).

import { expect, test } from "@playwright/test";

const INICIO = "/correo/";

test.describe("leer un correo", () => {
    test("el cuerpo en HTML que manda el servidor se pinta en el iframe", async ({ page }) => {
        await page.goto(`${INICIO}correo/c_presupuesto?c=recibidos`);
        await expect(page.getByRole("heading", { name: "Presupuesto del trimestre" })).toBeVisible();

        const documento = page.frameLocator("iframe[data-prueba='correo-iframe']");
        // Lo del HTML (y solo del HTML): si la web se quedara con el texto, esto no estaría.
        await expect(documento.locator("body")).toContainText("Lo que va en negrita solo está en el HTML");
        await expect(documento.locator("b")).toHaveText("negrita");
        // Y el texto del correo, también, que en este van los dos.
        await expect(documento.locator("body")).toContainText("Te paso el presupuesto del trimestre");
    });

    test("un correo destacado que no está en la lista abierta lo dice, y se puede quitar", async ({ page }) => {
        // `c_con_etiqueta` está en Recibidos y en Notas, y está destacado. Se abre con la lista de Enviados cargada: el correo no
        // está en ella, así que lo único que puede decir que está destacado es el `leer` de la API.
        await page.goto(`${INICIO}correo/c_con_etiqueta?c=enviados`);
        await expect(page.getByRole("heading", { name: "Recibo del gimnasio" })).toBeVisible();

        const lectura = page.locator(".lectura");
        const quitar = lectura.getByRole("button", { name: "Quitar destacado" });
        await expect(quitar).toBeVisible();
        await expect(quitar).toHaveAttribute("aria-pressed", "true");

        await quitar.click();
        await expect(page.getByRole("status")).toContainText("Ya no está destacado");
        await expect(lectura.getByRole("button", { name: "Destacar", exact: true })).toHaveAttribute("aria-pressed", "false");
    });
});
