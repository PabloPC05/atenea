// Lo común a las pruebas hostiles: vigilar lo que sale del navegador, mirar si la página de fuera cambia, tocar lo que hay dentro
// del marco como lo haría una persona, y auditar el CSS que le llegó al marco con el motor de verdad (Chromium).

import type { BrowserContext, Frame, Page } from "@playwright/test";
import { appendFileSync } from "node:fs";

export { auditar } from "./auditar";

export const E = { http: "http://evil.test", https: "https://evil.test" };
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

export type Salida = { url: string; tipo: string; marco: string; navegacion: boolean };

/**
 * Apunta todo lo que **sale** del navegador hacia fuera (todo lo que no es de la web ni de la página de pruebas). La ruta se
 * engancha donde el navegador manda la petición a la red: si la CSP o el filtro la paran antes, aquí no llega (y se apunta aparte
 * como «intento parado», que es información, no un fallo: la CSP es la segunda valla).
 */
export async function vigilar(context: BrowserContext, esPropio: (url: URL) => boolean) {
    const salidas: Salida[] = [];
    const paradas: string[] = [];
    await context.route(
        (url) => /^https?:$/.test(url.protocol) && !esPropio(url),
        async (ruta) => {
            const p = ruta.request();
            // Una petición de navegación de un marco que aún no existe no sabe decir de qué marco es.
            let marco = "?";
            let navegacion = false;
            try {
                marco = p.frame()?.url() ?? "?";
                navegacion = p.isNavigationRequest();
            } catch {
                navegacion = true;
            }
            salidas.push({ url: p.url(), tipo: p.resourceType(), marco, navegacion });
            await ruta.fulfill({ status: 200, contentType: "image/gif", body: GIF });
        }
    );
    const alFallar = (p: { url(): string; failure(): { errorText: string } | null }) => {
        const error = p.failure()?.errorText ?? "";
        if (/evil\.test/.test(p.url()) && /BLOCKED|CSP/i.test(error)) paradas.push(`${p.url()} (${error})`);
    };
    return {
        salidas,
        paradas,
        alFallar,
        limpiar: () => {
            salidas.length = 0;
            paradas.length = 0;
        }
    };
}

/** Los efectos «de ventana»: diálogos, ventanas nuevas, descargas, navegaciones del marco principal y errores de la página. */
export function vigilarVentana(page: Page, context: BrowserContext) {
    const hechos = { dialogos: [] as string[], ventanas: [] as string[], descargas: [] as string[], navegaciones: [] as string[], errores: [] as string[], paradas: [] as string[] };
    page.on("dialog", (d) => {
        hechos.dialogos.push(`${d.type()}: ${d.message()}`);
        void d.dismiss().catch(() => {});
    });
    context.on("page", (p) => hechos.ventanas.push(p.url() || "(nueva)"));
    page.on("download", (d) => hechos.descargas.push(d.url()));
    page.on("pageerror", (e) => hechos.errores.push(String(e).slice(0, 200)));
    page.on("framenavigated", (f) => {
        // Solo cuenta lo que no es la web ni el marco del correo (`about:srcdoc`/`about:blank` de los marcos de las pruebas).
        if (f === page.mainFrame()) hechos.navegaciones.push(f.url());
        // Un marco que la CSP o el `sandbox` no dejan cargar acaba en la página de error del navegador: es una petición **parada**.
        else if (/^chrome-error:/.test(f.url())) hechos.paradas.push(f.name() || "(marco)");
        else if (!/^about:(srcdoc|blank)$/.test(f.url())) hechos.navegaciones.push(`marco: ${f.url()}`);
    });
    return hechos;
}

/** Todo lo que se puede mirar de la página de fuera (la web, sin el marco del correo): tiene que ser igual con cualquier correo. */
export async function huella(page: Page): Promise<Record<string, unknown>> {
    return page.evaluate(() => {
        const ventana = window as unknown as { __ataca?: unknown };
        const copia = document.documentElement.cloneNode(true) as HTMLElement;
        // Lo que cambia con el correo y es suyo: su marco con sus enlaces y la ficha de la lectura que lo contiene.
        copia.querySelectorAll(".cuerpo-correo").forEach((e) => e.remove());
        copia.querySelectorAll("[data-prueba='hostil']").forEach((e) => e.remove());
        // Los avisos pasajeros de la propia web (con carga, el flujo de eventos se reconecta y avisa) no son del correo.
        copia.querySelectorAll(".avisos").forEach((e) => e.replaceChildren());
        // Y lo que la web dice del flujo de eventos («los eventos en vivo no están llegando») mientras se reconecta.
        copia.querySelectorAll(".solo-lectores").forEach((e) => e.remove());
        // Un correo que se pusiera por encima de la web taparía puntos de fuera: aquí, cuántos puntos que **no** son del marco caen sobre
        // él (tiene que ser ninguno) y qué hay en el lateral, que no depende del alto del correo.
        const puntos: string[] = [];
        let tapados = 0;
        const marco = document.querySelector("iframe[data-prueba='correo-iframe']")?.getBoundingClientRect();
        for (let y = 20; y < window.innerHeight; y += 90) {
            for (let x = 20; x < window.innerWidth; x += 120) {
                const dentro = marco && x >= marco.left && x <= marco.right && y >= marco.top && y <= marco.bottom;
                const e = document.elementFromPoint(x, y);
                if (!dentro && e instanceof HTMLIFrameElement) tapados += 1;
                if (x < 240) puntos.push(`${x},${y}:${e?.tagName}.${(e as HTMLElement | null)?.className ?? ""}`);
            }
        }
        return {
            url: location.href,
            titulo: document.title,
            cabeza: document.head.innerHTML.replace(/\s+/g, " "),
            cuerpo: copia.querySelector("body")?.innerHTML.replace(/\s+/g, " ") ?? "",
            hojas: document.styleSheets.length,
            hojasAdoptadas: document.adoptedStyleSheets.length,
            reglas: Array.from(document.styleSheets).map((h) => { try { return h.cssRules.length; } catch { return -1; } }),
            cookie: document.cookie,
            almacenLocal: JSON.stringify(localStorage),
            almacenSesion: JSON.stringify(sessionStorage),
            nombre: window.name,
            marcadoTop: ventana.__ataca ?? null,
            claseRaiz: document.documentElement.className,
            estiloRaiz: document.documentElement.getAttribute("style"),
            estiloCuerpo: document.body.getAttribute("style"),
            puntos: puntos.join("|"),
            tapados
        };
    });
}

/** Espera una promesa como mucho `ms` y, si no llega (un marco que se ha quedado a medias), da el valor de reserva. */
export async function conPlazo<T>(promesa: Promise<T>, ms: number, reserva: T): Promise<T> {
    let reloj: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([promesa.catch(() => reserva), new Promise<T>((listo) => { reloj = setTimeout(() => listo(reserva), ms); })]);
    } finally {
        if (reloj) clearTimeout(reloj);
    }
}

/** Lo que dice de más una huella frente a la de referencia (vacío si es igual): para un texto, la zona donde empieza a diferir. */
export function diferencias(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
    return Object.keys({ ...a, ...b })
        .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
        .map((k) => {
            const x = String(JSON.stringify(a[k]) ?? "");
            const y = String(JSON.stringify(b[k]) ?? "");
            let i = 0;
            while (i < x.length && i < y.length && x[i] === y[i]) i += 1;
            const desde = Math.max(0, i - 60);
            return `${k}: …${x.slice(desde, i + 120)}… → …${y.slice(desde, i + 120)}…`;
        });
}

/**
 * Toca lo que hay dentro del marco como lo haría una persona: pulsa enlaces, botones, imágenes con mapa… y da Enter y Espacio con
 * el foco puesto. Sin `conModificadores` (clic normal, teclado): no debe abrir nada, navegar ni mandar nada. Con ellos (Ctrl, el
 * botón del medio, Mayús) la persona **pide** abrir el enlace en otra pestaña, y eso lo hace el navegador aunque el marco no tenga
 * `allow-popups`: ahí solo se vigila que no corra nada y que lo que se abra sea lo que el enlace decía.
 */
export async function tocar(_page: Page, marco: Frame, conModificadores = false): Promise<void> {
    const dentro = marco.locator("a, area, button, input, summary, img[usemap], [tabindex], [contenteditable], form");
    const n = Math.min(await dentro.count().catch(() => 0), 3);
    const variantes: Parameters<ReturnType<Frame["locator"]>["click"]>[0][] = conModificadores ? [{ modifiers: ["Control"] }, { button: "middle" }, { modifiers: ["Shift"] }] : [{}, { clickCount: 2 }];
    for (let i = 0; i < n; i += 1) {
        const el = dentro.nth(i);
        for (const opciones of variantes) {
            await el.click({ force: true, timeout: 120, noWaitAfter: true, ...opciones }).catch(() => {});
        }
        if (!conModificadores) {
            // El teclado, siempre sobre el elemento (nunca suelto: un Enter suelto lo recibiría la web de fuera, no el correo).
            await el.press("Enter", { timeout: 120, noWaitAfter: true }).catch(() => {});
            await el.press("Space", { timeout: 120, noWaitAfter: true }).catch(() => {});
        }
    }
}

/** Para el informe: una línea por ataque en el fichero que diga `ATENEA_HOSTIL_SALIDA`, si lo dice. */
export function apuntar(linea: Record<string, unknown>): void {
    const ruta = process.env.ATENEA_HOSTIL_SALIDA;
    if (ruta) appendFileSync(ruta, `${JSON.stringify(linea)}\n`);
}
