// La prueba de punta a punta de los dos orígenes (contrato v0.7): Chromium, Caddy con dos nombres (`panel.localhost` y
// `nube.localhost`), la puerta de verdad, Correo y Archivos de verdad y una web de juguete en `/`. Ver `pruebas/origenes/montaje.mjs`
// para lo que hace falta (la puerta y Archivos clonados y construidos, y Caddy); sin ello, la prueba se salta diciendo qué falta.
//
//   ATENEA_PUERTA_DIR=… ATENEA_ARCHIVOS_DIR=… ATENEA_CADDY=… npm run pruebas:origenes
//
// Como en la otra configuración, si el sistema no tiene las bibliotecas del navegador (NixOS), `ATENEA_PRUEBAS_LD_LIBRARY_PATH`.

import { defineConfig, devices } from "@playwright/test";

const bibliotecas = process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH;

export default defineConfig({
    testDir: "pruebas/origenes",
    testMatch: "**/*.e2e.ts",
    timeout: 60_000,
    expect: { timeout: 10_000 },
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: [["list"]],
    use: {
        locale: "es-ES",
        timezoneId: "Europe/Madrid",
        trace: "off",
        screenshot: "off",
        video: "off",
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
        ...(bibliotecas ? { launchOptions: { env: { ...(process.env as Record<string, string>), LD_LIBRARY_PATH: bibliotecas } } } : {})
    }
});
