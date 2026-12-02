// De punta a punta, en Chromium: «mostrar imágenes» de un correo.
//
// Lo que se comprueba (auditoría del PR #3, punto 2): sin pulsar el botón, **cero** peticiones fuera del mismo origen; al pulsarlo,
// solo las imágenes de **ese** correo y solo por `https:` (una `http:` no sale nunca).
//
// El `html` de estos dos correos se lo pone esta prueba en la respuesta de `acciones/leer` para mandar exactamente las imágenes que
// mide (el servidor de la rama ya manda el suyo, y eso se comprueba en `lectura.e2e.ts`). Lo demás es el servidor de verdad y la
// puerta de juguete.

import { expect, test } from "@playwright/test";

const INICIO = "/correo/";
const CORREO = "c_presupuesto";
const OTRO = "c_con_etiqueta";

/** Un GIF de 1×1, para que las imágenes se pinten de verdad (y se pueda medir). */
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** El primer correo: dos imágenes por `https:` (dos golpes al rastreador) y una por `http:`, que no se puede enseñar. */
const HTML_UNO = `<p>Hola Ana:</p>
<p>Te paso el presupuesto.</p>
<img src="https://rastreador.ejemplo/uno.gif" alt="uno">
<img src="https://rastreador.ejemplo/dos.gif" alt="dos">
<img src="http://rastreador.ejemplo/sin-cifrar.gif" alt="tres">`;

/** El segundo: el suyo. Al pulsar en el primero, este no puede salir. */
const HTML_OTRO = `<p>Estas son las notas.</p>
<img src="https://otro-rastreador.ejemplo/notas.gif" alt="cuatro">`;

/** Las peticiones que se van fuera (todo lo que no es 127.0.0.1: ni el rastreador ni nada). */
function espiar(page: import("@playwright/test").Page): string[] {
    const fuera: string[] = [];
    page.on("request", (peticion) => {
        const url = peticion.url();
        try {
            if (new URL(url).hostname !== "127.0.0.1") fuera.push(url);
        } catch {
            /* una URL rara no cuenta */
        }
    });
    return fuera;
}

/** Pone el `html` de cada correo, con las imágenes que se miden (las de este correo y no las del otro). */
async function conHtml(page: import("@playwright/test").Page) {
    await page.route("**/api/v1/correo/acciones/leer", async (ruta) => {
        const id = (ruta.request().postDataJSON() as { id?: string } | null)?.id;
        const respuesta = await ruta.fetch();
        const datos = (await respuesta.json()) as Record<string, unknown>;
        await ruta.fulfill({ response: respuesta, json: { ...datos, html: id === OTRO ? HTML_OTRO : HTML_UNO } });
    });
    // El rastreador contesta (un GIF) y se apunta cada golpe.
    const golpes: string[] = [];
    for (const host of ["rastreador.ejemplo", "otro-rastreador.ejemplo"]) {
        await page.route(`https://${host}/**`, async (ruta) => {
            golpes.push(ruta.request().url());
            await ruta.fulfill({ status: 200, contentType: "image/gif", body: GIF });
        });
    }
    return golpes;
}

/** Lo que mide el navegador de cada imagen del `iframe` (0 = no se ha cargado). */
async function anchos(page: import("@playwright/test").Page): Promise<number[]> {
    const marco = page.frames().find((f) => f.url() === "about:srcdoc");
    if (!marco) return [];
    return marco.evaluate(() => Array.from(document.querySelectorAll("img")).map((i) => i.naturalWidth));
}

test.describe("mostrar imágenes", () => {
    test("sin pulsar no sale ninguna petición; al pulsar, solo las imágenes de ese correo y solo por https", async ({ page }) => {
        const fuera = espiar(page);
        const golpes = await conHtml(page);

        await page.goto(`${INICIO}correo/${CORREO}?c=recibidos`);
        const marco = page.locator("iframe[data-prueba='correo-iframe']");
        await expect(marco).toBeVisible();
        await expect(page.frameLocator("iframe[data-prueba='correo-iframe']").locator("body")).toContainText("Te paso el presupuesto");

        // Abrirlo no avisa a nadie: ni una petición fuera. Y el botón cuenta solo lo que puede enseñar (la `http:` no).
        await page.waitForTimeout(700);
        expect(fuera, `se salió a la red al abrir: ${fuera.join(", ")}`).toEqual([]);
        const boton = page.getByRole("button", { name: "Mostrar imágenes (2)" });
        await expect(boton).toBeVisible();
        expect(await anchos(page)).toEqual([0, 0, 0]);

        // Al pulsar: las dos `https:` de este correo, ni la `http:` ni nada más.
        await boton.click();
        await expect.poll(() => golpes.length, { message: "el rastreador no vio las dos imágenes" }).toBe(2);
        expect(golpes).toEqual([
            "https://rastreador.ejemplo/uno.gif",
            "https://rastreador.ejemplo/dos.gif"
        ]);
        // Y se pintan de verdad (el `iframe` es de otro origen, pero el navegador las ha cargado).
        await expect.poll(async () => (await anchos(page)).slice(0, 2)).toEqual([1, 1]);
        expect(await anchos(page)).toEqual([1, 1, 0]);
        // La `http:` no sale ni ahora.
        expect(fuera.some((u) => u.startsWith("http://rastreador.ejemplo"))).toBe(false);
    });

    test("el permiso es de ese correo: abrir otro no carga las suyas hasta que se pulsa en él", async ({ page }) => {
        const fuera = espiar(page);
        const golpes = await conHtml(page);

        await page.goto(`${INICIO}correo/${CORREO}?c=recibidos`);
        await expect(page.getByRole("button", { name: "Mostrar imágenes (2)" })).toBeVisible();
        await page.getByRole("button", { name: "Mostrar imágenes (2)" }).click();
        await expect.poll(() => golpes.length).toBe(2);

        // Otro correo, con su propia imagen: no se carga hasta que se pulse en él.
        await page.goto(`${INICIO}correo/${OTRO}?c=recibidos`);
        await expect(page.getByRole("button", { name: "Mostrar imágenes (1)" })).toBeVisible();
        await page.waitForTimeout(700);
        expect(golpes).toHaveLength(2);
        expect(fuera.some((u) => u.startsWith("https://otro-rastreador.ejemplo"))).toBe(false);

        // Y al pulsar en este, solo la suya.
        await page.getByRole("button", { name: "Mostrar imágenes (1)" }).click();
        await expect.poll(() => golpes.length).toBe(3);
        expect(golpes[2]).toBe("https://otro-rastreador.ejemplo/notas.gif");
        expect(golpes.filter((u) => u.startsWith("https://rastreador.ejemplo"))).toHaveLength(2);
    });
});
