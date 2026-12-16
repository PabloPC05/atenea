// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

/**
 * El JavaScript de la página del dueño: sesión, dispositivos y emparejar. Sin dependencias y sin
 * `innerHTML` con datos de fuera, para no abrir la puerta por la puerta.
 *
 * Lo de la propia página (`auth/…`) va con rutas relativas, porque la página puede vivir en `/atenea/` y no en
 * `/` (v0.7); la API, en `/api/v1/…` del mismo origen.
 */

export const JS_APP = `const $ = (id) => document.getElementById(id);
const parametros = new URLSearchParams(location.search);
let recuperacion = parametros.get('recuperacion');
// A dónde iba quien llegó aquí sin sesión. Solo es una petición: quien decide si vale es la puerta
// («auth/sesion» devuelve «volver» ya comprobado, o null), y aun así se vuelve a mirar antes de ir.
const volverPedido = parametros.get('volver');
let acabaDeEntrar = false;
let esExterna = false;

const embebido = parametros.get('embebido') === '1' || (function () {
  try {
    return window.self !== window.top;
  } catch (error) {
    return true;
  }
})();

function aplicarTema(tema) {
  if (tema !== 'claro' && tema !== 'oscuro') return;
  const raiz = document.documentElement;
  if (raiz && typeof raiz.setAttribute === 'function') raiz.setAttribute('data-tema', tema);
}

aplicarTema(parametros.get('tema'));

function alMensajeDeTema(evento) {
  if (!evento || evento.origin !== location.origin) return;
  const datos = evento.data;
  if (datos && datos.tipo === 'atenea:tema') aplicarTema(datos.tema);
}

if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
  window.addEventListener('message', alMensajeDeTema);
}

if (embebido) {
  const raiz = document.documentElement;
  if (raiz) {
    if (raiz.classList && typeof raiz.classList.add === 'function') raiz.classList.add('embebido');
    if (typeof raiz.setAttribute === 'function') raiz.setAttribute('data-embebido', '1');
  }
}

const formatoFecha = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function fecha(iso) {
  const cuando = new Date(iso);
  return isNaN(cuando.getTime()) ? '' : formatoFecha.format(cuando);
}

function textoDePermisos(permisos) {
  const lista = String(permisos || '').split(',');
  if (lista.includes('gestionar')) return 'leer, enviar y gestionar';
  if (lista.includes('enviar')) return 'leer y enviar';
  return 'solo leer';
}

function textoDeError(error) {
  const nombre = error && error.name;
  if (nombre === 'NotAllowedError') return 'No se ha usado ninguna passkey: se canceló o este aparato no tiene ninguna.';
  if (nombre === 'InvalidStateError') return 'Este aparato ya tiene una passkey de Atenea.';
  if (nombre === 'SecurityError') return 'El navegador no deja usar passkeys desde esta dirección. Abre Atenea por su dirección segura (https).';
  if (nombre === 'NotSupportedError') return 'Este navegador o este aparato no sabe usar passkeys.';
  if (nombre === 'AbortError') return 'Se canceló.';
  return error && error.message ? error.message : 'Algo ha fallado.';
}

function ponerOcupado(boton, ocupado) {
  boton.disabled = ocupado;
}

function mostrarEstado(texto, esError) {
  const caja = $('estado');
  caja.textContent = texto;
  caja.className = esError === true ? 'estado error' : 'estado';
  caja.hidden = false;
}

async function pedir(ruta, opciones) {
  const config = Object.assign({ method: 'GET', credentials: 'same-origin', headers: {} }, opciones || {});
  if (config.cuerpo !== undefined) {
    config.body = JSON.stringify(config.cuerpo);
    config.headers['content-type'] = 'application/json';
    delete config.cuerpo;
  }
  const respuesta = await fetch(ruta, config);
  const texto = await respuesta.text();
  let datos = null;
  if (texto.length > 0) {
    try {
      datos = JSON.parse(texto);
    } catch (error) {
      datos = null;
    }
  }
  if (!respuesta.ok) {
    const mensaje = datos && datos.error && datos.error.mensaje ? datos.error.mensaje : 'Error ' + respuesta.status;
    throw new Error(mensaje);
  }
  return datos;
}

function aBytes(base64url) {
  const normal = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const conRelleno = normal + '='.repeat((4 - (normal.length % 4)) % 4);
  const binario = atob(conRelleno);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i += 1) bytes[i] = binario.charCodeAt(i);
  return bytes;
}

function aBase64url(datos) {
  const bytes = datos instanceof Uint8Array ? datos : new Uint8Array(datos);
  let binario = '';
  for (let i = 0; i < bytes.length; i += 1) binario += String.fromCharCode(bytes[i]);
  return btoa(binario).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
}

async function crearPasskey(opciones) {
  const publicKey = {
    challenge: aBytes(opciones.challenge),
    rp: { id: opciones.rp.id, name: opciones.rp.name },
    user: { id: aBytes(opciones.user.id), name: opciones.user.name, displayName: opciones.user.displayName },
    pubKeyCredParams: opciones.pubKeyCredParams,
    timeout: opciones.timeout,
    attestation: opciones.attestation,
    authenticatorSelection: opciones.authenticatorSelection,
    excludeCredentials: (opciones.excludeCredentials || []).map(function (c) {
      return { id: aBytes(c.id), type: c.type, transports: c.transports };
    }),
  };
  const credencial = await navigator.credentials.create({ publicKey: publicKey });
  const respuesta = credencial.response;
  return {
    id: credencial.id,
    rawId: aBase64url(credencial.rawId),
    type: credencial.type,
    response: {
      clientDataJSON: aBase64url(respuesta.clientDataJSON),
      attestationObject: aBase64url(respuesta.attestationObject),
      transports: typeof respuesta.getTransports === 'function' ? respuesta.getTransports() : [],
    },
    clientExtensionResults: credencial.getClientExtensionResults ? credencial.getClientExtensionResults() : {},
  };
}

async function usarPasskey(opciones) {
  const publicKey = {
    challenge: aBytes(opciones.challenge),
    rpId: opciones.rpId,
    timeout: opciones.timeout,
    userVerification: opciones.userVerification,
    allowCredentials: (opciones.allowCredentials || []).map(function (c) {
      return { id: aBytes(c.id), type: c.type, transports: c.transports };
    }),
  };
  const credencial = await navigator.credentials.get({ publicKey: publicKey });
  const respuesta = credencial.response;
  return {
    id: credencial.id,
    rawId: aBase64url(credencial.rawId),
    type: credencial.type,
    response: {
      clientDataJSON: aBase64url(respuesta.clientDataJSON),
      authenticatorData: aBase64url(respuesta.authenticatorData),
      signature: aBase64url(respuesta.signature),
      userHandle: respuesta.userHandle ? aBase64url(respuesta.userHandle) : null,
    },
    clientExtensionResults: credencial.getClientExtensionResults ? credencial.getClientExtensionResults() : {},
  };
}

function ocultarSecciones() {
  const secciones = ['primer-arranque', 'entrar', 'recuperacion', 'dentro'];
  for (const id of secciones) $(id).hidden = true;
}

// Solo una ruta de este mismo origen: una sola «/» al principio y nada que un navegador lea como otra dirección.
function rutaDeEsteOrigen(ruta) {
  if (typeof ruta !== 'string' || ruta.charAt(0) !== '/' || ruta.charAt(1) === '/') return false;
  // Ni controles ni espacios ni «\\»: un navegador los quita o los lee como una «/».
  for (let i = 0; i < ruta.length; i += 1) {
    const codigo = ruta.charCodeAt(i);
    if (codigo <= 32 || codigo === 92 || codigo === 127) return false;
  }
  try {
    return new URL(ruta, location.href).origin === location.origin;
  } catch (error) {
    return false;
  }
}

async function mirar() {
  const consulta = volverPedido ? 'auth/sesion?volver=' + encodeURIComponent(volverPedido) : 'auth/sesion';
  const datos = await pedir(consulta);
  ocultarSecciones();
  $('cabecera').hidden = embebido;
  const destino = rutaDeEsteOrigen(datos.volver) ? datos.volver : null;
  if (datos.sesion) {
    // Quien acaba de entrar sigue a donde iba; quien ya estaba dentro lo ve como un enlace, sin saltos.
    if (acabaDeEntrar && destino) {
      location.replace(destino + location.hash);
      return;
    }
    esExterna = datos.externa === true;
    $('boton-salir').hidden = esExterna;
    $('dentro').hidden = false;
    await cargarDentro(datos.apps || [], destino);
    return;
  }
  esExterna = false;
  if (recuperacion) {
    $('recuperacion').hidden = false;
    return;
  }
  if (datos.necesitaConfigurar) {
    $('primer-arranque').hidden = false;
    return;
  }
  $('entrar').hidden = false;
  $('entrar-volver').hidden = !destino;
}

function botonMini(texto, nombreAccesible, alPulsar) {
  const boton = document.createElement('button');
  boton.type = 'button';
  boton.className = 'mini';
  boton.textContent = texto;
  boton.setAttribute('aria-label', texto + ' ' + nombreAccesible);
  boton.addEventListener('click', alPulsar);
  return boton;
}

function filaDeLista(titulo, detalle, boton) {
  const fila = document.createElement('li');
  const caja = document.createElement('div');
  const nombre = document.createElement('div');
  nombre.textContent = titulo;
  caja.appendChild(nombre);
  if (detalle) {
    const pista = document.createElement('div');
    pista.className = 'detalle';
    pista.textContent = detalle;
    caja.appendChild(pista);
  }
  fila.appendChild(caja);
  if (boton) fila.appendChild(boton);
  return fila;
}

function textoDeDispositivo(d) {
  const tipo = d.tipo === 'agente' ? 'Agente' : 'Dispositivo';
  const partes = [tipo, 'puede ' + textoDePermisos(d.permisos), 'añadido el ' + fecha(d.creado)];
  if (d.revocado) partes.push('revocado el ' + fecha(d.revocado));
  else partes.push(d.ultimoUso ? 'último uso el ' + fecha(d.ultimoUso) : 'sin usar todavía');
  return partes.join(' · ');
}

function textoDePasskey(p) {
  const donde = p.tipoDispositivo === 'multiDevice' ? 'Sincronizada con tus aparatos' : 'Solo en este aparato';
  return donde + ' · creada el ' + fecha(p.creada) + (p.ultimoUso ? ' · último uso el ' + fecha(p.ultimoUso) : ' · sin usar todavía');
}

function pintarApps(apps, destino) {
  const lista = $('lista-apps');
  lista.textContent = '';
  $('apps').hidden = embebido || apps.length === 0;
  for (const app of apps) {
    // Rutas de este mismo origen (el de la web): la API y sus claves viven en otro.
    if (!rutaDeEsteOrigen(app.ruta)) continue;
    const item = document.createElement('li');
    const enlace = document.createElement('a');
    enlace.href = app.ruta;
    enlace.textContent = app.titulo;
    item.appendChild(enlace);
    lista.appendChild(item);
  }
  $('seguir').hidden = true;
  if (!embebido && destino) {
    const app = apps.find(function (a) { return destino === a.ruta.slice(0, -1) || destino.indexOf(a.ruta) === 0; });
    $('seguir-enlace').href = destino;
    $('seguir-enlace').textContent = app ? app.titulo : 'donde estabas';
    $('seguir').hidden = false;
  }
}

async function cargarDentro(apps, destino) {
  pintarApps(apps, destino);

  const dispositivos = await pedir('/api/v1/dispositivos');
  const lista = $('lista-dispositivos');
  const listaRevocados = $('lista-revocados');
  lista.textContent = '';
  listaRevocados.textContent = '';
  const activos = dispositivos.dispositivos.filter(function (d) { return !d.revocado; });
  const revocados = dispositivos.dispositivos.filter(function (d) { return d.revocado; });
  if (activos.length === 0) {
    const vacia = document.createElement('li');
    vacia.textContent = 'Todavía no hay ninguno.';
    lista.appendChild(vacia);
  }
  for (const d of activos) {
    const boton = botonMini('Revocar', d.nombre, async function () {
      try {
        await pedir('/api/v1/dispositivos/' + encodeURIComponent(d.id), { method: 'DELETE' });
        mostrarEstado('Dispositivo revocado. Su clave ya no vale.');
        await cargarDentro(apps, destino);
      } catch (error) {
        mostrarEstado(textoDeError(error), true);
      }
    });
    lista.appendChild(filaDeLista(d.nombre, textoDeDispositivo(d), boton));
  }
  // Los revocados ya no sirven: quedan recogidos para que no hagan ruido, pero a mano por si hay que ver cuál era.
  for (const d of revocados) listaRevocados.appendChild(filaDeLista(d.nombre, textoDeDispositivo(d), null));
  $('revocados').hidden = revocados.length === 0;
  $('resumen-revocados').textContent = 'Revocados (' + revocados.length + ')';

  $('boton-salir').hidden = esExterna;
  if (esExterna) {
    $('passkeys').hidden = true;
    return;
  }
  $('passkeys').hidden = false;
  const passkeys = await pedir('/api/v1/passkeys');
  const listaPasskeys = $('lista-passkeys');
  listaPasskeys.textContent = '';
  for (const p of passkeys.passkeys) {
    const boton = botonMini('Borrar', p.nombre, async function () {
      try {
        await pedir('/api/v1/passkeys/' + encodeURIComponent(p.id), { method: 'DELETE' });
        mostrarEstado('Passkey borrada.');
        await cargarDentro(apps, destino);
      } catch (error) {
        mostrarEstado(textoDeError(error), true);
      }
    });
    listaPasskeys.appendChild(filaDeLista(p.nombre, textoDePasskey(p), boton));
  }
}

let cuentaAtras = null;

function arrancarCuentaAtras(caduca) {
  if (cuentaAtras) clearInterval(cuentaAtras);
  const fin = new Date(caduca).getTime();
  const pintar = function () {
    const segundos = Math.max(0, Math.round((fin - Date.now()) / 1000));
    $('pareja-caduca').textContent = segundos > 0 ? Math.floor(segundos / 60) + ' min ' + (segundos % 60) + ' s' : 'ya caducó';
    if (segundos <= 0 && cuentaAtras) {
      clearInterval(cuentaAtras);
      cuentaAtras = null;
    }
  };
  pintar();
  cuentaAtras = setInterval(pintar, 1000);
}

$('form-codigo').addEventListener('submit', async function (evento) {
  evento.preventDefault();
  const boton = evento.submitter;
  if (boton) ponerOcupado(boton, true);
  try {
    mostrarEstado('Esperando a tu passkey…');
    const opciones = await pedir('auth/registro/opciones', { method: 'POST', cuerpo: { codigo: $('codigo').value } });
    const credencial = await crearPasskey(opciones.opciones);
    const hecho = await pedir('auth/registro/verificar', {
      method: 'POST',
      cuerpo: { desafio: opciones.desafio, codigo: $('codigo').value, credencial: credencial },
    });
    // El registro abre la sesión: quien lo hace ya está dentro.
    acabaDeEntrar = Boolean(hecho && hecho.sesion);
    mostrarEstado(acabaDeEntrar ? 'Passkey registrada. Ya estás dentro.' : 'Passkey registrada. Ya puedes entrar.');
    await mirar();
  } catch (error) {
    mostrarEstado(textoDeError(error), true);
  } finally {
    if (boton) ponerOcupado(boton, false);
  }
});

$('boton-entrar').addEventListener('click', async function () {
  const boton = $('boton-entrar');
  ponerOcupado(boton, true);
  // Si el navegador no encuentra ninguna passkey puede tardar en decirlo: mientras tanto, que se vea qué hacer.
  const ayuda = setTimeout(function () { $('ayuda-entrar').open = true; }, 4000);
  try {
    mostrarEstado('Esperando a tu passkey…');
    const opciones = await pedir('auth/sesion/opciones', { method: 'POST', cuerpo: {} });
    const credencial = await usarPasskey(opciones.opciones);
    await pedir('auth/sesion/verificar', {
      method: 'POST',
      cuerpo: { desafio: opciones.desafio, credencial: credencial },
    });
    acabaDeEntrar = true;
    mostrarEstado('Has entrado.');
    await mirar();
  } catch (error) {
    mostrarEstado(textoDeError(error), true);
    // Sin passkey, que se vea qué hacer.
    $('ayuda-entrar').open = true;
  } finally {
    clearTimeout(ayuda);
    ponerOcupado(boton, false);
  }
});

$('boton-recuperar').addEventListener('click', async function () {
  const boton = $('boton-recuperar');
  ponerOcupado(boton, true);
  try {
    mostrarEstado('Esperando a tu passkey…');
    const opciones = await pedir('auth/registro/opciones', { method: 'POST', cuerpo: { testigo: recuperacion } });
    const credencial = await crearPasskey(opciones.opciones);
    const hecho = await pedir('auth/registro/verificar', {
      method: 'POST',
      cuerpo: { desafio: opciones.desafio, testigo: recuperacion, credencial: credencial },
    });
    history.replaceState(null, '', location.pathname);
    // El enlace ya se gastó: sin él, al salir se vuelve a la pantalla de entrar y no a la de recuperar.
    recuperacion = null;
    acabaDeEntrar = false;
    mostrarEstado(hecho && hecho.sesion ? 'Passkey nueva registrada. Ya estás dentro.' : 'Passkey nueva registrada. Ya puedes entrar con ella.');
    await mirar();
  } catch (error) {
    mostrarEstado(textoDeError(error), true);
  } finally {
    ponerOcupado(boton, false);
  }
});

$('form-pareja').addEventListener('submit', async function (evento) {
  evento.preventDefault();
  const permisos = Array.from(document.querySelectorAll('input[name="permisos"]:checked')).map(function (c) {
    return c.value;
  });
  try {
    const pareja = await pedir('/api/v1/dispositivos/parejas', {
      method: 'POST',
      cuerpo: { tipo: $('tipo').value, permisos: permisos },
    });
    $('pareja').hidden = false;
    $('pareja-codigo').textContent = pareja.codigo;
    $('pareja-servidor').textContent = pareja.servidor;
    $('pareja-enlace').textContent = pareja.enlace;
    // Solo se puede abrir si es de la app (atenea://): lo demás se queda como texto.
    if (/^atenea:\\/\\/emparejar\\?/.test(pareja.enlace)) $('pareja-enlace').setAttribute('href', pareja.enlace);
    else $('pareja-enlace').removeAttribute('href');
    $('pareja-qr').src = pareja.qr;
    arrancarCuentaAtras(pareja.caduca);
  } catch (error) {
    mostrarEstado(textoDeError(error), true);
  }
});

$('boton-salir').addEventListener('click', async function () {
  try {
    await pedir('auth/salir', { method: 'POST', cuerpo: {} });
    acabaDeEntrar = false;
    mostrarEstado('Sesión cerrada.');
    await mirar();
  } catch (error) {
    mostrarEstado(textoDeError(error), true);
  }
});

mirar().catch(function (error) {
  mostrarEstado(textoDeError(error), true);
});
`;
