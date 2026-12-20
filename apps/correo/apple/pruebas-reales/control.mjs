/**
 * El control de las pruebas reales: la sesión del dueño en la puerta (con una passkey de software), el alta de las dos cuentas del
 * juguete, la primera sincronización y un HTTP pequeñito desde el que las pruebas piden un código de emparejamiento o revocan un
 * aparato.
 *
 * Lo único de mentira es el autenticador de WebAuthn: el del propio repo de la puerta (`puerta/dist/pruebas/autenticador.js`), que
 * hace lo que haría un navegador con una passkey. Todo lo demás va por la puerta de verdad, con sus rutas, su cookie de sesión y su
 * firma hacia el correo: el código de emparejamiento lo crea la puerta (POST /api/v1/dispositivos/parejas) y lo canja la puerta.
 *
 * Escucha solo en 127.0.0.1 y todo (menos /listo) pide el testigo de `trabajo/testigo` en `Authorization: Bearer`.
 */
import { execFileSync } from 'node:child_process'
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

function resolverPuertaRepo() {
  if (process.env.ATENEA_PUERTA_REPO) return process.env.ATENEA_PUERTA_REPO
  if (process.env.ATENEA_REPO) return process.env.ATENEA_REPO
  const base = process.env.ATENEA_SERVIDORES
  if (!base) return ''
  if (existsSync(join(base, 'puerta'))) return base
  return join(base, 'atenea')
}
const PUERTA_REPO = resolverPuertaRepo()
const TRABAJO = process.env.ATENEA_TRABAJO ?? ''
const PUERTA = process.env.ATENEA_PUERTA ?? 'http://127.0.0.1:8790'
const PUERTO_CONTROL = Number(process.env.ATENEA_CONTROL_PUERTO ?? 8799)
const NODE = process.env.NODE ?? process.execPath
const PUERTO_IMAP = Number(process.env.PUERTO_IMAP ?? 0)
const PUERTO_SMTP = Number(process.env.PUERTO_SMTP ?? 0)
if (!PUERTA_REPO || !TRABAJO || !PUERTO_IMAP || !PUERTO_SMTP) {
  console.error('Faltan ATENEA_PUERTA_REPO, ATENEA_TRABAJO, PUERTO_IMAP o PUERTO_SMTP.')
  process.exit(2)
}

const testigo = readFileSync(join(TRABAJO, 'testigo'), 'utf8').trim()
const huellaDelTestigo = createHash('sha256').update(testigo).digest()
const configuracionDeLaPuerta = process.env.ATENEA_CONFIG ?? join(TRABAJO, 'puerta.json')
const ficheroDelControl = join(TRABAJO, 'control.json')

const CUENTAS = [
  { correo: 'ana@ejemplo.test', usuario: 'ana', contrasena: 'clave-de-ana', nombre: 'Ana (juguete)' },
  { correo: 'leo@ejemplo.test', usuario: 'leo', contrasena: 'clave-de-leo', nombre: 'Leo (juguete)' },
]

const dormir = (ms) => new Promise((hecho) => setTimeout(hecho, ms))

/** Una petición con lo que haga falta: clave de aparato, cookie de sesión o ninguna de las dos. */
async function pedir(ruta, { metodo = 'GET', cuerpo = null, clave = null, cookie = null, cabeceras = {} } = {}) {
  const peticiones = {
    method: metodo,
    headers: { Accept: 'application/json', ...cabeceras },
  }
  if (cuerpo !== null) {
    peticiones.headers['Content-Type'] = 'application/json; charset=utf-8'
    peticiones.body = JSON.stringify(cuerpo)
  }
  if (clave) peticiones.headers.Authorization = `Bearer ${clave}`
  if (cookie) peticiones.headers.Cookie = cookie
  const respuesta = await fetch(`${PUERTA}${ruta}`, peticiones)
  const texto = await respuesta.text()
  let json = null
  try {
    json = texto ? JSON.parse(texto) : null
  } catch {
    json = null
  }
  return {
    estado: respuesta.status,
    texto,
    json,
    cocineras: respuesta.headers.getSetCookie?.() ?? [],
  }
}

/** El código de arranque que da la instalación por su orden de la máquina (contrato §4.1). */
function codigoDeArranque() {
  const salida = execFileSync(NODE, [join(PUERTA_REPO, 'puerta/dist/main.js'), 'orden', 'codigo-arranque'], {
    env: { ...process.env, ATENEA_CONFIG: configuracionDeLaPuerta },
    encoding: 'utf8',
  })
  const encontrado = /\n\s+([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})\s*\n/.exec(`${salida}\n`)
  if (!encontrado) throw new Error(`No he sabido leer el código de arranque de: ${salida}`)
  return encontrado[1]
}

/** Abre la sesión del dueño: primera passkey de software y su cookie. Es el camino de verdad de `/auth/*`. */
async function abrirSesion() {
  const { crearAutenticador } = await import(pathToFileURL(join(PUERTA_REPO, 'puerta/dist/pruebas/autenticador.js')).href)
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
  const canje = await pedir('/api/v1/dispositivos/emparejar', {
    metodo: 'POST',
    cuerpo: { codigo: codigo.replace('-', ''), nombre },
  })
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

/** El alta de una cuenta IMAP/SMTP del juguete por la API del correo (contrato §4.4, permiso `gestionar`). */
async function altaDeCuenta(clave, cuenta) {
  const alta = await pedir('/api/v1/correo/cuentas', {
    metodo: 'POST',
    clave,
    cuerpo: {
      correo: cuenta.correo,
      tipo: 'imap',
      nombre: cuenta.nombre,
      servidores: {
        imap: { host: '127.0.0.1', puerto: PUERTO_IMAP, tls: false },
        // El juguete de SMTP no habla TLS (solo lo anuncia y cierra): la cuenta lo dice, como en las pruebas del servidor.
        smtp: { host: '127.0.0.1', puerto: PUERTO_SMTP, tls: false, exigirTls: false },
      },
      usuario: cuenta.usuario,
      contrasena: cuenta.contrasena,
    },
    cabeceras: { 'Idempotency-Key': `alta-${cuenta.usuario}` },
  })
  if (alta.estado === 201 || alta.estado === 200) return alta.json
  if (alta.json?.error?.codigo === 'cuenta_repetida') return null
  throw new Error(`No se pudo dar de alta ${cuenta.correo}: ${alta.estado} ${alta.texto}`)
}

async function cuentasPorLaApi(clave) {
  const lista = await pedir('/api/v1/correo/acciones/cuentas', { metodo: 'POST', clave, cuerpo: {} })
  if (lista.estado !== 200) throw new Error(`La lista de cuentas falló: ${lista.estado} ${lista.texto}`)
  return Array.isArray(lista.json) ? lista.json : (lista.json?.cuentas ?? [])
}

async function correosPorLaApi(clave, { limite = 200 } = {}) {
  const lista = await pedir('/api/v1/correo/acciones/buscar', {
    metodo: 'POST',
    clave,
    cuerpo: { limite, con_total: true },
  })
  if (lista.estado !== 200) throw new Error(`La lista de correos falló: ${lista.estado} ${lista.texto}`)
  return lista.json
}

/** La primera vez: passkey, aparato del control, las dos cuentas y su primera sincronización. */
async function preparar() {
  for (let intento = 0; intento < 100; intento += 1) {
    try {
      const salud = await pedir('/salud')
      if (salud.estado === 200) break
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
      throw new Error(
        `${error.message}\nSi la carpeta de datos es de una ejecución anterior y ya no vale la sesión, arranca con ./arrancar.sh --limpio.`,
      )
    }
  }

  if (!clave) {
    const codigo = await crearCodigo(cookie, { permisos: ['leer', 'enviar', 'gestionar'] })
    const aparato = await canjear(codigo.codigo, 'Control de las pruebas reales')
    clave = aparato.clave
    dispositivoID = aparato.id
  }

  writeFileSync(ficheroDelControl, `${JSON.stringify({ cookie, clave, dispositivoID }, null, 2)}\n`, { mode: 0o600 })

  // Las cuentas: si ya están, el alta contesta `cuenta_repetida` y se sigue.
  for (const cuenta of CUENTAS) await altaDeCuenta(clave, cuenta)
  const cuentas = await cuentasPorLaApi(clave)

  // La primera sincronización, a mano (el servidor no lleva reloj de IMAP en estas pruebas: `ATENEA_CORREO_IDLE=0` y cada 5 min).
  let total = 0
  for (let intento = 0; intento < 60; intento += 1) {
    for (const cuenta of cuentas) {
      const id = String(cuenta.id ?? cuenta.correo)
      await pedir('/api/v1/correo/acciones/al_dia', { metodo: 'POST', clave, cuerpo: { cuenta: id } }).catch(() => null)
    }
    const lista = await correosPorLaApi(clave)
    total = Number(lista?.total ?? 0)
    if (total >= 20) break
    await dormir(500)
  }
  if (total < 20) throw new Error(`La copia no se ha sincronizado: solo hay ${total} correos (se esperaban 22).`)

  const lista = await correosPorLaApi(clave)
  const de = (asunto) => lista.correos.filter((c) => c.asunto === asunto).map((c) => ({ id: c.id, cuenta: c.cuenta, fecha: c.fecha }))
  const porCuenta = {}
  for (const cuenta of cuentas) porCuenta[cuenta.correo] = lista.correos.filter((c) => c.cuenta === cuenta.correo).length

  const estado = {
    servidor: PUERTA,
    control: `http://127.0.0.1:${PUERTO_CONTROL}`,
    puerta: PUERTA,
    juguetes: { imap: PUERTO_IMAP, smtp: PUERTO_SMTP, inspector: Number(process.env.PUERTO_INSPECTOR ?? 8798) },
    cuentas: cuentas.map((c) => ({ id: String(c.id), correo: c.correo })),
    correos: {
      total,
      porCuenta,
      html: de('Factura con HTML')[0] ?? null,
      hilo: de('Presupuesto de noviembre')[0] ?? null,
      destacado: de('Esto va destacado')[0] ?? null,
      simple: de('Nota de la reunión 1')[0] ?? null,
    },
  }
  writeFileSync(join(TRABAJO, 'estado.json'), `${JSON.stringify(estado, null, 2)}\n`)
  return estado
}

const estado = await preparar()

/** El control: pocas rutas y con testigo. */
const servidor = createServer((req, res) => {
  const responder = (codigo, datos) => {
    const cuerpo = JSON.stringify(datos)
    res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(cuerpo) })
    res.end(cuerpo)
  }
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  if (url.pathname === '/listo') return responder(200, { listo: true, servidor: estado.servidor })
  if (url.pathname === '/salud') return responder(200, { ok: true })

  const autorizado = (() => {
    const cabecera = String(req.headers.authorization ?? '')
    if (!cabecera.startsWith('Bearer ')) return false
    const recibido = createHash('sha256').update(cabecera.slice('Bearer '.length)).digest()
    return recibido.length === huellaDelTestigo.length && timingSafeEqual(recibido, huellaDelTestigo)
  })()
  if (!autorizado) return responder(401, { error: { codigo: 'sin_testigo', mensaje: 'hace falta el testigo del control' } })

  const leerCuerpo = (hecho) => {
    let crudo = ''
    req.on('data', (trozo) => { crudo += trozo })
    req.on('end', () => {
      try {
        hecho(crudo ? JSON.parse(crudo) : {})
      } catch {
        responder(400, { error: { codigo: 'peticion_mal', mensaje: 'el cuerpo no es JSON' } })
      }
    })
  }

  if (req.method === 'GET' && url.pathname === '/estado') return responder(200, estado)

  if (req.method === 'POST' && url.pathname === '/codigo') {
    return leerCuerpo(async (datos) => {
      try {
        const { cookie } = JSON.parse(readFileSync(ficheroDelControl, 'utf8'))
        const permisos = Array.isArray(datos.permisos) && datos.permisos.length ? datos.permisos : ['leer', 'enviar', 'gestionar']
        const creado = await crearCodigo(cookie, { permisos, tipo: datos.tipo === 'agente' ? 'agente' : 'dispositivo' })
        responder(201, { codigo: creado.codigo, permisos: creado.permisos, caduca: creado.caduca, id: creado.id })
      } catch (error) {
        responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error) } })
      }
    })
  }

  if (req.method === 'POST' && url.pathname === '/canjear') {
    return leerCuerpo(async (datos) => {
      try {
        const aparato = await canjear(String(datos.codigo ?? ''), String(datos.nombre ?? 'Prueba'))
        responder(201, aparato)
      } catch (error) {
        responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error) } })
      }
    })
  }

  if (req.method === 'POST' && url.pathname === '/revocar') {
    return leerCuerpo(async (datos) => {
      try {
        const { cookie } = JSON.parse(readFileSync(ficheroDelControl, 'utf8'))
        await revocar(cookie, String(datos.id ?? ''))
        responder(200, { revocado: String(datos.id ?? '') })
      } catch (error) {
        responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error) } })
      }
    })
  }

  if (req.method === 'POST' && url.pathname === '/sincronizar') {
    return leerCuerpo(async (datos) => {
      try {
        const { clave } = JSON.parse(readFileSync(ficheroDelControl, 'utf8'))
        const cuentas = datos.cuenta ? [{ id: datos.cuenta }] : estado.cuentas
        for (const cuenta of cuentas) {
          await pedir('/api/v1/correo/acciones/al_dia', { metodo: 'POST', clave, cuerpo: { cuenta: String(cuenta.id ?? cuenta) } })
        }
        const lista = await correosPorLaApi(clave)
        responder(200, { total: lista.total, siguiente: lista.siguiente ?? null })
      } catch (error) {
        responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error) } })
      }
    })
  }

  // Un correo nuevo en el juguete de IMAP y una pasada de sincronización: lo que dispara el evento `correo_nuevo` (§8).
  if (req.method === 'POST' && url.pathname === '/nuevo') {
    return leerCuerpo(async (datos) => {
      try {
        const inspector = Number(process.env.PUERTO_INSPECTOR ?? 8798)
        const inyectado = await fetch(`http://127.0.0.1:${inspector}/imap/nuevo`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${testigo}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cuenta: String(datos.cuenta ?? 'ana'),
            asunto: String(datos.asunto ?? 'Un correo nuevo de las pruebas'),
            de: String(datos.de ?? 'Avisos <avisos@ejemplo.test>'),
            para: datos.para ? String(datos.para) : undefined,
            texto: String(datos.texto ?? 'Esto acaba de llegar.'),
            ...(datos.html ? { html: String(datos.html) } : {}),
            ...(datos.cc ? { cc: String(datos.cc) } : {}),
            ...(datos.responderA ? { responderA: String(datos.responderA) } : {}),
            ...(Array.isArray(datos.adjuntos) ? { adjuntos: datos.adjuntos } : {}),
          }),
        })
        const cuerpo = await inyectado.json()
        if (inyectado.status !== 201) return responder(500, { error: { codigo: 'no_se_pudo', mensaje: JSON.stringify(cuerpo) } })
        // `sincronizar: false`: solo se deja en el IMAP (la puerta puede estar caída: es el correo que llega mientras la app no
        // llega al servidor). Luego, `POST /sincronizar`.
        if (datos.sincronizar === false) return responder(201, { inyectado: cuerpo, total: null })
        const { clave } = JSON.parse(readFileSync(ficheroDelControl, 'utf8'))
        for (const cuenta of estado.cuentas) {
          await pedir('/api/v1/correo/acciones/al_dia', { metodo: 'POST', clave, cuerpo: { cuenta: cuenta.id } })
        }
        const lista = await correosPorLaApi(clave)
        responder(201, { inyectado: cuerpo, total: lista.total })
      } catch (error) {
        responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error) } })
      }
    })
  }

  // Los mensajes que han llegado al juguete de SMTP (para comprobar que un envío sale una sola vez).
  if (req.method === 'GET' && url.pathname === '/enviados') {
    const inspector = Number(process.env.PUERTO_INSPECTOR ?? 8798)
    return fetch(`http://127.0.0.1:${inspector}/smtp/recibidos${url.searchParams.get('detalle') === '1' ? '?detalle=1' : ''}`, {
      headers: { Authorization: `Bearer ${testigo}` },
    })
      .then(async (r) => responder(r.status, await r.json()))
      .catch((error) => responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error) } }))
  }

  // La puerta en pausa (SIGSTOP a **su** PID, el de `trabajo/pids/puerta.pid`) y otra vez en marcha (SIGCONT): las peticiones se
  // quedan colgadas sin respuesta, que es como se ve un servidor lento. Sirve para comprobar lo que enseña la app mientras carga.
  if (req.method === 'POST' && (url.pathname === '/puerta/pausar' || url.pathname === '/puerta/seguir')) {
    try {
      const pid = Number(readFileSync(join(TRABAJO, 'pids', 'puerta.pid'), 'utf8').trim())
      if (!Number.isInteger(pid) || pid <= 1) return responder(500, { error: { codigo: 'sin_pid', mensaje: 'no hay PID de la puerta' } })
      process.kill(pid, url.pathname.endsWith('pausar') ? 'SIGSTOP' : 'SIGCONT')
      return responder(200, { hecho: url.pathname, pid })
    } catch (error) {
      return responder(500, { error: { codigo: 'no_se_pudo', mensaje: String(error.message ?? error) } })
    }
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
  console.log(`Control en 127.0.0.1:${PUERTO_CONTROL}: ${estado.correos.total} correos en ${estado.cuentas.length} cuentas.`)
})

const parar = () => {
  servidor.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1000)
}
process.on('SIGINT', parar)
process.on('SIGTERM', parar)
