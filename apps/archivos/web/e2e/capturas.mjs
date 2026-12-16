// Las capturas de la web, con el Chromium de las pruebas: escritorio y móvil, en claro y en oscuro.
//
//   npm run capturas        (deja los PNG en `capturas/`)
//
// Levanta el servidor y la puerta de juguete (`e2e/servidores.mjs`), entra con el navegador y hace las fotos. No sale de
// 127.0.0.1. Si el sistema no tiene las bibliotecas del navegador en la ruta de siempre, se le pasan a él:
//
//   ATENEA_PRUEBAS_LD_LIBRARY_PATH=… npm run capturas

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

import { arrancarServidores } from './servidores.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const CAPTURAS = join(AQUI, '..', 'capturas');

/** Una foto con su nombre, el tema y el tamaño. */
const FOTOS = [
  { archivo: 'escritorio-claro.png', ruta: '/archivos/', tema: 'light', ancho: 1280, alto: 900 },
  { archivo: 'escritorio-oscuro.png', ruta: '/archivos/Universidad', tema: 'dark', ancho: 1280, alto: 900 },
  { archivo: 'escritorio-detalles.png', ruta: '/archivos/Universidad/tasa.pdf', tema: 'light', ancho: 1280, alto: 900, elemento: '.detalles' },
  { archivo: 'movil-claro.png', ruta: '/archivos/', tema: 'light', ancho: 390, alto: 844 },
  { archivo: 'movil-oscuro.png', ruta: '/archivos/Universidad', tema: 'dark', ancho: 390, alto: 844 },
];

const servidores = await arrancarServidores();
const bibliotecas = process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH;
const navegador = await chromium.launch(bibliotecas ? { env: { ...process.env, LD_LIBRARY_PATH: bibliotecas } } : {});

mkdirSync(CAPTURAS, { recursive: true });
try {
  for (const foto of FOTOS) {
    const contexto = await navegador.newContext({
      viewport: { width: foto.ancho, height: foto.alto },
      colorScheme: foto.tema,
      locale: 'es-ES',
      timezoneId: 'UTC',
      deviceScaleFactor: 1,
      isMobile: foto.ancho < 500,
      hasTouch: foto.ancho < 500,
    });
    const pagina = await contexto.newPage();
    await pagina.goto(`${servidores.base}${foto.ruta}`);
    await pagina.getByRole('heading', { level: 1 }).first().waitFor();
    // Un respiro para que la vista previa y los iconos estén puestos.
    await pagina.waitForTimeout(600);
    if (foto.elemento) {
      // Un trozo de la pantalla (los detalles de un archivo), que es lo que se quiere enseñar.
      const trozo = pagina.locator(foto.elemento);
      await trozo.scrollIntoViewIfNeeded();
      await pagina.waitForTimeout(200);
      await trozo.screenshot({ path: join(CAPTURAS, foto.archivo) });
    } else {
      await pagina.screenshot({ path: join(CAPTURAS, foto.archivo) });
    }
    console.log(`captura: ${foto.archivo}`);
    await contexto.close();
  }
} finally {
  await navegador.close();
  await servidores.cerrar();
}
