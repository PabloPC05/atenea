// La web en el móvil (390 px de ancho): la barra lateral se abre con su botón, todo se lee sin arrastrar de lado y los
// botones se alcanzan. Es el mismo Chromium, con la pantalla de un teléfono.

import { expect, test } from '@playwright/test';

test.skip(({ isMobile }) => isMobile !== true, 'esto es la prueba del móvil');

test('la barra lateral se abre con el botón y se cierra al elegir', async ({ page }) => {
  await page.goto('/archivos/');
  const menu = page.getByRole('button', { name: 'Menú' });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');

  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  const barra = page.getByRole('navigation', { name: 'Secciones' });
  await expect(barra).toBeVisible();

  await barra.getByRole('link', { name: 'Papelera' }).click();
  await expect(page).toHaveURL(/\/archivos\/papelera$/);
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
});

test('en 360 px no se sale nada de la pantalla', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  for (const ruta of ['/archivos/', '/archivos/Universidad', '/archivos/Universidad/tasa.pdf', '/archivos/papelera']) {
    await page.goto(ruta);
    const desborda = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(desborda, `«${ruta}» no puede arrastrarse de lado`).toBeLessThanOrEqual(1);
  }
});

test('se puede entrar en una carpeta y abrir un archivo con el dedo', async ({ page }) => {
  await page.goto('/archivos/');
  await page.getByRole('link', { name: 'Universidad' }).tap();
  await expect(page.getByRole('heading', { name: 'Universidad', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'tasa.pdf' }).tap();
  await expect(page.getByRole('heading', { name: 'tasa.pdf', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Descargar' })).toBeVisible();
});
