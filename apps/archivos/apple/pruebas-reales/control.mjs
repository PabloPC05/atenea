/**
 * El control de las pruebas reales de Archivos: la sesión del dueño en la puerta (con una passkey de software), unos archivos
 * sembrados en la carpeta del servidor y un HTTP pequeñito desde el que las pruebas piden un código de emparejamiento, revocan un
 * aparato, siembran o miran un archivo en el disco y tiran o levantan la puerta.
 *
 * Lo único de mentira es el autenticador de WebAuthn: el del propio repo de la puerta (`puerta/dist/pruebas/autenticador.js`), que
 * hace lo que haría un navegador con una passkey. Lo demás va por la puerta de verdad, con su cookie de sesión y su firma hacia el
 * servidor de Archivos.
 *
 * Escucha solo en 127.0.0.1 y todo (menos /listo) pide el testigo de `trabajo/testigo` en `Authorization: Bearer`.
 */
import { execFileSync } from 'node:child_process'
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TRABAJO = process.env.ATENEA_TRABAJO ?? ''
const PUERTA_FUENTE = process.env.PUERTA_FUENTE ?? ''
const PUERTA = `http://127.0.0.1:${process.env.PUERTO_PUERTA ?? 8890}`
const PUERTO_CONTROL = Number(process.env.ATENEA_CONTROL_PUERTO ?? 8899)
const NODE = process.env.NODE ?? process.execPath
if (!TRABAJO || !PUERTA_FUENTE) {
  console.error('Faltan ATENEA_TRABAJO o PUERTA_FUENTE.')
  process.exit(2)
}
const RAIZ = resolve(process.env.ATENEA_ARCHIVOS_RAIZ ?? join(TRABAJO, 'datos/archivos/raiz'))

const testigo = readFileSync(join(TRABAJO, 'testigo'), 'utf8').trim()
const huellaDelTestigo = createHash('sha256').update(testigo).digest()
const configuracionDeLaPuerta = join(TRABAJO, 'puerta.json')
const ficheroDelControl = join(TRABAJO, 'control.json')

const dormir = (ms) => new Promise((hecho) => setTimeout(hecho, ms))

/** Una petición a la puerta, con clave de aparato, cookie de sesión o ninguna. */
async function pedir(ruta, { metodo = 'GET', cuerpo = null, clave = null, cookie = null, cabeceras = {} } = {}) {
  const opciones = { method: metodo, headers: { Accept: 'application/json', ...cabeceras } }
  if (cuerpo !== null) {
    opciones.headers['Content-Type'] = 'application/json; charset=utf-8'
    opciones.body = JSON.stringify(cuerpo)
  }
  if (clave) opciones.headers.Authorization = `Bearer ${clave}`
  if (cookie) opciones.headers.Cookie = cookie
  const respuesta = await fetch(`${PUERTA}${ruta}`, opciones)
  const texto = await respuesta.text()
  let json = null
  try {
    json = texto ? JSON.parse(texto) : null
  } catch {
    json = null
  }
  return { estado: respuesta.status, texto, json, cocineras: respuesta.headers.getSetCookie?.() ?? [] }
}

/** El código de arranque que da la instalación por su orden de la máquina (contrato §4.1). */
function codigoDeArranque() {
  const salida = execFileSync(NODE, [join(PUERTA_FUENTE, 'puerta/dist/main.js'), 'orden', 'codigo-arranque'], {
    env: { ...process.env, ATENEA_CONFIG: configuracionDeLaPuerta },
    encoding: 'utf8',
  })
  const encontrado = /\n\s+([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})\s*\n/.exec(`${salida}\n`)
  if (!encontrado) throw new Error(`No he sabido leer el código de arranque de: ${salida}`)
  return encontrado[1]
}

/** Abre la sesión del dueño: primera passkey de software y su cookie, por el camino de verdad de `/auth/*`. */
async function abrirSesion() {
  const { crearAutenticador } = await import(pathToFileURL(join(PUERTA_FUENTE, 'puerta/dist/pruebas/autenticador.js')).href)
  const codigo = codigoDeArranque()
  const opciones = await pedir('/auth/registro/opciones', { metodo: 'POST', cuerpo: { codigo } })
  if (opciones.estado !== 200) throw new Error(`La puerta no dio las opciones de registro: ${opciones.estado} ${opciones.texto}`)
  const autenticador = crearAutenticador({ rpId: 'atenea.ejemplo.com', origen: 'https://atenea.ejemplo.com' })
  const credencial = autenticador.registrar(opciones.json.opciones)
  const verificacion = await pedir('/auth/registro/verificar', {
    metodo: 'POST',
    cuerpo: { desafio: opciones.json.desafio, codigo, credencial },
  })
  if (verificacion.estado !== 200) throw new Error(`La puerta no registró la passkey: ${verificacion.estado} ${verificacion.texto}`)
  const puesta = verificacion.cocineras.find((c) => c.startsWith('atenea_sesion='))
  if (!puesta) throw new Error('La puerta no dio la cookie de sesión al registrar la passkey.')
  return puesta.split(';')[0]
}

async function sesionViva(cookie) {
  if (!cookie) return false
  const estado = await pedir('/auth/sesion', { cookie })
  return estado.estado === 200 && Boolean(estado.json?.sesion)
}

/** Un código de emparejamiento creado por el dueño con su sesión (§4.2). */
async function crearCodigo(cookie, { permisos = ['leer', 'enviar', 'gestionar'], tipo = 'dispositivo' } = {}) {
  const creado = await pedir('/api/v1/dispositivos/parejas', {
    metodo: 'POST',
    cuerpo: { tipo, permisos },
    cookie,
    cabeceras: { 'Sec-Fetch-Site': 'same-origin' },
  })
  if (creado.estado !== 201) throw new Error(`La puerta no creó el código: ${creado.estado} ${creado.texto}`)
  return creado.json
}

async function canjear(codigo, nombre) {
  const canje = await pedir('/api/v1/dispositivos/emparejar', { metodo: 'POST', cuerpo: { codigo: codigo.replace('-', ''), nombre } })
  if (canje.estado !== 201) throw new Error(`La puerta no canjeó el código: ${canje.estado} ${canje.texto}`)
  return canje.json
}

async function revocar(cookie, id) {
  const hecho = await pedir(`/api/v1/dispositivos/${encodeURIComponent(id)}`, {
    metodo: 'DELETE',
    cookie,
    cabeceras: { 'Sec-Fetch-Site': 'same-origin' },
  })
  if (hecho.estado !== 204 && hecho.estado !== 200) throw new Error(`La puerta no revocó: ${hecho.estado} ${hecho.texto}`)
  return true
}

/** Una ruta dentro de la raíz del servidor, sin salir de ella. */
function dentroDeLaRaiz(relativa) {
  const destino = resolve(RAIZ, String(relativa ?? ''))
  if (destino !== RAIZ && !destino.startsWith(RAIZ + sep)) throw new Error(`«${relativa}» se sale de la raíz`)
  return destino
}

/** Deja un archivo en la carpeta del servidor, como si llegara por Syncthing: el escaneo lo ve y le da su ID. */
function sembrar(relativa, contenido) {
  const destino = dentroDeLaRaiz(relativa)
  mkdirSync(dirname(destino), { recursive: true })
  writeFileSync(destino, contenido)
}

/** Un PDF de una página, el mínimo que entiende un visor. */
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
)
/** Un PNG de 1×1. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

/** Lo que hay en la instalación al empezar (todo inventado). */
function sembrarLoDeSiempre() {
  sembrar('Documentos/presupuesto.pdf', PDF)
  sembrar('Documentos/notas.txt', 'Notas de la reunión de prueba.\nNada importante.\n')
  sembrar('Fotos/playa.png', PNG)
  sembrar('Léeme.md', '# Archivos de prueba\n\nSembrados por el control de las pruebas reales.\n')
}

/** La primera vez: passkey, aparato del control y los archivos de siempre ya con su ID. */
async function preparar() {
  for (let intento = 0; intento < 100; intento += 1) {
    try {
      if ((await pedir('/salud')).estado === 200) break
    } catch {
      // todavía no escucha
    }
    await dormir(200)
  }

  let guardado = null
  try {
    guardado = JSON.parse(readFileSync(ficheroDelControl, 'utf8'))
  } catch {
    guardado = null
  }
  let cookie = guardado?.cookie ?? null
  let clave = guardado?.clave ?? null
  let dispositivoID = guardado?.dispositivoID ?? null

  if (!(await sesionViva(cookie))) {
    try {
      cookie = await abrirSesion()
    } catch (error) {
      throw new Error(`${error.message}\nSi los datos son de una ejecución anterior y la sesión ya no vale, arranca con ./arrancar.sh --limpio.`)
    }
  }
  if (!clave) {
    const codigo = await crearCodigo(cookie)
    const aparato = await canjear(codigo.codigo, 'Control de las pruebas reales')
    clave = aparato.clave
    dispositivoID = aparato.id
  }
  writeFileSync(ficheroDelControl, `${JSON.stringify({ cookie, clave, dispositivoID }, null, 2)}\n`, { mode: 0o600 })

  if (!existsSync(dentroDeLaRaiz('Documentos/presupuesto.pdf'))) sembrarLoDeSiempre()

  // Los IDs de lo sembrado, por la API (el listado escanea si hace falta).
  let presupuesto = null
  for (let intento = 0; intento < 60 && !presupuesto; intento += 1) {
    // `/id` registra la ruta si el escaneo todavía no la ha visto (el listado da `id: null` hasta entonces).
    const uno = await pedir(`/api/v1/archivos/id?ruta=${encodeURIComponent('Documentos/presupuesto.pdf')}`, { clave })
    presupuesto = uno.estado === 200 && uno.json?.id ? uno.json : null
    if (!presupuesto) await dormir(300)
  }
  if (!presupuesto) throw new Error('El servidor de Archivos no ha indexado lo sembrado.')

  const estado = {
    servidor: PUERTA,
    control: `http://127.0.0.1:${PUERTO_CONTROL}`,
    archivos: { presupuesto: { id: presupuesto.id, ruta: presupuesto.ruta } },
  }
  writeFileSync(join(TRABAJO, 'estado.json'), `${JSON.stringify(estado, null, 2)}\n`)
  return estado
}

const estado = await preparar()

const servidor = createServer((req, res) => {
  const responder = (codigo, datos) => {
    const cuerpo = JSON.stringify(datos)
    res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(cuerpo) })
    res.end(cuerpo)
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname === '/listo') return responder(200, { listo: true, servidor: estado.servidor })

  const cabecera = String(req.headers.authorization ?? '')
  const recibido = createHash('sha256').update(cabecera.startsWith('Bearer ') ? cabecera.slice(7) : '').digest()
  if (!cabecera.startsWith('Bearer ') || !timingSafeEqual(recibido, huellaDelTestigo)) {
    return responder(401, { error: { codigo: 'sin_testigo', mensaje: 'hace falta el testigo del control' } })
  }

  const conCuerpo = (hacer) => {
    let crudo = ''
    req.on('data', (trozo) => { crudo += trozo })
    req.on('end', async () => {
      let datos
      try {
        datos = crudo ? JSON.parse(crudo) : {}
      } catch {
        return responder(400, { error: { codigo: 'peticion_mal', mensaje: 'el cuerpo no es JSON' } })
      }
      try {
        await hacer(datos)
      } catch (error) {
        responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error) } })
      }
    })
  }
  const delControl = () => JSON.parse(readFileSync(ficheroDelControl, 'utf8'))

  if (req.method === 'GET' && url.pathname === '/estado') return responder(200, estado)

  if (req.method === 'POST' && url.pathname === '/codigo') {
    return conCuerpo(async (datos) => {
      const permisos = Array.isArray(datos.permisos) && datos.permisos.length ? datos.permisos : ['leer', 'enviar', 'gestionar']
      const creado = await crearCodigo(delControl().cookie, { permisos })
      responder(201, { codigo: creado.codigo, permisos: creado.permisos, caduca: creado.caduca, id: creado.id })
    })
  }
  if (req.method === 'POST' && url.pathname === '/revocar') {
    return conCuerpo(async (datos) => {
      await revocar(delControl().cookie, String(datos.id ?? ''))
      responder(200, { revocado: String(datos.id ?? '') })
    })
  }
  // Un archivo nuevo en la carpeta del servidor (`texto` o `base64`), como si llegara por fuera de la API.
  if (req.method === 'POST' && url.pathname === '/sembrar') {
    return conCuerpo(async (datos) => {
      const contenido = datos.base64 ? Buffer.from(String(datos.base64), 'base64') : Buffer.from(String(datos.texto ?? ''))
      sembrar(String(datos.ruta ?? ''), contenido)
      responder(201, { ruta: String(datos.ruta ?? ''), bytes: contenido.length })
    })
  }
  // Lo que hay en el disco del servidor en una ruta: para comprobar que una subida llegó entera y **una** vez.
  if (req.method === 'POST' && url.pathname === '/disco') {
    return conCuerpo(async (datos) => {
      const destino = dentroDeLaRaiz(String(datos.ruta ?? ''))
      if (!existsSync(destino)) return responder(200, { existe: false })
      const info = statSync(destino)
      if (info.isDirectory()) {
        const { readdirSync } = await import('node:fs')
        return responder(200, { existe: true, carpeta: true, nombres: readdirSync(destino).filter((n) => !n.startsWith('.')).sort() })
      }
      const sha256 = createHash('sha256').update(readFileSync(destino)).digest('hex')
      responder(200, { existe: true, carpeta: false, bytes: info.size, sha256 })
    })
  }
  if (req.method === 'POST' && (url.pathname === '/puerta/parar' || url.pathname === '/puerta/arrancar')) {
    const guion = url.pathname.endsWith('parar') ? 'parar-puerta.sh' : 'arrancar-puerta.sh'
    try {
      execFileSync('sh', [join(fileURLToPath(new URL('.', import.meta.url)), guion)], { stdio: 'pipe' })
      return responder(200, { hecho: guion })
    } catch (error) {
      return responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error), salida: String(error.stderr ?? '') } })
    }
  }
  return responder(404, { error: { codigo: 'no_esta', mensaje: `el control no tiene ${url.pathname}` } })
})

servidor.listen(PUERTO_CONTROL, '127.0.0.1', () => {
  console.log(`Control en 127.0.0.1:${PUERTO_CONTROL}; el presupuesto sembrado es ${estado.archivos.presupuesto.id}.`)
})

const parar = () => {
  servidor.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1000)
}
process.on('SIGINT', parar)
process.on('SIGTERM', parar)
