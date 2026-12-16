// Las capturas para el PR: escritorio (1280×900) y móvil (390×844), en claro y en oscuro. Se hace con la web construida, el
// servidor de la app y la puerta de juguete, así que no hace falta ni un servidor de verdad ni un dominio:
//
//   npm run build && npm run capturas
//
// Deja los PNG en `capturas/`.

import { mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { levantarAplicacion } from "./e2e/juguete/aplicacion.mjs";
import { levantarPuerta } from "./e2e/juguete/puerta.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const DESTINO = join(AQUI, "..", "capturas");
const PUERTO = Number(process.env.ATENEA_PRUEBA_PUERTO ?? 8799);

const esperar = (ms) => new Promise((listo) => setTimeout(listo, ms));

/** Un tamaño de ventana y un tema, para no repetir la letra de cada captura. */
const TAMANOS = {
    escritorio: { width: 1280, height: 900 },
    movil: { width: 390, height: 844 }
};

async function main() {
    mkdirSync(DESTINO, { recursive: true });
    const aplicacion = await levantarAplicacion();
    const puerta = await levantarPuerta({ puerto: PUERTO, appPuerto: aplicacion.puerto });
    // En NixOS el Chromium necesita sus bibliotecas aparte (como en `playwright.config.ts`).
    const bibliotecas = process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH;
    const navegador = await chromium.launch(bibliotecas ? { env: { ...process.env, LD_LIBRARY_PATH: bibliotecas } } : {});

    try {
        for (const tamano of ["escritorio", "movil"]) {
            for (const tema of ["claro", "oscuro"]) {
                const contexto = await navegador.newContext({
                    viewport: TAMANOS[tamano],
                    colorScheme: tema === "oscuro" ? "dark" : "light",
                    locale: "es-ES",
                    timezoneId: "Europe/Madrid",
                    deviceScaleFactor: 2,
                    // Un móvil de verdad: sin hover y con dedo, para que salgan los estilos que tocan.
                    ...(tamano === "movil" ? { isMobile: true, hasTouch: true } : {})
                });
                const pagina = await contexto.newPage();

                // La bandeja, con la lista y el lateral.
                await pagina.goto(`${puerta.url}/correo/`);
                await pagina.getByRole("heading", { name: "Recibidos" }).waitFor();
                // Se espera a que la lista esté pintada (los correos llegan después de las carpetas).
                await pagina.getByRole("link", { name: /Presupuesto del trimestre/ }).waitFor();
                await esperar(300);
                await pagina.screenshot({ path: join(DESTINO, `bandeja-${tamano}-${tema}.png`), fullPage: false });

                // Y un correo abierto, que es la otra mitad de la web.
                await pagina.getByRole("link", { name: /Presupuesto del trimestre/ }).click();
                await pagina.getByRole("heading", { name: "Presupuesto del trimestre" }).waitFor();
                await esperar(300);
                await pagina.screenshot({ path: join(DESTINO, `correo-${tamano}-${tema}.png`), fullPage: false });

                await contexto.close();
            }
        }
    } finally {
        await navegador.close();
        puerta.cerrar();
        aplicacion.cerrar();
    }
}

await main();
// Los relojes de la app y de la puerta dejan el proceso vivo: aquí ya está todo hecho.
process.exit(0);
