// De punta a punta: la sesión la lleva la puerta, y cuando deja de valer (un 401) la web no se queda en blanco ni enseña datos
// viejos: lo dice y manda a entrar por la puerta. La puerta de juguete sabe ponerse en «sin sesión» y volver (`/pruebas/…`).

import { expect, test } from "@playwright/test";

const INICIO = "/correo/";

test.describe("sesión", () => {
    test.afterEach(async ({ request }) => {
        // Se deja la puerta de juguete como estaba, pase lo que pase.
        await request.post("/pruebas/con-sesion");
    });

    test("con la sesión caducada, el aviso y el camino a la puerta", async ({ page, request }) => {
        await page.goto(INICIO);
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();

        // La puerta deja de dar la sesión por buena y la web pide algo: 401.
        await request.post("/pruebas/sin-sesion");
        await page.getByRole("link", { name: /Enviados/ }).click();

        await expect(page.getByRole("heading", { name: "Hace falta volver a entrar" })).toBeVisible();
        await expect(page.getByText("La sesión de esta instalación ya no vale")).toBeVisible();
        // El camino es la puerta, en el mismo sitio (nunca un dominio escrito a mano).
        await expect(page.getByRole("link", { name: "Entrar por la puerta" })).toHaveAttribute("href", "/");
    });

    test("cuando la sesión vuelve, la bandeja vuelve con ella", async ({ page, request }) => {
        await page.goto(INICIO);
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();

        await request.post("/pruebas/sin-sesion");
        await page.getByRole("link", { name: /Enviados/ }).click();
        await expect(page.getByRole("heading", { name: "Hace falta volver a entrar" })).toBeVisible();

        await request.post("/pruebas/con-sesion");
        await page.goto(INICIO);
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();
        await expect(page.getByRole("link", { name: /Presupuesto del trimestre/ })).toBeVisible();
    });
});
