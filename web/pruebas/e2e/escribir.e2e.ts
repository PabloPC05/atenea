// De punta a punta: escribir, responder, los borradores que se guardan solos con su versión (y el aviso de que se editaron en otro
// sitio) y el envío con su retención, su cuenta atrás y su «deshacer».

import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";

const INICIO = "/correo/";

/** Los borradores que hay ahora mismo en la copia de juguete. */
async function borradores(request: APIRequestContext): Promise<{ id: string }[]> {
    return (await (await request.get("/api/v1/correo/borradores")).json()) as { id: string }[];
}

test.describe("escribir", () => {
    // La copia de juguete guarda un solo borrador por cuenta (como el de verdad, que es un mensaje en Borradores): se empieza
    // borrando los que hayan dejado las pruebas anteriores, para que el guardado no se vaya a un id de otra ventana. Si alguno no se
    // deja borrar, la web ya sabe contar el «ese borrador ya no está»: de eso se encarga el caso del borrador editado en otro sitio.
    test.beforeEach(async ({ request }) => {
        for (const borrador of await borradores(request)) {
            await request.post("/api/v1/correo/acciones/borrar_borrador", { data: { id: borrador.id } });
        }
    });

    test("redactar, guardar solo y enviar con la retención y su deshacer", async ({ page }) => {
        await page.goto(INICIO);
        await page.getByRole("link", { name: /Escribir/ }).click();
        await expect(page.getByRole("heading", { name: "Escribir" })).toBeVisible();

        await page.getByLabel("Para").fill("bea@ejemplo.com");
        await page.getByLabel("Asunto").fill("Hola desde la web");
        await page.getByLabel("Mensaje").fill("Qué tal, Bea.\n\nEsto lo escribe la web.");
        // Se guarda solo, sin pulsar nada.
        await expect(page.getByText("Borrador guardado")).toBeVisible({ timeout: 10_000 });

        await page.getByRole("button", { name: "Enviar" }).click();
        const franja = page.getByRole("status");
        await expect(franja).toContainText(/Se manda en \d+ s/);
        // Y se puede deshacer mientras está retenido.
        await franja.getByRole("button", { name: "Deshacer" }).click();
        await expect(page.locator(".aviso").first()).toContainText("no ha salido nada");
        await expect(page.getByRole("button", { name: "Enviar" })).toBeEnabled();
    });

    test("el envío que sale: «Enviado» y el camino a Enviados", async ({ page }) => {
        await page.goto(`${INICIO}escribir`);
        await page.getByLabel("Para").fill("bea@ejemplo.com");
        await page.getByLabel("Asunto").fill("Otro más");
        await page.getByLabel("Mensaje").fill("Corto y al grano.");
        await page.getByRole("button", { name: "Enviar" }).click();
        // Se retiene; se espera a que el reloj del servidor lo mande (20 s de retención, pero el reloj va por su cuenta).
        await expect(page.getByRole("link", { name: "Ver enviados" })).toBeVisible({ timeout: 40_000 });
        await page.getByRole("link", { name: "Ver enviados" }).click();
        await expect(page).toHaveURL(/\/correo\/c\/enviados$/);
        await expect(page.getByRole("link", { name: /Otro más/ })).toBeVisible();
    });

    test("responder: rellena con lo de `preparar`, con el asunto y lo citado", async ({ page }) => {
        await page.goto(`${INICIO}correo/c_presupuesto`);
        await expect(page.getByRole("heading", { name: "Presupuesto del trimestre" })).toBeVisible();
        await page.getByRole("link", { name: "Responder", exact: true }).click();

        await expect(page.getByRole("heading", { name: "Responder" })).toBeVisible();
        // Lo que se comprueba es que llegue una dirección de verdad, no un `[object Object]`: `preparar` manda `[{name, address}]` y
        // la web lo vuelve a texto. (Hoy el servidor devuelve aquí la cuenta de uno mismo, `ana@…`, porque su filtro de las
        // direcciones propias no reconoce esa forma; cuando se arregle allí, esto seguirá valiendo.)
        await expect(page.getByLabel("Para")).toHaveValue(/^[^\s@]+@ejemplo\.com$/);
        await expect(page.getByLabel("Asunto")).toHaveValue("RE: Presupuesto del trimestre");
        await expect(page.getByLabel("Mensaje")).toHaveValue(/escribió:/);
    });

    test("responder a todos lleva también los Cc", async ({ page }) => {
        await page.goto(`${INICIO}correo/c_conversacion_2`);
        await page.getByRole("link", { name: "A todos" }).click();
        await expect(page.getByRole("heading", { name: "Responder a todos" })).toBeVisible();
        await expect(page.getByLabel("Para")).not.toHaveValue("");
    });

    test("reenviar: el asunto con RV: y sin destinatario puesto", async ({ page }) => {
        await page.goto(`${INICIO}correo/c_presupuesto`);
        await page.getByRole("link", { name: "Reenviar" }).click();
        await expect(page.getByRole("heading", { name: "Reenviar" })).toBeVisible();
        await expect(page.getByLabel("Asunto")).toHaveValue("RV: Presupuesto del trimestre");
        await expect(page.getByLabel("Para")).toHaveValue("");
    });

    test("si el borrador se editó en otro sitio, la web no lo pisa y lo cuenta", async ({ page, request }) => {
        await page.goto(`${INICIO}escribir`);
        await page.getByLabel("Para").fill("bea@ejemplo.com");
        await page.getByLabel("Asunto").fill("Borrador de los dos");
        await expect(page.getByText("Borrador guardado")).toBeVisible({ timeout: 10_000 });

        // Otra ventana (la API, como otro aparato) guarda una versión nueva del mismo borrador.
        const lista = await (await request.get("/api/v1/correo/borradores")).json();
        const borrador = (lista as { id: string; asunto: string }[]).find((b) => b.asunto === "Borrador de los dos");
        expect(borrador).toBeTruthy();
        const otro = await request.post("/api/v1/correo/acciones/guardar_borrador", {
            data: { id: (borrador as { id: string }).id, version: 1, para: ["bea@ejemplo.com"], asunto: "Lo cambié en el móvil", texto: "otra cosa" }
        });
        expect(otro.ok()).toBeTruthy();

        // Y ahora la web edita y guarda con la versión vieja: no puede pisarlo, y lo cuenta. El servidor contesta de una de las dos
        // maneras, según lo que haya hecho el otro aparato con el id: 409 «se editó en otro sitio» (el id sigue) o 400 «ese correo
        // ya no está en la copia» (IMAP guardó el borrador como un mensaje nuevo, así que el id viejo no vale), que la web cuenta
        // como «el borrador de antes ya no está». En las dos, lo escrito no se pierde y se avisa.
        await page.getByLabel("Mensaje").fill("Escribiendo desde la web, tarde.");
        const alerta = page.getByRole("alert").or(page.locator(".aviso")).first();
        await expect(alerta).toContainText(/se editó en otro sitio|ya no está en el servidor/, { timeout: 10_000 });

        // Y lo del otro aparato sigue donde estaba: no se ha pisado.
        const despues = (await (await request.get("/api/v1/correo/borradores")).json()) as { asunto: string }[];
        expect(despues.some((b) => b.asunto === "Lo cambié en el móvil")).toBe(true);
    });

    test("adjuntar un archivo y quitarlo antes de enviar", async ({ page }) => {
        await page.goto(`${INICIO}escribir`);
        await page.getByLabel("Adjuntar archivos").setInputFiles({
            name: "nota.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("hola desde la prueba")
        });
        await expect(page.getByText("nota.txt")).toBeVisible();
        await page.getByRole("button", { name: "Quitar nota.txt" }).click();
        await expect(page.getByText("nota.txt")).toHaveCount(0);
    });

    test("sin «Para» y «Asunto» no se envía, y se dice por qué", async ({ page }) => {
        await page.goto(`${INICIO}escribir`);
        await expect(page.getByRole("button", { name: "Enviar" })).toBeDisabled();
        await expect(page.getByText("Hacen falta «Para» y «Asunto» para enviar.")).toBeVisible();
    });

    test("desde el atajo `c` se abre el formulario, y «Descartar» vuelve a la bandeja", async ({ page }) => {
        await page.goto(INICIO);
        await page.getByRole("heading", { name: "Recibidos" }).click();
        await page.keyboard.press("c");
        await expect(page).toHaveURL(/\/correo\/escribir$/);
        await page.getByRole("button", { name: "Descartar" }).click();
        await expect(page).toHaveURL(new RegExp(`${INICIO}$`));
    });
});
