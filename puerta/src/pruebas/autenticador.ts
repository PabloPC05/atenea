// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

/**
 * Un autenticador de WebAuthn de juguete, para probar las passkeys sin navegador ni aparato de verdad.
 *
 * Hace lo mismo que haría un navegador con una passkey: arma el `clientDataJSON`, el `authenticatorData`
 * (con su rpIdHash, sus banderas y su contador), una clave ES256 de verdad y firma lo que toca. Todo con
 * `node:crypto` y un CBOR mínimo, sin sacar nada de casa.
 */

// --- CBOR mínimo: solo lo que hace falta para un objeto de atestación «none» y una clave COSE ----------

/** Junta trozos en un `Buffer` del montón, que es lo que espera `node:crypto` sin sustos de tipos. */
function juntar(partes: Array<Uint8Array | Buffer>): Buffer {
  return Buffer.concat(partes.map((parte) => Buffer.from(parte)));
}

function cabecera(mayor: number, valor: number): Buffer {
  if (valor < 24) return Buffer.from([(mayor << 5) | valor]);
  if (valor < 0x100) return Buffer.from([(mayor << 5) | 24, valor]);
  if (valor < 0x10000) {
    const salida = Buffer.alloc(3);
    salida.writeUInt8((mayor << 5) | 25, 0);
    salida.writeUInt16BE(valor, 1);
    return salida;
  }
  const salida = Buffer.alloc(5);
  salida.writeUInt8((mayor << 5) | 26, 0);
  salida.writeUInt32BE(valor, 1);
  return salida;
}

function cborTexto(texto: string): Buffer {
  const datos = Buffer.from(texto, 'utf8');
  return juntar([cabecera(3, datos.length), datos]);
}

function cborBytes(datos: Buffer): Buffer {
  return juntar([cabecera(2, datos.length), datos]);
}

function cborEntero(valor: number): Buffer {
  return valor >= 0 ? cabecera(0, valor) : cabecera(1, -1 - valor);
}

function cborMapa(entradas: Array<[Buffer, Buffer]>): Buffer {
  return juntar([cabecera(5, entradas.length), ...entradas.flat()]);
}

// --- El autenticador -----------------------------------------------------------------------------------

export type Autenticador = {
  /** El ID de la credencial, en binario. */
  credencialId: Buffer;
  /** Responde a `navigator.credentials.create`. */
  registrar(opciones: Record<string, unknown>): Record<string, unknown>;
  /** Responde a `navigator.credentials.get`. */
  autenticar(opciones: Record<string, unknown>): Record<string, unknown>;
  /** Para firmar con una firma mala a propósito. */
  firmarMal?: boolean;
};

export function crearAutenticador(datos: { rpId: string; origen: string }): Autenticador {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string; y?: string };
  if (!jwk.x || !jwk.y) throw new Error('La clave de juguete no tiene coordenadas.');
  const equis = Buffer.from(jwk.x, 'base64url');
  const ye = Buffer.from(jwk.y, 'base64url');
  const credencialId = randomBytes(16);
  const rpIdHash = createHash('sha256').update(datos.rpId, 'utf8').digest();
  let contador = 0;

  const claveCose = cborMapa([
    [cborEntero(1), cborEntero(2)], // kty: EC2
    [cborEntero(3), cborEntero(-7)], // alg: ES256
    [cborEntero(-1), cborEntero(1)], // crv: P-256
    [cborEntero(-2), cborBytes(equis)],
    [cborEntero(-3), cborBytes(ye)],
  ]);

  function clientData(tipo: string, desafio: string): Buffer {
    return Buffer.from(
      JSON.stringify({ type: tipo, challenge: desafio, origin: datos.origen, crossOrigin: false }),
      'utf8',
    );
  }

  function autenticadorData(banderas: number, conCredencial: boolean): Buffer {
    const partes: Array<Uint8Array | Buffer> = [rpIdHash, Buffer.from([banderas]), Buffer.alloc(4)];
    (partes[2] as Buffer).writeUInt32BE(contador, 0);
    if (conCredencial) {
      partes.push(Buffer.alloc(16)); // aaguid
      const largo = Buffer.alloc(2);
      largo.writeUInt16BE(credencialId.length, 0);
      partes.push(largo, credencialId, claveCose);
    }
    return juntar(partes);
  }

  const autenticador: Autenticador = {
    credencialId,
    firmarMal: false,
    registrar(opciones) {
      const desafio = String(opciones['challenge'] ?? '');
      const cdj = clientData('webauthn.create', desafio);
      // 0x01 presencia + 0x04 usuario verificado + 0x40 datos de credencial.
      const authData = autenticadorData(0x45, true);
      const attestationObject = cborMapa([
        [cborTexto('fmt'), cborTexto('none')],
        [cborTexto('attStmt'), cborMapa([])],
        [cborTexto('authData'), cborBytes(authData)],
      ]);
      return {
        id: credencialId.toString('base64url'),
        rawId: credencialId.toString('base64url'),
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: cdj.toString('base64url'),
          attestationObject: attestationObject.toString('base64url'),
          transports: ['internal'],
        },
      };
    },
    autenticar(opciones) {
      const desafio = String(opciones['challenge'] ?? '');
      contador += 1;
      const cdj = clientData('webauthn.get', desafio);
      const authData = autenticadorData(0x05, false);
      const firmable = juntar([authData, createHash('sha256').update(cdj).digest()]);
      const firma = firmar(firmable, privateKey, autenticador.firmarMal === true);
      return {
        id: credencialId.toString('base64url'),
        rawId: credencialId.toString('base64url'),
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: cdj.toString('base64url'),
          authenticatorData: authData.toString('base64url'),
          signature: firma.toString('base64url'),
          userHandle: null,
        },
      };
    },
  };
  return autenticador;
}

function firmar(datos: Buffer, clave: KeyObject, mal: boolean): Buffer {
  const firma = sign('sha256', datos, { key: clave, dsaEncoding: 'der' });
  if (!mal) return firma;
  // Se le da la vuelta a un byte de la mitad para que no valide: sigue siendo DER de la misma longitud.
  const copia = Buffer.from(firma);
  const posicion = Math.floor(copia.length / 2);
  copia[posicion] = (copia[posicion] as number) ^ 0xff;
  return copia;
}
