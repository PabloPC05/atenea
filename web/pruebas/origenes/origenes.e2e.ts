// De punta a punta, con dos dominios (contrato v0.7): la puerta de verdad, Correo y Archivos de verdad, Caddy delante con
// `panel.localhost` (la web, con otra web en `/` y la puerta en `/atenea/`) y `nube.localhost` (la API), y Chromium con una passkey
// virtual. Lo que se comprueba:
//   · sin sesión, la web de Correo y la de Archivos mandan a la **portada de la puerta** (`/atenea/`), no a `/` (que es la otra web);
//   · la vuelta del OAuth de Correo redirige a la web de Correo diciendo si fue bien o mal, sin datos en la dirección;
//   · con un solo origen y la portada en `/`, todo igual que antes.

import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { montar, queFalta } from "./montaje.mjs";

const falta = queFalta();
test.skip(falta !== null, `falta para esta prueba: ${falta}`);

type Montaje = Awaited<ReturnType<typeof montar>>;

/** Una passkey virtual en el navegador (la que registra y usa la puerta): vive en el contexto, así que cada grupo usa un solo contexto. */
async function conPasskeyVirtual(contexto: BrowserContext, pagina: Page) {
    const cdp = await contexto.newCDPSession(pagina);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
    });
}

/** Registra la primera passkey con el código del primer arranque y deja la sesión abierta en la página de la puerta. */
async function registrarYEntrar(pagina: Page, m: Montaje) {
    await pagina.goto(`${m.web}${m.rutaPuerta}`);
    await expect(pagina.getByRole("heading", { name: "Primer arranque" })).toBeVisible();
    const codigo = m.codigoDeArranque();
    expect(codigo, `la puerta no dijo el código del primer arranque:\n${m.salida().puerta}`).not.toBeNull();
    await pagina.getByLabel("Código de la instalación").fill(codigo as string);
    await pagina.getByRole("button", { name: "Registrar passkey" }).click();
    await expect(pagina.getByRole("button", { name: "Salir" })).toBeVisible();
}

/** Un navegador con su passkey virtual, para todo un grupo de pruebas en serie (la passkey registrada se queda en el contexto). */
async function abrirNavegador(browser: Browser) {
    const contexto = await browser.newContext({ locale: "es-ES", timezoneId: "Europe/Madrid", viewport: { width: 1280, height: 900 } });
    const pagina = await contexto.newPage();
    await conPasskeyVirtual(contexto, pagina);
    return { contexto, pagina };
}

/** Entra con la passkey ya registrada, desde la página de la puerta. */
async function entrar(pagina: Page, m: Montaje) {
    await pagina.goto(`${m.web}${m.rutaPuerta}`);
    await pagina.getByRole("button", { name: "Entrar con passkey" }).click();
    await expect(pagina.getByRole("button", { name: "Salir" })).toBeVisible();
}

test.describe("la web en un dominio con otra web, la puerta en /atenea/ y la API en otro dominio", () => {
    test.describe.configure({ mode: "serial" });
    let m: Montaje;
    let contexto: BrowserContext;
    let page: Page;
    test.beforeAll(async ({ browser }) => {
        m = await montar({ rutaPuerta: "/atenea/" });
        ({ contexto, pagina: page } = await abrirNavegador(browser));
    });
    test.afterAll(async () => {
        await contexto?.close();
        await m?.cerrar();
    });

    test("la puerta, en /atenea/; la otra web, en `/`; y se entra con la passkey", async () => {
        await page.goto(`${m.web}/`);
        await expect(page.getByRole("heading", { name: "La otra web del dominio" })).toBeVisible();

        await registrarYEntrar(page, m);
        // La cookie va por rutas de Atenea (no en `/`: la otra web no la ve).
        const sesion = (await contexto.cookies()).filter((c) => c.name === "atenea_sesion");
        expect(sesion.length).toBeGreaterThan(0);
        for (const c of sesion) expect(c.path, `la cookie en ${c.path}`).not.toBe("/");
    });

    test("Correo: sin sesión, «Entrar por la puerta» va a /atenea/ (no a `/`), y llega a la puerta", async () => {
        await page.goto(`${m.web}/correo/`);
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();

        // La sesión se pierde (la cookie se va) y la web pide algo: 401.
        await contexto.clearCookies();
        await page.getByRole("link", { name: /Enviados/ }).click();
        await expect(page.getByRole("heading", { name: "Hace falta volver a entrar" })).toBeVisible();

        const entrar_ = page.getByRole("link", { name: "Entrar por la puerta" });
        await expect(entrar_).toHaveAttribute("href", "/atenea/");
        await entrar_.click();
        await expect(page).toHaveURL(`${m.web}/atenea/`);
        await expect(page.getByRole("heading", { name: "Entrar", exact: true })).toBeVisible();
        await expect(page.getByText("La otra web del dominio")).toHaveCount(0);
    });

    test("Archivos: ante un 401, a la portada de la puerta (/atenea/), no a `/`", async () => {
        await entrar(page, m);
        await page.goto(`${m.web}/archivos/`);
        await expect(page.getByText("nota.txt")).toBeVisible();

        // La sesión se pierde y la web pide algo (cambiar de vista): 401, y la web manda a la portada de la puerta.
        await contexto.clearCookies();
        await page.getByRole("link", { name: /Papelera/ }).click();
        await expect(page).toHaveURL(`${m.web}/atenea/`);
        await expect(page.getByRole("heading", { name: "Entrar", exact: true })).toBeVisible();
        await expect(page.getByText("La otra web del dominio")).toHaveCount(0);
    });

    test("la vuelta del OAuth de Correo redirige a la web de Correo, bien y mal, sin datos en la dirección", async () => {
        await entrar(page, m);

        const alta = m.correo.cuentas.alta({ correo: "demo@ejemplo.org", tipo: "gmail", oauth: { proveedor: "google" } });
        const { estado } = m.correo.cuentas.autorizar(alta.cuenta.id);

        const redirecciones: string[] = [];
        page.on("response", (r) => {
            if (r.status() >= 300 && r.status() < 400) redirecciones.push(r.headers()["location"] ?? "");
        });

        // Bien: el navegador vuelve del proveedor con el código y el testigo; la ruta es pública (sin sesión de por medio).
        await page.goto(`${m.web}/api/v1/correo/oauth/volver?code=codigo&state=${encodeURIComponent(estado)}&proveedor=google`);
        await expect(page.getByRole("heading", { name: "Cuentas" })).toBeVisible();
        await expect(page.getByText("Cuenta autorizada")).toBeVisible();
        await expect(page).toHaveURL(`${m.web}/correo/cuentas`);
        expect(redirecciones).toContain("/correo/cuentas?oauth=ok");

        // Mal: el mismo testigo no vale dos veces.
        redirecciones.length = 0;
        await page.goto(`${m.web}/api/v1/correo/oauth/volver?code=codigo&state=${encodeURIComponent(estado)}&proveedor=google`);
        await expect(page.getByText(/No se pudo autorizar la cuenta/)).toBeVisible();
        await expect(page).toHaveURL(`${m.web}/correo/cuentas`);
        expect(redirecciones).toContain("/correo/cuentas?oauth=error&motivo=estado_mal");
        for (const r of redirecciones) expect(r).not.toMatch(/ejemplo|codigo=|state=|refresco|token/);
    });
});

test.describe("con un solo origen y la portada en `/`, todo igual que antes", () => {
    test.describe.configure({ mode: "serial" });
    let m: Montaje;
    let contexto: BrowserContext;
    let page: Page;
    test.beforeAll(async ({ browser }) => {
        m = await montar({ rutaPuerta: "/" });
        ({ contexto, pagina: page } = await abrirNavegador(browser));
    });
    test.afterAll(async () => {
        await contexto?.close();
        await m?.cerrar();
    });

    test("Correo: sin sesión, «Entrar por la puerta» va a `/`", async () => {
        await registrarYEntrar(page, m);

        await page.goto(`${m.web}/correo/`);
        await expect(page.getByRole("heading", { name: "Recibidos" })).toBeVisible();
        await contexto.clearCookies();
        await page.getByRole("link", { name: /Enviados/ }).click();
        const entrar_ = page.getByRole("link", { name: "Entrar por la puerta" });
        await expect(entrar_).toHaveAttribute("href", "/");
        await entrar_.click();
        await expect(page).toHaveURL(`${m.web}/`);
        await expect(page.getByRole("heading", { name: "Entrar", exact: true })).toBeVisible();
    });

    test("Archivos: ante un 401, a `/`", async () => {
        await entrar(page, m);
        await page.goto(`${m.web}/archivos/`);
        await expect(page.getByText("nota.txt")).toBeVisible();
        await contexto.clearCookies();
        await page.getByRole("link", { name: /Papelera/ }).click();
        await expect(page).toHaveURL(`${m.web}/`);
        await expect(page.getByRole("heading", { name: "Entrar", exact: true })).toBeVisible();
    });
});
