// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// El punto 9 de la prueba, la parte que necesita un navegador: abrir el enlace de recuperación que da la orden de la
// puerta (`atenea-puerta orden enlace-recuperacion`), registrar una passkey nueva con un autenticador de WebAuthn
// virtual, volver a entrar con ella y comprobar que **el mismo enlace no vale dos veces**.
//
// Va en su propio proceso, como `dueno.mjs`; el guion lo llama y lee su JSON.

import { pathToFileURL } from 'node:url';

const OPCIONES = leerArgumentos(process.argv.slice(2));

function leerArgumentos(argumentos) {
  const opciones = {};
  for (const argumento of argumentos) {
    const coincidencia = /^--([^=]+)=(.*)$/.exec(argumento);
    if (coincidencia) opciones[coincidencia[1]] = coincidencia[2];
  }
  return opciones;
}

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

/** Un contexto de navegador nuevo (sin cookies) con su autenticador virtual. */
async function abrirContexto(navegador) {
  const contexto = await navegador.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
  const pagina = await contexto.newPage();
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
  return { contexto, pagina };
}

async function visible(pagina, selector, plazoMs) {
  return pagina
    .waitForSelector(selector, { state: 'visible', timeout: plazoMs })
    .then(() => true)
    .catch(() => false);
}

async function main() {
  const enlace = OPCIONES.enlace;
  if (!enlace) throw new Error('falta --enlace');
  const modulo = await cargarPlaywright();
  const { chromium } = modulo.chromium ? modulo : (modulo.default ?? {});
  const bibliotecas = OPCIONES.bibliotecas ?? process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH ?? null;
  const navegador = await chromium.launch({
    ...(bibliotecas ? { env: { ...process.env, LD_LIBRARY_PATH: bibliotecas } } : {}),
    args: ['--host-resolver-rules=MAP atenea.ejemplo.com 127.0.0.1', '--no-sandbox'],
  });
  let passkeys = null;
  try {
    // 1. El enlace, en un navegador sin sesión: la puerta lo manda a su página con el testigo.
    const { contexto, pagina } = await abrirContexto(navegador);
    const respuesta = await irA(pagina, enlace);
    apuntar('el enlace de recuperación abre la página de la puerta', respuesta?.status() === 200 ? 'bien' : 'mal', `HTTP ${respuesta?.status()} · ${pagina.url().replace(/testigo=[^&]+|recuperacion=[^&]+/, 'recuperacion=…')}`);
    const hayRecuperacion = await visible(pagina, '#recuperacion', 15_000);
    apuntar('la web enseña «Recuperación» y no pide el código del primer arranque', hayRecuperacion ? 'bien' : 'mal');

    // 2. Registrar la passkey nueva con él.
    if (hayRecuperacion) {
      await pagina.click('#boton-recuperar');
      const dentro = await visible(pagina, '#dentro', 20_000);
      const estado = (await pagina.locator('#estado').textContent().catch(() => '')) ?? '';
      apuntar('el enlace registra una passkey nueva y deja la sesión abierta', dentro ? 'bien' : 'mal', dentro ? '' : `dijo: «${estado.trim()}»`);

      if (dentro) {
        // 3. Las passkeys: la de antes (otro autenticador, que este navegador no tiene) y la nueva.
        const lista = await pagina.evaluate(async () => {
          const r = await fetch('/api/v1/passkeys', { credentials: 'same-origin' });
          return { estado: r.status, json: await r.json().catch(() => null) };
        });
        passkeys = lista.json?.passkeys?.length ?? null;
        apuntar('con la sesión nueva, la lista de passkeys trae la de antes y la nueva', lista.estado === 200 && passkeys === 2 ? 'bien' : 'mal', `HTTP ${lista.estado} · ${passkeys} passkey(s)`);

        // 4. Salir y entrar con la passkey nueva. La página sigue con `?recuperacion=…` en la dirección: al salir, ¿enseña
        // «Entrar» o vuelve a «Recuperación» con un testigo ya gastado?
        await pagina.click('#boton-salir');
        const fuera = await visible(pagina, '#entrar', 6_000);
        apuntar(
          'tras recuperar y salir, la web enseña «Entrar» (y no «Recuperación» con un testigo ya gastado)',
          fuera ? 'bien' : 'mal',
          fuera ? '' : 'la dirección conserva `?recuperacion=<testigo>` y la web sigue en la pantalla de recuperación; hace falta ir a `/` a mano',
        );
        if (!fuera) await irA(pagina, new URL('/', enlace).href);
        if (fuera || (await visible(pagina, '#entrar', 10_000))) {
          await pagina.click('#boton-entrar');
          const otraVez = await visible(pagina, '#dentro', 20_000);
          apuntar('se entra con la passkey nueva después de salir', otraVez ? 'bien' : 'mal');
        } else {
          apuntar('se entra con la passkey nueva después de salir', 'no se pudo', 'no se llegó a la pantalla de entrar');
        }
      }
    }
    await contexto.close().catch(() => {});

    // 5. El mismo enlace, otra vez, en un navegador limpio: ya está gastado.
    const segundo = await abrirContexto(navegador);
    await irA(segundo.pagina, enlace);
    const ensenaRecuperar = await visible(segundo.pagina, '#recuperacion', 15_000);
    if (ensenaRecuperar) {
      await segundo.pagina.click('#boton-recuperar');
      const dentro = await visible(segundo.pagina, '#dentro', 8_000);
      const estado = (await segundo.pagina.locator('#estado').textContent().catch(() => '')) ?? '';
      apuntar('el mismo enlace, una segunda vez, no registra nada ni abre sesión', dentro ? 'mal' : 'bien', dentro ? 'abrió sesión con un enlace gastado' : `dijo: «${estado.trim()}»`);
    } else {
      apuntar('el mismo enlace, una segunda vez, no registra nada ni abre sesión', 'bien', 'la página ni ofrece recuperar');
    }
    await segundo.contexto.close().catch(() => {});
    return { resultados, passkeys };
  } finally {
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
