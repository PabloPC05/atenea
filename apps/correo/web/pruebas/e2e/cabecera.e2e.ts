// De punta a punta: la cabecera común de la suite. El logo lleva a la puerta y, si la puerta dice que hay más apps con web
// (`auth/sesion`, campo `apps`), hay un salto a cada una; con una sola app, no hay nada (ni hueco).

import { expect, test } from "@playwright/test";

const INICIO = "/correo/";

test.describe("la cabecera común", () => {
    test("con Archivos instalado: el logo va a la puerta y hay un salto a Archivos", async ({ page }) => {
        const pedidos: string[] = [];
        await page.route("**/auth/sesion", async (ruta) => {
            pedidos.push(ruta.request().url());
            await ruta.fulfill({
                json: { necesitaConfigurar: false, sesion: { id: "s" }, apps: [{ nombre: "correo", titulo: "Correo", ruta: "/correo/" }, { nombre: "archivos", titulo: "Archivos", ruta: "/archivos/" }] }
            });
        });
        await page.goto(INICIO);
        const apps = page.getByRole("navigation", { name: "Otras apps de Atenea" });
        await expect(apps.getByRole("link", { name: "Archivos" })).toHaveAttribute("href", "/archivos/");
        await expect(page.getByRole("link", { name: /Atenea: ir a la portada/ })).toHaveAttribute("href", "/");
        expect(pedidos.length).toBeGreaterThan(0);
        expect(new URL(pedidos[0] as string).pathname).toBe("/auth/sesion");
    });

    test("con una sola app (o sin que la puerta diga nada): sin salto y sin hueco", async ({ page }) => {
        await page.route("**/auth/sesion", (ruta) => ruta.fulfill({ json: { sesion: { id: "s" }, apps: [{ nombre: "correo", titulo: "Correo", ruta: "/correo/" }] } }));
        await page.goto(INICIO);
        await expect(page.getByRole("link", { name: /Atenea: ir a la portada/ })).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Otras apps de Atenea" })).toHaveCount(0);
    });

    test("una respuesta rara de la puerta no rompe nada ni mete un enlace de fuera", async ({ page }) => {
        await page.route("**/auth/sesion", (ruta) => ruta.fulfill({ json: { apps: [{ nombre: "x", titulo: "Mala", ruta: "https://otro.example/" }, { nombre: "y", titulo: "Peor", ruta: "javascript:alert(1)" }] } }));
        await page.goto(INICIO);
        await expect(page.getByRole("link", { name: /Atenea: ir a la portada/ })).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Otras apps de Atenea" })).toHaveCount(0);
        await expect(page.locator("a[href^='javascript:'], a[href*='otro.example']")).toHaveCount(0);
    });
});
