// Lo que hace falta para las pruebas de punta a punta y para las capturas: una carpeta de archivos de juguete, el
// servidor de Archivos de este repositorio y la puerta de juguete delante.
//
//   node e2e/servidores.mjs        (para mirarlo a mano; Ctrl+C para parar)
//
// Los puertos son 18792 (el servidor) y 18790 (la puerta), en 127.0.0.1. La carpeta es temporal y se borra al terminar.
// El servidor sale de `../servidor`; con `ATENEA_PRUEBAS_SERVIDOR` se puede apuntar a otra copia.
//
// Nada de esto sale de 127.0.0.1 ni habla con ningún servicio de verdad: los archivos los escribe este archivo.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

import { crearPuertaJuguete } from './puerta-juguete.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));

/** El servidor que se prueba: el de este repositorio, salvo que se diga otro. */
export const SERVIDOR = process.env.ATENEA_PRUEBAS_SERVIDOR ?? join(AQUI, '..', '..', 'servidor');

/** La web construida que sirve el servidor (`npm run build` antes). */
export const WEB = join(AQUI, '..', 'dist');

// --- los archivos de juguete ---------------------------------------------------------------------------------

/** Un PDF de verdad (con su xref), de una página, para la vista previa. */
export function pdfDeEjemplo(titulo, subtitulo) {
  const contenido = [
    'BT /F1 24 Tf 60 760 Td (' + titulo.replace(/([()\\])/g, '\\$1') + ') Tj ET',
    'BT /F1 12 Tf 60 730 Td (' + subtitulo.replace(/([()\\])/g, '\\$1') + ') Tj ET',
    '0.16 0.37 0.31 rg 60 700 475 4 re f',
    '',
  ].join('\n');
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(contenido)} >>\nstream\n${contenido}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];

  let salida = '%PDF-1.4\n';
  const desplazamientos = [];
  objetos.forEach((objeto, indice) => {
    desplazamientos.push(Buffer.byteLength(salida));
    salida += `${indice + 1} 0 obj\n${objeto}\nendobj\n`;
  });
  const inicioXref = Buffer.byteLength(salida);
  salida += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (const desplazamiento of desplazamientos) salida += `${String(desplazamiento).padStart(10, '0')} 00000 n \n`;
  salida += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${inicioXref}\n%%EOF\n`;
  return Buffer.from(salida, 'latin1');
}

/** La tabla del CRC-32 de un PNG. */
const CRC = (() => {
  const tabla = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabla[n] = c >>> 0;
  }
  return tabla;
})();

function crc32(datos) {
  let c = 0xffffffff;
  for (const byte of datos) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function trozoPng(tipo, datos) {
  const largo = Buffer.alloc(4);
  largo.writeUInt32BE(datos.length);
  const cuerpo = Buffer.concat([Buffer.from(tipo, 'ascii'), datos]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(cuerpo));
  return Buffer.concat([largo, cuerpo, crc]);
}

/** Un PNG de verdad, con un degradado (para la vista previa de una imagen). */
export function pngDeEjemplo(ancho, alto) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ancho, 0);
  ihdr.writeUInt32BE(alto, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 2; // color: RGB

  const filas = [];
  for (let y = 0; y < alto; y += 1) {
    const fila = Buffer.alloc(1 + ancho * 3);
    fila[0] = 0; // sin filtro
    for (let x = 0; x < ancho; x += 1) {
      const r = Math.round(45 + (x / ancho) * 120);
      const g = Math.round(95 + (y / alto) * 100);
      const b = Math.round(79 + (y / alto) * 60);
      fila[1 + x * 3] = r;
      fila[2 + x * 3] = g;
      fila[3 + x * 3] = b;
    }
    filas.push(fila);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozoPng('IHDR', ihdr),
    trozoPng('IDAT', deflateSync(Buffer.concat(filas))),
    trozoPng('IEND', Buffer.alloc(0)),
  ]);
}

/** Los archivos de la carpeta de juguete: de todo, para ver la lista llena y probar la búsqueda por dentro. */
const ARCHIVOS = [
  ['Universidad/tasa.pdf', () => pdfDeEjemplo('Tasa de matricula', 'Curso 2026-2027 · Universidad de ejemplo')],
  [
    'Universidad/acta.txt',
    () =>
      'Acta de la reunion del 12 de noviembre.\nSe habla de la tasa de matrícula del curso y del calendario.\nNada mas que contar.\n',
  ],
  ['Universidad/Matricula/2024/notas.txt', () => 'Notas del curso 2024: matricula, practicas y examen final.\n'],
  ['Fotos/viaje.png', () => pngDeEjemplo(320, 200)],
  ['Fotos/esquema.svg', () => '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#2d5f4f"/></svg>'],
  ['Notas/Idea con acentos y espacios.md', () => '# Una idea\n\nQue la web de Archivos parezca la de la suite.\n'],
  ['Presupuesto 2026.csv', () => 'concepto,importe\ntasa,120\nmatricula,900\n'],
];

/** Escribe los archivos de juguete dentro de la raíz. */
export function escribirArchivosDeJuguete(raiz) {
  for (const [ruta, contenido] of ARCHIVOS) {
    const absoluta = join(raiz, ruta);
    mkdirSync(dirname(absoluta), { recursive: true });
    writeFileSync(absoluta, contenido());
  }
}

// --- el servidor y la puerta ---------------------------------------------------------------------------------

/** Espera a que el servidor conteste a `/salud` (o se rinde). */
async function esperarSalud(url, { limiteMs = 20_000, proceso } = {}) {
  const fin = Date.now() + limiteMs;
  let salida = '';
  proceso?.stdout?.on('data', (trozo) => {
    salida += trozo.toString('utf8');
  });
  proceso?.stderr?.on('data', (trozo) => {
    salida += trozo.toString('utf8');
  });
  for (;;) {
    try {
      const respuesta = await fetch(url);
      if (respuesta.ok) return;
    } catch {
      // todavía no escucha
    }
    if (Date.now() > fin) throw new Error(`el servidor no ha arrancado a tiempo:\n${salida}`);
    await new Promise((listo) => setTimeout(listo, 150));
  }
}

/**
 * Arranca el servidor de Archivos con la carpeta de juguete y la puerta de juguete delante. Devuelve dónde está la web
 * y cómo pararlo (que borra la carpeta temporal).
 */
export async function arrancarServidores({ puertoApp = 18792, puertoPuerta = 18790 } = {}) {
  if (!existsSync(join(WEB, 'index.html'))) {
    throw new Error(`no está la web construida en ${WEB}: compílala con «npm run build» en la carpeta web/`);
  }

  const carpeta = mkdtempSync(join(tmpdir(), 'atenea-web-pruebas-'));
  const raiz = join(carpeta, 'archivos');
  const indice = join(carpeta, 'indice');
  const clave = join(carpeta, 'clave-de-firma');
  mkdirSync(raiz, { recursive: true });
  mkdirSync(indice, { recursive: true });
  escribirArchivosDeJuguete(raiz);
  writeFileSync(clave, 'clave-de-las-pruebas-de-la-web\n');

  const proceso = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/principal.mjs'], {
    cwd: SERVIDOR,
    env: {
      ...process.env,
      ATENEA_ARCHIVOS_RAIZ: raiz,
      ATENEA_ARCHIVOS_INDICE: join(indice, 'index.sqlite'),
      ATENEA_ARCHIVOS_CLAVE_FIRMA_ARCHIVO: clave,
      ATENEA_ARCHIVOS_PUERTO: String(puertoApp),
      ATENEA_ARCHIVOS_ESCANEO_SEGUNDOS: '0',
      ATENEA_ARCHIVOS_WEB: WEB,
      ATENEA_ARCHIVOS_URL_PUBLICA: `http://127.0.0.1:${puertoPuerta}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const pararServidor = () => {
    proceso.kill('SIGTERM');
  };

  await esperarSalud(`http://127.0.0.1:${puertoApp}/salud`, { proceso });
  const puerta = await crearPuertaJuguete({ puertoDestino: puertoApp, clave: 'clave-de-las-pruebas-de-la-web', puerto: puertoPuerta });

  const cerrar = async () => {
    await puerta.cerrar();
    pararServidor();
    rmSync(carpeta, { recursive: true, force: true });
  };

  return { base: puerta.base, puertoApp, puertoPuerta, raiz, carpeta, cerrar };
}

// Si se ejecuta directamente, se queda levantado hasta que se pare (es lo que usa Playwright).
const ejecutadoDirectamente = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (ejecutadoDirectamente) {
  const servidores = await arrancarServidores();
  console.log(`la web de Archivos, para mirarla: ${servidores.base}/archivos/`);
  console.log(`  archivos de juguete en ${servidores.raiz}`);
  let parando = false;
  const parar = async (senal) => {
    if (parando) return;
    parando = true;
    console.log(`\n${senal}: parando…`);
    await servidores.cerrar();
    process.exit(0);
  };
  process.on('SIGTERM', () => void parar('SIGTERM'));
  process.on('SIGINT', () => void parar('SIGINT'));
}
