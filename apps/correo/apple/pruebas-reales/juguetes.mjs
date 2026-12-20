/**
 * Los juguetes de IMAP y SMTP, en su propio proceso, con dos cuentas y correos de mentira.
 *
 * Los dos juguetes son los del propio repo del servidor (`servidor/prueba/imap-juguete.mjs` y `smtp-juguete.mjs`): aquí solo se
 * cargan, se siembran las dos cuentas y se les pone delante un inspector HTTP pequeñito para que las pruebas puedan mirar lo que
 * ha llegado al SMTP y meter un correo nuevo en el IMAP (lo que dispara el evento `correo_nuevo`).
 *
 * Escucha solo en 127.0.0.1, el inspector pide el testigo de `trabajo/testigo` y los puertos salen en `trabajo/juguetes.json`.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function resolverCorreoRepo() {
  if (process.env.ATENEA_CORREO_REPO) return process.env.ATENEA_CORREO_REPO
  const base = process.env.ATENEA_SERVIDORES
  if (!base) return ''
  const delMonorepo = join(base, 'apps/correo')
  if (existsSync(join(delMonorepo, 'servidor'))) return delMonorepo
  return join(base, 'atenea-correo')
}
const CORREO_REPO = resolverCorreoRepo()
const TRABAJO = process.env.ATENEA_TRABAJO ?? ''
if (!CORREO_REPO || !TRABAJO) {
  console.error('Faltan ATENEA_CORREO_REPO o ATENEA_TRABAJO.')
  process.exit(2)
}

const testigo = readFileSync(join(TRABAJO, 'testigo'), 'utf8').trim()
/** `servidor/mime.mjs` del servidor del correo, que se carga al arrancar. */
let mime = null
const huellaDelTestigo = createHash('sha256').update(testigo).digest()

/** Las dos cuentas de juguete. Nada de dominios de verdad (contrato §11). */
export const CUENTAS = [
  { id: 'ana', correo: 'ana@ejemplo.test', usuario: 'ana', contrasena: 'clave-de-ana' },
  { id: 'leo', correo: 'leo@ejemplo.test', usuario: 'leo', contrasena: 'clave-de-leo' },
]

const MESES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DIAS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Una fecha en el formato de las cabeceras de correo (RFC 5322, en UTC). */
function fechaDeCorreo(ms) {
  const d = new Date(ms)
  const dos = (n) => String(n).padStart(2, '0')
  return `${DIAS[d.getUTCDay()]}, ${dos(d.getUTCDate())} ${MESES[d.getUTCMonth()]} ${d.getUTCFullYear()} ` +
    `${dos(d.getUTCHours())}:${dos(d.getUTCMinutes())}:${dos(d.getUTCSeconds())} +0000`
}

/** Un mensaje de verdad, con sus cabeceras y su cuerpo (CRLF, como manda el correo). */
export function mensaje({ de, para, asunto, fecha, messageId, enRespuestaA = null, referencias = [], texto = '', html = null, cc = null, responderA = null, adjuntos = [] }) {
  if (adjuntos.length) return mensajeConAdjuntos({ de, para, asunto, fecha, messageId, texto, cc, responderA, adjuntos })
  const cabeceras = [
    `From: ${de}`,
    `To: ${para}`,
    `Subject: ${asunto}`,
    `Date: ${fechaDeCorreo(fecha)}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
  ]
  if (cc) cabeceras.push(`Cc: ${cc}`)
  if (responderA) cabeceras.push(`Reply-To: ${responderA}`)
  if (enRespuestaA) cabeceras.push(`In-Reply-To: ${enRespuestaA}`)
  if (referencias.length) cabeceras.push(`References: ${referencias.join(' ')}`)
  if (html === null) {
    cabeceras.push('Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit')
    return { fuente: `${cabeceras.join('\r\n')}\r\n\r\n${texto.replace(/\n/g, '\r\n')}`, asunto, de, para }
  }
  const frontera = `frontera-${createHash('sha256').update(messageId).digest('hex').slice(0, 12)}`
  cabeceras.push(`Content-Type: multipart/alternative; boundary="${frontera}"`)
  const cuerpo = [
    `--${frontera}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    texto.replace(/\n/g, '\r\n'),
    `--${frontera}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    html.replace(/\n/g, '\r\n'),
    `--${frontera}--`,
    '',
  ].join('\r\n')
  return { fuente: `${cabeceras.join('\r\n')}\r\n\r\n${cuerpo}`, asunto, de, para }
}

/** Un mensaje con adjuntos (`multipart/mixed`): el texto y cada adjunto en base64, con su nombre. */
function mensajeConAdjuntos({ de, para, asunto, fecha, messageId, texto, cc, responderA, adjuntos }) {
  const frontera = `mixta-${createHash('sha256').update(messageId).digest('hex').slice(0, 12)}`
  const cabeceras = [
    `From: ${de}`,
    `To: ${para}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    ...(responderA ? [`Reply-To: ${responderA}`] : []),
    `Subject: ${asunto}`,
    `Date: ${fechaDeCorreo(fecha)}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${frontera}"`,
  ]
  const partes = [
    `--${frontera}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    texto.replace(/\n/g, '\r\n'),
  ]
  for (const adjunto of adjuntos) {
    const base64 = Buffer.from(String(adjunto.contenido ?? ''), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n')
    partes.push(
      `--${frontera}`,
      `Content-Type: ${adjunto.tipo ?? 'application/octet-stream'}; name="${adjunto.nombre}"`,
      `Content-Disposition: attachment; filename="${adjunto.nombre}"`,
      'Content-Transfer-Encoding: base64',
      '',
      base64,
    )
  }
  partes.push(`--${frontera}--`, '')
  return { fuente: `${cabeceras.join('\r\n')}\r\n\r\n${partes.join('\r\n')}`, asunto, de, para }
}

/**
 * Los correos de las dos cuentas. Las fechas van respecto a `ahora` (la ventana del sincronizador es de 180 días), y hay de todo:
 * un hilo de tres, un correo solo con HTML (con su `<script>` y una imagen de fuera), no leídos, un destacado y alguno con acentos.
 */
export function correosDe(ahora = Date.now()) {
  const hora = 3_600_000
  const lista = []
  const añadir = (cuentaId, carpeta, datos, flags = []) => {
    const m = mensaje(datos)
    lista.push({ cuentaId, carpeta, fuente: m.fuente, flags })
  }

  const remitentes = [
    'Leo Ejemplo <leo@ejemplo.test>',
    'Boletín <boletin@ejemplo.test>',
    'Marta Ejemplo <marta@ejemplo.test>',
    'Avisos <avisos@ejemplo.test>',
  ]
  const asuntos = [
    'Nota de la reunión',
    'Presupuesto cerrado',
    'Recordatorio de la cita',
    'Novedades del mes',
    'Informe de gastos',
    'Cambio de horario',
    'Acuse de recibo',
  ]

  // Doce en Recibidos de ana: ocho sueltos, el hilo de tres y el del HTML.
  for (let i = 0; i < 8; i += 1) {
    añadir(
      'ana',
      'INBOX',
      {
        de: remitentes[i % remitentes.length],
        para: 'Ana Ejemplo <ana@ejemplo.test>',
        asunto: `${asuntos[i % asuntos.length]} ${i + 1}`,
        fecha: ahora - (i + 1) * hora,
        messageId: `<ana-${i + 1}@ejemplo.test>`,
        texto: `Hola Ana:\n\nEsto es el correo ${i + 1}. Con un acento: mañana, señal y niño.\n\nUn saludo.\n`,
      },
      i === 0 ? ['\\Seen'] : [],
    )
  }

  const raiz = '<hilo-raiz@ejemplo.test>'
  añadir('ana', 'INBOX', {
    de: 'Leo Ejemplo <leo@ejemplo.test>',
    para: 'Ana Ejemplo <ana@ejemplo.test>',
    asunto: 'Presupuesto de noviembre',
    fecha: ahora - 9 * hora,
    messageId: raiz,
    texto: 'Hola Ana:\n\nTe mando el presupuesto cerrado. ¿Lo revisas?\n\nGracias.\n',
  })
  añadir('ana', 'INBOX', {
    de: 'Ana Ejemplo <ana@ejemplo.test>',
    para: 'Leo Ejemplo <leo@ejemplo.test>',
    asunto: 'RE: Presupuesto de noviembre',
    fecha: ahora - 8 * hora - 30 * 60_000,
    messageId: '<hilo-respuesta-1@ejemplo.test>',
    enRespuestaA: raiz,
    referencias: [raiz],
    texto: 'Leo:\n\nLo miro esta tarde y te digo.\n',
  })
  añadir('ana', 'INBOX', {
    de: 'Leo Ejemplo <leo@ejemplo.test>',
    para: 'Ana Ejemplo <ana@ejemplo.test>',
    asunto: 'RE: Presupuesto de noviembre',
    fecha: ahora - 8 * hora,
    messageId: '<hilo-respuesta-2@ejemplo.test>',
    enRespuestaA: '<hilo-respuesta-1@ejemplo.test>',
    referencias: [raiz, '<hilo-respuesta-1@ejemplo.test>'],
    texto: 'Perfecto, quedo esperando.\n',
  })
  añadir('ana', 'INBOX', {
    de: 'Facturas <facturas@ejemplo.test>',
    para: 'Ana Ejemplo <ana@ejemplo.test>',
    asunto: 'Factura con HTML',
    fecha: ahora - 7 * hora,
    messageId: '<html-1@ejemplo.test>',
    texto: 'Esta es la versión de texto de la factura.',
    html: '<html><head><style>p{color:#333}</style></head><body>' +
      '<p>Hola <b>Ana</b>, aquí va la <i>factura</i>.</p>' +
      '<script>alert("no se debe ejecutar")</script>' +
      '<img src="https://ejemplo.test/lejos.png" alt="fuera">' +
      '<p><a href="https://ejemplo.test/pagar">Pagar</a></p>' +
      '</body></html>',
  })
  // Uno destacado, para la bandeja de Destacados.
  añadir('ana', 'INBOX', {
    de: 'Marta Ejemplo <marta@ejemplo.test>',
    para: 'Ana Ejemplo <ana@ejemplo.test>',
    asunto: 'Esto va destacado',
    fecha: ahora - 6 * hora,
    messageId: '<destacado-1@ejemplo.test>',
    texto: 'Márcalo con la estrella.\n',
  }, ['\\Flagged'])

  añadir('ana', 'Enviados', {
    de: 'Ana Ejemplo <ana@ejemplo.test>',
    para: 'Leo Ejemplo <leo@ejemplo.test>',
    asunto: 'RE: Presupuesto de noviembre',
    fecha: ahora - 8 * hora - 20 * 60_000,
    messageId: '<enviado-1@ejemplo.test>',
    texto: 'Vale, luego te digo.\n',
  }, ['\\Seen'])
  añadir('ana', 'Enviados', {
    de: 'Ana Ejemplo <ana@ejemplo.test>',
    para: 'Marta Ejemplo <marta@ejemplo.test>',
    asunto: 'Quedamos el jueves',
    fecha: ahora - 2 * hora,
    messageId: '<enviado-2@ejemplo.test>',
    texto: 'El jueves a las seis, si te va bien.\n',
  }, ['\\Seen'])

  // Ocho en Recibidos de leo, dos de ellos de ana.
  for (let i = 0; i < 8; i += 1) {
    añadir(
      'leo',
      'INBOX',
      {
        de: i % 3 === 0 ? 'Ana Ejemplo <ana@ejemplo.test>' : remitentes[(i + 1) % remitentes.length],
        para: 'Leo Ejemplo <leo@ejemplo.test>',
        asunto: `Para Leo ${i + 1}`,
        fecha: ahora - (i + 1) * hora - 15 * 60_000,
        messageId: `<leo-${i + 1}@ejemplo.test>`,
        texto: `Hola Leo:\n\nEste es el correo ${i + 1} de tu bandeja.\n`,
      },
      i % 4 === 0 ? ['\\Seen'] : [],
    )
  }

  return lista
}

/** El árbol de carpetas que se le da a cada cuenta del juguete de IMAP. */
function carpetasDe(lista, cuentaId) {
  const deLaCuenta = lista.filter((m) => m.cuentaId === cuentaId)
  const porCarpeta = new Map()
  porCarpeta.set('INBOX', [])
  for (const m of deLaCuenta) {
    if (!porCarpeta.has(m.carpeta)) porCarpeta.set(m.carpeta, [])
    porCarpeta.get(m.carpeta).push({ fuente: m.fuente, flags: m.flags })
  }
  const carpetas = {}
  for (const [ruta, mensajes] of porCarpeta) carpetas[ruta] = { mensajes }
  // Las de siempre, aunque estén vacías: la bandeja las enseña y archivar necesita su ruta.
  for (const ruta of ['Archivo', 'Papelera', 'Borradores']) if (!carpetas[ruta]) carpetas[ruta] = { mensajes: [] }
  return carpetas
}

/** El asunto de un mensaje ya montado (para el inspector del SMTP). */
function asuntoDe(fuente) {
  const encontrado = /^Subject: (.*)$/m.exec(String(fuente ?? ''))
  return encontrado ? encontrado[1].trim() : ''
}

/** El `To:` de un mensaje ya montado. */
function paraDe(fuente) {
  const encontrado = /^To: (.*)$/m.exec(String(fuente ?? ''))
  return encontrado ? encontrado[1].trim() : ''
}

function iguales(a, b) {
  const uno = Buffer.from(a)
  const otro = Buffer.from(b)
  return uno.length === otro.length && timingSafeEqual(uno, otro)
}

async function principal() {
  const rutaImap = pathToFileURL(join(CORREO_REPO, 'servidor/prueba/imap-juguete.mjs')).href
  const rutaSmtp = pathToFileURL(join(CORREO_REPO, 'servidor/prueba/smtp-juguete.mjs')).href
  const { levantarImapJuguete } = await import(rutaImap)
  const { levantarSmtpJuguete } = await import(rutaSmtp)
  // El lector de MIME del propio servidor, para que el inspector diga qué llevaba cada mensaje enviado.
  mime = await import(pathToFileURL(join(CORREO_REPO, 'servidor/mime.mjs')).href)

  const correos = correosDe(Date.now())
  const imap = await levantarImapJuguete({
    puerto: 0,
    cuentas: CUENTAS.map((cuenta) => ({
      usuario: cuenta.usuario,
      contrasena: cuenta.contrasena,
      carpetas: carpetasDe(correos, cuenta.id),
    })),
  })
  const smtp = await levantarSmtpJuguete({
    puerto: 0,
    usuarios: Object.fromEntries(CUENTAS.map((cuenta) => [`${cuenta.usuario}:${cuenta.contrasena}`, true])),
  })

  const cuentasPorId = new Map(CUENTAS.map((c) => [c.id, c]))
  const numero = { imap: 0 }

  const inspector = createServer((req, res) => {
    const responder = (codigo, datos) => {
      const cuerpo = JSON.stringify(datos)
      res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(cuerpo) })
      res.end(cuerpo)
    }
    const autorizado = (() => {
      const cabecera = String(req.headers.authorization ?? '')
      if (!cabecera.startsWith('Bearer ')) return false
      const recibido = createHash('sha256').update(cabecera.slice('Bearer '.length)).digest()
      return iguales(recibido, huellaDelTestigo)
    })()

    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/salud') return responder(200, { ok: true, imap: imap.puerto, smtp: smtp.puerto })
    if (!autorizado) return responder(401, { error: { codigo: 'sin_testigo', mensaje: 'hace falta el testigo del inspector' } })

    if (req.method === 'GET' && url.pathname === '/puertos') {
      return responder(200, { imap: imap.puerto, smtp: smtp.puerto })
    }
    if (req.method === 'GET' && url.pathname === '/smtp/recibidos') {
      // Con `?detalle=1`, lo que dice cada mensaje, leído con el `analizar` del propio servidor: sus cabeceras `From` y `Cc`,
      // el texto y los adjuntos (para comprobar que un reenvío lleva el original y sus adjuntos una sola vez).
      const detalle = url.searchParams.get('detalle') === '1'
      return responder(200, {
        total: smtp.recibidos.length,
        recibidos: smtp.recibidos.map((r) => {
          const fila = { de: r.de, para: r.para, asunto: asuntoDe(r.fuente), tamano: r.fuente.length }
          if (!detalle || !mime) return fila
          const leido = mime.analizar(r.fuente)
          return {
            ...fila,
            cabeceraDe: leido.cabeceras?.from ?? null,
            cabeceraCc: leido.cabeceras?.cc ?? null,
            texto: leido.texto ?? '',
            adjuntos: (leido.adjuntos ?? []).map((a) => ({ nombre: a.nombre, tamano: a.tamano })),
          }
        }),
      })
    }
    if (req.method === 'POST' && url.pathname === '/smtp/vaciar') {
      smtp.recibidos.length = 0
      return responder(200, { vaciado: true })
    }
    if (req.method === 'POST' && url.pathname === '/imap/nuevo') {
      let crudo = ''
      req.on('data', (trozo) => { crudo += trozo })
      req.on('end', () => {
        try {
          const datos = JSON.parse(crudo || '{}')
          const cuenta = cuentasPorId.get(String(datos.cuenta ?? 'ana'))
          if (!cuenta) return responder(404, { error: { codigo: 'sin_cuenta', mensaje: 'esa cuenta no está en el juguete' } })
          numero.imap += 1
          const ahora = Date.now()
          const montado = mensaje({
            de: String(datos.de ?? 'Avisos <avisos@ejemplo.test>'),
            para: String(datos.para ?? cuenta.correo),
            asunto: String(datos.asunto ?? 'Un correo nuevo'),
            fecha: ahora,
            messageId: String(datos.messageId ?? `<nuevo-${numero.imap}@ejemplo.test>`),
            texto: String(datos.texto ?? 'Esto acaba de llegar.\n'),
            ...(datos.html ? { html: String(datos.html) } : {}),
            ...(datos.cc ? { cc: String(datos.cc) } : {}),
            ...(datos.responderA ? { responderA: String(datos.responderA) } : {}),
            ...(Array.isArray(datos.adjuntos) ? { adjuntos: datos.adjuntos } : {}),
          })
          const uid = imap.nuevo({ cuenta: cuenta.usuario, carpeta: String(datos.carpeta ?? 'INBOX'), fuente: montado.fuente, flags: [] })
          return responder(201, { uid, cuenta: cuenta.correo, asunto: montado.asunto })
        } catch (error) {
          return responder(400, { error: { codigo: 'peticion_mal', mensaje: String(error.message ?? error) } })
        }
      })
      return
    }
    return responder(404, { error: { codigo: 'no_esta', mensaje: `el inspector no tiene ${url.pathname}` } })
  })

  const puertoInspector = Number(process.env.PUERTO_INSPECTOR ?? 0)
  await new Promise((listo) => inspector.listen(puertoInspector, '127.0.0.1', listo))

  writeFileSync(
    join(TRABAJO, 'juguetes.json'),
    `${JSON.stringify({ imap: imap.puerto, smtp: smtp.puerto, inspector: inspector.address().port }, null, 2)}\n`,
  )
  console.log(`Juguetes: IMAP en 127.0.0.1:${imap.puerto}, SMTP en 127.0.0.1:${smtp.puerto}, inspector en 127.0.0.1:${inspector.address().port}`)

  const parar = async () => {
    await new Promise((hecho) => inspector.close(hecho))
    await imap.cerrar()
    await smtp.cerrar()
    process.exit(0)
  }
  process.on('SIGINT', () => void parar())
  process.on('SIGTERM', () => void parar())
}

principal().catch((error) => {
  console.error(`Los juguetes no han podido arrancar: ${error?.message ?? error}`)
  process.exit(1)
})

// `paraDe` se queda para quien añada más inspecciones (el `To:` de lo que se manda).
export { paraDe }
