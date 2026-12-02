// De punta a punta: la bandeja unificada, la lista, la lectura (con su `iframe` y su cita) y los atajos.
//
// Todo contra el servidor de la app de la rama, detrás de una puerta de juguete (127.0.0.1). Chromium: el que ya hay.

import { expect, test } from "@playwright/test";

const INICIO = "/correo/";

test.describe("la bandeja", () => {
    test("la unificada enseña los correos de las dos cuentas, con su color y sus no leídos", async ({ page }) => {
        await page.goto(INICIO);
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();

        // Un correo de cada cuenta, con el nombre corto de la cuenta a la derecha.
        await expect(page.getByRole("link", { name: /Presupuesto del trimestre/ })).toBeVisible();
        await expect(page.getByRole("link", { name: /Notas de la reunión/ })).toBeVisible();
        const filaBea = page.locator("li.lista__fila", { hasText: "Notas de la reunión" });
        await expect(filaBea.locator(".lista__cuentaNombre")).toHaveText("bea");

        // Los no leídos, marcados (la clase que los pone en negrita y con la raya del color).
        const filaSinLeer = page.locator("li.lista__fila", { hasText: "Presupuesto del trimestre" });
        await expect(filaSinLeer.locator("a.lista__enlace--noLeido")).toBeVisible();
        // Y con su adjunto.
        await expect(filaSinLeer.getByLabel("con 1 adjuntos")).toBeVisible();
    });

    test("el lateral dice cuántos sin leer hay, en la bandeja y en cada cuenta", async ({ page }) => {
        await page.goto(INICIO);
        const recibidos = page.getByRole("navigation", { name: "Carpetas" }).getByRole("link", { name: /Recibidos/ });
        // 3 sin leer en una cuenta y 1 en la otra: 4 en la bandeja de todas.
        await expect(recibidos).toContainText("4");
        // Las cuentas, con su nombre y su no leído propio.
        await expect(page.getByRole("link", { name: "ana", exact: true })).toBeVisible();
        await expect(page.getByRole("link", { name: "bea", exact: true })).toBeVisible();
        await expect(page.getByRole("link", { name: "ana", exact: true }).locator("..")).toContainText("3");
        await expect(page.getByRole("link", { name: "bea", exact: true }).locator("..")).toContainText("1");
    });

    test("abrir un correo: la conversación entera y la cita con su botón de copiar", async ({ page }) => {
        await page.goto(INICIO);
        await page.getByRole("link", { name: /Presupuesto del trimestre/ }).click();

        await expect(page).toHaveURL(/\/correo\/correo\/c_presupuesto\?c=recibidos/);
        await expect(page.getByRole("heading", { name: "Presupuesto del trimestre" })).toBeVisible();

        // El cuerpo va en un iframe con `sandbox` y sin permiso para ejecutar ni para tocar la ventana.
        const marco = page.locator("iframe[data-prueba='correo-iframe']");
        await expect(marco).toHaveAttribute("sandbox", "");
        const documento = page.frameLocator("iframe[data-prueba='correo-iframe']");
        await expect(documento.locator("body")).toContainText("Te paso el presupuesto del trimestre");

        // La cita del contrato (§6), con su botón.
        await expect(page.locator(".cita-id code")).toContainText("[correo: c_presupuesto · 2026-11-26 · «Presupuesto del trimestre»]");
        await page.getByRole("button", { name: "Copiar cita" }).click();
        await expect(page.getByRole("button", { name: "Copiada" })).toBeVisible();

        // Los adjuntos, para descargar.
        await expect(page.getByRole("button", { name: "Descargar" })).toBeVisible();
    });

    test("una conversación: los dos mensajes, en orden, y lo citado recogido", async ({ page }) => {
        await page.goto(`${INICIO}correo/c_conversacion_2`);
        await expect(page.getByRole("link", { name: "Recibidos" })).toBeVisible();
        await expect(page.locator(".mensaje")).toHaveCount(2);
        // El segundo mensaje (el abierto) trae su cita plegada.
        await expect(page.getByText(/Mostrar lo citado/)).toBeVisible();
        await page.getByText(/Mostrar lo citado/).click();
        await expect(page.locator(".cita pre")).toContainText("¿Comemos el viernes?");
        // Y el primero se puede abrir desde su cabecera.
        await expect(page.getByRole("button", { name: "Abrir" })).toBeVisible();
    });

    test("un enlace directo (recargar un correo) funciona: la URL manda", async ({ page }) => {
        await page.goto(`${INICIO}correo/c_con_etiqueta?c=recibidos`);
        await expect(page.getByRole("heading", { name: "Recibo del gimnasio" })).toBeVisible();
        await page.reload();
        await expect(page.getByRole("heading", { name: "Recibo del gimnasio" })).toBeVisible();
        await expect(page.getByRole("link", { name: /Recibo del gimnasio/ })).toHaveClass(/lista__enlace/);
    });

    test("recargar la vista de una cuenta (y un correo con su consulta) no da 404", async ({ page }) => {
        // La dirección de una cuenta acaba en `.com` y la puerta manda la ruta con su consulta: el servidor la tomaba por un
        // archivo y contestaba 404 (auditoría del PR #3, punto 1).
        await page.goto(`${INICIO}cuenta/ana%40ejemplo.com`);
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();
        await expect(page.locator(".barra__cuenta")).toHaveText("ana@ejemplo.com");
        await page.reload();
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();
        await expect(page.getByRole("link", { name: /Presupuesto del trimestre/ })).toBeVisible();

        // Y un correo abierto desde esa vista, con su `cta=` en la consulta.
        await page.goto(`${INICIO}correo/c_presupuesto?c=recibidos&cta=ana%40ejemplo.com`);
        await expect(page.getByRole("heading", { name: "Presupuesto del trimestre" })).toBeVisible();
        await page.reload();
        await expect(page.getByRole("heading", { name: "Presupuesto del trimestre" })).toBeVisible();
    });

    test("cada bandeja tiene su URL: Enviados, la etiqueta y la de una cuenta", async ({ page }) => {
        await page.goto(INICIO);
        await page.getByRole("navigation", { name: "Carpetas" }).getByRole("link", { name: /^Enviados/ }).click();
        await expect(page).toHaveURL(/\/correo\/c\/enviados$/);
        await expect(page.getByRole("heading", { name: "Enviados" })).toBeVisible();
        await expect(page.getByText("No hay correos aquí")).toBeVisible();

        // La etiqueta de la cuenta (desplegando la cuenta).
        await page.getByRole("button", { name: /Desplegar las carpetas de ana@ejemplo.com/ }).click();
        await page.getByRole("link", { name: /^Notas/ }).click();
        await expect(page).toHaveURL(/\/correo\/cuenta\/ana%40ejemplo\.com\/etiqueta\/Notas$/);
        await expect(page.getByRole("link", { name: /Recibo del gimnasio/ })).toBeVisible();
    });

    test("la paginación al bajar y el botón de más correos", async ({ page }) => {
        await page.goto(INICIO);
        await expect(page.getByRole("link", { name: /Presupuesto del trimestre/ })).toBeVisible();
        const cuantos = page.locator(".barra__cuantos");
        await expect(cuantos).toHaveText(/50\+ correos/);
        await page.getByRole("button", { name: "Más correos" }).click();
        // La segunda página trae el resto: hay más de 50 y ya no queda botón.
        await expect(page.getByRole("button", { name: "Más correos" })).toHaveCount(0);
        expect(await page.locator("li.lista__fila").count()).toBeGreaterThan(50);
    });

    test("selección múltiple y acciones en bloque", async ({ page }) => {
        await page.goto(INICIO);
        await page.getByLabel("Seleccionar «Presupuesto del trimestre»").check();
        await page.getByLabel("Seleccionar «Comida del viernes»").check();
        await expect(page.getByText("2 seleccionados")).toBeVisible();

        await page.getByRole("toolbar").getByRole("button", { name: "Destacar" }).click();
        await expect(page.locator(".aviso").first()).toContainText("2 correos: destacados");
        // La selección se limpia sola después de hacerlo.
        await expect(page.getByText("2 seleccionados")).toHaveCount(0);
        // Y la estrella queda encendida en la lista.
        const fila = page.locator("li.lista__fila", { hasText: "Presupuesto del trimestre" });
        await expect(fila.getByRole("button", { name: "Quitar destacado" })).toBeVisible();
    });

    test("los atajos: j y k, x para seleccionar, Intro para abrir y ? para la ayuda", async ({ page }) => {
        await page.goto(INICIO);
        await expect(page.getByRole("link", { name: /Presupuesto del trimestre/ })).toBeVisible();

        await page.keyboard.press("j");
        await expect(page.locator('[data-foco="true"]')).toHaveAttribute("data-id", "c_presupuesto");
        await page.keyboard.press("x");
        await expect(page.getByText("1 seleccionado")).toBeVisible();
        await page.keyboard.press("x");
        await expect(page.getByText("1 seleccionado")).toHaveCount(0);

        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(/c_presupuesto/);
        await expect(page.getByRole("heading", { name: "Presupuesto del trimestre" })).toBeVisible();

        // `Esc` vuelve a la lista, y `?` abre la ayuda.
        await page.keyboard.press("Escape");
        await expect(page).toHaveURL(new RegExp(`${INICIO}$`));
        await page.keyboard.press("?");
        await expect(page.getByRole("dialog", { name: "Atajos de teclado" })).toBeVisible();
        await expect(page.getByRole("dialog").getByText("Responder al correo abierto")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
    });

    test("buscar en todo el correo, con su URL, y abrir lo encontrado", async ({ page }) => {
        await page.goto(INICIO);
        // Se pulsa algo primero: con la página recién abierta, el teclado no tiene dónde ir.
        await page.getByRole("heading", { name: "Recibidos" }).click();
        await page.keyboard.press("/");
        await expect(page.getByRole("searchbox", { name: /Buscar en todo el correo/ })).toBeFocused();
        await page.getByRole("searchbox", { name: /Buscar en todo el correo/ }).fill("gimnasio");
        await page.getByRole("searchbox", { name: /Buscar en todo el correo/ }).press("Enter");

        await expect(page).toHaveURL(/\/correo\/buscar\?q=gimnasio/);
        await expect(page.getByRole("heading", { name: "Buscar" })).toBeVisible();
        await expect(page.getByRole("link", { name: /Recibo del gimnasio/ })).toBeVisible();
        await page.getByRole("link", { name: /Recibo del gimnasio/ }).click();
        await expect(page.getByRole("heading", { name: "Recibo del gimnasio" })).toBeVisible();
    });

    test("un correo con texto peligroso no ejecuta nada ni avisa a nadie", async ({ page }) => {
        // Se vacía lo que haya apuntado la puerta y se abre el correo que lo intenta.
        await page.request.delete("/pruebas/peticiones");
        let avisoDeDialogo = false;
        page.on("dialog", async (dialogo) => {
            avisoDeDialogo = true;
            await dialogo.dismiss();
        });

        await page.goto(`${INICIO}correo/c_peligroso`);
        await expect(page.getByRole("heading", { name: /quiere ejecutar cosas/ })).toBeVisible();

        // Nada ha ejecutado nada.
        expect(avisoDeDialogo).toBe(false);
        expect(await page.evaluate(() => (window as unknown as { __ataca?: boolean }).__ataca ?? false)).toBe(false);
        // Y el rastreador del correo no ha recibido ni una petición.
        const peticiones = (await (await page.request.get("/pruebas/peticiones")).json()) as { ruta: string }[];
        expect(peticiones.filter((p) => p.ruta.includes("rastreador"))).toEqual([]);
        // El texto se lee, pero escapado (no se convierte en HTML).
        const documento = page.frameLocator("iframe[data-prueba='correo-iframe']");
        await expect(documento.locator("body")).toContainText("<script>");
        await expect(documento.locator("script")).toHaveCount(0);
        await expect(documento.locator("img")).toHaveCount(0);
    });

    test("el móvil: se ve el lateral, la lista y, al abrir, el correo con su vuelta", async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(INICIO);
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();
        // En el móvil, la lectura ocupa la pantalla cuando hay un correo abierto: la lista se esconde.
        await page.getByRole("link", { name: /Presupuesto del trimestre/ }).click();
        await expect(page.getByRole("heading", { name: "Presupuesto del trimestre" })).toBeVisible();
        await expect(page.locator(".centro")).toBeHidden();
        await page.goBack();
        await expect(page.locator(".centro")).toBeVisible();
    });
});
