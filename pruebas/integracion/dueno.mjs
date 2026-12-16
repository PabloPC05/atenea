// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// El punto 2 de la prueba, el único que necesita un navegador de verdad: el dueño en la web, con un
// autenticador de WebAuthn virtual (Chromium y el protocolo de depuración), el código del primer arranque, la
// primera passkey, entrar, y abrir `/correo/` y `/archivos/` por la puerta.
//
// Va en su propio proceso porque Playwright trae su mundo; el guion de integración lo llama y lee su JSON.

import { pathToFileURL } from 'node:url';

const OPCIONES = leerArgumentos(process.argv.slice(2));

/** Carga Playwright de donde esté: el que ya trae la web de Archivos, o el que diga `--playwright`. */
async function cargarPlaywright() {
  const candidatos = [
    OPCIONES.playwright ? pathToFileURL(`${OPCIONES.playwright}/index.js`).href : null,
    'playwright',
    OPCIONES.playwright ? pathToFileURL(OPCIONES.playwright).href : null,
  ].filter(Boolean);
  const errores = [];
  for (const candidato of candidatos) {
    try {
      return await import(candidato);
    } catch (error) {
      errores.push(`${candidato}: ${error.message}`);
    }
  }
  throw new Error(`No pude cargar Playwright. Probé: ${errores.join(' | ')}`);
}

function leerArgumentos(argumentos) {
  const opciones = {};
  for (const argumento of argumentos) {
    const coincidencia = /^--([^=]+)=(.*)$/.exec(argumento);
    if (coincidencia) opciones[coincidencia[1]] = coincidencia[2];
  }
  return opciones;
}

/** `goto` con reintentos: Chromium a veces da `ERR_NETWORK_CHANGED` si la máquina cambia de red mientras navega. */
async function irA(pagina, url) {
  let ultimo = null;
  for (let intento = 0; intento < 4; intento += 1) {
    try {
      return await pagina.goto(url, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      ultimo = error;
      if (!/ERR_NETWORK_CHANGED|ERR_CONNECTION_RESET|ERR_CONNECTION_REFUSED/.test(String(error.message))) throw error;
      await new Promise((resolver) => setTimeout(resolver, 700));
    }
  }
  throw ultimo;
}

const resultados = [];
function apuntar(nombre, estado, detalle = '') {
  resultados.push({ nombre, estado, detalle });
  process.stderr.write(`  ${estado === 'bien' ? 'bien' : estado === 'mal' ? 'MAL' : 'no se pudo'} · ${nombre}${detalle ? ` — ${detalle}` : ''}\n`);
}

async function main() {
  const base = OPCIONES.url; // https://atenea.ejemplo.com:<puerto>
  if (!base) throw new Error('falta --url');

  // Playwright es CommonJS: `chromium` puede venir en el módulo o en su `default`.
  const modulo = await cargarPlaywright();
  const { chromium } = modulo.chromium ? modulo : (modulo.default ?? {});

  // Si el Chromium de la máquina no encuentra sus bibliotecas en la ruta de siempre, se le pasan solo a él
  // (lo mismo que `ATENEA_PRUEBAS_LD_LIBRARY_PATH` en la web de Archivos).
  const bibliotecas = OPCIONES.bibliotecas ?? process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH ?? null;
  const navegador = await chromium.launch({
    ...(bibliotecas ? { env: { ...process.env, LD_LIBRARY_PATH: bibliotecas } } : {}),
    args: [
      // El nombre del dominio de la instalación, que es lo que las passkeys necesitan (docs/DOMINIO.md).
      '--host-resolver-rules=MAP atenea.ejemplo.com 127.0.0.1',
      '--no-sandbox',
    ],
  });
  const contexto = await navegador.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
  const pagina = await contexto.newPage();
  const fallos = [];
  pagina.on('pageerror', (error) => fallos.push(`error en la página: ${error.message}`));
  pagina.on('console', (mensaje) => {
    if (mensaje.type() === 'error') fallos.push(`consola: ${mensaje.text()}`);
  });

  // El autenticador virtual: CTAP2, con verificación de usuario ya hecha, para no tener que tocar nada.
  const cdp = await contexto.newCDPSession(pagina);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  try {
    // 1. La web del dueño: el primer arranque.
    const respuestaInicio = await irA(pagina, `${base}/`);
    apuntar('la web del dueño contesta por el proxy con HTTPS', respuestaInicio?.status() === 200 ? 'bien' : 'mal', `HTTP ${respuestaInicio?.status()}`);

    await pagina.waitForSelector('#primer-arranque:not([hidden])', { timeout: 15_000 }).catch(() => {});
    const primerArranque = await pagina.locator('#primer-arranque').isVisible();
    apuntar('sin passkeys, la web pide el código del primer arranque', primerArranque ? 'bien' : 'mal');

    if (primerArranque) {
      await pagina.fill('#codigo', OPCIONES['codigo-arranque'] ?? '');
      await pagina.click('#form-codigo button[type="submit"]');
      const dentro = await pagina
        .waitForSelector('#dentro:not([hidden])', { timeout: 20_000 })
        .then(() => true)
        .catch(() => false);
      const estado = await pagina.locator('#estado').textContent().catch(() => '');
      apuntar('la primera passkey se registra con ese código y deja la sesión abierta', dentro ? 'bien' : 'mal', dentro ? '' : `dijo: «${(estado ?? '').trim()}»`);
    }

    // 2. Salir y volver a entrar con la passkey.
    if (await pagina.locator('#boton-salir').isVisible()) {
      await pagina.click('#boton-salir');
      const fuera = await pagina
        .waitForSelector('#entrar:not([hidden])', { timeout: 10_000 })
        .then(() => true)
        .catch(() => false);
      apuntar('salir cierra la sesión y deja la pantalla de entrar', fuera ? 'bien' : 'mal');
      if (fuera) {
        await pagina.click('#boton-entrar');
        const otraVez = await pagina
          .waitForSelector('#dentro:not([hidden])', { timeout: 20_000 })
          .then(() => true)
          .catch(() => false);
        apuntar('entrar con la passkey (autenticador virtual)', otraVez ? 'bien' : 'mal');
        const dispositivos = await pagina.locator('#lista-dispositivos li').count();
        apuntar('la web enseña los dispositivos y las passkeys de la instalación', dispositivos >= 1 ? 'bien' : 'mal', `${dispositivos} dispositivo(s)`);
      }
    }

    // 3. Un código de emparejamiento para un agente, desde la web (§4.2).
    const crearCodigo = async (tipo, permisos) => {
      await pagina.selectOption('#tipo', tipo);
      for (const permiso of ['leer', 'enviar', 'gestionar']) {
        const casilla = pagina.locator(`input[name="permisos"][value="${permiso}"]`);
        if (permisos.includes(permiso)) await casilla.check();
        else await casilla.uncheck();
      }
      const antes = (await pagina.locator('#pareja-codigo').textContent().catch(() => ''))?.trim() ?? '';
      await pagina.click('#form-pareja button[type="submit"]');
      await pagina.waitForSelector('#pareja:not([hidden])', { timeout: 10_000 });
      // El código se enseña como `XXXX-XXXX`, así que se espera a que cambie (no a que aparezca el bloque).
      const leer = async () => (await pagina.locator('#pareja-codigo').textContent().catch(() => ''))?.trim() ?? '';
      for (let intento = 0; intento < 40; intento += 1) {
        const ahora = await leer();
        if (ahora.length > 0 && ahora !== antes) return ahora;
        await pagina.waitForTimeout(100);
      }
      return await leer();
    };

    const codigoAgente = await crearCodigo('agente', ['leer', 'enviar', 'gestionar']);
    // Se enseña como `XXXX-XXXX`; el código son los 8 caracteres del base32 de Crockford (§4.2).
    const sinGuiones = (codigo) => String(codigo ?? '').replace(/[-\s]/g, '').toUpperCase();
    const crockford = /^[0-9A-HJKMNP-TV-Z]{8}$/.test(sinGuiones(codigoAgente));
    apuntar(
      'la web da un código de emparejamiento de 8 caracteres del base32 de Crockford',
      crockford ? 'bien' : 'mal',
      codigoAgente ? `«${codigoAgente}»` : 'vacío',
    );
    const qr = await pagina.locator('#pareja-qr').getAttribute('src');
    apuntar('el QR llega como data: URL con el código', String(qr ?? '').startsWith('data:image/svg+xml') ? 'bien' : 'mal');

    const codigoLector = await crearCodigo('agente', ['leer']);
    apuntar(
      'un segundo código, para un agente con solo «leer»',
      /^[0-9A-HJKMNP-TV-Z]{8}$/.test(sinGuiones(codigoLector)) && codigoLector !== codigoAgente ? 'bien' : 'mal',
      `«${codigoLector}»`,
    );

    // Más códigos, para los cinco agentes del punto 10 (cada uno, con sus permisos). Caducan a los 5 minutos: el guion
    // los canjea en cuanto los recibe.
    const extras = [];
    const perfilesExtra = [['gestionar'], ['gestionar'], ['enviar'], ['leer'], ['leer']];
    for (let i = 0; i < Number(OPCIONES.extras ?? 0) && i < perfilesExtra.length; i += 1) {
      extras.push({ codigo: sinGuiones(await crearCodigo('agente', perfilesExtra[i])), permisos: perfilesExtra[i] });
    }

    // 4. Las webs de las apps, por la puerta y con la sesión del dueño.
    for (const app of ['correo', 'archivos']) {
      const respuesta = await pagina.goto(`${base}/${app}/`, { waitUntil: 'domcontentloaded' });
      const estado = respuesta?.status() ?? 0;
      const tipo = respuesta?.headers()['content-type'] ?? '';
      let marca = '';
      if (estado === 200) {
        await pagina.waitForTimeout(800);
        marca = (await pagina.content()).slice(0, 4000);
      }
      const esHtml = tipo.includes('text/html');
      const tieneRaiz = /<div id=["'](app|raiz|root)["']/.test(marca) || marca.includes('<!doctype html') || marca.includes('<!DOCTYPE html');
      apuntar(
        `/${app}/ se abre por la puerta con la sesión del dueño`,
        estado === 200 && esHtml && tieneRaiz ? 'bien' : 'mal',
        `HTTP ${estado} · ${tipo}${estado === 200 && !tieneRaiz ? ' · sin la raíz de la web' : ''}`,
      );
      if (estado === 200) {
        // Una petición más de la web (la que hace al cargar) para ver que la API de la app va firmada por la puerta.
        const api = await pagina.evaluate(async (cual) => {
          const respuesta = await fetch(cual === 'correo' ? '/api/v1/correo/carpetas' : '/api/v1/archivos/archivos?carpeta=', {
            credentials: 'same-origin',
          });
          return { estado: respuesta.status, texto: (await respuesta.text()).slice(0, 200) };
        }, app);
        apuntar(`la API de ${app} contesta a la web con la sesión (por la puerta, firmada)`, api.estado === 200 ? 'bien' : 'mal', `HTTP ${api.estado} ${api.texto.slice(0, 120)}`);
      }
    }

    if (fallos.length > 0) apuntar('la consola del navegador sin errores', 'mal', fallos.slice(0, 4).join(' | '));
    else apuntar('la consola del navegador sin errores', 'bien');

    return { resultados, codigoAgente: sinGuiones(codigoAgente), codigoLector: sinGuiones(codigoLector), codigosExtra: extras };
  } finally {
    await contexto.close().catch(() => {});
    await navegador.close().catch(() => {});
  }
}

main()
  .then((salida) => {
    process.stdout.write(`RESULTADO ${JSON.stringify(salida)}\n`);
  })
  .catch((error) => {
    process.stdout.write(`RESULTADO ${JSON.stringify({ resultados, error: error.message })}\n`);
    process.exitCode = 1;
  });
