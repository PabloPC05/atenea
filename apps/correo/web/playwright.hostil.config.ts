// Los correos hostiles contra la web de verdad y contra el filtro de CSS sin red de seguridad (`pruebas/hostil/`). Son muchas
// pruebas (el banco entero, tres veces), así que van aparte de las de punta a punta de siempre y en paralelo (cada una solo lee).
// Mismo servidor de juguete que `playwright.config.ts`, y lo mismo para el navegador en NixOS:
//
//   ATENEA_PRUEBAS_LD_LIBRARY_PATH=/nix/store/…-lib:/nix/store/… npm run pruebas:hostil
//
// Con `ATENEA_HOSTIL_SALIDA=<fichero>` cada ataque deja una línea de JSON con lo que se midió (para el informe).

import { defineConfig, devices } from "@playwright/test";

const PUERTO = Number(process.env.ATENEA_PRUEBA_PUERTO ?? 8799);
const BASE = `http://127.0.0.1:${PUERTO}`;
const bibliotecas = process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH;

export default defineConfig({
    testDir: "pruebas/hostil",
    testMatch: "**/*.e2e.ts",
    timeout: 60_000,
    expect: { timeout: 7_000 },
    fullyParallel: true,
    workers: Number(process.env.ATENEA_HOSTIL_TRABAJADORES ?? 4),
    retries: 0,
    reporter: [["list"]],
    use: {
        baseURL: BASE,
        locale: "es-ES",
        timezoneId: "Europe/Madrid",
        trace: "off",
        screenshot: "off",
        video: "off",
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
        ...(bibliotecas ? { launchOptions: { env: { ...(process.env as Record<string, string>), LD_LIBRARY_PATH: bibliotecas } } } : {})
    },
    webServer: {
        command: "node pruebas/e2e/juguete/arrancar.mjs",
        url: `${BASE}/salud`,
        reuseExistingServer: false,
        timeout: 60_000,
        stdout: "pipe",
        stderr: "pipe",
        env: { ATENEA_PRUEBA_PUERTO: String(PUERTO) }
    }
});
