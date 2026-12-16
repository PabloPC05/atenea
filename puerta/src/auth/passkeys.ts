// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from '@simplewebauthn/server';

import type { Config } from '../config.js';
import type { BaseDeDatos } from '../db.js';
import { buscarCodigo, consumirCodigo, type FilaCodigo } from './codigos.js';
import { ErrorHttp, peticionInvalida } from '../http/errores.js';
import { identificador, testigo } from '../util/aleatorio.js';

/**
 * Las passkeys del dueño (contrato §4.1), con `@simplewebauthn/server` para la parte delicada del WebAuthn
 * y el resto a mano.
 *
 * Todo desafío es de un solo uso y caduca: se guarda en `desafios` y se marca usado al verificar.
 */

export type FilaPasskey = {
  id: string;
  propietario_id: string;
  nombre: string;
  clave_publica: Uint8Array;
  contador: number;
  tipo_dispositivo: string;
  copia_seguridad: number;
  transportes: string | null;
  creada_en: number;
  ultimo_uso_en: number | null;
};

export type PasskeyPublica = {
  id: string;
  nombre: string;
  creada: string;
  ultimoUso: string | null;
  tipoDispositivo: string;
};

export type OpcionesRegistro = {
  opciones: unknown;
  desafio: string;
};

const MINUTOS_DESAFIO = 5;

function propietarioPorDefecto(
  base: BaseDeDatos,
  ahoraMs: number,
): { id: string; usuarioId: Uint8Array<ArrayBuffer> } {
  const existente = base.consultarUno<{ id: string; nombre: string; creado_en: number }>(
    'SELECT * FROM propietarios ORDER BY creado_en LIMIT 1',
  );
  if (existente) {
    const usuarioId = base.consultarUno<{ valor: string }>(
      "SELECT valor FROM ajustes WHERE clave = 'usuario_webauthn'",
    )?.valor;
    if (usuarioId) return { id: existente.id, usuarioId: new Uint8Array(Buffer.from(usuarioId, 'base64url')) };
    const nuevo = Buffer.from(testigo(32), 'base64url');
    base.ejecutar(
      "INSERT INTO ajustes (clave, valor) VALUES ('usuario_webauthn', ?) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor",
      nuevo.toString('base64url'),
    );
    return { id: existente.id, usuarioId: new Uint8Array(nuevo) };
  }
  const id = identificador(16);
  const usuarioId = Buffer.from(testigo(32), 'base64url');
  base.ejecutar('INSERT INTO propietarios (id, nombre, creado_en) VALUES (?, ?, ?)', id, 'Dueño', ahoraMs);
  base.ejecutar(
    "INSERT INTO ajustes (clave, valor) VALUES ('usuario_webauthn', ?) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor",
    usuarioId.toString('base64url'),
  );
  return { id, usuarioId: new Uint8Array(usuarioId) };
}

/** ¿Ya hay alguna passkey registrada? Si no, la instalación está en el primer arranque. */
export function hayPasskeys(base: BaseDeDatos): boolean {
  const fila = base.consultarUno<{ total: number }>('SELECT COUNT(*) AS total FROM passkeys');
  return (fila?.total ?? 0) > 0;
}

/** Las passkeys registradas, sin nada que sirva para suplantarlas. */
export function listarPasskeys(base: BaseDeDatos): PasskeyPublica[] {
  return base
    .consultar<FilaPasskey>('SELECT * FROM passkeys ORDER BY creada_en')
    .map((fila) => ({
      id: fila.id,
      nombre: fila.nombre,
      creada: new Date(fila.creada_en).toISOString(),
      ultimoUso: fila.ultimo_uso_en === null ? null : new Date(fila.ultimo_uso_en).toISOString(),
      tipoDispositivo: fila.tipo_dispositivo,
    }));
}

function borrarPasskey(base: BaseDeDatos, id: string): boolean {
  const antes = base.consultarUno<{ total: number }>('SELECT COUNT(*) AS total FROM passkeys');
  base.ejecutar('DELETE FROM passkeys WHERE id = ?', id);
  const despues = base.consultarUno<{ total: number }>('SELECT COUNT(*) AS total FROM passkeys');
  return (antes?.total ?? 0) !== (despues?.total ?? 0);
}

/**
 * Quita una passkey (por ejemplo, la del móvil que se perdió). No deja la instalación sin ninguna: para eso
 * está la recuperación.
 */
export function quitarPasskey(base: BaseDeDatos, id: string): void {
  const total = base.consultarUno<{ total: number }>('SELECT COUNT(*) AS total FROM passkeys')?.total ?? 0;
  if (total <= 1) {
    throw new ErrorHttp(
      409,
      'ultima_passkey',
      'Es la única passkey que queda: si se borra, no se podría entrar. Usa la recuperación desde la instalación.',
    );
  }
  if (!borrarPasskey(base, id)) throw new ErrorHttp(404, 'no_encontrado', 'Esa passkey no existe.');
}

function guardarDesafio(
  base: BaseDeDatos,
  desafio: string,
  tipo: 'registro' | 'sesion',
  ahoraMs: number,
  meta?: Record<string, unknown>,
): void {
  base.ejecutar(
    'INSERT INTO desafios (id, tipo, meta, creado_en, caduca_en) VALUES (?, ?, ?, ?, ?)',
    desafio,
    tipo,
    meta ? JSON.stringify(meta) : null,
    ahoraMs,
    ahoraMs + MINUTOS_DESAFIO * 60_000,
  );
}

function tomarDesafio(
  base: BaseDeDatos,
  desafio: string,
  tipo: 'registro' | 'sesion',
  ahoraMs: number,
): { meta: Record<string, unknown> } {
  const fila = base.consultarUno<{
    id: string;
    tipo: string;
    meta: string | null;
    caduca_en: number;
    usado_en: number | null;
  }>('SELECT * FROM desafios WHERE id = ?', desafio);
  if (!fila || fila.tipo !== tipo || fila.usado_en !== null) {
    throw new ErrorHttp(400, 'desafio_invalido', 'Ese desafío no existe o ya se usó: vuelve a empezar.');
  }
  if (fila.caduca_en <= ahoraMs) {
    throw new ErrorHttp(400, 'desafio_caducado', 'El desafío ha caducado: vuelve a empezar.');
  }
  base.ejecutar('UPDATE desafios SET usado_en = ? WHERE id = ? AND usado_en IS NULL', ahoraMs, desafio);
  let meta: Record<string, unknown> = {};
  if (fila.meta) {
    try {
      meta = JSON.parse(fila.meta) as Record<string, unknown>;
    } catch {
      meta = {};
    }
  }
  return { meta };
}

function credencialDeRespuesta(credencial: unknown): RegistrationResponseJSON | AuthenticationResponseJSON {
  if (typeof credencial !== 'object' || credencial === null) {
    throw peticionInvalida('Falta la credencial que ha devuelto el navegador.', 'credencial_invalida');
  }
  return credencial as RegistrationResponseJSON | AuthenticationResponseJSON;
}

/**
 * Las opciones para registrar una passkey. Hace falta el código de arranque (primer arranque) o el testigo
 * del enlace de recuperación: la web nunca puede empezar un registro sin uno de los dos.
 */
export async function opcionesDeRegistro(
  base: BaseDeDatos,
  config: Config,
  entrada: { codigo?: string; testigo?: string },
  ahoraMs: number,
): Promise<OpcionesRegistro> {
  let codigo: FilaCodigo | undefined;
  if (typeof entrada.codigo === 'string' && entrada.codigo.trim().length > 0) {
    codigo = buscarCodigo(base, 'arranque', entrada.codigo, ahoraMs);
  } else if (typeof entrada.testigo === 'string' && entrada.testigo.trim().length > 0) {
    codigo = buscarCodigo(base, 'recuperacion', entrada.testigo, ahoraMs);
  }
  if (!codigo) {
    throw new ErrorHttp(
      401,
      'codigo_invalido',
      'Ese código no vale: puede que ya se haya usado o que haya caducado. Pide otro a la instalación.',
    );
  }

  const propietario = propietarioPorDefecto(base, ahoraMs);
  const existentes = base.consultar<{ id: string; transportes: string | null }>(
    'SELECT id, transportes FROM passkeys',
  );
  const opciones = await generateRegistrationOptions({
    rpName: config.rpNombre,
    rpID: config.rpId,
    userName: 'dueno',
    userDisplayName: 'El dueño de Atenea',
    userID: propietario.usuarioId,
    timeout: 120_000,
    attestationType: 'none',
    excludeCredentials: existentes.map((fila) => ({
      id: fila.id,
      ...(fila.transportes ? { transports: fila.transportes.split(',') } : {}),
    })),
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required',
    },
  });

  guardarDesafio(base, opciones.challenge, 'registro', ahoraMs, {
    codigoId: codigo.id,
    codigoTipo: codigo.tipo,
  });
  return { opciones, desafio: opciones.challenge };
}

/** Verifica la respuesta del navegador y guarda la passkey. Consume el desafío y el código. */
export async function verificarRegistro(
  base: BaseDeDatos,
  config: Config,
  entrada: { desafio?: string; credencial?: unknown; codigo?: string; testigo?: string },
  ahoraMs: number,
): Promise<{ passkeyId: string }> {
  if (typeof entrada.desafio !== 'string' || entrada.desafio.length === 0) {
    throw peticionInvalida('Falta el desafío que devolvieron las opciones.', 'desafio_invalido');
  }
  const respuesta = credencialDeRespuesta(entrada.credencial);
  const { meta } = tomarDesafio(base, entrada.desafio, 'registro', ahoraMs);

  const codigoId = typeof meta['codigoId'] === 'string' ? meta['codigoId'] : '';
  const codigoTipo = meta['codigoTipo'] === 'recuperacion' ? 'recuperacion' : 'arranque';
  const codigo = buscarCodigo(
    base,
    codigoTipo,
    codigoTipo === 'arranque' ? (entrada.codigo ?? '') : (entrada.testigo ?? ''),
    ahoraMs,
  );
  if (!codigo || codigo.id !== codigoId) {
    throw new ErrorHttp(
      401,
      'codigo_invalido',
      'El código ya no vale: puede que se haya usado en otro intento o que haya caducado.',
    );
  }

  let verificado: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verificado = await verifyRegistrationResponse({
      response: respuesta as RegistrationResponseJSON,
      expectedChallenge: entrada.desafio,
      expectedOrigin: config.origenes,
      expectedRPID: config.rpId,
      requireUserVerification: true,
    });
  } catch (error) {
    throw new ErrorHttp(
      400,
      'registro_no_valido',
      `El navegador no ha demostrado que la passkey sea buena: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (!verificado.verified) {
    throw new ErrorHttp(400, 'registro_no_valido', 'La passkey no se ha podido verificar.');
  }

  const propietario = propietarioPorDefecto(base, ahoraMs);
  const credencial = verificado.registrationInfo.credential;
  if (base.consultarUno<{ id: string }>('SELECT id FROM passkeys WHERE id = ?', credencial.id)) {
    throw new ErrorHttp(409, 'passkey_repetida', 'Esa passkey ya estaba registrada en esta instalación.');
  }
  base.transaccion(() => {
    base.ejecutar(
      `INSERT INTO passkeys (id, propietario_id, nombre, clave_publica, contador, tipo_dispositivo, copia_seguridad, transportes, creada_en)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      credencial.id,
      propietario.id,
      nombreDePasskey(verificado.registrationInfo.credentialDeviceType),
      Buffer.from(credencial.publicKey),
      credencial.counter,
      verificado.registrationInfo.credentialDeviceType,
      verificado.registrationInfo.credentialBackedUp ? 1 : 0,
      (credencial.transports ?? []).join(','),
      ahoraMs,
    );
    consumirCodigo(base, codigo.id, ahoraMs);
  });

  return { passkeyId: credencial.id };
}

function nombreDePasskey(tipo: string): string {
  return tipo === 'multiDevice' ? 'Passkey sincronizada' : 'Passkey de este aparato';
}

/** Las opciones para entrar. Se ofrecen todas las passkeys registradas. */
export async function opcionesDeSesion(base: BaseDeDatos, config: Config, ahoraMs: number): Promise<OpcionesRegistro> {
  const existentes = base.consultar<{ id: string; transportes: string | null }>(
    'SELECT id, transportes FROM passkeys',
  );
  if (existentes.length === 0) {
    throw new ErrorHttp(
      409,
      'sin_passkeys',
      'No hay ninguna passkey registrada: primero hay que registrar una con el código de la instalación.',
    );
  }
  const opciones = await generateAuthenticationOptions({
    rpID: config.rpId,
    timeout: 120_000,
    userVerification: 'required',
    allowCredentials: existentes.map((fila) => ({
      id: fila.id,
      ...(fila.transportes ? { transports: fila.transportes.split(',') } : {}),
    })),
  });
  guardarDesafio(base, opciones.challenge, 'sesion', ahoraMs);
  return { opciones, desafio: opciones.challenge };
}

export type InicioDeSesion = {
  propietarioId: string;
};

/**
 * Verifica la firma del aparato y devuelve el testigo de la sesión. Comprueba también el contador, para que
 * una passkey clonada no pueda repetir una firma que ya se usó.
 */
export async function verificarSesion(
  base: BaseDeDatos,
  config: Config,
  entrada: { desafio?: string; credencial?: unknown },
  ahoraMs: number,
): Promise<InicioDeSesion> {
  if (typeof entrada.desafio !== 'string' || entrada.desafio.length === 0) {
    throw peticionInvalida('Falta el desafío que devolvieron las opciones.', 'desafio_invalido');
  }
  const respuesta = credencialDeRespuesta(entrada.credencial) as AuthenticationResponseJSON;
  tomarDesafio(base, entrada.desafio, 'sesion', ahoraMs);

  const idCredencial = typeof respuesta.id === 'string' ? respuesta.id : '';
  const fila = base.consultarUno<FilaPasskey>('SELECT * FROM passkeys WHERE id = ?', idCredencial);
  if (!fila) {
    throw new ErrorHttp(401, 'passkey_desconocida', 'Esa passkey no está registrada en esta instalación.');
  }

  const credencial: WebAuthnCredential = {
    id: fila.id,
    publicKey: new Uint8Array(fila.clave_publica),
    counter: fila.contador,
    ...(fila.transportes ? { transports: fila.transportes.split(',') } : {}),
  };

  let verificado: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verificado = await verifyAuthenticationResponse({
      response: respuesta,
      expectedChallenge: entrada.desafio,
      expectedOrigin: config.origenes,
      expectedRPID: config.rpId,
      credential: credencial,
      requireUserVerification: true,
    });
  } catch (error) {
    throw new ErrorHttp(
      401,
      'firma_no_valida',
      `No se ha podido comprobar la firma del aparato: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!verificado.verified) {
    throw new ErrorHttp(401, 'firma_no_valida', 'La firma del aparato no vale.');
  }

  const nuevoContador = verificado.authenticationInfo.newCounter;
  if (fila.contador > 0 && nuevoContador > 0 && nuevoContador <= fila.contador) {
    throw new ErrorHttp(
      401,
      'contador_repetido',
      'El aparato ha mandado un contador que ya se había usado: puede que la passkey esté clonada.',
    );
  }

  base.ejecutar(
    'UPDATE passkeys SET contador = ?, ultimo_uso_en = ? WHERE id = ?',
    nuevoContador,
    ahoraMs,
    fila.id,
  );

  return { propietarioId: fila.propietario_id };
}
