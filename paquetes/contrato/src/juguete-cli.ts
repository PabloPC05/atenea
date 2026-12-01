#!/usr/bin/env node

// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { leerClaveDeArchivo } from './clave.js';
import { levantarJuguete } from './servidor-juguete.js';

/**
 * La app de juguete, desde la línea de órdenes, para que las apps de verdad (y las de Apple) tengan contra
 * qué probarse sin montar nada (contrato §10).
 *
 *   atenea-juguete --clave /ruta/a/la/clave --puerto 8792 --nombre archivos
 */

const AYUDA = `Uso: atenea-juguete --clave <archivo> [opciones]

  --clave <archivo>    Archivo con la clave compartida puerta↔app.
  --clave-valor <txt>  La clave directamente.
  --puerto <n>         Puerto en 127.0.0.1 (por defecto el que dé el sistema).
  --nombre <texto>     Nombre de la app para el informe y las respuestas.
  --retraso-busqueda   Milisegundos que tarda /buscar (para probar los plazos).
  --ayuda              Esto.
`;

function leerArgumentos(argv: string[]): Record<string, string | boolean> {
  const salida: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const actual = argv[i];
    if (actual === undefined) break;
    if (!actual.startsWith('--')) continue;
    const nombre = actual.slice(2);
    if (nombre === 'ayuda') {
      salida[nombre] = true;
      continue;
    }
    const siguiente = argv[i + 1];
    salida[nombre] = siguiente === undefined || siguiente.startsWith('--') ? '' : siguiente;
    if (siguiente !== undefined && !siguiente.startsWith('--')) i += 1;
  }
  return salida;
}

async function principal(): Promise<void> {
  const argumentos = leerArgumentos(process.argv.slice(2));
  if (argumentos['ayuda'] === true) {
    process.stdout.write(AYUDA);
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

  const puerto = Number.parseInt(String(argumentos['puerto'] ?? ''), 10);
  const retraso = Number.parseInt(String(argumentos['retraso-busqueda'] ?? ''), 10);
  const nombre = typeof argumentos['nombre'] === 'string' && argumentos['nombre'].length > 0
    ? argumentos['nombre']
    : 'juguete';

  const juguete = await levantarJuguete({
    clave,
    nombre,
    ...(Number.isFinite(puerto) ? { puerto } : {}),
    ...(Number.isFinite(retraso) && retraso > 0 ? { retrasoBusquedaMs: retraso } : {}),
    latidoMs: 15000,
  });

  process.stdout.write(`App de juguete «${nombre}» escuchando en ${juguete.url}\n`);
  process.stdout.write('La puerta apunta ahí con «url» en su configuración; las apps, con la batería:\n');
  process.stdout.write(`  atenea-conformidad --url ${juguete.url} --clave <archivo> --app ${nombre}\n`);

  const cerrar = async (): Promise<void> => {
    await juguete.cerrar();
    process.exit(0);
  };
  process.on('SIGINT', () => void cerrar());
  process.on('SIGTERM', () => void cerrar());
}

void principal();
