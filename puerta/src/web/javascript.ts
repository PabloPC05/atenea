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
const recuperacion = new URLSearchParams(location.search).get('recuperacion');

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

async function mirar() {
  const datos = await pedir('auth/sesion');
  ocultarSecciones();
  if (datos.sesion) {
    $('dentro').hidden = false;
    await cargarDentro();
    return;
  }
  if (recuperacion) {
    $('recuperacion').hidden = false;
    return;
  }
  if (datos.necesitaConfigurar) {
    $('primer-arranque').hidden = false;
    return;
  }
  $('entrar').hidden = false;
}

function botonMini(texto, alPulsar) {
  const boton = document.createElement('button');
  boton.type = 'button';
  boton.className = 'mini';
  boton.textContent = texto;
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
  const estado = d.revocado ? 'revocado' : 'activo';
  return d.tipo + ' · ' + d.permisos + ' · ' + estado + (d.ultimoUso ? ' · último uso ' + d.ultimoUso : '');
}

async function cargarDentro() {
  const dispositivos = await pedir('/api/v1/dispositivos');
  const lista = $('lista-dispositivos');
  lista.textContent = '';
  if (dispositivos.dispositivos.length === 0) {
    const vacia = document.createElement('li');
    vacia.textContent = 'Todavía no hay ninguno.';
    lista.appendChild(vacia);
  }
  for (const d of dispositivos.dispositivos) {
    const boton = d.revocado ? null : botonMini('Revocar', async function () {
      try {
        await pedir('/api/v1/dispositivos/' + encodeURIComponent(d.id), { method: 'DELETE' });
        mostrarEstado('Dispositivo revocado. Su clave ya no vale.');
        await cargarDentro();
      } catch (error) {
        mostrarEstado(error.message, true);
      }
    });
    lista.appendChild(filaDeLista(d.nombre, textoDeDispositivo(d), boton));
  }

  const passkeys = await pedir('/api/v1/passkeys');
  const listaPasskeys = $('lista-passkeys');
  listaPasskeys.textContent = '';
  for (const p of passkeys.passkeys) {
    const boton = botonMini('Borrar', async function () {
      try {
        await pedir('/api/v1/passkeys/' + encodeURIComponent(p.id), { method: 'DELETE' });
        mostrarEstado('Passkey borrada.');
        await cargarDentro();
      } catch (error) {
        mostrarEstado(error.message, true);
      }
    });
    const detalle = p.tipoDispositivo + ' · creada ' + p.creada + (p.ultimoUso ? ' · último uso ' + p.ultimoUso : '');
    listaPasskeys.appendChild(filaDeLista(p.nombre, detalle, boton));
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
  try {
    const opciones = await pedir('auth/registro/opciones', { method: 'POST', cuerpo: { codigo: $('codigo').value } });
    const credencial = await crearPasskey(opciones.opciones);
    await pedir('auth/registro/verificar', {
      method: 'POST',
      cuerpo: { desafio: opciones.desafio, codigo: $('codigo').value, credencial: credencial },
    });
    mostrarEstado('Passkey registrada. Ya puedes entrar.');
    await mirar();
  } catch (error) {
    mostrarEstado(error.message, true);
  }
});

$('boton-entrar').addEventListener('click', async function () {
  try {
    const opciones = await pedir('auth/sesion/opciones', { method: 'POST', cuerpo: {} });
    const credencial = await usarPasskey(opciones.opciones);
    await pedir('auth/sesion/verificar', {
      method: 'POST',
      cuerpo: { desafio: opciones.desafio, credencial: credencial },
    });
    mostrarEstado('Dentro.');
    await mirar();
  } catch (error) {
    mostrarEstado(error.message, true);
  }
});

$('boton-recuperar').addEventListener('click', async function () {
  try {
    const opciones = await pedir('auth/registro/opciones', { method: 'POST', cuerpo: { testigo: recuperacion } });
    const credencial = await crearPasskey(opciones.opciones);
    await pedir('auth/registro/verificar', {
      method: 'POST',
      cuerpo: { desafio: opciones.desafio, testigo: recuperacion, credencial: credencial },
    });
    history.replaceState(null, '', location.pathname);
    mostrarEstado('Passkey nueva registrada. Ya puedes entrar con ella.');
    await mirar();
  } catch (error) {
    mostrarEstado(error.message, true);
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
    $('pareja-qr').src = pareja.qr;
    arrancarCuentaAtras(pareja.caduca);
  } catch (error) {
    mostrarEstado(error.message, true);
  }
});

$('boton-salir').addEventListener('click', async function () {
  try {
    await pedir('auth/salir', { method: 'POST', cuerpo: {} });
    mostrarEstado('Sesión cerrada.');
    await mirar();
  } catch (error) {
    mostrarEstado(error.message, true);
  }
});

mirar().catch(function (error) {
  mostrarEstado(error.message, true);
});
`;
