// Las pruebas de punta a punta de la web de Archivos: contra el servidor de este repositorio y una puerta de juguete
// que firma como la de verdad (`e2e/servidores.mjs`). El navegador es el Chromium que ya hay instalado.
//
// Si el sistema no tiene las bibliotecas del navegador en la ruta de siempre (en NixOS pasa), se le pasan solo a él:
//
//   ATENEA_PRUEBAS_LD_LIBRARY_PATH=… npm run e2e

import { defineConfig, devices } from '@playwright/test';

const bibliotecas = process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH;

/** La dirección de la puerta de juguete (la de las pruebas). */
export const PUERTA = 'http://127.0.0.1:18790';

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts$/,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // Una cosa pesada a la vez: un solo navegador, sin pruebas en paralelo.
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: PUERTA,
    locale: 'es-ES',
    timezoneId: 'UTC',
    screenshot: 'only-on-failure',
    trace: 'off',
    launchOptions: bibliotecas ? { env: { ...(process.env as Record<string, string>), LD_LIBRARY_PATH: bibliotecas } } : {},
  },
  projects: [
    { name: 'escritorio', use: { viewport: { width: 1280, height: 900 } } },
    { name: 'movil', use: { ...devices['Pixel 5'], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: 'node e2e/servidores.mjs',
    url: `${PUERTA}/salud-juguete`,
    reuseExistingServer: false,
    timeout: 90_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
