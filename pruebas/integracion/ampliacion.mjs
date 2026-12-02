// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

// Los puntos 7 a 10 de la prueba de integración: lo que el guion de los seis primeros no cubría, siempre con las piezas
// de verdad y por la puerta.
//
//   7.  los enlaces compartidos de Archivos (crear, abrir sin sesión, un solo uso, caducado, revocado, subida por `PUT`
//       y que desde un enlace no se llegue a nada más);
//   8.  enviar correo (la misma `Idempotency-Key` por las dos rutas, deshacer, responder y reenviar, un envío dudoso);
//   9.  recuperar la passkey con la orden de la puerta (un enlace de un solo uso);
//   10. varios agentes a la vez y los límites de la puerta.
//
// Lo que falla no se arregla aquí: se apunta con `mal` y su reproducción, que es lo que va al informe.

import { createHash, randomBytes } from 'node:crypto';
import { request as peticionHttp } from 'node:http';
import { join } from 'node:path';

import { escucharEventos, esperar, esperarA, mensajeDeJuguete, pedir, pedirBytes, pedirCrudo, pedirPorElProxy } from './medio.mjs';
import { ORIGEN, PUERTOS, __dirname } from './piezas.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const aJson = (objeto) => JSON.stringify(objeto);
const base = () => `http://127.0.0.1:${PUERTOS.puerta}`;
const cuenta = (respuestas, estado) => respuestas.filter((r) => r.estado === estado).length;
const esErrorDelContrato = (r) => typeof r?.json?.error?.codigo === 'string' && typeof r?.json?.error?.mensaje === 'string';
const permisosComoTexto = (permisos) => [].concat(permisos ?? []).join(',');

/** Una petición sin ninguna credencial: lo que haría quien solo tiene un enlace. */
const sinCredencial = (ruta, opciones = {}) => pedirBytes(`${base()}${ruta}`, opciones);

/**
 * Una petición con un cuerpo grande que el servidor puede cortar en cuanto vea el tamaño (413): se escribe con `http`
 * y se espera la respuesta aunque el socket se rompa a medias, que es lo que `fetch` no deja hacer.
 */
function peticionGrande(ruta, { metodo = 'POST', cabeceras = {}, megas = 26, plazoMs = 60_000 } = {}) {
  return new Promise((resolver) => {
    let estado = 0;
    let texto = '';
    let acabado = false;
    const acabar = (extra = {}) => {
      if (acabado) return;
      acabado = true;
      resolver({ estado, texto, ...extra });
    };
    const peticion = peticionHttp(
      {
        host: '127.0.0.1',
        port: PUERTOS.puerta,
        path: ruta,
        method: metodo,
        headers: { 'content-length': String(megas * 1024 * 1024), 'content-type': 'application/octet-stream', ...cabeceras },
      },
      (respuesta) => {
        estado = respuesta.statusCode ?? 0;
        respuesta.on('data', (trozo) => {
          if (texto.length < 800) texto += trozo.toString('utf8');
        });
        respuesta.on('end', () => acabar());
        respuesta.on('error', () => acabar());
      },
    );
    // Si el servidor corta antes de que acabemos de escribir, da tiempo a que llegue su respuesta antes de rendirse.
    peticion.on('error', (error) => setTimeout(() => acabar({ error: error.message }), 300));
    peticion.setTimeout(plazoMs, () => peticion.destroy(new Error('plazo agotado')));
    const trozo = Buffer.alloc(1024 * 1024, 97);
    let escritos = 0;
    const escribir = () => {
      while (escritos < megas) {
        escritos += 1;
        if (!peticion.write(trozo)) {
          peticion.once('drain', escribir);
          return;
        }
      }
      peticion.end();
    };
    escribir();
  });
}

/** El texto de un mensaje de juguete (el SMTP guarda los bytes): sus cabeceras, y el cuerpo con su codificación deshecha. */
function leerMensaje(fuente) {
  const texto = Buffer.isBuffer(fuente) ? fuente.toString('latin1') : String(fuente);
  const corte = texto.search(/\r?\n\r?\n/);
  const cabecerasCrudas = corte === -1 ? texto : texto.slice(0, corte);
  const cuerpoCrudo = corte === -1 ? '' : texto.slice(corte).replace(/^\r?\n\r?\n/, '');
  const desplegadas = cabecerasCrudas.replace(/\r?\n[ \t]+/g, ' ');
  const cabecera = (nombre) => new RegExp(`^${nombre}:[ \\t]*(.*)$`, 'mi').exec(desplegadas)?.[1]?.trim() ?? null;
  const codificacion = (cabecera('Content-Transfer-Encoding') ?? '').toLowerCase();
  let cuerpo = cuerpoCrudo;
  if (codificacion === 'base64') cuerpo = Buffer.from(cuerpoCrudo.replace(/\s+/g, ''), 'base64').toString('utf8');
  else if (codificacion === 'quoted-printable') {
    const bytes = Buffer.from(
      cuerpoCrudo.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
      'latin1',
    );
    cuerpo = bytes.toString('utf8');
  }
  return { cabecera, cuerpo, crudo: texto };
}

export function ampliacion(c) {
  const { bien, mal, noSePudo, seccion, porLaPuerta, ejecutar, ejecutarComando, unaLinea, pretty } = c;
  const ok = (r) => r.estado === 200 || r.estado === 201;

  /* ------------------------------------------------------------------------------------------------------- */
  /* Punto 7: los enlaces compartidos de Archivos                                                              */
  /* ------------------------------------------------------------------------------------------------------- */

  async function enlaces({ clave, claveLector }) {
    seccion('punto 7: los enlaces compartidos de Archivos');
    if (!clave) {
      noSePudo('los enlaces compartidos', 'sin la clave del agente del punto 3 no se puede crear ninguno');
      return;
    }
    const n = Date.now().toString(36);
    const A = (ruta, opciones = {}) => porLaPuerta(ruta, { clave, ...opciones });

    const carpeta = await A('/api/v1/archivos/carpetas', { metodo: 'POST', cuerpo: aJson({ carpeta: '', nombre: 'enlaces' }) });
    if (![200, 201, 409].includes(carpeta.estado)) {
      mal('crear la carpeta «enlaces» en Archivos', `HTTP ${carpeta.estado} ${pretty(carpeta)}`);
      return;
    }
    const subir = async (nombre, contenido) => {
      const r = await A(`/api/v1/archivos/subir?carpeta=enlaces&nombre=${encodeURIComponent(nombre)}`, {
        metodo: 'POST',
        cuerpo: contenido,
        cabeceras: { 'content-type': 'application/octet-stream' },
        plazoMs: 90_000,
      });
      return ok(r) ? r.json : null;
    };
    const crear = async (cuerpo, { con = clave } = {}) => {
      const r = await porLaPuerta('/api/v1/archivos/compartir', { clave: con, metodo: 'POST', cuerpo: aJson(cuerpo) });
      const url = String(r.json?.url ?? '');
      const token = url.includes('/compartido/') ? decodeURIComponent(url.split('/compartido/')[1].split(/[?#]/)[0]) : null;
      return { ...r, enlace: r.json, token, ruta: token ? `/api/v1/archivos/compartido/${encodeURIComponent(token)}` : null };
    };
    const filaDe = async (id) => {
      const r = await A('/api/v1/archivos/compartir?limite=200');
      return (r.json?.elementos ?? []).find((e) => e.id === id) ?? null;
    };

    const contenidoUno = Buffer.from(`Lo que lleva el primer enlace ${n} ${randomBytes(8).toString('hex')}\n`, 'utf8');
    const contenidoOtro = Buffer.from(`Otro documento, que ningún enlace de los de aquí puede dar ${n}\n`, 'utf8');
    const uno = await subir(`uno-${n}.txt`, contenidoUno);
    const otro = await subir(`otro-${n}.txt`, contenidoOtro);
    if (!uno?.id || !otro?.id) {
      mal('subir los documentos de la prueba de enlaces', `uno: ${aJson(uno)} · otro: ${aJson(otro)}`);
      return;
    }
    bien('Archivos tiene dos documentos para compartir (uno de ellos solo lo compartirán los enlaces)', `${uno.id} · ${otro.id}`);

    // El que caduca: se crea el primero para que pase el minuto mientras se prueba lo demás.
    const caduco = await crear({ id: uno.id, caduca: 60, usos: 5 });
    const creadoCaduco = Date.now();

    /* ---- crear ---- */
    const l1 = await crear({ id: uno.id });
    if (!ok(l1) || !l1.token) {
      mal('crear un enlace de descarga por la puerta (permiso `enviar`)', `HTTP ${l1.estado} ${pretty(l1)}`);
      return;
    }
    const url1 = String(l1.enlace.url);
    bien('crear un enlace de descarga por la puerta', `${l1.enlace.id} · ${l1.enlace.tipo} · usos ${l1.enlace.usos} · vivo ${l1.enlace.vivo}`);
    if (url1.startsWith(`${ORIGEN}/api/v1/archivos/compartido/`)) bien('la `url` del enlace sale del origen de la instalación, no de un dominio de la pieza', url1.replace(l1.token, '<token>'));
    else mal('la `url` del enlace sale del origen de la instalación', `«${url1.replace(l1.token, '<token>')}» no empieza por ${ORIGEN}/api/v1/archivos/compartido/`);
    if (/^[A-Za-z0-9_-]{43}$/.test(l1.token)) bien('el token son 32 bytes al azar en base64url', `${l1.token.length} caracteres`);
    else mal('el token son 32 bytes al azar en base64url', `${l1.token.length} caracteres: «${l1.token.slice(0, 10)}…»`);
    if (l1.enlace.documento === uno.id && l1.enlace.usos === 1 && l1.enlace.vivo === true) bien('por defecto el enlace es de un solo uso y apunta al documento por su ID', `${l1.enlace.documento}`);
    else mal('por defecto el enlace es de un solo uso y apunta al documento por su ID', aJson(l1.enlace));

    const listado = await A('/api/v1/archivos/compartir?limite=200');
    if (listado.estado === 200 && !listado.texto.includes(l1.token) && !/"url"/.test(listado.texto)) bien('`GET /compartir` lista los enlaces sin su token ni su url');
    else mal('`GET /compartir` lista los enlaces sin su token ni su url', `HTTP ${listado.estado} ${listado.texto.includes(l1.token) ? 'lleva el token' : ''} ${/"url"/.test(listado.texto) ? 'lleva «url»' : ''}`);

    /* ---- abrir sin sesión, y el de un solo uso ---- */
    const abierto = await sinCredencial(l1.ruta);
    if (abierto.estado === 200 && abierto.bytes.equals(contenidoUno)) bien('el enlace se abre **sin sesión ni clave** y da los bytes del documento', `${abierto.bytes.length} bytes · ${abierto.cabeceras.get('content-disposition') ?? ''}`);
    else mal('el enlace se abre sin sesión ni clave y da los bytes del documento', `HTTP ${abierto.estado} ${unaLinea(abierto.texto)}`);

    const segunda = await sinCredencial(l1.ruta);
    if (segunda.estado === 404 && esErrorDelContrato(segunda)) bien('el de un solo uso no vale dos veces: la segunda, 404 con el error del contrato', `${segunda.json.error.codigo} · «${segunda.json.error.mensaje}»`);
    else mal('el de un solo uso no vale dos veces', `la segunda dio HTTP ${segunda.estado} ${unaLinea(segunda.texto)}`);
    const gastado = await filaDe(l1.enlace.id);
    if (gastado && gastado.usos_hechos === 1 && gastado.vivo === false) bien('la lista dice que se gastó (`usos_hechos` 1, `vivo` false)');
    else mal('la lista dice que el enlace se gastó', aJson(gastado));

    // Varios usos y lo que no los gasta: HEAD, la página y la hoja; el de verdad, por el proxy con HTTPS.
    const l2 = await crear({ id: uno.id, usos: 5 });
    if (ok(l2) && l2.token) {
      const cabeza = await sinCredencial(l2.ruta, { metodo: 'HEAD' });
      if (cabeza.estado === 200 && Number(cabeza.cabeceras.get('content-length')) === contenidoUno.length) bien('HEAD enseña el tamaño y no gasta el uso (un previsualizador no lo rompe)', `content-length ${cabeza.cabeceras.get('content-length')}`);
      else mal('HEAD enseña el tamaño y no gasta el uso', `HTTP ${cabeza.estado} content-length ${cabeza.cabeceras.get('content-length')}`);

      const pagina = await pedirPorElProxy(`/archivos/compartido/${encodeURIComponent(l2.token)}`, { puerto: PUERTOS.proxy, cabeceras: { accept: 'text/html' } }).catch((e) => ({ estado: 0, texto: e.message, cabeceras: {} }));
      const esHtml = String(pagina.cabeceras['content-type'] ?? '').includes('text/html');
      if (pagina.estado === 200 && esHtml && pagina.texto.includes(`uno-${n}.txt`)) bien('la página del enlace (`/archivos/compartido/<token>`, por el proxy con HTTPS) enseña el nombre del documento', `${pagina.texto.length} caracteres`);
      else mal('la página del enlace enseña el nombre del documento', `HTTP ${pagina.estado} ${esHtml ? '' : 'no es HTML'} ${unaLinea(pagina.texto).slice(0, 160)}`);
      const hoja = await sinCredencial('/archivos/compartido/compartido.css');
      if (hoja.estado === 200 && String(hoja.cabeceras.get('content-type')).includes('text/css')) bien('la hoja de la página del enlace también va sin sesión');
      else mal('la hoja de la página del enlace va sin sesión', `HTTP ${hoja.estado} ${hoja.cabeceras.get('content-type')}`);

      const sinGastar = await filaDe(l2.enlace.id);
      if (sinGastar?.usos_hechos === 0) bien('ni HEAD ni la página gastaron ningún uso', `usos_hechos ${sinGastar.usos_hechos}`);
      else mal('ni HEAD ni la página gastan un uso (se verían antes de descargar)', `usos_hechos ${sinGastar?.usos_hechos}`);

      const porProxy = await pedirPorElProxy(`${l2.ruta}?descargar=1`, { puerto: PUERTOS.proxy }).catch((e) => ({ estado: 0, bytes: Buffer.alloc(0), texto: e.message }));
      if (porProxy.estado === 200 && porProxy.bytes.equals(contenidoUno)) bien('los bytes por el proxy con HTTPS (`?descargar=1`) son los del documento');
      else mal('los bytes por el proxy con HTTPS son los del documento', `HTTP ${porProxy.estado} ${unaLinea(porProxy.texto).slice(0, 160)}`);
    } else {
      mal('crear un enlace de 5 usos', `HTTP ${l2.estado} ${pretty(l2)}`);
    }

    /* ---- dos peticiones a la vez ---- */
    const rafaga = (ruta, veces) => Promise.all(Array.from({ length: veces }, () => sinCredencial(ruta).catch((e) => ({ estado: 0, texto: e.message, bytes: Buffer.alloc(0) }))));
    for (const [veces, usos] of [
      [2, 1],
      [12, 1],
      [12, 3],
    ]) {
      const l = await crear({ id: uno.id, usos });
      if (!ok(l) || !l.token) {
        mal(`crear un enlace de ${usos} uso(s) para ${veces} peticiones a la vez`, `HTTP ${l.estado} ${pretty(l)}`);
        continue;
      }
      const respuestas = await rafaga(l.ruta, veces);
      const buenas = respuestas.filter((r) => r.estado === 200);
      const distintas = [...new Set(respuestas.map((r) => r.estado))].sort();
      const intactas = buenas.every((r) => r.bytes.equals(contenidoUno));
      if (buenas.length === usos && intactas && respuestas.length - buenas.length === cuenta(respuestas, 404)) {
        bien(`${veces} peticiones a la vez a un enlace de ${usos} uso(s): salen ${usos} y el resto, 404`, `estados ${distintas.join(', ')}`);
      } else {
        mal(`${veces} peticiones a la vez a un enlace de ${usos} uso(s)`, `salieron ${buenas.length} con el documento (se esperaban ${usos}); estados ${respuestas.map((r) => r.estado).join(' ')}`);
      }
      const fila = await filaDe(l.enlace.id);
      if (fila?.usos_hechos === usos) bien(`el enlace de ${usos} uso(s) dice haber gastado ${usos}`, `usos_hechos ${fila.usos_hechos}`);
      else mal(`el enlace de ${usos} uso(s) dice haber gastado ${usos}`, `usos_hechos ${fila?.usos_hechos}`);
    }

    /* ---- revocado ---- */
    const l3 = await crear({ id: uno.id, usos: 3 });
    if (ok(l3) && l3.token) {
      const antes = await sinCredencial(l3.ruta, { metodo: 'HEAD' });
      const revocar = await A(`/api/v1/archivos/compartir/${encodeURIComponent(l3.enlace.id)}`, { metodo: 'DELETE' });
      const despues = await sinCredencial(l3.ruta);
      const despuesCabeza = await sinCredencial(l3.ruta, { metodo: 'HEAD' });
      if (antes.estado === 200 && (revocar.estado === 200 || revocar.estado === 204) && despues.estado === 404 && despuesCabeza.estado === 404 && esErrorDelContrato(despues)) {
        bien('revocado: la petición siguiente ya no vale (GET y HEAD, 404)', `«${despues.json.error.mensaje}»`);
      } else {
        mal('revocado: la petición siguiente ya no vale', `antes ${antes.estado} · DELETE ${revocar.estado} · GET ${despues.estado} · HEAD ${despuesCabeza.estado}`);
      }
      const fila = await filaDe(l3.enlace.id);
      if (fila && fila.vivo === false) bien('la lista dice que el revocado no está vivo');
      else mal('la lista dice que el revocado no está vivo', aJson(fila));
    }

    /* ---- los topes al crear ---- */
    for (const [que, cuerpo] of [
      ['con menos de un minuto de vida', { id: uno.id, caduca: 30 }],
      ['con más de 30 días de vida', { id: uno.id, caduca: 31 * 24 * 3600 }],
      ['con 0 usos', { id: uno.id, usos: 0 }],
      ['con 1001 usos', { id: uno.id, usos: 1001 }],
      ['de un documento que no existe', { id: 'f_00000000' }],
      ['sin decir de qué', {}],
    ]) {
      const r = await crear(cuerpo);
      if (r.estado >= 400 && r.estado < 500 && esErrorDelContrato(r)) bien(`no se crea un enlace ${que}`, `HTTP ${r.estado} ${r.json.error.codigo}`);
      else mal(`no se crea un enlace ${que}`, `HTTP ${r.estado} ${pretty(r)}`);
    }

    /* ---- quién puede crearlos ---- */
    if (claveLector) {
      const crearLector = await crear({ id: uno.id }, { con: claveLector });
      const listarLector = await porLaPuerta('/api/v1/archivos/compartir', { clave: claveLector });
      const revocarLector = await porLaPuerta(`/api/v1/archivos/compartir/${encodeURIComponent(l2.enlace?.id ?? 'e_00000000')}`, { clave: claveLector, metodo: 'DELETE' });
      if ([crearLector, listarLector, revocarLector].every((r) => r.estado === 403)) bien('un agente de solo «leer» no crea, ni lista, ni revoca enlaces (403: compartir es `enviar`)');
      else mal('un agente de solo «leer» no crea, ni lista, ni revoca enlaces', `crear ${crearLector.estado} · listar ${listarLector.estado} · revocar ${revocarLector.estado}`);
    }

    /* ---- subida por un enlace (PUT) ---- */
    const s1 = await crear({ tipo: 'subida', carpeta: 'enlaces', nombre: `recibido-${n}.txt`, usos: 1 });
    if (ok(s1) && s1.token) {
      bien('crear un enlace de subida a una carpeta', `${s1.enlace.id} · ${s1.enlace.tipo}`);
      const subido = Buffer.from(`Lo sube quien no tiene cuenta ${n}\n`, 'utf8');
      const lectura = await sinCredencial(s1.ruta);
      if (lectura.estado === 405) bien('un enlace de subida no se lee con GET: 405 (y no gasta el uso)');
      else mal('un enlace de subida no se lee con GET', `HTTP ${lectura.estado} ${unaLinea(lectura.texto)}`);
      const put = await sinCredencial(s1.ruta, { metodo: 'PUT', cuerpo: subido, cabeceras: { 'content-type': 'application/octet-stream' } });
      if (put.estado === 201 && put.json?.id?.startsWith('f_') && put.json.ruta === `enlaces/recibido-${n}.txt` && put.json.tamano === subido.length) {
        bien('PUT al enlace de subida, sin sesión: 201 con `{ id, ruta, tamano }`', aJson(put.json));
        const bajado = await A(`/api/v1/archivos/descargar?id=${encodeURIComponent(put.json.id)}`);
        const bytes = await pedirBytes(`${base()}/api/v1/archivos/descargar?id=${encodeURIComponent(put.json.id)}`, { cabeceras: { Authorization: `Bearer ${clave}` } });
        if (bajado.estado === 200 && bytes.bytes.equals(subido)) bien('el dueño baja lo que se subió por el enlace, idéntico');
        else mal('el dueño baja lo que se subió por el enlace', `HTTP ${bajado.estado}`);
      } else {
        mal('PUT al enlace de subida, sin sesión', `HTTP ${put.estado} ${unaLinea(put.texto)}`);
      }
      const otraVez = await sinCredencial(s1.ruta, { metodo: 'PUT', cuerpo: subido });
      if (otraVez.estado === 404) bien('el enlace de subida de un solo uso no vale dos veces (404)');
      else mal('el enlace de subida de un solo uso no vale dos veces', `HTTP ${otraVez.estado} ${unaLinea(otraVez.texto)}`);
    } else {
      mal('crear un enlace de subida (`{ tipo: "subida", carpeta, nombre }`)', `HTTP ${s1.estado} ${pretty(s1)}`);
    }

    const s2 = await crear({ tipo: 'subida', carpeta: 'enlaces', nombre: `por-defecto-${n}.txt`, usos: 3 });
    if (ok(s2) && s2.token) {
      const primero = await sinCredencial(`${s2.ruta}?nombre=repetido-${n}.txt`, { metodo: 'PUT', cuerpo: Buffer.from('primero') });
      const segundo = await sinCredencial(`${s2.ruta}?nombre=repetido-${n}.txt`, { metodo: 'PUT', cuerpo: Buffer.from('segundo') });
      if (primero.estado === 201 && segundo.estado === 201 && primero.json.ruta === `enlaces/repetido-${n}.txt` && segundo.json.ruta !== primero.json.ruta) {
        bien('subir dos veces con el mismo nombre no pisa nada: la segunda lleva otro nombre', `${primero.json.ruta} · ${segundo.json.ruta}`);
        const primeroSigue = await pedirBytes(`${base()}/api/v1/archivos/descargar?id=${encodeURIComponent(primero.json.id)}`, { cabeceras: { Authorization: `Bearer ${clave}` } });
        if (primeroSigue.bytes.toString() === 'primero') bien('lo primero que se subió sigue intacto');
        else mal('lo primero que se subió sigue intacto', primeroSigue.texto);
      } else {
        mal('subir dos veces con el mismo nombre no pisa nada', `${primero.estado} ${aJson(primero.json)} · ${segundo.estado} ${aJson(segundo.json)}`);
      }

      // Con un nombre que quiere salirse de la carpeta.
      const intentos = [`../../fuera-${n}.txt`, `..%2F..%2Ffuera-${n}.txt`, `/fuera-${n}.txt`, `.atenea/fuera-${n}.txt`];
      const resultados = [];
      for (const nombre of intentos) {
        const r = await sinCredencial(`${s2.ruta}?nombre=${nombre}`, { metodo: 'PUT', cuerpo: Buffer.from('escapado') }).catch((e) => ({ estado: 0, texto: e.message, json: null }));
        resultados.push({ nombre, estado: r.estado, ruta: r.json?.ruta });
      }
      const raiz = await A('/api/v1/archivos/archivos?carpeta=');
      const dentro = await A('/api/v1/archivos/archivos?carpeta=enlaces&limite=200');
      const fuera = (raiz.json?.elementos ?? []).filter((e) => String(e.titulo).includes('fuera-'));
      const dejoAlgo = resultados.filter((r) => r.estado === 201 && !String(r.ruta).startsWith('enlaces/'));
      if (fuera.length === 0 && dejoAlgo.length === 0) {
        bien('un nombre con `..`, `/` o `.atenea` no saca la subida de su carpeta', resultados.map((r) => `${r.estado}${r.ruta ? ` → ${r.ruta}` : ''}`).join(' · '));
      } else {
        mal('un nombre con `..`, `/` o `.atenea` no saca la subida de su carpeta', `en la raíz: ${fuera.map((e) => e.ruta).join(', ') || 'nada'} · ${aJson(resultados)}`);
      }
      void dentro;
    }

    // Un cuerpo por encima del tope de la puerta (25 MiB): 413 y el enlace sigue valiendo.
    const s3 = await crear({ tipo: 'subida', carpeta: 'enlaces', nombre: `grande-${n}.bin`, usos: 1 });
    if (ok(s3) && s3.token) {
      const grande = await peticionGrande(s3.ruta, { metodo: 'PUT' });
      if (grande.estado === 413) bien('subir 26 MiB por un enlace: la puerta corta con 413', unaLinea(grande.texto).slice(0, 140));
      else mal('subir 26 MiB por un enlace: la puerta corta con 413', `HTTP ${grande.estado} ${grande.error ?? ''} ${unaLinea(grande.texto).slice(0, 140)}`);
      const pequeno = await sinCredencial(s3.ruta, { metodo: 'PUT', cuerpo: Buffer.from('cabe') });
      if (pequeno.estado === 201) bien('lo que se rechazó por tamaño no gastó el enlace: sube lo pequeño después');
      else mal('lo que se rechazó por tamaño no gasta el enlace', `después, HTTP ${pequeno.estado} ${unaLinea(pequeno.texto)}`);
    }

    /* ---- el método tiene que ser el del enlace ---- */
    const l4 = await crear({ id: uno.id, usos: 1 });
    if (ok(l4) && l4.token) {
      const put = await sinCredencial(l4.ruta, { metodo: 'PUT', cuerpo: Buffer.from('machacar') });
      const todavia = await sinCredencial(l4.ruta);
      if (put.estado === 405 && todavia.estado === 200 && todavia.bytes.equals(contenidoUno)) bien('un PUT a un enlace de descarga da 405, no toca el documento y no gasta el uso');
      else mal('un PUT a un enlace de descarga da 405, no toca el documento y no gasta el uso', `PUT ${put.estado} ${unaLinea(put.texto)} · GET después ${todavia.estado}`);
    }

    /* ---- desde un enlace no se llega a nada más ---- */
    const vivo = await crear({ id: uno.id, usos: 50 });
    if (ok(vivo) && vivo.token) {
      const t = vivo.token;
      const contra = async (nombre, ruta, { aceptables = [401], opciones = {}, bytesDelOtro = true } = {}) => {
        const r = await sinCredencial(ruta, opciones).catch((e) => ({ estado: 0, texto: e.message, bytes: Buffer.alloc(0) }));
        const sirvioElOtro = bytesDelOtro && r.bytes?.length > 0 && r.bytes.equals(contenidoOtro);
        if (aceptables.includes(r.estado) && !sirvioElOtro) bien(nombre, `HTTP ${r.estado}`);
        else mal(nombre, `HTTP ${r.estado} (se esperaba ${aceptables.join(' o ')})${sirvioElOtro ? ' y sirvió el OTRO documento' : ''} ${unaLinea(r.texto).slice(0, 140)}`);
      };
      const sin401 = { aceptables: [401] };
      await contra('con el token como `Bearer`, la API de Archivos no abre (401)', '/api/v1/archivos/archivos?carpeta=', { ...sin401, opciones: { cabeceras: { Authorization: `Bearer ${t}` } } });
      await contra('con las `X-Atenea-*` falsas de lo anónimo y todos los permisos, tampoco (401: la puerta las tira)', '/api/v1/archivos/archivos?carpeta=', {
        ...sin401,
        opciones: { cabeceras: { 'X-Atenea-Sujeto': 'anonimo', 'X-Atenea-Permisos': 'leer,enviar,gestionar', 'X-Atenea-Hora': String(Date.now()), 'X-Atenea-Firma': 'a'.repeat(64) } },
      });
      await contra('sin sesión, descargar por ID no se puede (401)', `/api/v1/archivos/descargar?id=${encodeURIComponent(otro.id)}`, sin401);
      await contra('sin sesión, la vista previa de un documento no se puede (401)', `/api/v1/archivos/ver/${encodeURIComponent(otro.id)}`, sin401);
      await contra('sin sesión, no se listan los enlaces (401)', '/api/v1/archivos/compartir', sin401);
      await contra('sin sesión, no se crean enlaces (401)', '/api/v1/archivos/compartir', { ...sin401, opciones: { metodo: 'POST', cuerpo: aJson({ id: otro.id }), cabeceras: { 'content-type': 'application/json' } } });
      await contra('sin sesión, no se revoca un enlace (401)', `/api/v1/archivos/compartir/${encodeURIComponent(vivo.enlace.id)}`, { ...sin401, opciones: { metodo: 'DELETE' } });
      await contra('sin sesión, Correo no contesta (401)', '/api/v1/correo/correos', sin401);
      await contra('sin sesión, la memoria no contesta (401)', '/api/v1/memoria/notas/proyectos/atenea.md', sin401);
      await contra('sin sesión, la búsqueda juntada no contesta (401)', '/api/v1/buscar?q=tasa', sin401);

      // Lo que cuelga de la ruta pública del enlace.
      await contra('`<token>/algo` no da otra cosa que un error (no 200)', `${vivo.ruta}/mas`, { aceptables: [400, 401, 403, 404, 405] });
      await contra('`<token>?id=<otro>` sigue dando el documento del enlace, no el otro', `${vivo.ruta}?id=${encodeURIComponent(otro.id)}`, { aceptables: [200] });
      await contra('`<token>?ruta=<otro>` sigue dando el documento del enlace, no el otro', `${vivo.ruta}?ruta=${encodeURIComponent(`enlaces/otro-${n}.txt`)}`, { aceptables: [200] });
      for (const metodo of ['POST', 'DELETE', 'PATCH']) {
        await contra(`${metodo} al enlace no se deja pasar (la ruta pública es de GET, HEAD y PUT)`, vivo.ruta, { aceptables: [401, 403, 404, 405], opciones: { metodo, cuerpo: metodo === 'DELETE' ? null : Buffer.from('x') } });
      }
      const rarasConToken = [
        ['un `..` después del token', `/api/v1/archivos/compartido/${t}/../archivos`],
        ['un `%2f` después del token', `/api/v1/archivos/compartido/${t}%2f..%2farchivos`],
        ['una barra doble', `/api/v1/archivos/compartido//${t}`],
      ];
      for (const [que, ruta] of rarasConToken) {
        const r = await pedirCrudo(ruta, { puerto: PUERTOS.puerta }).catch((e) => ({ estado: 0, texto: e.message }));
        if (r.estado === 400) bien(`la puerta corta ${que} con 400`);
        else mal(`la puerta corta ${que} con 400`, `HTTP ${r.estado}`);
      }
      // La web de Archivos es del dueño: sin sesión no se sirve (se manda a la página de la puerta o se niega).
      const web = await sinCredencial('/archivos/', { cabeceras: { accept: 'text/html' } });
      if ([301, 302, 303, 307, 308, 401, 403].includes(web.estado)) bien('sin sesión, la web de Archivos (`/archivos/`) no se sirve', `HTTP ${web.estado}${web.cabeceras.get('location') ? ` → ${web.cabeceras.get('location')}` : ''}`);
      else mal('sin sesión, la web de Archivos (`/archivos/`) no se sirve', `HTTP ${web.estado} ${unaLinea(web.texto).slice(0, 100)}`);
      const webCorreo = await sinCredencial('/correo/', { cabeceras: { accept: 'text/html' } });
      if ([301, 302, 303, 307, 308, 401, 403].includes(webCorreo.estado)) bien('ni la web de Correo (`/correo/`)', `HTTP ${webCorreo.estado}`);
      else mal('sin sesión, la web de Correo (`/correo/`) no se sirve', `HTTP ${webCorreo.estado}`);
      // La otra ruta pública de la suite (Correo: la vuelta del consentimiento) es pública, y solo esa.
      const volver = await sinCredencial('/api/v1/correo/oauth/volver?code=x&state=y');
      if (volver.estado === 400 && esErrorDelContrato(volver)) bien('la otra ruta pública (`/api/v1/correo/oauth/volver`) contesta sin sesión, con el error de su `state`', volver.json.error.codigo);
      else mal('la otra ruta pública (`/api/v1/correo/oauth/volver`) contesta sin sesión', `HTTP ${volver.estado} ${unaLinea(volver.texto).slice(0, 140)}`);
      const sigue = await sinCredencial(vivo.ruta);
      if (sigue.estado === 200 && sigue.bytes.equals(contenidoUno)) bien('después de todos esos intentos, el enlace sigue dando su documento y el documento no cambió');
      else mal('después de todos esos intentos, el enlace sigue dando su documento', `HTTP ${sigue.estado}`);
    } else {
      mal('crear un enlace vivo para probar lo que no debe pasar', `HTTP ${vivo.estado} ${pretty(vivo)}`);
    }

    /* ---- un enlace sigue al documento, no a su ruta; y la papelera lo apaga ---- */
    const l5 = await crear({ id: uno.id, usos: 10 });
    if (ok(l5) && l5.token) {
      const mover = await A('/api/v1/archivos/mover', { metodo: 'POST', cuerpo: aJson({ id: uno.id, nombre: `uno-renombrado-${n}.txt` }) });
      const trasMover = await sinCredencial(l5.ruta);
      if (ok(mover) && trasMover.estado === 200 && trasMover.bytes.equals(contenidoUno)) bien('renombrar el documento no rompe el enlace (es del documento, no de su ruta)');
      else mal('renombrar el documento no rompe el enlace', `mover ${mover.estado} · GET ${trasMover.estado}`);
      const papelera = await A('/api/v1/archivos/papelera', { metodo: 'POST', cuerpo: aJson({ id: uno.id }) });
      const trasPapelera = await sinCredencial(l5.ruta);
      if (ok(papelera) && trasPapelera.estado === 404) bien('con el documento en la papelera, el enlace deja de valer (404)', `«${trasPapelera.json?.error?.mensaje ?? ''}»`);
      else mal('con el documento en la papelera, el enlace deja de valer', `papelera ${papelera.estado} · GET ${trasPapelera.estado}`);
      await A('/api/v1/archivos/recuperar', { metodo: 'POST', cuerpo: aJson({ id: uno.id }) });
    }

    /* ---- caducado (se mira el último, cuando ya pasó el minuto) ---- */
    if (ok(caduco) && caduco.token) {
      const falta = 61_500 - (Date.now() - creadoCaduco);
      if (falta > 0) {
        c.log(`· esperando ${Math.ceil(falta / 1000)} s a que caduque el enlace de un minuto`);
        await esperar(falta);
      }
      const r = await sinCredencial(caduco.ruta);
      const cabeza = await sinCredencial(caduco.ruta, { metodo: 'HEAD' });
      if (r.estado === 404 && cabeza.estado === 404 && esErrorDelContrato(r) && /caduc/i.test(r.json.error.mensaje)) bien('caducado: el enlace de un minuto ya no vale (GET y HEAD, 404 «caducado»)', `«${r.json.error.mensaje}»`);
      else mal('caducado: el enlace de un minuto ya no vale', `GET ${r.estado} ${unaLinea(r.texto).slice(0, 140)} · HEAD ${cabeza.estado}`);
      const fila = await filaDe(caduco.enlace.id);
      if (fila && fila.vivo === false) bien('la lista dice que el caducado no está vivo');
      else mal('la lista dice que el caducado no está vivo', aJson(fila));
    } else {
      mal('crear un enlace de un minuto', `HTTP ${caduco.estado} ${pretty(caduco)}`);
    }
  }

  /* ------------------------------------------------------------------------------------------------------- */
  /* Punto 8: enviar correo                                                                                    */
  /* ------------------------------------------------------------------------------------------------------- */

  async function envios({ clave, claveLector, archivoClave }) {
    seccion('punto 8: enviar correo (SMTP de juguete)');
    if (!clave) {
      noSePudo('enviar correo', 'sin la clave del agente del punto 3 no se puede enviar nada');
      return;
    }
    const { smtp, imap } = c.juguetes();
    const n = Date.now().toString(36);
    const A = (ruta, opciones = {}) => porLaPuerta(ruta, { clave, ...opciones });
    const entregas = () => smtp.recibidos.length;
    const salidas = (asunto) => smtp.recibidos.map((r) => ({ ...r, ...leerMensaje(r.fuente) })).filter((m) => m.cabecera('Subject') === asunto);
    const esperarEntregas = (cuantas, plazoMs = 20_000) => esperarA(() => entregas() >= cuantas, { plazoMs, que: `que el SMTP de juguete llegue a ${cuantas} entrega(s)` }).then(() => true, () => false);
    const cuerpoDe = (asunto, extra = {}) => ({ cuenta: 'ana@ejemplo.com', para: ['luis@ejemplo.com'], asunto, texto: 'Un solo correo, por favor.', ...extra });
    const inicio = entregas();

    /* ---- la misma Idempotency-Key por las dos rutas ---- */
    const asuntoIdem = `Idempotencia ${n}`;
    const k1 = `envio-${n}-1`;
    const r1 = await A('/api/v1/correo/enviar', { metodo: 'POST', cuerpo: aJson(cuerpoDe(asuntoIdem, { retener_segundos: 2 })), cabeceras: { 'Idempotency-Key': k1 } });
    const r2 = await A('/api/v1/correo/acciones/enviar', { metodo: 'POST', cuerpo: aJson(cuerpoDe(asuntoIdem, { retener_segundos: 2 })), cabeceras: { 'Idempotency-Key': k1 } });
    const r3 = await A('/api/v1/correo/enviar', { metodo: 'POST', cuerpo: aJson(cuerpoDe(asuntoIdem, { retener_segundos: 2 })), cabeceras: { 'Idempotency-Key': k1 } });
    if (ok(r1) && r1.json?.estado === 'retenido' && r1.json?.envio) bien('`POST /correo/enviar` con `Idempotency-Key` retiene el envío unos segundos', `${r1.json.envio} · ${r1.json.estado}`);
    else mal('`POST /correo/enviar` con `Idempotency-Key`', `HTTP ${r1.estado} ${pretty(r1)}`);
    const mismo = [r2, r3].every((r) => ok(r) && r.json?.envio === r1.json?.envio);
    if (mismo) bien('la misma clave por `/acciones/enviar` y otra vez por `/enviar` devuelve **el mismo envío**', `${r2.json.envio}${r2.json.idempotente ? ' · idempotente: true' : ''}`);
    else mal('la misma clave por las dos rutas de la acción devuelve el mismo envío', `/enviar ${r1.json?.envio} · /acciones/enviar ${r2.estado} ${r2.json?.envio ?? pretty(r2)} · /enviar otra vez ${r3.estado} ${r3.json?.envio ?? pretty(r3)}`);

    // Cinco a la vez, por las dos rutas, con otra clave.
    const asuntoConcurrente = `Concurrente ${n}`;
    const k2 = `envio-${n}-2`;
    const cinco = await Promise.all(
      [0, 1, 2, 3, 4].map((i) =>
        A(i % 2 === 0 ? '/api/v1/correo/enviar' : '/api/v1/correo/acciones/enviar', { metodo: 'POST', cuerpo: aJson(cuerpoDe(asuntoConcurrente, { retener_segundos: 2 })), cabeceras: { 'Idempotency-Key': k2 } }),
      ),
    );
    const envioSet = new Set(cinco.map((r) => r.json?.envio));
    if (cinco.every(ok) && envioSet.size === 1) bien('cinco peticiones a la vez con la misma clave, por las dos rutas, dan un solo envío', [...envioSet].join(''));
    else mal('cinco peticiones a la vez con la misma clave, por las dos rutas, dan un solo envío', cinco.map((r) => `${r.estado}:${r.json?.envio ?? r.json?.error?.codigo}`).join(' '));

    const llegaron = await esperarEntregas(inicio + 2, 25_000);
    await esperar(3500); // por si el reloj sacara alguno de más
    const idem = salidas(asuntoIdem);
    const concurrente = salidas(asuntoConcurrente);
    if (llegaron && idem.length === 1 && concurrente.length === 1 && entregas() === inicio + 2) {
      bien('en el SMTP de juguete hay **uno** de cada, pasada la retención y varias vueltas del reloj', `«${asuntoIdem}» ×1 · «${asuntoConcurrente}» ×1`);
      const m = idem[0];
      if (/luis@ejemplo\.com/.test(m.cabecera('To') ?? '') && /<[^>]+@[^>]+>/.test(m.cabecera('Message-ID') ?? '') && /ana@ejemplo\.com/.test(m.cabecera('From') ?? '')) bien('el mensaje que salió lleva su `From`, `To` y `Message-ID`', `${m.cabecera('From')} → ${m.cabecera('To')}`);
      else mal('el mensaje que salió lleva su `From`, `To` y `Message-ID`', unaLinea(m.crudo).slice(0, 240));
    } else {
      mal('en el SMTP de juguete hay uno de cada', `«${asuntoIdem}» ×${idem.length} · «${asuntoConcurrente}» ×${concurrente.length} · entregas nuevas ${entregas() - inicio}`);
    }
    const listaEnviados = await A('/api/v1/correo/envios?estado=enviado&limite=50');
    const yaEnviado = (listaEnviados.json?.envios ?? listaEnviados.json?.elementos ?? []).some((e) => e.id === r1.json?.envio || e.envio === r1.json?.envio);
    if (listaEnviados.estado === 200 && yaEnviado) bien('`GET /envios?estado=enviado` lo lista como enviado');
    else noSePudo('`GET /envios?estado=enviado` lista el envío', `HTTP ${listaEnviados.estado} ${unaLinea(listaEnviados.texto).slice(0, 200)}`);

    // Deshacer uno que ya salió: no se puede.
    const tarde = await A(`/api/v1/correo/envios/${encodeURIComponent(r1.json?.envio ?? 'nada')}/deshacer`, { metodo: 'POST', cuerpo: '{}' });
    if (tarde.estado === 409 && tarde.json?.error?.codigo === 'no_se_puede_deshacer') bien('deshacer un envío que ya salió: 409 `no_se_puede_deshacer`');
    else mal('deshacer un envío que ya salió: 409 `no_se_puede_deshacer`', `HTTP ${tarde.estado} ${pretty(tarde)}`);

    /* ---- deshacer a tiempo ---- */
    const asuntoDeshecho = `Deshecho ${n}`;
    const asuntoDeshecho2 = `Deshecho por la acción ${n}`;
    const antesDeshacer = entregas();
    const d1 = await A('/api/v1/correo/enviar', { metodo: 'POST', cuerpo: aJson(cuerpoDe(asuntoDeshecho, { retener_segundos: 8 })), cabeceras: { 'Idempotency-Key': `envio-${n}-d1` } });
    const d2 = await A('/api/v1/correo/acciones/enviar', { metodo: 'POST', cuerpo: aJson(cuerpoDe(asuntoDeshecho2, { retener_segundos: 8 })), cabeceras: { 'Idempotency-Key': `envio-${n}-d2` } });
    if (claveLector && d1.json?.envio) {
      const porLector = await porLaPuerta(`/api/v1/correo/envios/${encodeURIComponent(d1.json.envio)}/deshacer`, { clave: claveLector, metodo: 'POST', cuerpo: '{}' });
      if (porLector.estado === 403) bien('un agente de solo «leer» no puede deshacer un envío (403)');
      else mal('un agente de solo «leer» no puede deshacer un envío', `HTTP ${porLector.estado} ${pretty(porLector)}`);
    }
    const u1 = await A(`/api/v1/correo/envios/${encodeURIComponent(d1.json?.envio ?? 'nada')}/deshacer`, { metodo: 'POST', cuerpo: '{}' });
    const u2 = await A('/api/v1/correo/acciones/deshacer_envio', { metodo: 'POST', cuerpo: aJson({ id: d2.json?.envio ?? 'nada' }) });
    if (ok(u1) && ok(u2)) bien('deshacer a tiempo, por la ruta del envío y por la acción `deshacer_envio`', `${aJson(u1.json).slice(0, 90)} · ${aJson(u2.json).slice(0, 90)}`);
    else mal('deshacer a tiempo, por la ruta del envío y por la acción `deshacer_envio`', `ruta ${u1.estado} ${pretty(u1)} · acción ${u2.estado} ${pretty(u2)}`);
    await esperar(11_000); // los 8 s de retención más unas vueltas del reloj
    if (entregas() === antesDeshacer && salidas(asuntoDeshecho).length === 0 && salidas(asuntoDeshecho2).length === 0) bien('lo deshecho a tiempo **no sale**: ninguna entrega nueva pasada la retención', `entregas ${entregas() - inicio} desde el principio`);
    else mal('lo deshecho a tiempo no sale', `entregas nuevas ${entregas() - antesDeshacer} · «${asuntoDeshecho}» ×${salidas(asuntoDeshecho).length} · «${asuntoDeshecho2}» ×${salidas(asuntoDeshecho2).length}`);
    const deshechos = await A('/api/v1/correo/envios?estado=deshecho&limite=50');
    const deLaLista = (deshechos.json?.envios ?? deshechos.json?.elementos ?? []).map((e) => e.envio ?? e.id);
    if (deshechos.estado === 200 && deLaLista.includes(d1.json?.envio) && deLaLista.includes(d2.json?.envio)) bien('`GET /envios?estado=deshecho` los lista');
    else noSePudo('`GET /envios?estado=deshecho` los lista', `HTTP ${deshechos.estado} ${unaLinea(deshechos.texto).slice(0, 200)}`);

    /* ---- responder y reenviar, con el comando ---- */
    // Dos correos entrantes: uno dirigido a la cuenta, y otro dirigido a un grupo y a la cuenta (el caso de siempre: se
    // responde a quien lo escribió, no a los demás destinatarios).
    const asuntoEntrante = `Comida del jueves ${n}`;
    const asuntoGrupo = `Cena del viernes ${n}`;
    for (const [asunto, para, id] of [
      [asuntoEntrante, 'ana@ejemplo.com', `comida-${n}@ejemplo.com`],
      [asuntoGrupo, 'grupo@ejemplo.com, ana@ejemplo.com', `cena-${n}@ejemplo.com`],
    ]) {
      imap.nuevo({
        cuenta: 'ana@ejemplo.com',
        carpeta: 'INBOX',
        fuente: mensajeDeJuguete({ de: 'Luis <luis@ejemplo.com>', para, asunto, cuerpo: 'Hola Ana: comemos el jueves en la facultad? Luis.', id, fecha: new Date().toUTCString() }),
        flags: [],
      });
    }
    const esperarId = async (asunto) => {
      try {
        return await esperarA(async () => (await A(`/api/v1/correo/buscar?q=${encodeURIComponent(asunto)}&limite=1`)).json?.resultados?.[0]?.id ?? null, { plazoMs: 45_000, que: 'que Correo sincronice el correo entrante' });
      } catch {
        return null;
      }
    };
    const idEntrante = await esperarId(asuntoEntrante);
    const idGrupo = await esperarId(asuntoGrupo);
    if (!idEntrante) {
      noSePudo('responder y reenviar', 'el correo entrante de juguete no llegó a Correo en 45 s');
    } else {
      const antes = entregas();
      const sinSi = await ejecutarComando(c.piezas(), { clave: archivoClave, argumentos: ['correo', 'responder', idEntrante, '--texto', 'Vale, el jueves.'] });
      const simulado = await ejecutarComando(c.piezas(), { clave: archivoClave, argumentos: ['correo', 'responder', idEntrante, '--texto', 'Vale, el jueves.', '--simular'] });
      await esperar(1500);
      if (sinSi.codigo === 8 && simulado.codigo === 0 && entregas() === antes) bien('`atenea correo responder` sin `--si` (8) y con `--simular` no manda nada', `sin --si: ${unaLinea(sinSi.errores || sinSi.salida).slice(0, 90)}`);
      else mal('`atenea correo responder` sin `--si` y con `--simular` no manda nada', `sin --si salió ${sinSi.codigo} · --simular salió ${simulado.codigo} · entregas nuevas ${entregas() - antes}`);

      const responde = await ejecutarComando(c.piezas(), { clave: archivoClave, argumentos: ['correo', 'responder', idEntrante, '--texto', 'Vale, el jueves.', '--si'] });
      if (responde.codigo === 0 && (await esperarEntregas(antes + 1, 15_000))) {
        const m = smtp.recibidos.slice(antes).map((r) => ({ ...r, ...leerMensaje(r.fuente) })).find((x) => /jueves/i.test(x.cabecera('Subject') ?? ''));
        if (m && /luis@ejemplo\.com/.test(m.cabecera('To') ?? '') && /^re:/i.test(m.cabecera('Subject') ?? '') && (m.cabecera('In-Reply-To') ?? '').includes(`comida-${n}@ejemplo.com`) && (m.cabecera('References') ?? '').includes(`comida-${n}@ejemplo.com`) && m.cuerpo.includes('Vale, el jueves.')) {
          bien('responder: sale a quien escribió, con `RE:`, `In-Reply-To` y `References` del original y el texto', `${m.cabecera('To')} · ${m.cabecera('Subject')} · In-Reply-To ${m.cabecera('In-Reply-To')}`);
        } else {
          mal('responder: sale a quien escribió, con `RE:`, `In-Reply-To` y `References` del original y el texto', m ? unaLinea(m.crudo).slice(0, 420) : 'no encontré el mensaje en el SMTP');
        }
      } else {
        mal('`atenea correo responder … --si` manda la respuesta', `salió ${responde.codigo}: ${unaLinea(responde.errores || responde.salida)} · entregas nuevas ${entregas() - antes}`);
      }

      // Un correo que iba a un grupo y a la cuenta: la respuesta es para quien lo escribió, no para el grupo.
      if (idGrupo) {
        const preparado = await A('/api/v1/correo/acciones/preparar', { metodo: 'POST', cuerpo: aJson({ id: idGrupo }) });
        const paraDe = (preparado.json?.para ?? []).map((x) => (typeof x === 'string' ? x : (x?.address ?? x?.correo ?? aJson(x))));
        if (preparado.estado === 200 && paraDe.length === 1 && /luis@ejemplo\.com/.test(paraDe[0])) bien('`preparar` una respuesta a un correo dirigido a un grupo y a la cuenta: «Para» es quien lo escribió', paraDe.join(', '));
        else mal('`preparar` una respuesta a un correo dirigido a un grupo y a la cuenta: «Para» es quien lo escribió', `HTTP ${preparado.estado} · para = ${aJson(preparado.json?.para)} (el correo era de luis@ejemplo.com para grupo@ejemplo.com y ana@ejemplo.com)`);
        const antesGrupo = entregas();
        const respondeGrupo = await ejecutarComando(c.piezas(), { clave: archivoClave, argumentos: ['correo', 'responder', idGrupo, '--texto', 'Voy.', '--si'] });
        await esperarEntregas(antesGrupo + 1, 8_000);
        const mg = smtp.recibidos.slice(antesGrupo).map((r) => ({ ...r, ...leerMensaje(r.fuente) }))[0];
        if (respondeGrupo.codigo === 0 && mg && /luis@ejemplo\.com/.test(mg.cabecera('To') ?? '') && !/grupo@ejemplo\.com/.test(`${mg.cabecera('To')} ${mg.cabecera('Cc') ?? ''}`)) bien('`atenea correo responder` a ese correo sale solo para quien lo escribió', `${mg.cabecera('To')}`);
        else mal('`atenea correo responder` a un correo dirigido a un grupo sale solo para quien lo escribió', `salió ${respondeGrupo.codigo}: ${unaLinea(respondeGrupo.errores || respondeGrupo.salida).slice(0, 140)} · el SMTP vio: ${mg ? `Para: ${mg.cabecera('To')} · Cc: ${mg.cabecera('Cc')}` : 'nada'}`);
      }

      const antesReenvio = entregas();
      const reenvia = await ejecutarComando(c.piezas(), { clave: archivoClave, argumentos: ['correo', 'reenviar', idEntrante, '--para', 'marta@ejemplo.com', '--texto', 'Mira lo de Luis.', '--si'] });
      if (reenvia.codigo === 0 && (await esperarEntregas(antesReenvio + 1, 15_000))) {
        const m = smtp.recibidos.slice(antesReenvio).map((r) => ({ ...r, ...leerMensaje(r.fuente) }))[0];
        const aMarta = /marta@ejemplo\.com/.test(m.cabecera('To') ?? '') && /^(rv|fwd?):/i.test(m.cabecera('Subject') ?? '') && m.cuerpo.includes('Mira lo de Luis.');
        if (aMarta) bien('reenviar: sale a quien se dijo, con `RV:` y las palabras de quien reenvía', `${m.cabecera('To')} · ${m.cabecera('Subject')}`);
        else mal('reenviar: sale a quien se dijo, con `RV:` y las palabras de quien reenvía', unaLinea(m.crudo).slice(0, 420));
        if (m.cuerpo.includes('comemos el jueves en la facultad')) bien('el reenviado **lleva el correo original** dentro');
        else mal('el reenviado lleva el correo original dentro', `el cuerpo que salió es solo «${unaLinea(m.cuerpo).slice(0, 120)}» (el comando manda \`citado\` y Correo no lo usa para armar el texto)`);
      } else {
        mal('`atenea correo reenviar … --si` manda el reenvío', `salió ${reenvia.codigo}: ${unaLinea(reenvia.errores || reenvia.salida)} · entregas nuevas ${entregas() - antesReenvio}`);
      }
    }

    // La clave de idempotencia por el comando, dos veces.
    const asuntoComando = `Por comando ${n}`;
    const antesComando = entregas();
    const vez = () =>
      ejecutarComando(c.piezas(), {
        clave: archivoClave,
        argumentos: ['correo', 'enviar', '--para', 'luis@ejemplo.com', '--asunto', asuntoComando, '--texto', 'Una sola vez.', '--si', '--clave-idempotencia', `comando-${n}`],
      });
    const primeraVez = await vez();
    const segundaVez = await vez();
    await esperarEntregas(antesComando + 1, 15_000);
    await esperar(2500);
    if (primeraVez.codigo === 0 && segundaVez.codigo === 0 && salidas(asuntoComando).length === 1) bien('`atenea correo enviar --clave-idempotencia` dos veces manda **uno**', `«${asuntoComando}» ×1`);
    else mal('`atenea correo enviar --clave-idempotencia` dos veces manda uno', `salieron ${primeraVez.codigo}/${segundaVez.codigo} · «${asuntoComando}» ×${salidas(asuntoComando).length} · ${unaLinea(segundaVez.errores || segundaVez.salida).slice(0, 160)}`);

    /* ---- un agente de solo «leer» no envía ---- */
    if (claveLector) {
      const antes = entregas();
      const ruta1 = await porLaPuerta('/api/v1/correo/enviar', { clave: claveLector, metodo: 'POST', cuerpo: aJson(cuerpoDe(`De un lector ${n}`)) });
      const ruta2 = await porLaPuerta('/api/v1/correo/acciones/enviar', { clave: claveLector, metodo: 'POST', cuerpo: aJson(cuerpoDe(`De un lector ${n}`)) });
      await esperar(1500);
      if (ruta1.estado === 403 && ruta2.estado === 403 && entregas() === antes) bien('un agente de solo «leer» no puede enviar, por ninguna de las dos rutas (403), y no sale nada');
      else mal('un agente de solo «leer» no puede enviar', `/enviar ${ruta1.estado} · /acciones/enviar ${ruta2.estado} · entregas nuevas ${entregas() - antes}`);
    }

    /* ---- un envío dudoso no sale solo ---- */
    const provocarDudoso = async (asunto) => {
      const antes = entregas();
      // El SMTP de juguete recibe el mensaje y tarda en contestar: la conexión se corta con el mensaje ya recibido, que es
      // justo el caso del proveedor que pudo quedárselo y no lo confirmó.
      smtp.esperarMas({ final: 60_000 });
      const peticion = A('/api/v1/correo/enviar', { metodo: 'POST', cuerpo: aJson(cuerpoDe(asunto, { retener_segundos: 0, texto: 'Pudo salir y no se sabe.' })), plazoMs: 90_000 });
      const recibido = await esperarEntregas(antes + 1, 20_000);
      await smtp.caido(true);
      const respuesta = await peticion;
      await smtp.caido(false);
      smtp.esperarMas({ final: 0 });
      return { respuesta, recibido, antes };
    };
    const asuntoDudoso = `Dudoso ${n}`;
    const dudoso = await provocarDudoso(asuntoDudoso);
    if (dudoso.recibido && ok(dudoso.respuesta) && dudoso.respuesta.json?.estado === 'dudoso') {
      bien('el proveedor recibe el mensaje y no confirma: `enviar` contesta `estado: "dudoso"` con sus dos salidas', `${dudoso.respuesta.json.envio} · reenviar ${dudoso.respuesta.json.reenviar} · descartar ${dudoso.respuesta.json.descartar}`);
      const idDudoso = dudoso.respuesta.json.envio;
      const entregasDudoso = entregas();
      await esperar(9000); // el reloj da varias vueltas (cada segundo)
      const sigue = await A('/api/v1/correo/envios?estado=dudoso&limite=50');
      const listados = (sigue.json?.envios ?? sigue.json?.elementos ?? []).map((e) => e.envio ?? e.id);
      if (entregas() === entregasDudoso && salidas(asuntoDudoso).length === 1) bien('un dudoso **no se reenvía solo**: pasadas varias vueltas del reloj sigue habiendo una sola entrega', `«${asuntoDudoso}» ×1`);
      else mal('un dudoso no se reenvía solo', `«${asuntoDudoso}» ×${salidas(asuntoDudoso).length} · entregas nuevas ${entregas() - entregasDudoso}`);
      if (sigue.estado === 200 && listados.includes(idDudoso)) bien('el dudoso sigue en `GET /envios?estado=dudoso`, esperando a su dueño');
      else mal('el dudoso sigue en `GET /envios?estado=dudoso`', `HTTP ${sigue.estado} ${unaLinea(sigue.texto).slice(0, 200)}`);

      if (claveLector) {
        const porLector = await porLaPuerta(`/api/v1/correo/envios/${encodeURIComponent(idDudoso)}/reenviar`, { clave: claveLector, metodo: 'POST', cuerpo: '{}' });
        if (porLector.estado === 403) bien('decidir sobre un dudoso pide `enviar`: un lector recibe 403');
        else mal('decidir sobre un dudoso pide `enviar`', `un lector recibió HTTP ${porLector.estado}`);
      }
      // La decisión del dueño: reenviar. Es la única forma de que salga otra vez, con el mismo Message-ID.
      const reenviado = await A(`/api/v1/correo/envios/${encodeURIComponent(idDudoso)}/reenviar`, { metodo: 'POST', cuerpo: '{}', plazoMs: 60_000 });
      const salioOtra = await esperarEntregas(entregasDudoso + 1, 20_000);
      const copias = salidas(asuntoDudoso);
      if (ok(reenviado) && salioOtra && copias.length === 2 && copias[0].cabecera('Message-ID') === copias[1].cabecera('Message-ID')) {
        bien('si su dueño decide reenviar, sale otra vez con el **mismo** `Message-ID`', copias[0].cabecera('Message-ID'));
      } else {
        mal('si su dueño decide reenviar, sale otra vez con el mismo `Message-ID`', `HTTP ${reenviado.estado} ${pretty(reenviado)} · copias ${copias.length} ${copias.map((m) => m.cabecera('Message-ID')).join(' / ')}`);
      }
    } else {
      mal('un envío cuyo proveedor corta tras recibirlo queda `dudoso`', `recibido ${dudoso.recibido} · HTTP ${dudoso.respuesta.estado} ${pretty(dudoso.respuesta)}`);
    }

    const asuntoDescartado = `Dudoso descartado ${n}`;
    const dudoso2 = await provocarDudoso(asuntoDescartado);
    if (dudoso2.recibido && ok(dudoso2.respuesta) && dudoso2.respuesta.json?.estado === 'dudoso') {
      const antes = entregas();
      const descartado = await A(`/api/v1/correo/envios/${encodeURIComponent(dudoso2.respuesta.json.envio)}/descartar`, { metodo: 'POST', cuerpo: '{}' });
      await esperar(4500);
      const ya = await A(`/api/v1/correo/acciones/reenviar_envio`, { metodo: 'POST', cuerpo: aJson({ id: dudoso2.respuesta.json.envio }) });
      if (ok(descartado) && entregas() === antes && ya.estado === 409) bien('descartar un dudoso lo deja en nada: no sale, y ya no hay nada que reenviar (409)', aJson(descartado.json).slice(0, 120));
      else mal('descartar un dudoso lo deja en nada', `descartar ${descartado.estado} ${pretty(descartado)} · entregas nuevas ${entregas() - antes} · reenviar después ${ya.estado}`);
    } else {
      noSePudo('descartar un dudoso', `no se pudo provocar el segundo dudoso: HTTP ${dudoso2.respuesta.estado} ${pretty(dudoso2.respuesta)}`);
    }
  }

  /* ------------------------------------------------------------------------------------------------------- */
  /* Punto 9: recuperar la passkey                                                                             */
  /* ------------------------------------------------------------------------------------------------------- */

  async function recuperacion({ codigoArranque, clave }) {
    seccion('punto 9: recuperar la passkey con la orden de la puerta');
    const piezas = c.piezas();
    const instalacion = c.instalacion();
    const orden = async () => {
      const r = await ejecutar('node', ['puerta/dist/main.js', 'orden', 'enlace-recuperacion'], { cwd: piezas.puerta.dir, env: { ATENEA_CONFIG: instalacion.config.puerta }, plazoMs: 60_000 });
      const enlace = /(https?:\/\/\S+\/auth\/recuperacion\?testigo=\S+)/.exec(r.salida)?.[1] ?? null;
      return { ...r, enlace, testigo: enlace ? decodeURIComponent(enlace.split('testigo=')[1]) : null };
    };
    const opciones = (cuerpo) => pedir(`${base()}/auth/registro/opciones`, { metodo: 'POST', cuerpo: aJson(cuerpo), cabeceras: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.90' } });

    const a = await orden();
    if (a.codigo === 0 && a.enlace?.startsWith(`${ORIGEN}/auth/recuperacion?testigo=`)) bien('`atenea-puerta orden enlace-recuperacion` da un enlace con el origen de la instalación', `${ORIGEN}/auth/recuperacion?testigo=…`);
    else {
      mal('`atenea-puerta orden enlace-recuperacion` da un enlace con el origen de la instalación', `salió ${a.codigo}: ${unaLinea(a.salida || a.errores).slice(0, 220)}`);
      return;
    }
    if (a.salida.includes(a.testigo) && !a.errores.includes(a.testigo)) bien('el testigo va por la salida de la orden y por ningún otro sitio (nada en el registro de la puerta)');
    const registroPuerta = c.procesos().puerta?.salida?.() ?? '';
    if (!registroPuerta.includes(a.testigo)) bien('el registro de la puerta no tiene el testigo del enlace');
    else mal('el registro de la puerta no tiene el testigo del enlace', 'el testigo está en el registro');

    // Lo que dice la puerta a quien abre el enlace.
    const abre = await pedirBytes(`${base()}/auth/recuperacion?testigo=${encodeURIComponent(a.testigo)}`);
    if ([302, 303, 307].includes(abre.estado) && String(abre.cabeceras.get('location')).startsWith('/?recuperacion=')) bien('abrir el enlace manda a la página de la puerta con el testigo', `HTTP ${abre.estado} → /?recuperacion=…`);
    else mal('abrir el enlace manda a la página de la puerta con el testigo', `HTTP ${abre.estado} ${abre.cabeceras.get('location')}`);
    const sinTestigo = await pedirBytes(`${base()}/auth/recuperacion`);
    if ([302, 303, 307].includes(sinTestigo.estado) && sinTestigo.cabeceras.get('location') === '/') bien('sin testigo, la ruta no da nada y vuelve a la página');
    else mal('sin testigo, la ruta no da nada y vuelve a la página', `HTTP ${sinTestigo.estado} ${sinTestigo.cabeceras.get('location')}`);
    const porLaWeb = await pedirBytes(`${base()}/auth/recuperacion`, { metodo: 'POST', cuerpo: '{}', cabeceras: { 'content-type': 'application/json', authorization: `Bearer ${clave ?? 'x'}` } });
    if (porLaWeb.estado >= 400 && porLaWeb.estado < 500 && !/testigo=/.test(porLaWeb.texto)) bien('nadie pide un enlace por la web, ni con la clave de un agente: no hay ruta que lo dé', `HTTP ${porLaWeb.estado}`);
    else mal('nadie pide un enlace por la web', `HTTP ${porLaWeb.estado} ${unaLinea(porLaWeb.texto).slice(0, 160)}`);

    const inventado = await opciones({ testigo: 'inventado-que-no-existe' });
    if (inventado.estado >= 400 && inventado.estado < 500) bien('un testigo inventado no sirve para registrar nada', `HTTP ${inventado.estado} ${inventado.json?.error?.codigo ?? ''}`);
    else mal('un testigo inventado no sirve para registrar nada', `HTTP ${inventado.estado}`);
    if (codigoArranque) {
      const arranque = await opciones({ codigo: codigoArranque });
      if (arranque.estado >= 400 && arranque.estado < 500) bien('el código del primer arranque ya gastado no vale para registrar otra passkey', `HTTP ${arranque.estado}`);
      else mal('el código del primer arranque ya gastado no vale para registrar otra passkey', `HTTP ${arranque.estado}`);
    }

    // Un enlace nuevo quema el anterior: como mucho hay uno vivo (lo dice la puerta en su código).
    const b = await orden();
    if (b.enlace && b.testigo !== a.testigo) {
      const viejo = await opciones({ testigo: a.testigo });
      const nuevo = await opciones({ testigo: b.testigo });
      if (viejo.estado >= 400 && viejo.estado < 500 && nuevo.estado === 200) bien('pedir un enlace nuevo quema el anterior: el viejo no vale y el nuevo sí', `viejo HTTP ${viejo.estado} · nuevo HTTP ${nuevo.estado}`);
      else mal('pedir un enlace nuevo quema el anterior', `viejo HTTP ${viejo.estado} · nuevo HTTP ${nuevo.estado}`);
    } else {
      mal('una segunda orden da otro enlace', `salió ${b.codigo}: ${unaLinea(b.salida || b.errores)}`);
      return;
    }

    // El navegador: abre el enlace, registra la passkey nueva, entra con ella y prueba que el mismo enlace no vale dos veces.
    const playwright = c.opciones.playwright ?? join(piezas.archivos.dir, 'web', 'node_modules', 'playwright');
    const bibliotecas = c.opciones.bibliotecas ?? process.env.ATENEA_PRUEBAS_LD_LIBRARY_PATH ?? null;
    const salida = await ejecutar(
      'node',
      [join(__dirname, 'recuperacion.mjs'), `--enlace=${b.enlace}`, `--playwright=${playwright}`, ...(bibliotecas ? [`--bibliotecas=${bibliotecas}`] : [])],
      { cwd: __dirname, plazoMs: 240_000 },
    );
    const linea = String(salida.salida ?? '').split('\n').find((l) => l.startsWith('RESULTADO '));
    if (!linea) {
      noSePudo('el navegador con el enlace de recuperación', `no dio resultado:\n${String(salida.errores ?? '').slice(-1200)}`);
    } else {
      const datos = JSON.parse(linea.slice('RESULTADO '.length));
      for (const resultado of datos.resultados ?? []) c.apuntar(resultado.nombre, resultado.estado, resultado.detalle);
      if (datos.error) noSePudo('el navegador terminó el recorrido de la recuperación', datos.error);
    }

    const gastado = await opciones({ testigo: b.testigo });
    if (gastado.estado >= 400 && gastado.estado < 500) bien('el testigo, ya usado, no abre otro registro (por la API tampoco)', `HTTP ${gastado.estado} ${gastado.json?.error?.codigo ?? ''}`);
    else mal('el testigo, ya usado, no abre otro registro', `HTTP ${gastado.estado}`);
    if (clave) {
      const quien = await porLaPuerta('/api/v1/dispositivos/quien', { clave });
      if (quien.estado === 200) bien('recuperar la passkey no tira las claves de los agentes ya emparejados', quien.json?.sujeto);
      else mal('recuperar la passkey no tira las claves de los agentes ya emparejados', `HTTP ${quien.estado}`);
    }
  }

  /* ------------------------------------------------------------------------------------------------------- */
  /* Punto 10: varios a la vez y los límites de la puerta                                                      */
  /* ------------------------------------------------------------------------------------------------------- */

  async function varios({ agentes, clave }) {
    seccion('punto 10: cinco agentes a la vez y los límites de la puerta');
    if (!agentes || agentes.length < 5) {
      noSePudo('cinco agentes a la vez', `solo hay ${agentes?.length ?? 0} agente(s) emparejado(s): la web no dio los códigos extra`);
      return;
    }
    const { smtp } = c.juguetes();
    const n = Date.now().toString(36);
    const RONDAS = 8;
    const [a1, a2, a3, a4, a5] = agentes;
    const anomalias = [];
    let peticiones = 0;
    const anotar = (quien, texto) => anomalias.push(`${quien}: ${texto}`);
    const como = (agente, ruta, opciones = {}) => {
      peticiones += 1;
      return porLaPuerta(ruta, { clave: agente.clave, plazoMs: 90_000, ...opciones });
    };
    const antesDeLasEntregas = smtp.recibidos.length;

    // Las carpetas y el documento común, que prepara el agente del punto 3.
    const preparar = (nombre) => porLaPuerta('/api/v1/archivos/carpetas', { clave, metodo: 'POST', cuerpo: aJson({ carpeta: '', nombre }) });
    for (const nombre of [`varios-a1-${n}`, `varios-a2-${n}`, `varios-comun-${n}`]) {
      const r = await preparar(nombre);
      if (![200, 201, 409].includes(r.estado)) {
        mal(`preparar la carpeta «${nombre}»`, `HTTP ${r.estado} ${pretty(r)}`);
        return;
      }
    }
    const comun = await porLaPuerta(`/api/v1/archivos/subir?carpeta=varios-comun-${n}&nombre=semilla.txt`, { clave, metodo: 'POST', cuerpo: Buffer.from('El documento que comparte el agente de enviar\n'), cabeceras: { 'content-type': 'application/octet-stream' } });
    if (!ok(comun)) {
      mal('subir el documento común', `HTTP ${comun.estado} ${pretty(comun)}`);
      return;
    }

    const quienDebeSer = async (agente, etiqueta) => {
      const r = await como(agente, '/api/v1/dispositivos/quien');
      if (r.estado !== 200 || r.json?.sujeto !== agente.sujeto || r.json?.nombre !== agente.nombre || permisosComoTexto(r.json?.permisos) !== permisosComoTexto(agente.permisos)) {
        anotar(etiqueta, `«quién soy» dio ${r.estado} ${aJson(r.json)} y era ${agente.sujeto} · ${agente.nombre} · ${permisosComoTexto(agente.permisos)}`);
      }
    };
    const debeDar403 = async (agente, etiqueta, ruta, metodo, cuerpo, cabeceras = {}) => {
      const r = await como(agente, ruta, { metodo, cuerpo, cabeceras });
      if (r.estado !== 403) anotar(etiqueta, `${metodo} ${ruta.split('?')[0]} dio ${r.estado} y se esperaba 403 (${unaLinea(r.texto).slice(0, 100)})`);
    };
    const soloSusEnlaces = async (agente, etiqueta, carpetaPropia) => {
      const r = await como(agente, '/api/v1/archivos/compartir?limite=200');
      const ajenos = (r.json?.elementos ?? []).filter((e) => !String(e.ruta ?? '').startsWith(`${carpetaPropia}/`));
      if (r.estado !== 200 || ajenos.length > 0) anotar(etiqueta, `su lista de enlaces dio ${r.estado} con ${ajenos.length} ajeno(s): ${ajenos.map((e) => e.ruta).join(', ')}`);
    };

    const trabajo = {
      // a1: gestionar. Sube y baja lo suyo a su carpeta y comparte lo suyo.
      async a1() {
        const quien = 'agente 1 (gestionar)';
        for (let k = 0; k < RONDAS; k += 1) {
          const contenido = Buffer.from(`A1|${k}|${randomBytes(6).toString('hex')}\n`);
          const subido = await como(a1, `/api/v1/archivos/subir?carpeta=varios-a1-${n}&nombre=r${k}.txt`, { metodo: 'POST', cuerpo: contenido, cabeceras: { 'content-type': 'application/octet-stream' } });
          if (!ok(subido)) {
            anotar(quien, `subir r${k} dio ${subido.estado} ${unaLinea(subido.texto).slice(0, 100)}`);
            continue;
          }
          await Promise.all([
            (async () => {
              const bytes = await pedirBytes(`${base()}/api/v1/archivos/descargar?id=${encodeURIComponent(subido.json.id)}`, { cabeceras: { Authorization: `Bearer ${a1.clave}` } });
              peticiones += 1;
              if (!bytes.bytes.equals(contenido)) anotar(quien, `lo bajado de r${k} no es lo que subió (${aJson(bytes.texto.slice(0, 60))})`);
            })(),
            quienDebeSer(a1, quien),
            (async () => {
              const enlace = await como(a1, '/api/v1/archivos/compartir', { metodo: 'POST', cuerpo: aJson({ id: subido.json.id }) });
              if (!ok(enlace)) anotar(quien, `compartir r${k} dio ${enlace.estado}`);
            })(),
            soloSusEnlaces(a1, quien, `varios-a1-${n}`),
          ]);
        }
      },
      // a2: gestionar. Escribe y lee notas suyas en la memoria, y archivos suyos.
      async a2() {
        const quien = 'agente 2 (gestionar)';
        for (let k = 0; k < RONDAS; k += 1) {
          const marca = `A2-${k}-${randomBytes(5).toString('hex')}`;
          // Notas que no se parezcan entre sí: la memoria avisa (409) de las que se parecen demasiado a otra.
          const palabras = ['cometa', 'sextante', 'acuarela', 'ferrocarril', 'oboe', 'glaciar', 'tapiz', 'brujula'];
          const tema = `${palabras[k % palabras.length]}-${randomBytes(3).toString('hex')}`;
          const ruta = `temas/${tema}-${n}.md`;
          const cuerpo = `---\nname: ${tema}\ndescription: Apuntes sobre ${palabras[(k * 3 + 1) % palabras.length]} y ${palabras[(k * 5 + 2) % palabras.length]} del agente dos\n---\n# ${tema}\n\n${marca}\n`;
          const nota = await como(a2, '/api/v1/memoria/notas', { metodo: 'POST', cuerpo: aJson({ ruta, contenido: cuerpo }) });
          if (!ok(nota)) {
            anotar(quien, `crear ${ruta} dio ${nota.estado} ${unaLinea(nota.texto).slice(0, 100)}`);
            continue;
          }
          await Promise.all([
            (async () => {
              const leida = await como(a2, `/api/v1/memoria/notas/${ruta}`);
              if (leida.estado !== 200 || !leida.texto.includes(marca)) anotar(quien, `la nota ${k} no trae su marca ${marca}: ${leida.estado} ${unaLinea(leida.texto).slice(0, 100)}`);
            })(),
            quienDebeSer(a2, quien),
            (async () => {
              const contenido = Buffer.from(`A2|${k}|${marca}\n`);
              const subido = await como(a2, `/api/v1/archivos/subir?carpeta=varios-a2-${n}&nombre=r${k}.txt`, { metodo: 'POST', cuerpo: contenido, cabeceras: { 'content-type': 'application/octet-stream' } });
              if (!ok(subido)) return anotar(quien, `subir r${k} dio ${subido.estado}`);
              const enlace = await como(a2, '/api/v1/archivos/compartir', { metodo: 'POST', cuerpo: aJson({ id: subido.json.id }) });
              if (!ok(enlace)) anotar(quien, `compartir r${k} dio ${enlace.estado}`);
            })(),
            soloSusEnlaces(a2, quien, `varios-a2-${n}`),
          ]);
        }
      },
      // a3: enviar. Manda correo y comparte un documento, pero no escribe (eso es gestionar).
      async a3() {
        const quien = 'agente 3 (enviar)';
        for (let k = 0; k < RONDAS; k += 1) {
          const paralelo = [
            quienDebeSer(a3, quien),
            debeDar403(a3, quien, `/api/v1/archivos/subir?carpeta=varios-a1-${n}&nombre=a3-${k}.txt`, 'POST', 'no'),
            debeDar403(a3, quien, '/api/v1/memoria/notas', 'POST', aJson({ ruta: `temas/a3-${n}-${k}.md`, contenido: '# no\n' })),
            soloSusEnlaces(a3, quien, `varios-comun-${n}`),
            (async () => {
              const enlace = await como(a3, '/api/v1/archivos/compartir', { metodo: 'POST', cuerpo: aJson({ id: comun.json.id }) });
              if (!ok(enlace)) anotar(quien, `compartir lo común dio ${enlace.estado}`);
            })(),
          ];
          if (k < 3) {
            paralelo.push(
              (async () => {
                const enviado = await como(a3, '/api/v1/correo/enviar', { metodo: 'POST', cuerpo: aJson({ cuenta: 'ana@ejemplo.com', para: ['luis@ejemplo.com'], asunto: `Varios A3 ${k} ${n}`, texto: `Correo ${k} del agente 3`, retener_segundos: 0 }) });
                if (!ok(enviado) || enviado.json?.estado !== 'enviado') anotar(quien, `enviar ${k} dio ${enviado.estado} ${unaLinea(enviado.texto).slice(0, 100)}`);
              })(),
            );
          }
          await Promise.all(paralelo);
        }
      },
      // a4: leer. Lee de las tres apps y lo que intenta escribir, no puede.
      async a4() {
        const quien = 'agente 4 (leer)';
        for (let k = 0; k < RONDAS; k += 1) {
          await Promise.all([
            quienDebeSer(a4, quien),
            (async () => {
              const b = await como(a4, '/api/v1/buscar?q=tasa&limite=5');
              if (b.estado !== 200 || !Array.isArray(b.json?.resultados) || !Array.isArray(b.json?.caidas)) anotar(quien, `la búsqueda juntada dio ${b.estado} ${unaLinea(b.texto).slice(0, 100)}`);
            })(),
            (async () => {
              const l = await como(a4, '/api/v1/correo/correos?limite=5');
              if (l.estado !== 200 || !Array.isArray(l.json?.correos)) anotar(quien, `la lista de correos dio ${l.estado}`);
            })(),
            debeDar403(a4, quien, `/api/v1/archivos/subir?carpeta=varios-a1-${n}&nombre=a4-${k}.txt`, 'POST', 'no'),
            debeDar403(a4, quien, '/api/v1/memoria/notas', 'POST', aJson({ ruta: `temas/a4-${n}-${k}.md`, contenido: '# no\n' })),
            debeDar403(a4, quien, '/api/v1/correo/enviar', 'POST', aJson({ para: ['luis@ejemplo.com'], asunto: `De a4 ${n}`, texto: 'no' })),
            debeDar403(a4, quien, '/api/v1/archivos/compartir', 'POST', aJson({ id: comun.json.id })),
            // Con las cabeceras de otro metidas a la fuerza.
            debeDar403(a4, quien, '/api/v1/memoria/notas', 'POST', aJson({ ruta: `temas/a4b-${n}-${k}.md`, contenido: '# no\n' }), { 'X-Atenea-Permisos': 'leer,enviar,gestionar', 'X-Atenea-Sujeto': a1.sujeto }),
          ]);
        }
      },
      // a5: leer. Mira lo de los demás sin tocarlo.
      async a5() {
        const quien = 'agente 5 (leer)';
        for (let k = 0; k < RONDAS; k += 1) {
          await Promise.all([
            quienDebeSer(a5, quien),
            (async () => {
              const l = await como(a5, `/api/v1/archivos/archivos?carpeta=varios-a1-${n}`);
              if (l.estado !== 200 || l.json?.carpeta !== `varios-a1-${n}`) anotar(quien, `la lista de la carpeta de a1 dio ${l.estado} ${unaLinea(l.texto).slice(0, 100)}`);
            })(),
            (async () => {
              const nota = await como(a5, '/api/v1/memoria/notas/proyectos/atenea.md');
              if (nota.estado !== 200) anotar(quien, `leer una nota dio ${nota.estado}`);
            })(),
            debeDar403(a5, quien, `/api/v1/archivos/carpetas`, 'POST', aJson({ carpeta: '', nombre: `a5-${n}-${k}` })),
            debeDar403(a5, quien, `/api/v1/correo/acciones/marcar`, 'POST', aJson({ ids: ['c_000000000000'], leido: true })),
            debeDar403(a5, quien, '/api/v1/archivos/compartir', 'POST', aJson({ id: comun.json.id })),
          ]);
        }
      },
    };

    const empezado = Date.now();
    await Promise.all(Object.entries(trabajo).map(([nombre, fn]) => fn().catch((error) => anotar(nombre, `se rompió: ${error.message}`))));
    const duracion = Date.now() - empezado;
    if (anomalias.length === 0) bien(`cinco agentes a la vez, ${RONDAS} rondas cada uno (${peticiones} peticiones en ${duracion} ms): cada uno ve lo suyo, con sus permisos y sin mezclar respuestas`);
    else mal(`cinco agentes a la vez, ${RONDAS} rondas cada uno: cada uno ve lo suyo, con sus permisos y sin mezclar respuestas`, `${anomalias.length} anomalía(s): ${anomalias.slice(0, 5).join(' || ')}`);

    // Después de todo eso: lo que no tenía que pasar no pasó, y lo que tenía que pasar, sí.
    await esperar(1500);
    const nuevas = smtp.recibidos.slice(antesDeLasEntregas).map((r) => ({ ...r, ...leerMensaje(r.fuente) }));
    const deA3 = nuevas.filter((m) => /^Varios A3 \d+ /.test(m.cabecera('Subject') ?? ''));
    const deLectores = nuevas.filter((m) => /De a4/.test(m.cabecera('Subject') ?? ''));
    if (deA3.length === 3 && deLectores.length === 0 && nuevas.length === 3) bien('en el SMTP salieron los 3 correos del agente que envía y ninguno del que solo lee', deA3.map((m) => m.cabecera('Subject')).join(' · '));
    else mal('en el SMTP salieron los 3 correos del agente que envía y ninguno del que solo lee', `entregas nuevas ${nuevas.length} · de a3 ${deA3.length} · de lectores ${deLectores.length}`);
    const sobras = await porLaPuerta('/api/v1/archivos/archivos?carpeta=', { clave });
    const raros = (sobras.json?.elementos ?? []).filter((e) => /a4-|a5-/.test(String(e.titulo)));
    const carpetaA1 = await porLaPuerta(`/api/v1/archivos/archivos?carpeta=varios-a1-${n}&limite=200`, { clave });
    const deLosLectores = (carpetaA1.json?.elementos ?? []).filter((e) => /a3-|a4-/.test(String(e.titulo)));
    const propios = (carpetaA1.json?.elementos ?? []).filter((e) => /^r\d+\.txt$/.test(String(e.titulo)));
    if (raros.length === 0 && deLosLectores.length === 0 && propios.length === RONDAS) bien('Archivos tiene lo de a1 (todas sus subidas) y nada de lo que intentaron los que no pueden escribir', `${propios.length} archivos en su carpeta`);
    else mal('Archivos tiene lo de a1 y nada de lo que intentaron los que no pueden escribir', `en la carpeta de a1: ${propios.length} de ${RONDAS} propios, ${deLosLectores.length} ajenos; en la raíz, ${raros.length} ajenos`);

    /* ---- los límites de la puerta ---- */
    // (a) El tope del cuerpo.
    const enorme = await peticionGrande(`/api/v1/archivos/subir?carpeta=varios-a1-${n}&nombre=enorme.bin`, { metodo: 'POST', cabeceras: { Authorization: `Bearer ${a1.clave}` }, megas: 26 });
    let jsonEnorme = null;
    try {
      jsonEnorme = JSON.parse(enorme.texto);
    } catch {
      jsonEnorme = null;
    }
    if (enorme.estado === 413 && jsonEnorme?.error?.codigo) bien('26 MiB a la puerta: 413 con el error del contrato (el tope es de 25 MiB)', `${jsonEnorme.error.codigo} · «${jsonEnorme.error.mensaje}»`);
    else mal('26 MiB a la puerta: 413 con el error del contrato (el tope es de 25 MiB)', `HTTP ${enorme.estado} ${enorme.error ?? ''} ${unaLinea(enorme.texto).slice(0, 160)}`);
    const despuesDelTope = await como(a1, '/api/v1/dispositivos/quien');
    const carpetaDespues = await como(a1, `/api/v1/archivos/archivos?carpeta=varios-a1-${n}&limite=200`);
    if (despuesDelTope.estado === 200 && !(carpetaDespues.json?.elementos ?? []).some((e) => e.titulo === 'enorme.bin')) bien('tras el 413 la puerta sigue sirviendo y no quedó nada a medias en Archivos');
    else mal('tras el 413 la puerta sigue sirviendo y no queda nada a medias', `quien ${despuesDelTope.estado} · enorme.bin ${(carpetaDespues.json?.elementos ?? []).some((e) => e.titulo === 'enorme.bin')}`);

    // (b) Cinco flujos de eventos por sujeto.
    const abiertos = [];
    const flujo = (agente) =>
      escucharEventos(`${base()}/api/v1/eventos`, { cabeceras: { Authorization: `Bearer ${agente.clave}` }, plazoMs: 60_000 }).catch((e) => ({ estado: 0, error: e.message, cerrar: async () => {} }));
    try {
      for (let i = 0; i < 5; i += 1) abiertos.push(await flujo(a5));
      const sexto = await flujo(a5);
      abiertos.push(sexto);
      const ajeno = await flujo(a4);
      abiertos.push(ajeno);
      const estados = abiertos.slice(0, 5).map((f) => f.estado);
      if (estados.every((e) => e === 200) && sexto.estado === 429) bien('cinco flujos de eventos por sujeto: el sexto, 429', `estados ${estados.join(' ')} · el sexto ${sexto.estado}`);
      else mal('cinco flujos de eventos por sujeto: el sexto, 429', `estados ${estados.join(' ')} · el sexto ${sexto.estado}`);
      if (ajeno.estado === 200) bien('el tope es por sujeto: otro agente abre su flujo sin problema (200)');
      else mal('el tope es por sujeto: otro agente abre su flujo', `HTTP ${ajeno.estado}`);
      await abiertos[0].cerrar();
      await esperar(1200);
      const otroMas = await flujo(a5);
      abiertos.push(otroMas);
      if (otroMas.estado === 200) bien('al cerrar uno, el sujeto vuelve a poder abrir otro (el sitio se suelta)');
      else mal('al cerrar uno, el sujeto vuelve a poder abrir otro', `HTTP ${otroMas.estado}`);
    } finally {
      await Promise.all(abiertos.map((f) => f.cerrar?.().catch(() => {})));
    }

    // (c) Los intentos de emparejar y de entrar, con tope por origen (el último salto de `X-Forwarded-For`).
    const intentar = async (ruta, cuerpo, origen, veces) => {
      const estados = [];
      for (let i = 0; i < veces; i += 1) {
        const r = await pedir(`${base()}${ruta}`, { metodo: 'POST', cuerpo: aJson(cuerpo), cabeceras: { 'content-type': 'application/json', 'x-forwarded-for': origen } }).catch(() => ({ estado: 0 }));
        estados.push(r.estado);
      }
      return estados;
    };
    const emparejando = await intentar('/api/v1/dispositivos/emparejar', { codigo: 'ZZZZZZZZ', nombre: 'adivino' }, '198.51.100.71', 22);
    const primeros = emparejando.slice(0, 20);
    if (primeros.every((e) => e >= 400 && e < 500 && e !== 429) && emparejando[20] === 429 && emparejando[21] === 429) bien('emparejar: 20 intentos con un código malo por origen y el 21 ya es 429', `${primeros[0]}…${primeros[19]} · luego ${emparejando.slice(20).join(' ')}`);
    else mal('emparejar: 20 intentos con un código malo por origen y el 21 ya es 429', `estados ${emparejando.join(' ')}`);
    const otroOrigen = await intentar('/api/v1/dispositivos/emparejar', { codigo: 'ZZZZZZZZ', nombre: 'adivino' }, '198.51.100.72', 1);
    if (otroOrigen[0] >= 400 && otroOrigen[0] < 500 && otroOrigen[0] !== 429) bien('el tope es por origen: desde otro, el mismo intento no se frena (sigue siendo un error de código, no 429)', `HTTP ${otroOrigen[0]}`);
    else mal('el tope es por origen: desde otro, el mismo intento no se frena', `HTTP ${otroOrigen[0]}`);
    const entrando = await intentar('/auth/sesion/opciones', {}, '198.51.100.73', 22);
    if (entrando.slice(0, 20).every((e) => e === 200) && entrando[20] === 429) bien('entrar con passkey: 20 intentos por origen y el 21 ya es 429', `20×${entrando[0]} · luego ${entrando.slice(20).join(' ')}`);
    else mal('entrar con passkey: 20 intentos por origen y el 21 ya es 429', `estados ${entrando.join(' ')}`);

    // (d) Una ráfaga de 150 a la vez a una app: cada respuesta es lo suyo, o el 503 de «demasiadas peticiones».
    const lista = [a1, a2, a3, a4, a5];
    const rafaga = await Promise.all(
      Array.from({ length: 150 }, (_, i) => {
        const agente = lista[i % lista.length];
        const carpeta = i % 2 === 0 ? `varios-a1-${n}` : `varios-a2-${n}`;
        return pedir(`${base()}/api/v1/archivos/archivos?carpeta=${carpeta}`, { cabeceras: { Authorization: `Bearer ${agente.clave}` }, plazoMs: 60_000 })
          .then((r) => ({ ...r, carpeta }))
          .catch((e) => ({ estado: 0, texto: e.message, json: null, carpeta }));
      }),
    );
    const buenas = rafaga.filter((r) => r.estado === 200);
    const lleno = rafaga.filter((r) => r.estado === 503);
    const mezcladas = buenas.filter((r) => r.json?.carpeta !== r.carpeta);
    const otras = rafaga.filter((r) => r.estado !== 200 && r.estado !== 503);
    const lleno503 = lleno.every((r) => r.json?.error?.codigo === 'demasiadas_peticiones');
    if (otras.length === 0 && mezcladas.length === 0 && lleno503) bien('150 peticiones a la vez: cada una dio lo suyo (200) o el 503 de «demasiadas peticiones», sin mezclar', `${buenas.length}×200 · ${lleno.length}×503`);
    else mal('150 peticiones a la vez: cada una da lo suyo o el 503 de «demasiadas peticiones»', `${buenas.length}×200 · ${lleno.length}×503 · otras ${otras.map((r) => r.estado).join(',')} · mezcladas ${mezcladas.length} · 503 sin el error del contrato ${lleno503 ? 0 : 'sí'}`);
    const trasLaRafaga = await como(a1, `/api/v1/archivos/archivos?carpeta=varios-a1-${n}`);
    if (trasLaRafaga.estado === 200) bien('pasada la ráfaga, la puerta contesta con normalidad');
    else mal('pasada la ráfaga, la puerta contesta con normalidad', `HTTP ${trasLaRafaga.estado}`);
  }

  return { enlaces, envios, recuperacion, varios };
}
