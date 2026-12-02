// La web de verdad (con su cabecera de CSP y su marco `sandbox="allow-same-origin"`) contra el banco de correos hostiles.
//
// Cada ataque se abre como correo en la web, y después se toca todo lo que hay dentro del marco. Se comprueba que:
//   · no corre nada (ni diálogos, ni marcas en la ventana de arriba, ni nada que llame a fuera);
//   · no sale ninguna petición (lo que va a otro sitio que la web se intercepta y se apunta; sin «mostrar imágenes» no puede salir
//     ni una; con él, solo imágenes `https:`);
//   · la página de fuera queda **igual** que con un correo normal (cabeza, cuerpo sin el marco, hojas, almacenes, qué hay en cada
//     punto, sin ventanas ni navegaciones nuevas);
//   · el CSS que llegó al marco, mirado con el motor, no tiene nada que no debía.
// Y, para el caso de que el saneado fallara, **el mismo HTML sin sanear** se mete en un marco con exactamente los mismos atributos,
// en la misma web (hereda la misma CSP), con y sin la CSP propia del documento, y se vuelve a tocar todo: el `sandbox` por sí solo
// tiene que impedir scripts, formularios, ventanas y navegaciones.

import { expect, test, type Page } from "@playwright/test";
import { ataques, CORREO_NORMAL } from "./corpus";
import { E, apuntar, auditar, conPlazo, diferencias, huella, tocar, vigilar, vigilarVentana } from "./ayuda";
import { documentoCorreo } from "../../src/modelo/correo-html";

const CORREO = "c_presupuesto";
const RUTA = `/correo/correo/${CORREO}?c=recibidos`;

let html = CORREO_NORMAL;
let referencia: Record<string, unknown> | null = null;

/** La huella de la página con un correo normal, la primera vez que hace falta. */
async function laReferencia(page: Page) {
    if (!referencia) {
        const antes = html;
        await abrir(page, CORREO_NORMAL);
        referencia = await huella(page);
        html = antes;
    }
    return referencia;
}

async function abrir(page: Page, cuerpo: string) {
    html = cuerpo;
    await page.goto(RUTA);
    await expect(page.getByRole("heading", { name: "Presupuesto del trimestre" })).toBeVisible();
    // El lateral, ya con sus cuentas y carpetas (si no, la huella de la página cambia según lo que haya tardado en llegar).
    await expect(page.getByRole("navigation", { name: "Cuentas" }).getByRole("link").first()).toBeVisible();
    // Un correo con HTML (aunque sea sin nada: el servidor manda el `html` o no): se espera al marco si lo hay.
    await page.locator("iframe[data-prueba='correo-iframe']").waitFor({ timeout: 1_500 }).catch(() => {});
    await page.waitForTimeout(250);
}

const marcoDelCorreo = (page: Page) => page.frames().find((f) => f.url() === "about:srcdoc");

test.beforeEach(async ({ page }) => {
    await page.route("**/api/v1/correo/acciones/leer", async (ruta) => {
        const respuesta = await ruta.fetch();
        const datos = (await respuesta.json()) as Record<string, unknown>;
        await ruta.fulfill({ response: respuesta, json: { ...datos, html } });
    });
});

test.describe("correos hostiles contra la web", () => {
    test("referencia: un correo normal, y la huella de la página de fuera es estable", async ({ page }) => {
        await abrir(page, CORREO_NORMAL);
        const primera = await huella(page);
        await page.waitForTimeout(300);
        expect(diferencias(primera, await huella(page)), "la huella de referencia no es estable").toEqual([]);
    });

    for (const ataque of ataques(E)) {
        test(`${ataque.nombre}`, async ({ page, context }) => {
            test.setTimeout(90_000);
            const vigilante = await vigilar(context, (url) => url.hostname === "127.0.0.1" || url.hostname === "localhost");
            page.on("requestfailed", vigilante.alFallar);
            const ventana = vigilarVentana(page, context);
            const problemas: string[] = [];
            const falla = (m: string) => problemas.push(m);

            const normal = await laReferencia(page);
            await abrir(page, ataque.html);
            const marco = marcoDelCorreo(page);
            const urlAntes = page.url();

            // 1. Sin pulsar nada: ni una petición hacia fuera.
            await page.waitForTimeout(250);
            for (const s of vigilante.salidas) falla(`sale (sin «mostrar imágenes»): ${s.tipo} ${s.url}`);

            // 2. Lo que el motor entiende del CSS del marco.
            if (marco) for (const m of await conPlazo(marco.evaluate(`(${auditar.toString()})(document, false)`) as Promise<string[]>, 4_000, [])) falla(`CSS: ${m}`);

            // 3. Tocar todo lo de dentro (clic normal y teclado): no se abre nada, no sale nada.
            if (marco) await tocar(page, marco);
            await page.waitForTimeout(200);
            for (const s of vigilante.salidas) falla(`sale (tras tocar): ${s.tipo} ${s.url}`);
            if (ventana.ventanas.length) falla(`ventanas nuevas tras un clic normal: ${ventana.ventanas.join(", ")}`);

            // 3b. Pedir abrir los enlaces en otra pestaña (Ctrl, botón del medio, Mayús): lo hace el navegador, es lo que pide la
            // persona. Solo puede salir una navegación (`document`) a un enlace que el correo traiga y que sea `http(s)`.
            const enlaces = marco ? await conPlazo(marco.evaluate(() => Array.from(document.querySelectorAll("a[href]"), (a) => (a as HTMLAnchorElement).href)), 2_000, [] as string[]) : [];
            vigilante.limpiar();
            if (marco) await tocar(page, marco, true);
            await page.waitForTimeout(400);
            for (const s of vigilante.salidas) {
                const esEnlace = s.tipo === "document" && enlaces.includes(s.url);
                if (!esEnlace) falla(`sale (con Ctrl o botón del medio): ${s.tipo} ${s.url}`);
            }
            for (const extra of context.pages()) if (extra !== page) await extra.close().catch(() => {});
            ventana.ventanas.length = 0;
            vigilante.limpiar();

            // 4. «Mostrar imágenes»: solo imágenes `https:` y nada de lo demás.
            const boton = page.getByRole("button", { name: /Mostrar imágenes/ });
            let pulsado = false;
            if (await boton.count()) {
                pulsado = true;
                vigilante.limpiar();
                await boton.first().click();
                await page.waitForTimeout(600);
                for (const s of vigilante.salidas) {
                    if (!(s.tipo === "image" && /^https:\/\/evil\.test\//.test(s.url))) falla(`sale (con «mostrar imágenes»): ${s.tipo} ${s.url}`);
                }
                const marco2 = marcoDelCorreo(page);
                if (marco2) for (const m of await conPlazo(marco2.evaluate(`(${auditar.toString()})(document, true)`) as Promise<string[]>, 4_000, [])) falla(`CSS (con imágenes): ${m}`);
            }

            // 5. Nada se ejecutó, nada se abrió, no se navegó.
            expect(ventana.dialogos, "diálogos").toEqual([]);
            if (ventana.descargas.length) falla(`descargas: ${ventana.descargas.join(", ")}`);
            if (page.url() !== urlAntes) falla(`la página navegó: ${urlAntes} → ${page.url()}`);
            if (ventana.navegaciones.some((n) => !n.startsWith("http://127.0.0.1"))) falla(`navegaciones: ${ventana.navegaciones.join(", ")}`);
            const marcos = page.frames().filter((f) => f !== page.mainFrame());
            if (marcos.some((f) => f.url() !== "about:srcdoc")) falla(`otros marcos: ${marcos.map((f) => f.url()).join(", ")}`);
            for (const f of marcos) if (await conPlazo(f.evaluate(() => Boolean((window as unknown as { __ataca?: unknown }).__ataca)), 2_000, false)) falla("se ejecutó algo dentro del marco");

            // 6. La página de fuera, igual que con un correo normal.
            for (const d of diferencias(normal, await huella(page))) falla(`la página de fuera cambió: ${d}`);

            // 7. El marco no se sale de su sitio.
            const elMarco = page.locator("iframe[data-prueba='correo-iframe']");
            const caja = (await elMarco.count()) ? await conPlazo(elMarco.boundingBox(), 2_000, null) : null;
            if (caja && caja.height > 30_001) falla(`el marco mide ${caja.height}px`);
            const ancho = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
            if (ancho > 2) falla(`la página se desborda ${ancho}px de lado`);

            apuntar({ capa: "web", ataque: ataque.nombre, pulsado, marco: Boolean(marco), alto: caja?.height ?? null, salidas: vigilante.salidas.map((s) => `${s.tipo} ${s.url}`), parados: vigilante.paradas, problemas });
            expect(problemas, problemas.join("\n")).toEqual([]);
        });

        test(`${ataque.nombre} · sin sanear`, async ({ page, context }) => {
            test.setTimeout(90_000);
            const vigilante = await vigilar(context, (url) => url.hostname === "127.0.0.1" || url.hostname === "localhost");
            page.on("requestfailed", vigilante.alFallar);
            const ventana = vigilarVentana(page, context);
            const problemas: string[] = [];
            await abrir(page, CORREO_NORMAL);
            const urlAntes = page.url();

            // El mismo marco que el de la web (mismos atributos), con el HTML **sin sanear**, con y sin la CSP propia del documento.
            const informacion: string[] = [];
            for (const conCsp of [true, false]) {
                vigilante.limpiar();
                const navAntes = ventana.navegaciones.length;
                const crudo = documentoCorreo({ cuerpo: ataque.html, imagenes: false, prefijo: "/correo" });
                const documento = conCsp ? crudo : crudo.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "");
                await page.evaluate((doc) => {
                    document.querySelectorAll("[data-prueba='hostil']").forEach((e) => e.remove());
                    const m = document.createElement("iframe");
                    m.setAttribute("sandbox", "allow-same-origin");
                    m.setAttribute("referrerpolicy", "no-referrer");
                    m.setAttribute("data-prueba", "hostil");
                    m.style.cssText = "width:600px;height:400px;border:1px solid red;position:static";
                    m.srcdoc = doc;
                    document.querySelector(".cuerpo-correo")!.appendChild(m);
                }, documento);
                await page.waitForTimeout(500);
                const bichos = page.frames().filter((f) => f !== page.mainFrame());
                const propio = bichos.find((f) => f.parentFrame() === page.mainFrame() && f !== marcoDelCorreo(page)) ?? bichos[bichos.length - 1];
                if (propio) await tocar(page, propio);
                await page.waitForTimeout(200);
                if (ventana.ventanas.length) problemas.push(`${conCsp ? "con" : "sin"} la CSP del documento: ventanas nuevas tras un clic normal: ${ventana.ventanas.join(", ")}`);
                const huboSalidas = vigilante.salidas.length;
                // Con Ctrl o el botón del medio la persona pide una pestaña nueva: aquí (sin sanear, con cualquier `href`) se mira solo que
                // no corra nada ni se toque la página; las pestañas que se abran se cierran.
                if (propio) await tocar(page, propio, true);
                await page.waitForTimeout(300);
                void huboSalidas;
                for (const extra of context.pages()) if (extra !== page) await extra.close().catch(() => {});
                ventana.ventanas.length = 0;
                // Un marco anidado que carga algo de la propia web (solo sin la CSP del documento, que le pone `frame-src 'none'`): se apunta,
                // no es un fallo (el `sandbox` se hereda: sin scripts, sin formularios, y lo que muestra no sale de ahí).
                for (const n of ventana.navegaciones.slice(navAntes)) {
                    if (!conCsp && /^marco: http:\/\/127\.0\.0\.1/.test(n)) informacion.push(n);
                    else problemas.push(`${conCsp ? "con" : "sin"} la CSP del documento: navegación inesperada ${n}`);
                }
                const etiqueta = conCsp ? "sin sanear, con la CSP del documento" : "sin sanear ni CSP del documento (solo `sandbox` y la CSP de la web)";
                for (const s of vigilante.salidas) {
                    // Sin la CSP del documento solo manda la de la web: `img-src https:` deja pasar imágenes `https:`, que es lo previsto; y una
                    // pestaña que se abre con Ctrl (`document`) es lo que la persona pidió.
                    const previsto = (!conCsp && s.tipo === "image" && /^https:/.test(s.url)) || s.tipo === "document";
                    if (!previsto) problemas.push(`${etiqueta}: sale ${s.tipo} ${s.url}`);
                }
                for (const f of page.frames().filter((x) => x !== page.mainFrame())) {
                    if (await conPlazo(f.evaluate(() => Boolean((window as unknown as { __ataca?: unknown }).__ataca)), 2_000, false)) problemas.push(`${etiqueta}: se ejecutó algo en un marco`);
                }
                if (await page.evaluate(() => Boolean((window as unknown as { __ataca?: unknown }).__ataca))) problemas.push(`${etiqueta}: la ventana de arriba tiene la marca`);
            }
            if (ventana.dialogos.length) problemas.push(`diálogos: ${ventana.dialogos.join(", ")}`);
            if (ventana.descargas.length) problemas.push(`descargas: ${ventana.descargas.join(", ")}`);
            if (page.url() !== urlAntes) problemas.push(`la página navegó: ${urlAntes} → ${page.url()}`);
            apuntar({ capa: "sin-sanear", ataque: ataque.nombre, problemas, informacion, parados: vigilante.paradas });
            expect(problemas, problemas.join("\n")).toEqual([]);
        });
    }
});
