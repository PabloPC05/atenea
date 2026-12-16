#!/usr/bin/env node
// Atenea · Archivos — el servidor de archivos de Atenea.
// Copyright (C) 2026 los autores de Atenea.
// Licencia: AGPL-3.0 (ver LICENSE en la raíz del repositorio).
//
// Adoptar el índice del sistema anterior en el de Archivos, sin cambiar ningún ID.
//
//   node bin/adoptar-indice.mjs --desde /var/lib/instalacion-anterior/indice/index.sqlite \
//        [--indice /var/lib/atenea-archivos/indice/index.sqlite] [--raiz /var/lib/atenea-archivos/archivos] [--simular]
//
// El índice de origen no se toca: se trabaja sobre una copia. Lo que se adopta, y lo que no, sale en el informe; si
// algún ID no tiene la forma del contrato o choca con uno que ya está en el destino, se dice y no se pisa nada.

import { cargarConfig } from "../src/config.mjs";
import { abrirIndice } from "../src/indice/indice.mjs";
import { adoptar } from "../src/indice/adopcion.mjs";

const AYUDA = `adoptar-indice: pasa el índice del sistema anterior al de Atenea · Archivos sin cambiar ningún ID.

  node bin/adoptar-indice.mjs --desde <index.sqlite> [--indice <destino.sqlite>] [--raiz <carpeta>] [--simular]

  --desde    el index.sqlite del sistema anterior (el que tiene las tablas «files» y «doc_refs»). Obligatorio.
  --indice   el índice de Archivos donde se adopta. Por defecto, el de la configuración (ATENEA_ARCHIVOS_INDICE).
  --raiz     la carpeta de los archivos. Por defecto, la de la configuración (ATENEA_ARCHIVOS_RAIZ).
  --simular  cuenta lo que haría y no escribe nada.
`;

function argumentos(argv) {
  const salida = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") salida.ayuda = true;
    else if (a === "--simular") salida.simular = true;
    else if (a.startsWith("--")) {
      const nombre = a.slice(2);
      const valor = argv[i + 1];
      if (valor === undefined || valor.startsWith("--")) throw new Error(`falta el valor de --${nombre}`);
      salida[nombre] = valor;
      i++;
    } else throw new Error(`no entiendo «${a}»`);
  }
  return salida;
}

async function principal() {
  let opciones;
  try {
    opciones = argumentos(process.argv.slice(2));
  } catch (error) {
    console.error(`adoptar-indice: ${error.message}\n\n${AYUDA}`);
    return 2;
  }
  if (opciones.ayuda) {
    process.stdout.write(AYUDA);
    return 0;
  }
  if (!opciones.desde) {
    console.error(`adoptar-indice: falta --desde <index.sqlite>\n\n${AYUDA}`);
    return 2;
  }

  const config = cargarConfig();
  // Con `--simular` el índice de destino no se abre: abrirlo crea el fichero y su carpeta, y simular no escribe nada.
  // Una base en memoria tiene el mismo esquema y se va con el proceso.
  const destino = opciones.simular ? ":memory:" : (opciones.indice ?? config.indice);
  const indice = abrirIndice({
    rutaBd: destino,
    raiz: opciones.raiz ?? config.raiz,
    papeleraDias: config.papeleraDias,
  });

  try {
    console.log(`adoptar-indice: de ${opciones.desde}`);
    console.log(`               a ${opciones.simular ? "una base en memoria (simulación)" : destino}`);
    if (opciones.simular) console.log("               (simulación: no se escribe nada)");
    const informe = adoptar(indice, { desde: opciones.desde, simular: opciones.simular === true });
    console.log("");
    console.log(`  archivos adoptados:   ${informe.archivos}`);
    console.log(`  ya estaban:           ${informe.yaEstaban}`);
    console.log(`  de ellos, ya borrados: ${informe.archivosViejos}`);
    console.log(`  citas adoptadas:      ${informe.citas}${informe.citasYaEstaban ? ` (${informe.citasYaEstaban} ya estaban)` : ""}`);
    console.log(`  IDs cambiados:        ${informe.idsCambiados}`);
    if (informe.rutasNormalizadas > 0) console.log(`  rutas normalizadas:   ${informe.rutasNormalizadas}`);
    if (informe.nombresDelDisco.length > 0) {
      // El índice traía el nombre en una forma (NFC) y el disco lo tiene en la otra (NFD): se adopta el del disco, para
      // que el escaneo lo reconozca y el ID no se pierda en la siguiente pasada.
      console.log(`  nombres del disco:    ${informe.nombresDelDisco.length} (el índice y el disco no coinciden en el Unicode)`);
      for (const nombre of informe.nombresDelDisco.slice(0, 20)) {
        console.log(`    ${nombre.id} · el índice decía «${nombre.indice}» · en el disco es «${nombre.disco}»`);
      }
      if (informe.nombresDelDisco.length > 20) console.log(`    … y ${informe.nombresDelDisco.length - 20} más`);
    }
    if (informe.conflictos.length > 0) {
      console.log("");
      console.log(`  ${informe.conflictos.length} que no se han podido adoptar:`);
      for (const conflicto of informe.conflictos.slice(0, 50)) {
        console.log(`    ${conflicto.id} · ${conflicto.ruta} · ${conflicto.motivo}`);
      }
      if (informe.conflictos.length > 50) console.log(`    … y ${informe.conflictos.length - 50} más`);
    }
    return informe.conflictos.length > 0 ? 1 : 0;
  } finally {
    indice.cerrar();
  }
}

process.exitCode = await principal();
