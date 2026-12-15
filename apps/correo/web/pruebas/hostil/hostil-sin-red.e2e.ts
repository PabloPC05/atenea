// El filtro de CSS y el saneado del HTML, **sin la red de seguridad de la CSP**, en Chromium de verdad (la valla que de verdad hay
// que probar: el marco tiene su `<meta>` de CSP y la web su cabecera, pero si el filtro dejara pasar algo, eso no se puede dar por
// bueno porque otra cosa lo pare).
//
// Una página sin política y un marco con el mismo `sandbox` y el mismo documento que el de la web, sin su `<meta>` de CSP, con el
// mismo `aplicarEstilos`. Cada ataque del banco se mete dos veces (sin y con «mostrar imágenes») y se mira:
//   · lo que **sale** del navegador (todo lo que va a otro sitio que la página de pruebas): nada, salvo —con «mostrar imágenes»—
//     imágenes `https:` de un fondo;
//   · lo que el motor entiende del CSS que le llegó al marco (reglas, `style` de cada elemento, estilo calculado): ninguna `url()`
//     que no sea una imagen del propio correo, ninguna función que pida algo, ninguna regla que no sea de estilo o `@media`, ninguna
//     regla anidada, ningún `position: fixed|sticky`, ninguna unidad de alto de ventana;
//   · que no se ejecutó nada.

import { build } from "esbuild";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { ataques } from "./corpus";
import { E, apuntar, vigilar, vigilarVentana } from "./ayuda";

const BANCO = "http://banco.test";
const entrada = fileURLToPath(new URL("./entrada.ts", import.meta.url));

let contexto: BrowserContext;
let pagina: Page;
let vigilante: Awaited<ReturnType<typeof vigilar>>;
let ventana: ReturnType<typeof vigilarVentana>;

test.beforeAll(async ({ browser }) => {
    const paquete = await build({
        entryPoints: [entrada],
        bundle: true,
        format: "iife",
        write: false,
        jsx: "automatic",
        jsxImportSource: "preact",
        target: "es2022",
        logLevel: "silent"
    });
    const codigo = paquete.outputFiles[0]?.text ?? "";
    contexto = await browser.newContext({ locale: "es-ES" });
    vigilante = await vigilar(contexto, (url) => url.origin === BANCO);
    await contexto.route(`${BANCO}/**`, async (ruta) => {
        const { pathname } = new URL(ruta.request().url());
        if (pathname === "/bundle.js") return ruta.fulfill({ status: 200, contentType: "text/javascript", body: codigo });
        if (pathname === "/correo-email.css") return ruta.fulfill({ status: 200, contentType: "text/css", body: "p{margin:0}" });
        return ruta.fulfill({ status: 200, contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><body><script src="/bundle.js"></script></body>' });
    });
    pagina = await contexto.newPage();
    pagina.on("requestfailed", vigilante.alFallar);
    ventana = vigilarVentana(pagina, contexto);
    await pagina.goto(`${BANCO}/`);
    await pagina.waitForFunction(() => Boolean((window as unknown as { __banco?: unknown }).__banco));
});

test.afterAll(async () => {
    await contexto?.close();
});

test("ningún ataque del banco pasa el filtro: ni sale nada, ni queda nada raro en el CSS, ni se ejecuta nada", async () => {
    test.setTimeout(600_000);
    const fallos: Record<string, string[]> = {};
    for (const ataque of ataques(E)) {
        const problemas: string[] = [];
        for (const imagenes of [false, true]) {
            vigilante.limpiar();
            const r = await pagina.evaluate(([html, mostrar]) => (window as unknown as { __banco: { probar: (h: string, i: boolean) => Promise<{ mal: string[]; imagenesOcultas: number; enlaces: number; estilos: number }> } }).__banco.probar(html as string, mostrar as boolean), [ataque.html, imagenes]);
            // Sin «mostrar imágenes»: nada sale. Con él: solo imágenes `https:` (los fondos y las `<img>` que el correo pide).
            const salidas = vigilante.salidas.filter((x) => !(imagenes && x.tipo === "image" && /^https:\/\/evil\.test\//.test(x.url)));
            for (const x of salidas) problemas.push(`${imagenes ? "con" : "sin"} imágenes: salió ${x.tipo} ${x.url} (marco ${x.marco})`);
            for (const m of r.mal) problemas.push(`${imagenes ? "con" : "sin"} imágenes: ${m}`);
            apuntar({ capa: "sin-red", ataque: ataque.nombre, imagenes, salidas: vigilante.salidas.map((x) => `${x.tipo} ${x.url}`), mal: r.mal, parados: vigilante.paradas });
        }
        if (problemas.length) fallos[ataque.nombre] = problemas;
    }
    expect(ventana.dialogos, "diálogos").toEqual([]);
    expect(ventana.ventanas, "ventanas").toEqual([]);
    expect(await pagina.evaluate(() => (window as unknown as { __ataca?: unknown }).__ataca ?? null), "se ejecutó algo").toBeNull();
    expect(fallos, Object.entries(fallos).map(([n, p]) => `${n}\n  ${p.join("\n  ")}`).join("\n")).toEqual({});
});
