// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import type { IncomingMessage, ServerResponse } from 'node:http';

import { permisosCanonicos, tienePermiso } from '@atenea/contrato';

import type { Contexto } from '../contexto.js';
import { exigirMismoSitio, resolverLlamante, type Llamante } from '../auth/llamante.js';
import { leerJson } from '../http/cuerpo.js';
import { ErrorHttp, metodoNoPermitido, noEncontrado, peticionInvalida, sinPermiso, sinSesion } from '../http/errores.js';
import { responderJson, responderSinContenido } from '../http/respuesta.js';
import { qrComoDataUrl } from '../qr/svg.js';
import {
  buscarDispositivo,
  dispositivoPublico,
  listarDispositivos,
  revocarDispositivo,
  type TipoDispositivo,
} from '../dispositivos/dispositivos.js';
import {
  crearEmparejamiento,
  emparejar,
  enlaceDeEmparejamiento,
} from '../dispositivos/emparejamiento.js';
import { guardarTokenAvisos, revocarTokenAvisos, tokenValido, type EntornoAvisos } from '../avisos/almacen.js';

/**
 * La API de dispositivos y agentes (contrato §4.2 y §4.3), en `/api/v1/dispositivos/*`.
 *
 * **Crear identidades y revocarlas es cosa del dueño, con la sesión abierta en la web**: un agente con
 * `gestionar` puede trabajar con lo que hay, pero no fabricarse claves nuevas (sería una escalada de
 * privilegios con su propia clave) ni revocar a otros. Para canjear el código no hace falta nada: el código
 * es la credencial.
 */

const LIMITE = 64 * 1024;
const PERMISOS_VALIDOS = new Set(['leer', 'enviar', 'gestionar']);

function esGestion(llamante: Llamante): boolean {
  return llamante.tipo === 'sesion' || tienePermiso(llamante.permisos, 'gestionar');
}

function exigirGestion(llamante: Llamante | undefined, mensaje: string): Llamante {
  if (!llamante) throw sinSesion(mensaje);
  if (!esGestion(llamante)) throw sinPermiso('gestionar');
  return llamante;
}

/**
 * Solo el dueño, con la sesión abierta en la web (contrato §4.2, paso 1): emitir credenciales no es «todo lo
 * que cambia», es crear identidades nuevas.
 */
function exigirSesionDelDueno(llamante: Llamante | undefined, mensaje: string): Llamante {
  if (!llamante) throw sinSesion(mensaje);
  if (llamante.tipo !== 'sesion') {
    throw new ErrorHttp(
      403,
      'solo_el_dueno',
      'Esto lo hace el dueño desde la web de la puerta, con su sesión abierta: una clave de agente no crea ni revoca identidades.',
    );
  }
  return llamante;
}

function tipoDe(valor: unknown): TipoDispositivo {
  if (valor === undefined || valor === null || valor === '') return 'dispositivo';
  if (valor === 'dispositivo' || valor === 'agente') return valor;
  throw peticionInvalida('El tipo solo puede ser «dispositivo» o «agente».', 'tipo_invalido');
}

function permisosDelCuerpo(valor: unknown): string {
  if (valor === undefined || valor === null) return permisosCanonicos(['leer']);
  if (!Array.isArray(valor)) {
    throw peticionInvalida('«permisos» tiene que ser una lista: leer, enviar, gestionar.', 'permisos_invalidos');
  }
  for (const permiso of valor) {
    if (typeof permiso !== 'string' || !PERMISOS_VALIDOS.has(permiso)) {
      throw peticionInvalida(
        `«${String(permiso)}» no es un permiso del contrato: son leer, enviar y gestionar.`,
        'permisos_invalidos',
      );
    }
  }
  return permisosCanonicos(valor as string[]);
}

/** Cómo se llama quien llama: el dueño de la web, o el nombre con el que se emparejó su aparato o agente. */
function nombreDeLlamante(base: Contexto['base'], llamante: Llamante): string {
  return llamante.tipo === 'sesion'
    ? 'Dueño (sesión de la web)'
    : (buscarDispositivo(base, llamante.id)?.nombre ?? '');
}

export async function manejarDispositivos(
  ctx: Contexto,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const metodo = (req.method ?? 'GET').toUpperCase();
  const ruta = url.pathname;
  const ahoraMs = ctx.reloj();

  if (ruta === '/api/v1/dispositivos/parejas') {
    if (metodo !== 'POST') throw metodoNoPermitido('Para crear un código de emparejamiento, un POST.');
    const llamante = exigirSesionDelDueno(
      resolverLlamante(ctx, req, ahoraMs),
      'Para crear un código de emparejamiento hace falta la sesión del dueño en la web.',
    );
    exigirMismoSitio(req, llamante, ctx.config);
    const cuerpo = await leerJson(req, LIMITE);
    const tipo = tipoDe(cuerpo['tipo']);
    const permisos = permisosDelCuerpo(cuerpo['permisos']);
    const creado = crearEmparejamiento(ctx.base, {
      tipo,
      permisos,
      ahoraMs,
      minutos: ctx.config.emparejamientoMinutos,
    });
    // La app y el agente hablan con la API, que puede ir en otro dominio que esta web (v0.7).
    const enlace = enlaceDeEmparejamiento(ctx.config.origenApi, creado.codigoPlano);
    responderJson(res, 201, {
      id: creado.id,
      codigo: creado.codigo,
      caduca: new Date(creado.caducaEn).toISOString(),
      tipo: creado.tipo,
      permisos: creado.permisos,
      // La dirección que se escribe en la app o en el agente (v0.7): la de la API.
      servidor: ctx.config.origenApi,
      enlace,
      // El QR lleva el código y nada más (contrato §4.2, v0.4): la app ya sabe a qué puerta habla.
      qr: qrComoDataUrl(creado.codigo),
    });
    return true;
  }

  if (ruta === '/api/v1/dispositivos/emparejar') {
    if (metodo !== 'POST') throw metodoNoPermitido('Para canjear un código, un POST.');
    if (!ctx.limitadorEmparejar.permitir(`${ctx.origenDe(req)}:emparejar`)) {
      throw new ErrorHttp(
        429,
        'demasiados_intentos',
        'Demasiados intentos de emparejamiento desde aquí: espera unos minutos.',
      );
    }
    const cuerpo = await leerJson(req, LIMITE);
    const codigo = typeof cuerpo['codigo'] === 'string' ? cuerpo['codigo'] : '';
    const nombre = typeof cuerpo['nombre'] === 'string' ? cuerpo['nombre'] : '';
    if (codigo.trim().length === 0) throw peticionInvalida('Falta el código de emparejamiento.');
    if (nombre.trim().length === 0) throw peticionInvalida('Falta el nombre del dispositivo o del agente.');

    const resultado = emparejar(ctx.base, { codigo, nombre, ahoraMs });
    responderJson(res, 201, {
      id: resultado.dispositivo.id,
      tipo: resultado.dispositivo.tipo,
      nombre: resultado.dispositivo.nombre,
      sujeto: resultado.sujeto,
      permisos: resultado.dispositivo.permisos,
      clave: resultado.clave,
      creado: resultado.dispositivo.creado,
    });
    return true;
  }

  if (ruta === '/api/v1/dispositivos') {
    if (metodo !== 'GET') throw metodoNoPermitido('Esta lista se lee con un GET.');
    exigirGestion(
      resolverLlamante(ctx, req, ahoraMs),
      'Para ver los dispositivos hace falta la sesión del dueño o una clave con «gestionar».',
    );
    const dispositivos = listarDispositivos(ctx.base);
    responderJson(res, 200, { total: dispositivos.length, dispositivos });
    return true;
  }

  if (ruta === '/api/v1/dispositivos/quien') {
    if (metodo !== 'GET') throw metodoNoPermitido('Esta ruta se lee con un GET.');
    const llamante = resolverLlamante(ctx, req, ahoraMs);
    if (!llamante) throw sinSesion();
    responderJson(res, 200, {
      // El contrato (§4.3, v0.6) pide el `sujeto`; el `id` va también, sin el prefijo, para que un cliente
      // que vaya por `/api/v1/dispositivos/<id>` no tenga que partirlo. `/yo` da lo mismo sin el sujeto.
      id: llamante.id,
      sujeto: llamante.sujeto,
      tipo: llamante.tipo,
      nombre: nombreDeLlamante(ctx.base, llamante),
      permisos: llamante.permisos,
    });
    return true;
  }

  // Lo mismo que `/quien` con el id a secas: es lo que pide el comando `atenea` para decir quién es y qué
  // puede hacer contra la puerta de verdad. `/quien` es el nombre del contrato (§4.3, v0.6).
  if (ruta === '/api/v1/dispositivos/yo') {
    if (metodo !== 'GET') throw metodoNoPermitido('Esta ruta se lee con un GET.');
    const llamante = resolverLlamante(ctx, req, ahoraMs);
    if (!llamante || llamante.tipo === 'anonimo') throw sinSesion();
    responderJson(res, 200, {
      id: llamante.id,
      tipo: llamante.tipo,
      nombre: nombreDeLlamante(ctx.base, llamante),
      permisos: llamante.permisos,
    });
    return true;
  }

  if (ruta === '/api/v1/dispositivos/avisos') {
    if (metodo !== 'POST') throw metodoNoPermitido('Para apuntar el token de APNs, un POST.');
    const llamante = resolverLlamante(ctx, req, ahoraMs);
    if (!llamante || llamante.tipo === 'sesion' || llamante.tipo === 'anonimo') {
      throw sinSesion('Los tokens de APNs los apunta el propio dispositivo, con su clave.');
    }
    const cuerpo = await leerJson(req, LIMITE);
    const token = typeof cuerpo['token'] === 'string' ? cuerpo['token'].trim() : '';
    if (!tokenValido(token)) throw peticionInvalida('Ese token de APNs no tiene buena pinta.', 'token_invalido');
    const entornoCrudo = cuerpo['entorno'];
    const entorno: EntornoAvisos =
      entornoCrudo === 'desarrollo' ? 'desarrollo' : entornoCrudo === undefined || entornoCrudo === 'produccion' ? 'produccion' : (() => {
        throw peticionInvalida('El entorno solo puede ser «produccion» o «desarrollo».', 'entorno_invalido');
      })();
    const resultado = guardarTokenAvisos(ctx.base, { token, dispositivoId: llamante.id, entorno, ahoraMs });
    if (resultado === 'ajeno') {
      throw new ErrorHttp(
        409,
        'token_de_otro_dispositivo',
        'Ese token de APNs ya está apuntado en otro dispositivo: si el aparato es tuyo, quítalo primero desde él.',
      );
    }
    responderJson(res, 201, { token });
    return true;
  }

  const aviso = /^\/api\/v1\/dispositivos\/avisos\/([^/]+)$/.exec(ruta);
  if (aviso) {
    if (metodo !== 'DELETE') throw metodoNoPermitido('Para quitar un token de APNs, un DELETE.');
    const llamante = resolverLlamante(ctx, req, ahoraMs);
    if (!llamante || llamante.tipo === 'sesion' || llamante.tipo === 'anonimo') {
      throw sinSesion('Los tokens de APNs los quita el propio dispositivo, con su clave.');
    }
    const token = decodeURIComponent(aviso[1] ?? '');
    if (!revocarTokenAvisos(ctx.base, { token, dispositivoId: llamante.id, ahoraMs })) {
      throw noEncontrado('Ese token no está apuntado en este dispositivo.');
    }
    responderSinContenido(res);
    return true;
  }

  const dispositivo = /^\/api\/v1\/dispositivos\/([^/]+)$/.exec(ruta);
  if (dispositivo) {
    if (metodo === 'GET') {
      exigirGestion(
        resolverLlamante(ctx, req, ahoraMs),
        'Para ver un dispositivo hace falta la sesión del dueño o «gestionar».',
      );
      const fila = buscarDispositivo(ctx.base, decodeURIComponent(dispositivo[1] ?? ''));
      if (!fila) throw noEncontrado('Ese dispositivo no existe.');
      responderJson(res, 200, dispositivoPublico(fila));
      return true;
    }
    if (metodo === 'DELETE') {
      const llamante = exigirSesionDelDueno(
        resolverLlamante(ctx, req, ahoraMs),
        'Para revocar un dispositivo hace falta la sesión del dueño en la web.',
      );
      exigirMismoSitio(req, llamante, ctx.config);
      const id = decodeURIComponent(dispositivo[1] ?? '');
      if (!revocarDispositivo(ctx.base, id, ahoraMs)) throw noEncontrado('Ese dispositivo no existe.');
      responderSinContenido(res);
      return true;
    }
    throw metodoNoPermitido('Un dispositivo se lee con GET o se revoca con DELETE.');
  }

  throw noEncontrado(`No hay ninguna ruta de dispositivos ${ruta}.`);
}
