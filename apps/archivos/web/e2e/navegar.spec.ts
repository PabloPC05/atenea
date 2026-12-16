// El recorrido completo de la web: navegar, buscar, subir, organizar, ver, compartir y los errores.
//
// Se prueba en el navegador de escritorio (el móvil tiene su archivo, `movil.spec.ts`), contra el servidor de este
// repositorio y la puerta de juguete de `e2e/servidores.mjs`.

import { expect, test, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test.skip(({ isMobile }) => isMobile === true, 'el recorrido completo se prueba en el navegador de escritorio');

/** La carpeta que sirve el servidor: la construcción de la web (`web/dist`). */
const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

/** La fila de la lista de una cosa, por su nombre. */
const fila = (page: Page, nombre: string) => page.getByRole('row', { name: new RegExp(nombre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });

/** La casilla de una fila (marcarla es elegirla sin abrirla). */
const casilla = (page: Page, nombre: string) => page.getByRole('checkbox', { name: `Elegir ${nombre}`, exact: true });

/** El aviso de error de la web, que lleva el mensaje del servidor. */
const avisoDeError = (page: Page) => page.locator('p.aviso[role="alert"]');

test.describe('navegar', () => {
  test('la raíz enseña las carpetas y los archivos, con la barra lateral y las migas', async ({ page }) => {
    await page.goto('/archivos/');

    await expect(page.getByRole('heading', { name: 'Mi unidad', level: 1 })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Secciones' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Dónde estás' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Universidad' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Fotos' })).toBeVisible();
    await expect(fila(page, 'Presupuesto 2026.csv')).toBeVisible();
    // Las carpetas van delante de los archivos.
    const nombres = await page.locator('table.tabla tbody .celda-nombre a').allTextContents();
    expect(nombres.slice(0, 3)).toEqual(['Fotos', 'Notas', 'Universidad']);
  });

  test('recargar una carpeta no deja ninguna petición fallida en la consola', async ({ page }) => {
    // Una dirección (`/archivos/<ruta>`) no distingue una carpeta de un archivo: la web preguntaba por `/id?ruta=` y,
    // como era una carpeta, el servidor contestaba 422 y el navegador apuntaba «Failed to load resource» en cada
    // recarga. Ahora el servidor pone en el index.html lo que ya sabe de la ruta (`<meta name="atenea-que-es">`).
    const quejas: string[] = [];
    page.on('response', (respuesta) => {
      if (respuesta.status() >= 400) quejas.push(`${respuesta.status()} ${respuesta.url()}`);
    });
    page.on('console', (mensaje) => {
      if (mensaje.type() === 'error') quejas.push(`consola: ${mensaje.text()}`);
    });

    await page.goto('/archivos/Universidad/Matricula/2024');
    await expect(page.getByRole('heading', { name: '2024', level: 1 })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: '2024', level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'notas.txt' })).toBeVisible();
    expect(quejas).toEqual([]);
  });

  test('entrar en una carpeta cambia la dirección y se puede recargar', async ({ page }) => {
    await page.goto('/archivos/');
    await page.getByRole('link', { name: 'Universidad' }).click();

    await expect(page).toHaveURL(/\/archivos\/Universidad$/);
    await expect(page.getByRole('heading', { name: 'Universidad', level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'tasa.pdf' })).toBeVisible();

    await page.getByRole('link', { name: 'Matricula' }).click();
    await page.getByRole('link', { name: '2024' }).click();
    await expect(page).toHaveURL(/\/archivos\/Universidad\/Matricula\/2024$/);

    // Recargar: la misma carpeta, sin perder nada.
    await page.reload();
    await expect(page.getByRole('heading', { name: '2024', level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'notas.txt' })).toBeVisible();

    // Y las migas llevan de vuelta.
    await page.getByRole('navigation', { name: 'Dónde estás' }).getByRole('link', { name: 'Universidad' }).click();
    await expect(page).toHaveURL(/\/archivos\/Universidad$/);
  });

  test('se ordena por nombre, por tamaño y por fecha, y se cambia a cuadrícula', async ({ page }) => {
    await page.goto('/archivos/Universidad');

    await page.getByRole('button', { name: /Ordenar por tamaño/ }).click();
    const tamanos = await page.locator('table.tabla tbody tr td.col-tamano').allTextContents();
    expect(tamanos[0]).toBe('—'); // la carpeta primero, siempre

    await page.getByRole('button', { name: /Ordenar por nombre/ }).click();
    const nombres = await page.locator('table.tabla tbody .celda-nombre a').allTextContents();
    expect(nombres[0]).toBe('Matricula');

    await page.getByRole('button', { name: /Cuadrícula/ }).click();
    await expect(page.locator('ul.cuadricula')).toBeVisible();
    await expect(page.getByRole('link', { name: /tasa\.pdf/ })).toBeVisible();
    await page.getByRole('button', { name: /^Lista$/ }).click();
    await expect(page.locator('table.tabla')).toBeVisible();
  });

  test('buscar por el texto de los documentos, con los resultados en la misma vista', async ({ page }) => {
    await page.goto('/archivos/');
    await page.getByRole('searchbox', { name: 'Buscar archivos' }).fill('matricula');
    await page.getByRole('button', { name: 'Buscar' }).click();

    await expect(page).toHaveURL(/q=matricula/);
    await expect(page.getByRole('heading', { name: /Resultados de «matricula»/ })).toBeVisible();
    await expect(page.getByRole('link', { name: 'acta.txt' })).toBeVisible();
    await expect(page.locator('ul.resultados')).toContainText('en el texto');

    // Y se puede recargar: la búsqueda va en la dirección.
    await page.reload();
    await expect(page.getByRole('link', { name: 'acta.txt' })).toBeVisible();
  });

  test('abrir un archivo no deja ningún error en la consola ni pide nada que no exista', async ({ page }) => {
    // La dirección `/archivos/<ruta>` no distingue una carpeta de un archivo. Antes se preguntaba primero por la
    // carpeta, así que **cada** ficha de archivo dejaba un 404 en la consola (`…/archivos?carpeta=Universidad%2Ftasa.pdf`)
    // y gastaba dos peticiones donde cabe una.
    const quejas: string[] = [];
    page.on('response', (respuesta) => {
      if (respuesta.status() >= 400) quejas.push(`${respuesta.status()} ${respuesta.url()}`);
    });
    page.on('console', (mensaje) => {
      if (mensaje.type() === 'error') quejas.push(`consola: ${mensaje.text()}`);
    });

    await page.goto('/archivos/Universidad/tasa.pdf');
    await expect(page.getByRole('heading', { name: 'tasa.pdf', level: 1 })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Detalles del archivo' })).toBeVisible();
    expect(quejas).toEqual([]);
  });

  test('abrir un PDF enseña su vista previa, su ID y la cita del contrato', async ({ page }) => {
    await page.goto('/archivos/Universidad/tasa.pdf');

    await expect(page.getByRole('heading', { name: 'tasa.pdf', level: 1 })).toBeVisible();
    const vista = page.locator('iframe[title="Vista previa de tasa.pdf"]');
    await expect(vista).toBeVisible();
    const src = await vista.getAttribute('src');
    expect(src).toMatch(/^\/archivos\/ver\/f_[0-9a-z]{8}$/);

    // Los detalles: el ID, la ruta, el tamaño y la cita de la memoria (§6).
    const detalles = page.getByRole('region', { name: 'Detalles del archivo' });
    const id = (await detalles.locator('dd code').first().textContent())?.trim() ?? '';
    expect(id).toMatch(/^f_[0-9a-z]{8}$/);
    await expect(detalles.locator('code', { hasText: `[doc: ${id}` })).toBeVisible();
    await expect(detalles).toContainText('Universidad');

    // Los usos se los pide a la memoria (§6, v0.6), que no lo cita en ningún sitio: se dice y no que «no hay usos».
    await expect(detalles).toContainText('Ninguna nota de la memoria lo cita todavía.');

    // Y se descarga con su nombre.
    const descarga = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Descargar' }).click();
    const fichero = await descarga;
    expect(fichero.suggestedFilename()).toBe('tasa.pdf');
  });

  test('sin memoria no se inventan los usos: se dice que no está', async ({ page, baseURL }) => {
    // La memoria es una pieza aparte y opcional (§2, §6): si no está instalada, la web lo dice y sigue. Con esta
    // galleta, la memoria de juguete contesta 404, como una instalación que no la tiene.
    await page.context().addCookies([{ name: 'atenea-pruebas-sin-memoria', value: '1', url: baseURL as string }]);
    await page.goto('/archivos/Universidad/tasa.pdf');
    const detalles = page.getByRole('region', { name: 'Detalles del archivo' });
    await expect(detalles).toContainText('La memoria no está instalada o no ha contestado');
    expect(await page.getByRole('heading', { name: 'tasa.pdf', level: 1 }).isVisible()).toBe(true);
  });

  test('la vista previa lleva la CSP de la suite sin cerrarse a la propia web, y se sigue viendo', async ({ page, request }) => {
    // La vista previa se enseña **dentro de un `<iframe>`** de la misma web. Con la política de la suite tal cual
    // (`frame-ancestors 'none'`) Chromium no pinta el documento en el marco («Framing … violates the following Content
    // Security Policy directive: "frame-ancestors 'none'". The request has been blocked»): el visor del PDF se queda en
    // blanco. Lleva la misma política, salvo esa directiva, que pasa a «el mismo origen», y `Referrer-Policy` como el
    // resto.
    const vistas: { politica: string; referente: string }[] = [];
    const quejas: string[] = [];
    page.on('response', (respuesta) => {
      if (!respuesta.url().includes('/ver/')) return;
      const cabeceras = respuesta.headers();
      vistas.push({ politica: cabeceras['content-security-policy'] ?? '', referente: cabeceras['referrer-policy'] ?? '' });
    });
    page.on('console', (mensaje) => {
      if (mensaje.type() === 'error' && /content security policy|frame-ancestors|refused to/i.test(mensaje.text())) quejas.push(mensaje.text());
    });

    // El PDF (en su `<iframe>`) y una imagen (en un `<img>`): los dos piden la vista previa.
    await page.goto('/archivos/Universidad/tasa.pdf');
    await expect(page.locator('iframe[title="Vista previa de tasa.pdf"]')).toBeVisible();
    await page.goto('/archivos/Fotos/viaje.png');
    const imagen = page.locator('img[alt="Vista previa de viaje.png"]');
    await expect.poll(() => imagen.evaluate((uno) => (uno as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    // Y el texto, por la vista previa tal cual (lo que se sirve en línea es `text/plain`).
    const documento = await request.get('/api/v1/archivos/id?ruta=Universidad/acta.txt');
    const { id } = (await documento.json()) as { id: string };
    await page.goto(`/archivos/ver/${id}`);
    expect(await page.evaluate(() => document.body.innerText)).toContain('Acta de la reunion del 12 de noviembre');

    expect(vistas.length, 'las tres vistas previas pasan por /ver').toBeGreaterThanOrEqual(3);
    for (const vista of vistas) {
      expect(vista.politica, 'la política de la suite, con el marco abierto a la propia web').toContain("default-src 'self'");
      expect(vista.politica).toContain("frame-ancestors 'self'");
      expect(vista.politica, 'nunca `frame-ancestors none`: la web dejaría de ver el PDF').not.toContain("frame-ancestors 'none'");
      expect(vista.referente).toBe('same-origin');
    }
    expect(quejas, 'ni una queja de la CSP en la consola').toEqual([]);
  });

  test('una imagen se ve en la vista previa', async ({ page }) => {
    await page.goto('/archivos/Fotos/viaje.png');
    const imagen = page.locator('img[alt="Vista previa de viaje.png"]');
    await expect(imagen).toBeVisible();
    expect(await imagen.getAttribute('src')).toMatch(/^\/archivos\/ver\/f_/);
    // Y llegan los bytes: la vista previa va firmada, y el `<img>` pasa por la puerta como todo lo demás.
    await expect.poll(() => imagen.evaluate((uno) => (uno as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  });

  test('lo que el navegador no pinta sin ejecutar nada se dice, en vez de dejar una imagen rota', async ({ page }) => {
    // Un SVG (y un HEIC) lleva icono de imagen, pero el servidor no lo manda en línea: 415. Antes la web lo pintaba en
    // un `<img>` que quedaba en blanco (`naturalWidth: 0`), sin decir nada.
    const peticiones: string[] = [];
    page.on('response', (respuesta) => {
      if (respuesta.url().includes('/ver/')) peticiones.push(`${respuesta.status()} ${respuesta.url()}`);
    });

    await page.goto('/archivos/Fotos/esquema.svg');
    await expect(page.getByRole('heading', { name: 'esquema.svg' })).toBeVisible();
    await expect(page.locator('p.no-se-ve')).toContainText('Este tipo de imagen no se ve aquí');
    await expect(page.locator('img')).toHaveCount(0);
    expect(peticiones, 'ni se pide la vista previa de lo que no se puede ver').toEqual([]);
  });

  test('subir un archivo por trozos, con su progreso, y verlo en la carpeta', async ({ page }) => {
    const carpeta = `Subidas ${Date.now()}`;
    await page.goto('/archivos/');
    await page.getByRole('button', { name: /^Carpeta$/ }).click();
    await page.getByRole('dialog', { name: 'Carpeta nueva' }).getByLabel('Nombre').fill(carpeta);
    await page.getByRole('dialog', { name: 'Carpeta nueva' }).getByRole('button', { name: 'Crear' }).click();
    await expect(page.getByRole('link', { name: carpeta })).toBeVisible();
    await page.getByRole('link', { name: carpeta }).click();
    await expect(page).toHaveURL(new RegExp(`/archivos/${encodeURIComponent(carpeta)}$`));

    const contenido = 'una nota subida por las pruebas\n'.repeat(2000); // ~64 KB: más de un trozo pequeño
    await page.locator('input[type="file"][aria-label="Archivos para subir"]').setInputFiles({
      name: 'nota-de-prueba.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(contenido, 'utf8'),
    });

    const subidas = page.getByRole('complementary', { name: 'Subidas' });
    await expect(subidas).toBeVisible();
    await expect(subidas).toContainText('nota-de-prueba.txt');
    await expect(subidas).toContainText('subida', { timeout: 30_000 });

    // Y ya está en la carpeta, con su ID del contrato.
    await expect(page.getByRole('link', { name: 'nota-de-prueba.txt' })).toBeVisible();
    await page.getByRole('link', { name: 'nota-de-prueba.txt' }).click();
    const detalles = page.getByRole('region', { name: 'Detalles del archivo' });
    const id = (await detalles.locator('dd code').first().textContent())?.trim() ?? '';
    expect(id).toMatch(/^f_[0-9a-z]{8}$/);
  });

  test('crear una carpeta, renombrarla, moverla y tirarla a la papelera para recuperarla', async ({ page }) => {
    const nombre = `Pruebas ${Date.now()}`;
    await page.goto('/archivos/');

    // Crear.
    await page.getByRole('button', { name: /^Carpeta$/ }).click();
    await page.getByRole('dialog', { name: 'Carpeta nueva' }).getByLabel('Nombre').fill(nombre);
    await page.getByRole('dialog', { name: 'Carpeta nueva' }).getByRole('button', { name: 'Crear' }).click();
    await expect(page.getByRole('link', { name: nombre })).toBeVisible();

    // Renombrar (con la selección de la fila).
    await casilla(page, nombre).check();
    await page.getByRole('button', { name: 'Renombrar' }).click();
    const renombrar = page.getByRole('dialog', { name: 'Renombrar' });
    await renombrar.getByLabel('Nombre nuevo').fill(`${nombre} renombrada`);
    await renombrar.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByRole('link', { name: `${nombre} renombrada` })).toBeVisible();

    // Mover a Universidad, con el diálogo que deja elegir carpeta.
    await casilla(page, `${nombre} renombrada`).check();
    await page.getByRole('button', { name: 'Mover', exact: true }).click();
    const mover = page.getByRole('dialog', { name: /Mover 1 elemento/ });
    await mover.getByRole('button', { name: 'Universidad' }).click();
    await mover.getByRole('button', { name: 'Mover aquí' }).click();
    await expect(page.getByRole('link', { name: `${nombre} renombrada` })).toHaveCount(0);
    await page.getByRole('link', { name: 'Universidad' }).click();
    await expect(page.getByRole('link', { name: `${nombre} renombrada` })).toBeVisible();

    // A la papelera y de vuelta.
    await casilla(page, `${nombre} renombrada`).check();
    await page.getByRole('button', { name: /A la papelera/ }).click();
    await page.getByRole('dialog', { name: 'A la papelera' }).getByRole('button', { name: 'A la papelera' }).click();
    await expect(page.getByRole('link', { name: `${nombre} renombrada` })).toHaveCount(0);

    await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Papelera' }).click();
    await expect(page).toHaveURL(/\/archivos\/papelera$/);
    const enPapelera = fila(page, `${nombre} renombrada`);
    await expect(enPapelera).toBeVisible();
    await enPapelera.getByRole('button', { name: 'Recuperar' }).click();
    await expect(page.getByRole('link', { name: `${nombre} renombrada` })).toHaveCount(0);

    // Y ha vuelto a su sitio, dentro de Universidad (la papelera no lleva migas: se va por la barra lateral).
    await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Mi unidad' }).click();
    await page.getByRole('link', { name: 'Universidad' }).click();
    await expect(page.getByRole('link', { name: `${nombre} renombrada` })).toBeVisible();
  });

  test('Recientes enseña lo último tocado en cualquier carpeta y abre el documento', async ({ page, request }) => {
    const nombre = `reciente-${Date.now()}.txt`;
    const subida = await request.post(`/api/v1/archivos/subir?nombre=${encodeURIComponent(nombre)}`, { data: Buffer.from('hola reciente') });
    expect(subida.ok()).toBeTruthy();

    await page.goto('/archivos/recientes');
    await expect(page.getByRole('heading', { name: 'Recientes', level: 1 })).toBeVisible();
    const enlace = page.getByRole('link', { name: nombre });
    await expect(enlace).toBeVisible();
    await expect(enlace).toHaveAttribute('href', `/archivos/${encodeURIComponent(nombre)}`);
    await enlace.click();
    await expect(page.getByRole('heading', { name: nombre, level: 1 })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Detalles del archivo' })).toBeVisible();
  });

  test('vaciar la papelera pide confirmación y la deja vacía', async ({ page, request }) => {
    const nombre = `para-vaciar-${Date.now()}.txt`;
    const subida = await request.post(`/api/v1/archivos/subir?nombre=${encodeURIComponent(nombre)}`, { data: Buffer.from('se va a vaciar') });
    expect(subida.ok()).toBeTruthy();
    const { id } = (await subida.json()) as { id: string };
    const tirado = await request.post('/api/v1/archivos/papelera', { data: { id } });
    expect(tirado.ok()).toBeTruthy();

    await page.goto('/archivos/papelera');
    await expect(fila(page, nombre)).toBeVisible();
    await page.getByRole('button', { name: 'Vaciar papelera' }).click();
    const dialogo = page.getByRole('dialog', { name: 'Vaciar la papelera' });
    await expect(dialogo).toBeVisible();
    await expect(dialogo).toContainText('no se podrá recuperar');
    // Cancelar no vacía nada.
    await dialogo.getByRole('button', { name: 'Cancelar' }).click();
    await expect(fila(page, nombre)).toBeVisible();

    await page.getByRole('button', { name: 'Vaciar papelera' }).click();
    await page.getByRole('dialog', { name: 'Vaciar la papelera' }).getByRole('button', { name: 'Vaciar la papelera' }).click();
    await expect(page.getByText(/Papelera vaciada:/).first()).toBeVisible();
    await expect(page.getByText('La papelera está vacía.')).toBeVisible();
    await expect(fila(page, nombre)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Vaciar papelera' })).toBeDisabled();
  });

  test('seleccionar con Mayúsculas y con ⌘/Ctrl, y ordenar la selección', async ({ page }) => {
    await page.goto('/archivos/');
    await expect(page.getByRole('heading', { name: 'Mi unidad', level: 1 })).toBeVisible();
    const nombres = await page.locator('table.tabla tbody .celda-nombre a').allTextContents();
    expect(nombres.length).toBeGreaterThan(2);

    // Un clic en la fila de al lado del nombre (no en el enlace) elige una sola.
    await fila(page, nombres[0] as string).locator('td.col-tamano').click();
    await expect(page.locator('table.tabla tbody tr.seleccionada')).toHaveCount(1);

    // Mayúsculas: el tramo hasta la tercera.
    await fila(page, nombres[2] as string).locator('td.col-tamano').click({ modifiers: ['Shift'] });
    await expect(page.locator('table.tabla tbody tr.seleccionada')).toHaveCount(3);

    // ⌘/Ctrl: se suma una más.
    await fila(page, nombres[3] as string).locator('td.col-tamano').click({ modifiers: ['Control'] });
    await expect(page.locator('table.tabla tbody tr.seleccionada')).toHaveCount(4);

    // Escape la deja vacía.
    await page.keyboard.press('Escape');
    await expect(page.locator('table.tabla tbody tr.seleccionada')).toHaveCount(0);
  });

  test('lo que cambia en otro sitio se ve solo, con los eventos del servidor', async ({ page, request }) => {
    await page.goto('/archivos/');
    await expect(page.getByRole('heading', { name: 'Mi unidad', level: 1 })).toBeVisible();

    const nombre = `Llegada ${Date.now()}`;
    const respuesta = await request.post('/api/v1/archivos/carpetas', { data: { carpeta: '', nombre } });
    expect(respuesta.ok()).toBeTruthy();

    // Sin recargar: el evento del servidor hace que la carpeta se vuelva a mirar.
    await expect(page.getByRole('link', { name: nombre })).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('compartir', () => {
  test('crear un enlace, abrirlo sin sesión y revocarlo', async ({ page, context }) => {
    await page.goto('/archivos/Universidad/tasa.pdf');
    await page.getByRole('button', { name: /Compartir/ }).click();
    const dialogo = page.getByRole('dialog', { name: /Compartir «tasa\.pdf»/ });
    await expect(dialogo).toBeVisible();
    await dialogo.getByLabel('Caduca').selectOption({ label: 'en un día' });
    await dialogo.getByRole('button', { name: 'Crear el enlace' }).click();

    const campo = dialogo.getByLabel('El enlace para compartir');
    await expect(campo).toBeVisible();
    const url = await campo.inputValue();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:18790\/api\/v1\/archivos\/compartido\/[A-Za-z0-9_-]+$/);

    // Quien lo recibe no tiene sesión: la página es del servidor, con el nombre y el botón de descargar. El enlace es
    // de un solo uso, así que la descarga va al final: mirar la página no gasta el uso.
    const otro = await context.newPage();
    await otro.goto(url);
    await expect(otro.getByRole('heading', { name: 'tasa.pdf' })).toBeVisible();
    await expect(otro.locator('a.boton', { hasText: 'Descargar' })).toBeVisible();

    // Y por donde la abre la puerta —`/archivos/compartido/<token>`, que es lo que su ejemplo declara público— sale la
    // misma página, no el index.html de la web.
    const token = new URL(url).pathname.split('/').pop() as string;
    await otro.goto(`/archivos/compartido/${token}`);
    await expect(otro.getByRole('heading', { name: 'tasa.pdf' })).toBeVisible();
    const descarga = otro.waitForEvent('download');
    await otro.locator('a.boton', { hasText: 'Descargar' }).click();
    expect((await descarga).suggestedFilename()).toBe('tasa.pdf');
    await otro.close();

    // Y los enlaces se ven en «Compartidos por mí», con su revocar (se cierra el diálogo antes).
    await dialogo.getByRole('button', { name: 'Cerrar' }).click();
    await expect(dialogo).toHaveCount(0);
    await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Compartidos por mí' }).click();
    await expect(page).toHaveURL(/\/archivos\/compartidos$/);
    const enlace = fila(page, 'tasa.pdf');
    await expect(enlace).toBeVisible();
    await enlace.getByRole('button', { name: 'Revocar' }).click();
    await expect(fila(page, 'tasa.pdf')).toContainText('Revocado');
  });
});

test.describe('lo que se sirve', () => {
  test('la construcción no deja mapas de código: el código fuente no viaja', async ({ page }) => {
    // Un `.map` es el código fuente entero de la web, legible, y se servía al lado de su `.js` con la misma huella
    // (`/archivos/estaticos/index-….js.map`: 200, `application/json` y ~202 kB). La construcción de producción ya no
    // los hace: ni el archivo, ni la línea `sourceMappingURL` del `.js`, ni el 200 de pedirlo.
    const estaticos = join(DIST, 'estaticos');
    expect(readdirSync(estaticos).filter((nombre) => nombre.endsWith('.map')), 'ningún mapa de código').toEqual([]);

    const guiones = readdirSync(estaticos).filter((nombre) => nombre.endsWith('.js'));
    expect(guiones.length, 'la construcción tiene su JavaScript').toBeGreaterThan(0);
    for (const guion of guiones) {
      expect(readFileSync(join(estaticos, guion), 'utf8'), `${guion} no apunta a un mapa`).not.toContain('sourceMappingURL');
      const mapa = await page.request.get(`/archivos/estaticos/${guion}.map`);
      expect(mapa.status(), `«${guion}.map» no se sirve`).toBe(404);
    }
  });
});

test.describe('los errores se enseñan', () => {
  test('sin el permiso que hace falta, se enseña lo que dice el servidor', async ({ page, baseURL }) => {
    await page.context().addCookies([{ name: 'atenea-pruebas-permisos', value: 'leer', url: baseURL as string }]);
    await page.goto('/archivos/');
    await expect(page.getByRole('heading', { name: 'Mi unidad', level: 1 })).toBeVisible();

    await page.getByRole('button', { name: /^Carpeta$/ }).click();
    await page.getByRole('dialog', { name: 'Carpeta nueva' }).getByLabel('Nombre').fill('No debería crearse');
    await page.getByRole('dialog', { name: 'Carpeta nueva' }).getByRole('button', { name: 'Crear' }).click();

    await expect(avisoDeError(page)).toContainText('gestionar');
    await expect(page.getByRole('link', { name: 'No debería crearse' })).toHaveCount(0);
  });

  test('la web también va firmada: sin la firma de la puerta, 401', async ({ page, baseURL }) => {
    // El §3 no deja excepciones fuera de `/salud`: la web se sirve firmada, y la puerta firma también lo anónimo. Si
    // la puerta no firma, el navegador recibe el 401 del contrato, no el HTML de la app.
    await page.context().addCookies([{ name: 'atenea-pruebas-sin-firma', value: '1', url: baseURL as string }]);
    const respuesta = await page.goto('/archivos/');
    expect(respuesta?.status()).toBe(401);
    const cuerpo = (await respuesta?.json()) as { error: { codigo: string } };
    expect(cuerpo.error.codigo).toBe('sin_firma');
  });

  test('si la sesión ya no vale, se va a la página de entrar de la puerta', async ({ page, baseURL }) => {
    // La puerta firma la web pero la API ya no contesta: es lo que se ve cuando la sesión caduca, y la web lleva a la
    // página de entrar, que es la de la puerta.
    await page.context().addCookies([{ name: 'atenea-pruebas-sin-firma', value: 'api', url: baseURL as string }]);
    await page.goto('/archivos/');
    await expect(page).toHaveURL(`${baseURL}/`);
    await expect(page.getByRole('heading', { name: 'Atenea' })).toBeVisible();
  });
});
