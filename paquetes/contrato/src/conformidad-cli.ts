#!/usr/bin/env node

// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { leerClaveDeArchivo } from './clave.js';
import { ejecutarConformidad, resumirConformidad } from './conformidad.js';

/**
 * La batería de conformidad, desde la línea de órdenes.
 *
 *   atenea-conformidad --url http://127.0.0.1:8792 --clave /ruta/a/la/clave --app archivos
 *
 * Sale con 1 si alguna prueba sale mal, para poder usarlo en un CI.
 */

const AYUDA = `Uso: atenea-conformidad --url <http://127.0.0.1:puerto> --clave <archivo> [opciones]

  --url <url>          Base de la app (sin el prefijo de la puerta).
  --clave <archivo>    Archivo con la clave compartida puerta↔app.
  --clave-valor <txt>  La clave directamente (queda en el historial de la shell).
  --app <nombre>       Nombre para el informe.
  --plazo <ms>         Plazo por petición (por defecto 5000).
  --json               El informe en JSON, para máquinas.
  --ayuda              Esto.
`;

function leerArgumentos(argv: string[]): Record<string, string | boolean> {
  const salida: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const actual = argv[i];
    if (actual === undefined) break;
    if (!actual.startsWith('--')) continue;
    const nombre = actual.slice(2);
    if (nombre === 'json' || nombre === 'ayuda') {
      salida[nombre] = true;
      continue;
    }
    const siguiente = argv[i + 1];
    if (siguiente === undefined || siguiente.startsWith('--')) {
      salida[nombre] = '';
      continue;
    }
    salida[nombre] = siguiente;
    i += 1;
  }
  return salida;
}

async function principal(): Promise<void> {
  const argumentos = leerArgumentos(process.argv.slice(2));
  if (argumentos['ayuda'] === true) {
    process.stdout.write(AYUDA);
    return;
  }
  const url = typeof argumentos['url'] === 'string' ? argumentos['url'] : '';
  if (url.length === 0) {
    process.stderr.write(`Falta --url.\n\n${AYUDA}`);
    process.exitCode = 2;
    return;
  }
  const archivoClave = typeof argumentos['clave'] === 'string' ? argumentos['clave'] : '';
  const claveValor = typeof argumentos['clave-valor'] === 'string' ? argumentos['clave-valor'] : '';
  let clave: Buffer | undefined;
  if (claveValor.length > 0) clave = Buffer.from(claveValor, 'utf8');
  else if (archivoClave.length > 0) clave = leerClaveDeArchivo(archivoClave);
  if (!clave) {
    process.stderr.write(`Falta --clave o --clave-valor.\n\n${AYUDA}`);
    process.exitCode = 2;
    return;
  }

  const plazoTexto = typeof argumentos['plazo'] === 'string' ? argumentos['plazo'] : '';
  const plazoMs = Number.parseInt(plazoTexto, 10);
  const app = typeof argumentos['app'] === 'string' ? argumentos['app'] : undefined;

  const informe = await ejecutarConformidad({
    url,
    clave,
    ...(app !== undefined && app.length > 0 ? { app } : {}),
    ...(Number.isFinite(plazoMs) && plazoMs > 0 ? { plazoMs } : {}),
  });

  if (argumentos['json'] === true) {
    process.stdout.write(`${JSON.stringify(informe, null, 2)}\n`);
  } else {
    const etiquetas: Record<string, string> = { bien: 'bien   ', mal: 'MAL    ', omitida: 'omitida' };
    process.stdout.write(`Conformidad del contrato de Atenea: ${informe.app} (${informe.url})\n\n`);
    for (const prueba of informe.pruebas) {
      process.stdout.write(`  ${etiquetas[prueba.estado] ?? prueba.estado}  ${prueba.nombre}\n`);
      if (prueba.estado !== 'bien') process.stdout.write(`           ${prueba.detalle}\n`);
    }
    const cuenta = resumirConformidad(informe);
    process.stdout.write(
      `\n${cuenta.bien} bien, ${cuenta.mal} mal, ${cuenta.omitida} omitida(s). ` +
        `${informe.ok ? 'La app cumple lo que se puede comprobar desde fuera.' : 'La app NO cumple el contrato.'}\n`,
    );
  }
  process.exitCode = informe.ok ? 0 : 1;
}

void principal();
