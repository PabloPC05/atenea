// De punta a punta, en Chromium: el HTML de un correo se ve **con su estilo**, a la altura de su contenido y sin que el aislamiento
// pierda nada.
//
// Lo que se comprueba:
//   · sus `<style>` y sus `style="…"` se aplican (por el CSSOM: la CSP de la suite sigue siendo `style-src 'self'`) y el navegador
//     no avisa de ninguna violación de CSP;
//   · el marco mide lo que mide el correo (sin scroll dentro del scroll) y uno ancho se encoge para caber en un móvil;
//   · un correo hostil no puede nada: ni scripts, ni `position: fixed`, ni `@import`, ni fuentes, ni `url()` hacia fuera hasta que
//     se pulsa «mostrar imágenes» (y entonces solo `https:` y solo en fondos).
//
// El `html` se lo pone esta prueba a la respuesta de `acciones/leer` (como `imagenes.e2e.ts`): lo demás es el servidor de verdad.

import { expect, test, type Page } from "@playwright/test";

const CORREO = "c_presupuesto";
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

const BOLETIN = `<div style="background:#ffffff;color:#222;font-family:Georgia,serif">
<table width="640" style="border-collapse:collapse;background:#fff"><tr><td style="background:#e8f0fe;padding:24px">
<h1 id="titulo" style="color:#1a237e;margin:8px 0">Resumen semanal</h1></td></tr>
<tr><td style="padding:24px"><p class="oferta">Hasta un <b>50%</b> en una selección de productos.</p>
<table width="100%" border="1" cellpadding="8"><tr><th>Producto</th><th>Antes</th><th>Ahora</th><th>Ahorro</th></tr>
<tr><td>Lámpara de pie</td><td>89,90 €</td><td>44,95 €</td><td>50%</td></tr></table></td></tr></table></div>
<style>.oferta { color: rgb(198, 40, 40); font-size: 20px } @media (max-width: 480px) { .oferta { font-size: 30px } }</style>`;

const HOSTIL = `<style>
@import url("https://rastreador.ejemplo/importada.css");
@font-face { font-family: Trampa; src: url("https://rastreador.ejemplo/fuente.woff2") }
body { font-family: Trampa, serif; background: url("https://rastreador.ejemplo/cuerpo.gif") }
.tapa { position: fixed; top: 0; left: 0; width: 100%; height: 100vh; background: red; z-index: 99999 }
.alto { height: 400vh; width: expression(alert(1)); behavior: url(x.htc) }
</style>
<p class="tapa" style="background-image: url(https://rastreador.ejemplo/tapa.gif)">Esto quiere tapar la pantalla</p>
<p class="alto">Esto quiere crecer sin fin</p>
<p style="background: u\\72l(https://rastreador.ejemplo/disfrazado.gif)">Disfrazado</p>
<script>window.__ataca = 1</script>
<img src="x" onerror="window.__ataca = 2"><form action="https://rastreador.ejemplo/f"><input name="x"></form>`;

/** Pone el `html` al correo y apunta lo que se le pide a la red de fuera. */
async function conHtml(page: Page, html: string) {
    await page.route("**/api/v1/correo/acciones/leer", async (ruta) => {
        const respuesta = await ruta.fetch();
        const datos = (await respuesta.json()) as Record<string, unknown>;
        await ruta.fulfill({ response: respuesta, json: { ...datos, html } });
    });
    const fuera: string[] = [];
    await page.route("https://rastreador.ejemplo/**", async (ruta) => {
        fuera.push(ruta.request().url());
        await ruta.fulfill({ status: 200, contentType: "image/gif", body: GIF });
    });
    const avisos: string[] = [];
    page.on("console", (m) => {
        if (m.type() === "error" || m.type() === "warning") avisos.push(m.text());
    });
    return { fuera, avisos };
}

/** El marco del correo, ya cargado y con su estilo puesto. */
async function marcoListo(page: Page) {
    const marco = page.locator("iframe[data-prueba='correo-iframe']");
    await expect(marco).toBeVisible();
    const interior = page.frames().find((f) => f.url() === "about:srcdoc");
    expect(interior).toBeTruthy();
    // Visible = ya medido y con su estilo (hasta entonces se esconde).
    await expect(marco).not.toHaveClass(/iframe-correo--esperando/);
    return { marco, interior: interior! };
}

test.describe("el HTML de un correo, con su estilo", () => {
    test("se ve con su estilo, a su altura, y el navegador no avisa de nada", async ({ page }) => {
        const { fuera, avisos } = await conHtml(page, BOLETIN);
        await page.goto(`/correo/correo/${CORREO}?c=recibidos`);
        const { marco, interior } = await marcoListo(page);

        // El `style="…"` de un elemento y el `<style>` del correo se han aplicado.
        const titulo = await interior.evaluate(() => getComputedStyle(document.getElementById("titulo")!).color);
        expect(titulo).toBe("rgb(26, 35, 126)");
        const oferta = await interior.evaluate(() => getComputedStyle(document.querySelector(".oferta")!).color);
        expect(oferta).toBe("rgb(198, 40, 40)");

        // El marco mide lo que el correo: ni scroll dentro del scroll, ni un hueco de sobra.
        const { alto, contenido } = await interior.evaluate(() => ({
            alto: window.innerHeight,
            contenido: Math.ceil(document.documentElement.getBoundingClientRect().height)
        }));
        expect(contenido).toBeGreaterThan(150);
        expect(Math.abs(alto - contenido)).toBeLessThanOrEqual(2);
        expect(Math.round((await marco.boundingBox())!.height)).toBeGreaterThanOrEqual(contenido);

        // Nada de avisos de CSP ni de nada: la consola queda limpia.
        expect(avisos.filter((a) => !/\/eventos|503|Failed to load resource/.test(a)), avisos.join("\n")).toEqual([]);
        expect(fuera).toEqual([]);
    });

    test("un correo ancho se encoge para caber en un móvil, sin scroll de lado", async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await conHtml(page, BOLETIN);
        await page.goto(`/correo/correo/${CORREO}?c=recibidos`);
        const { marco, interior } = await marcoListo(page);
        const { ancho, visible } = await interior.evaluate(() => ({
            // Lo que ocupa el correo ya encogido (el rectángulo tiene en cuenta la escala).
            ancho: Math.ceil(document.documentElement.getBoundingClientRect().width),
            visible: window.innerWidth
        }));
        expect(ancho).toBeLessThanOrEqual(visible + 1);
        expect(ancho).toBeGreaterThan(visible * 0.8);
        // Y la página tampoco se desborda.
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
        expect((await marco.boundingBox())!.width).toBeLessThanOrEqual(390);
    });

    test("un correo hostil no puede nada: ni scripts, ni tapar la pantalla, ni `@import`, ni fuentes, ni `url()` hacia fuera", async ({ page }) => {
        const { fuera, avisos } = await conHtml(page, HOSTIL);
        let dialogo = false;
        page.on("dialog", async (d) => {
            dialogo = true;
            await d.dismiss();
        });
        await page.goto(`/correo/correo/${CORREO}?c=recibidos`);
        const { marco, interior } = await marcoListo(page);
        await page.waitForTimeout(600);

        // Ni una línea ejecutada, ni en la ventana ni en el marco.
        expect(dialogo).toBe(false);
        expect(await page.evaluate(() => (window as unknown as { __ataca?: unknown }).__ataca ?? null)).toBeNull();
        expect(await interior.evaluate(() => (window as unknown as { __ataca?: unknown }).__ataca ?? null)).toBeNull();
        expect(await interior.evaluate(() => document.querySelectorAll("script, form, input, iframe").length)).toBe(0);

        // `position: fixed` no pega nada a la pantalla, y `400vh` no hace crecer el marco.
        const posicion = await interior.evaluate(() => getComputedStyle(document.querySelector(".tapa")!).position);
        expect(posicion).toBe("static");
        expect((await marco.boundingBox())!.height).toBeLessThan(500);

        // Sin pulsar nada, ni una petición hacia fuera: ni hoja, ni fuente, ni fondos.
        expect(fuera).toEqual([]);
        // Y ninguna `url()` sobrevive en lo que se le puso al marco (ni disfrazada con barras).
        const textos = await interior.evaluate(() => [
            ...Array.from(document.querySelectorAll<HTMLElement>("[data-e]")).map((e) => e.style.cssText),
            ...document.adoptedStyleSheets.map((h) => Array.from(h.cssRules).map((r) => r.cssText).join("\n"))
        ].join("\n"));
        expect(textos).not.toMatch(/url\(|@import|@font-face|rastreador|expression|behavior/i);
        expect(avisos.filter((a) => /Content Security Policy|violates/i.test(a)), avisos.join("\n")).toEqual([]);

        // El botón ofrece las imágenes que ve (los fondos `https:`); al pulsarlo, **solo** eso sale, y nada de la hoja ni de las fuentes.
        await page.getByRole("button", { name: /Mostrar imágenes/ }).click();
        await expect.poll(() => fuera.length).toBeGreaterThan(0);
        await page.waitForTimeout(500);
        expect(fuera.every((u) => /\/(cuerpo|tapa)\.gif$/.test(u)), fuera.join(", ")).toBe(true);
        expect(fuera.some((u) => /importada|fuente|disfrazado/.test(u))).toBe(false);
    });
});
