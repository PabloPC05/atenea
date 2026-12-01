// Las pruebas de punta a punta: la web de verdad (la construida en `dist/`), servida por el servidor de la app de la rama, detrás
// de una puerta de juguete que quita el prefijo y firma como la de verdad (contrato §3 y §4.4). El Chromium, el que ya hay en
// `~/.cache/ms-playwright`: no se descarga otro.

import { defineConfig, devices } from "@playwright/test";

const PUERTO = Number(process.env.ATENEA_PRUEBA_PUERTO ?? 8799);
const BASE = `http://127.0.0.1:${PUERTO}`;

export default defineConfig({
    testDir: "pruebas/e2e",
    testMatch: "**/*.e2e.ts",
    timeout: 30_000,
    expect: { timeout: 7_000 },
    fullyParallel: false,
    workers: 1,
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
        viewport: { width: 1280, height: 900 }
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
