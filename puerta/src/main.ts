#!/usr/bin/env node

// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { cargarConfig, ErrorConfiguracion, resumenConfig, rutaBaseDeDatos, type Config } from './config.js';
import { abrirBaseDeDatos } from './db.js';
import { hayPasskeys } from './auth/passkeys.js';
import { crearCodigo } from './auth/codigos.js';
import { crearPuerta } from './servidor.js';
import { crearRegistro } from './util/registro.js';
import { VERSION } from './version.js';

/**
 * La puerta de Atenea: el servidor, y las dos órdenes que solo puede dar la instalación (contrato §4.1).
 *
 *   atenea-puerta                     levanta la puerta
 *   atenea-puerta orden codigo-arranque      da un código de un solo uso para registrar una passkey
 *   atenea-puerta orden enlace-recuperacion  da un enlace de un solo uso para cuando se pierde la passkey
 */

const AYUDA = `Atenea: la puerta (versión ${VERSION}).

  atenea-puerta                              Levanta la puerta con la configuración de ATENEA_*.
  atenea-puerta orden codigo-arranque        Da un código de un solo uso para registrar una passkey.
  atenea-puerta orden enlace-recuperacion    Da un enlace de un solo uso para registrar una passkey nueva.
  atenea-puerta --ayuda                      Esto.

La configuración: ATENEA_CONFIG (un JSON) y las variables ATENEA_*. Los secretos van en archivos.
`;

function codigoConGuiones(valor: string): string {
  return valor.replace(/^(.{4})(.{4})(.{4})$/, '$1-$2-$3');
}

/** Las órdenes que la instalación puede dar en la máquina, nunca por la web. */
function ejecutarOrden(orden: string, config: Config): number {
  const base = abrirBaseDeDatos(rutaBaseDeDatos(config));
  try {
    const ahora = Date.now();
    if (orden === 'codigo-arranque') {
      const creado = crearCodigo(base, {
        tipo: 'arranque',
        ahoraMs: ahora,
        minutos: config.codigoArranqueMinutos,
      });
      const caduca = new Date(creado.caducaEn).toISOString();
      process.stdout.write(`Código de arranque (un solo uso, caduca a las ${caduca}):\n`);
      process.stdout.write(`  ${codigoConGuiones(creado.valor)}\n`);
      process.stdout.write('Se escribe en la página de la puerta, en «Primer arranque».\n');
      return 0;
    }
    if (orden === 'enlace-recuperacion') {
      const creado = crearCodigo(base, {
        tipo: 'recuperacion',
        ahoraMs: ahora,
        minutos: config.recuperacionMinutos,
      });
      // En la web, donde viva su página (v0.7).
      const enlace = `${config.origen}${config.rutaPuerta}auth/recuperacion?testigo=${encodeURIComponent(creado.valor)}`;
      const caduca = new Date(creado.caducaEn).toISOString();
      process.stdout.write(`Enlace de recuperación (un solo uso, caduca a las ${caduca}):\n`);
      process.stdout.write(`  ${enlace}\n`);
      process.stdout.write('Ábrelo en la web de la puerta para registrar una passkey nueva.\n');
      return 0;
    }
    process.stderr.write(`No conozco la orden «${orden}». Prueba con --ayuda.\n`);
    return 2;
  } finally {
    base.cerrar();
  }
}

async function levantar(config: Config): Promise<void> {
  const registro = crearRegistro();
  registro.info('Arranca la puerta de Atenea', { version: VERSION, ...resumenConfig(config) });

  const puerta = await crearPuerta({ config, registro });

  // Primer arranque: no hay passkeys y el dueño necesita el código que da la instalación (§4.1).
  if (!hayPasskeys(puerta.contexto.base)) {
    // Uno solo a la vez: `crearCodigo` quema los códigos de arranque anteriores, así que no se acumulan.
    const creado = crearCodigo(puerta.contexto.base, {
      tipo: 'arranque',
      ahoraMs: Date.now(),
      minutos: config.codigoArranqueMinutos,
    });
    const codigo = codigoConGuiones(creado.valor);
    registro.aviso('Primer arranque: código de un solo uso para registrar la primera passkey', {
      caduca: new Date(creado.caducaEn).toISOString(),
      ...(creado.quemados > 0 ? { quemados: creado.quemados } : {}),
    });
    // El código se dice una sola vez, y por aquí: es lo que lee quien mira el registro del servicio.
    process.stderr.write(
      `\n  Primer arranque de Atenea: no hay ninguna passkey.\n` +
        `  Abre ${config.origen}${config.rutaPuerta} y escribe este código (caduca en ${config.codigoArranqueMinutos} minutos):\n\n` +
        `      ${codigo}\n\n`,
    );
  }

  registro.info('La puerta escucha', {
    escucha: config.escucha,
    puerto: config.puerto,
    origen: config.origen,
    ...(config.dosOrigenes ? { origenApi: config.origenApi } : {}),
  });

  const parar = async (senal: string): Promise<void> => {
    registro.info('La puerta se apaga', { senal });
    await puerta.cerrar();
    process.exit(0);
  };
  process.on('SIGINT', () => void parar('SIGINT'));
  process.on('SIGTERM', () => void parar('SIGTERM'));
}

async function principal(): Promise<void> {
  const argumentos = process.argv.slice(2);
  if (argumentos.includes('--ayuda') || argumentos.includes('-h')) {
    process.stdout.write(AYUDA);
    return;
  }

  let config: Config;
  try {
    config = cargarConfig();
  } catch (error) {
    if (error instanceof ErrorConfiguracion) {
      process.stderr.write(`Configuración: ${error.message}\n`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  const posicionOrden = argumentos.indexOf('orden');
  if (posicionOrden !== -1) {
    const orden = argumentos[posicionOrden + 1] ?? '';
    process.exitCode = ejecutarOrden(orden, config);
    return;
  }

  await levantar(config);
}

principal().catch((error: unknown) => {
  process.stderr.write(`La puerta no ha podido arrancar: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
