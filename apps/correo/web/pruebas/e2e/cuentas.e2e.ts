// De punta a punta: la pantalla de cuentas. Que se vean las de la instalación, probar una, dar una de alta con un preset y quitarla
// (sin tocar su buzón: lo dice el aviso). Nada sale de 127.0.0.1: los conectores son los de juguete.

import { expect, test } from "@playwright/test";

const INICIO = "/correo/";

test.describe("cuentas", () => {
    test("la lista: las de la instalación, con su tipo y su estado", async ({ page }) => {
        await page.goto(`${INICIO}cuentas`);
        await expect(page.getByRole("heading", { name: "Cuentas" })).toBeVisible();
        await expect(page.getByText("2 cuentas")).toBeVisible();
        await expect(page.locator(".tarjeta").filter({ hasText: "ana@ejemplo.com" })).toBeVisible();
        await expect(page.locator(".tarjeta").filter({ hasText: "bea@ejemplo.com" })).toBeVisible();
    });

    test("probar una cuenta cuenta cómo fue, en la misma tarjeta", async ({ page }) => {
        await page.goto(`${INICIO}cuentas`);
        const tarjeta = page.locator(".tarjeta").filter({ hasText: "ana@ejemplo.com" });
        await tarjeta.getByRole("button", { name: "Probar" }).click();
        // El juguete contesta que sí: la frase empieza por «Prueba:» y no se queda en «probando…».
        await expect(tarjeta.getByText(/^Prueba: (bien|mal)/)).toBeVisible();
    });

    test("dar una de alta con el preset de iCloud, y quitarla después", async ({ page }) => {
        await page.goto(`${INICIO}cuentas`);

        await page.getByLabel("Correo", { exact: true }).fill("nueva@ejemplo.com");
        await page.getByLabel("Servidores").selectOption("icloud");
        // Con preset no se piden servidores a mano; sí la contraseña de aplicación.
        await expect(page.getByLabel("IMAP (servidor)")).toHaveCount(0);
        await page.getByLabel("Contraseña de aplicación").fill("no-es-una-contraseña-de-verdad");
        await page.getByRole("button", { name: "Dar de alta" }).click();

        await expect(page.getByText("Cuenta dada de alta")).toBeVisible();
        await expect(page.getByText("3 cuentas")).toBeVisible();
        const nueva = page.locator(".tarjeta").filter({ hasText: "nueva@ejemplo.com" });
        await expect(nueva).toBeVisible();
        // El alta no deja la contraseña a la vista en ninguna parte.
        await expect(page.getByText("no-es-una-contraseña-de-verdad")).toHaveCount(0);

        // Y se quita: primero pregunta, y el aviso dice que su buzón no se toca.
        await nueva.getByRole("button", { name: "Dar de baja" }).click();
        await expect(nueva.getByRole("button", { name: "Sí, quitar la cuenta" })).toBeVisible();
        await nueva.getByRole("button", { name: "No" }).click();
        await expect(nueva.getByRole("button", { name: "Sí, quitar la cuenta" })).toHaveCount(0);

        await nueva.getByRole("button", { name: "Dar de baja" }).click();
        await nueva.getByRole("button", { name: "Sí, quitar la cuenta" }).click();
        await expect(page.getByText("Cuenta quitada de esta instalación (su buzón no se toca)")).toBeVisible();
        await expect(page.getByText("2 cuentas")).toBeVisible();
        await expect(page.locator(".tarjeta").filter({ hasText: "nueva@ejemplo.com" })).toHaveCount(0);
    });
});
