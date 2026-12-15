// SPDX-License-Identifier: AGPL-3.0
// Siembra una unidad de muestra para las capturas de diseño (`guion/capturas.sh`): carpetas, documentos de varios tipos y fotos de
// verdad (PNG generados aquí), todo inventado. Va por el control de las pruebas reales (`POST /sembrar`), como si llegara por fuera
// de la API; no toca nada que no sea `trabajo/`.
//
//   node pruebas-reales/muestras.mjs            # usa trabajo/estado.json y trabajo/testigo

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const AQUI = dirname(fileURLToPath(import.meta.url))
const TRABAJO = process.env.ATENEA_TRABAJO ?? join(AQUI, 'trabajo')
const estado = JSON.parse(readFileSync(join(TRABAJO, 'estado.json'), 'utf8'))
const testigo = readFileSync(join(TRABAJO, 'testigo'), 'utf8').trim()

/** Un PNG de `ancho`×`alto` pintado píxel a píxel con `color(x, y) → [r, g, b]`. */
function png(ancho, alto, color) {
  const filas = Buffer.alloc((ancho * 3 + 1) * alto)
  for (let y = 0; y < alto; y++) {
    const inicio = y * (ancho * 3 + 1)
    filas[inicio] = 0
    for (let x = 0; x < ancho; x++) {
      const [r, g, b] = color(x / ancho, y / alto)
      filas.set([r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v)))), inicio + 1 + x * 3)
    }
  }
  const trozo = (tipo, datos) => {
    const largo = Buffer.alloc(4)
    largo.writeUInt32BE(datos.length)
    const cuerpo = Buffer.concat([Buffer.from(tipo, 'ascii'), datos])
    const suma = Buffer.alloc(4)
    suma.writeUInt32BE(crc32(cuerpo) >>> 0)
    return Buffer.concat([largo, cuerpo, suma])
  }
  const cabecera = Buffer.alloc(13)
  cabecera.writeUInt32BE(ancho, 0)
  cabecera.writeUInt32BE(alto, 4)
  cabecera[8] = 8 // 8 bits
  cabecera[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozo('IHDR', cabecera),
    trozo('IDAT', deflateSync(filas)),
    trozo('IEND', Buffer.alloc(0)),
  ])
}

const mezcla = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)

// Un cielo con su sol y un suelo: lo justo para que una miniatura se reconozca.
function paisaje(cielo, horizonte, suelo, sol, alturaSuelo = 0.68) {
  return (x, y) => {
    const dx = x - 0.7
    const dy = (y - 0.35) * 0.66
    if (dx * dx + dy * dy < 0.006) return sol
    const ola = alturaSuelo + Math.sin(x * 9) * 0.025
    if (y > ola) return mezcla(suelo, mezcla(suelo, [0, 0, 0], 0.35), (y - ola) / (1 - ola))
    return mezcla(cielo, horizonte, y / ola)
  }
}

const PDF = Buffer.from(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 120 >> stream
BT /F1 28 Tf 60 760 Td (Documento de muestra) Tj ET
BT /F1 12 Tf 60 720 Td (Todo lo que hay aqui es inventado.) Tj ET
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R >>
%%EOF
`)

const muestras = [
  ['Documentos/Contrato de alquiler.pdf', PDF],
  ['Documentos/Facturas/Factura 2026-11.pdf', PDF],
  ['Documentos/Facturas/Factura 2026-10.pdf', PDF],
  ['Documentos/Acta de la reunión.docx', Buffer.from('Acta de muestra (inventada).\n')],
  ['Fotos/montaña.png', png(480, 320, paisaje([70, 120, 200], [190, 215, 240], [60, 110, 70], [255, 245, 200], 0.6))],
  ['Fotos/atardecer.png', png(480, 320, paisaje([60, 40, 120], [250, 140, 80], [40, 30, 50], [255, 210, 120], 0.72))],
  ['Fotos/Vacaciones/faro.png', png(480, 320, paisaje([110, 170, 230], [220, 235, 250], [30, 90, 150], [255, 255, 255], 0.75))],
  ['Proyectos/Presupuesto 2027.xlsx', Buffer.from('Hoja de muestra (inventada).\n')],
  ['Proyectos/Presentación del proyecto.key', Buffer.from('Presentación de muestra (inventada).\n')],
  ['Proyectos/Informe final.pdf', PDF],
  ['Proyectos/codigo/principal.swift', Buffer.from('// Código de muestra (inventado).\nprint("hola")\n')],
  ['Música/Maqueta.m4a', Buffer.alloc(48 * 1024, 7)],
  ['Vídeos/Excursión.mov', Buffer.alloc(220 * 1024, 3)],
  ['Copia de seguridad.zip', Buffer.alloc(1300 * 1024, 1)],
  ['Lista de la compra.txt', Buffer.from('Pan\nLeche\nTomates\n')],
]

for (const [ruta, contenido] of muestras) {
  const respuesta = await fetch(`${estado.control}/sembrar`, {
    method: 'POST',
    headers: { authorization: `Bearer ${testigo}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ruta, base64: contenido.toString('base64') }),
  })
  if (!respuesta.ok) throw new Error(`No se ha podido sembrar ${ruta}: ${respuesta.status} ${await respuesta.text()}`)
}
console.log(`Sembradas ${muestras.length} muestras.`)
