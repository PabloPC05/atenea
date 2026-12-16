// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AppConfig, Config } from '../config.js';
import { crearCodigo } from '../auth/codigos.js';
import { crearDispositivo } from '../dispositivos/dispositivos.js';
import { crearAutenticador, type Autenticador } from './autenticador.js';
import { abrirBaseDeDatos, type BaseDeDatos } from '../db.js';
import { crearPuerta, type Puerta } from '../servidor.js';
import { REGISTRO_MUDO } from '../util/registro.js';
import type { EmisorAvisos } from '../avisos/emisor.js';

/**
 * Lo que comparten las pruebas de la puerta: una configuración de juguete, una puerta en un puerto libre,
 * una base en memoria y un cliente HTTP que no se lleva sorpresas con las cookies.
 */

export const ORIGEN = 'https://atenea.ejemplo.com';
export const CLAVE_CORREO = Buffer.from('clave-de-correo-para-las-pruebas-0123456789');
export const CLAVE_ARCHIVOS = Buffer.from('clave-de-archivos-para-las-pruebas-9876543210');

export function appConfig(
  nombre: string,
  url: string,
  clave: Buffer,
  extra: Partial<Omit<AppConfig, 'rutasPublicas'>> & {
    rutasPublicas?: Array<string | { ruta: string; metodos?: string[]; origen?: 'web' | 'api' }>;
  } = {},
): AppConfig {
  const { rutasPublicas, ...resto } = extra;
  return {
    nombre,
    url,
    clave,
    claveArchivo: `/tmp/${nombre}.clave`,
    web: nombre !== 'memoria',
    plazoMs: 2000,
    tamanoMaximo: 1024 * 1024,
    ...resto,
    rutasPublicas: (rutasPublicas ?? []).map((ruta) =>
      typeof ruta === 'string'
        ? { ruta, metodos: ['GET', 'HEAD'], origen: 'api' as const }
        : { ruta: ruta.ruta, metodos: ruta.metodos ?? ['GET', 'HEAD'], origen: ruta.origen ?? 'api' },
    ),
  };
}

export function configDePrueba(apps: AppConfig[], extra: Partial<Config> = {}): Config {
  return {
    escucha: '127.0.0.1',
    puerto: 0,
    datos: join(tmpdir(), 'atenea-pruebas-datos'),
    origen: ORIGEN,
    origenApi: ORIGEN,
    dosOrigenes: false,
    origenes: [ORIGEN],
    dominio: 'atenea.ejemplo.com',
    rpId: 'atenea.ejemplo.com',
    rpNombre: 'Atenea',
    rutaPuerta: '/',
    cookieNombre: 'atenea_sesion',
    sesionDias: 30,
    codigoArranqueMinutos: 30,
    emparejamientoMinutos: 5,
    recuperacionMinutos: 15,
    plazoAppMs: 2000,
    tamanoMaximo: 1024 * 1024,
    peticionesSimultaneas: 64,
    confiarProxy: false,
    sesionExterna: null,
    permitirMarcoMismoOrigen: false,
    apps,
    avisos: null,
    ...extra,
  };
}

export type PuertaDePrueba = {
  puerta: Puerta;
  base: BaseDeDatos;
  url: string;
  cerrar(): Promise<void>;
};

export async function crearPuertaDePrueba(opciones: {
  apps: AppConfig[];
  config?: Partial<Config>;
  emisorAvisos?: EmisorAvisos | null;
  reloj?: () => number;
  latidoEventosMs?: number;
  sinCentinela?: boolean;
}): Promise<PuertaDePrueba> {
  const base = abrirBaseDeDatos(':memory:');
  const puerta = await crearPuerta({
    config: configDePrueba(opciones.apps, opciones.config),
    base,
    registro: REGISTRO_MUDO,
    emisorAvisos: opciones.emisorAvisos ?? null,
    sinCentinela: opciones.sinCentinela ?? true,
    ...(opciones.reloj ? { reloj: opciones.reloj } : {}),
    ...(opciones.latidoEventosMs !== undefined ? { latidoEventosMs: opciones.latidoEventosMs } : {}),
  });
  return {
    puerta,
    base,
    url: puerta.urlLocal,
    async cerrar() {
      await puerta.cerrar();
    },
  };
}

export type RespuestaPrueba = {
  estado: number;
  cabeceras: Headers;
  texto: string;
  json: () => unknown;
};

export async function pedir(
  url: string,
  opciones: {
    metodo?: string;
    cuerpo?: string;
    json?: unknown;
    cabeceras?: Record<string, string>;
    plazoMs?: number;
  } = {},
): Promise<RespuestaPrueba> {
  const cabeceras: Record<string, string> = { ...(opciones.cabeceras ?? {}) };
  let cuerpo: string | undefined = opciones.cuerpo;
  if (opciones.json !== undefined) {
    cuerpo = JSON.stringify(opciones.json);
    cabeceras['content-type'] = 'application/json';
  }
  const respuesta = await fetch(url, {
    method: opciones.metodo ?? 'GET',
    headers: cabeceras,
    body: cuerpo,
    redirect: 'manual',
    signal: AbortSignal.timeout(opciones.plazoMs ?? 5000),
  });
  const texto = await respuesta.text();
  return {
    estado: respuesta.status,
    cabeceras: respuesta.headers,
    texto,
    json: () => {
      try {
        return JSON.parse(texto) as unknown;
      } catch {
        return undefined;
      }
    },
  };
}

/** La cookie de sesión que ha puesto una respuesta, lista para mandarla en la siguiente petición. */
export function cookieDeSesionDe(respuesta: RespuestaPrueba): string {
  const puestas = respuesta.cabeceras.getSetCookie?.() ?? [];
  for (const puesta of puestas) {
    if (puesta.startsWith('atenea_sesion=')) return puesta.split(';')[0] as string;
  }
  const unica = respuesta.cabeceras.get('set-cookie') ?? '';
  if (unica.startsWith('atenea_sesion=')) return unica.split(';')[0] as string;
  return '';
}

export function esperar(ms: number): Promise<void> {
  return new Promise((listo) => setTimeout(listo, ms));
}

/** Una carpeta temporal con archivos dentro (claves, configuración), que se borra al acabar. */
export function carpetaTemporal(): { ruta: string; borrar(): void } {
  const ruta = mkdtempSync(join(tmpdir(), 'atenea-pruebas-'));
  chmodSync(ruta, 0o700);
  return {
    ruta,
    borrar() {
      rmSync(ruta, { recursive: true, force: true });
    },
  };
}

export function escribirClave(carpeta: string, nombre: string, clave: Buffer): string {
  const ruta = join(carpeta, `${nombre}.clave`);
  writeFileSync(ruta, `${clave.toString('utf8')}\n`);
  chmodSync(ruta, 0o600);
  return ruta;
}

/**
 * El dueño, con su passkey registrada y la sesión abierta: hace el camino de verdad (código de la
 * instalación, opciones, atestación de juguete y verificación), no se salta ningún paso.
 */
export async function registrarDueno(
  url: string,
  base: BaseDeDatos,
): Promise<{ cookie: string; setCookie: string; autenticador: Autenticador; codigo: string }> {
  const codigo = crearCodigo(base, { tipo: 'arranque', ahoraMs: Date.now(), minutos: 30 });
  const opciones = await pedir(`${url}/auth/registro/opciones`, {
    metodo: 'POST',
    json: { codigo: codigo.valor },
  });
  if (opciones.estado !== 200) throw new Error(`No dio opciones de registro: ${opciones.texto}`);
  const datos = opciones.json() as { opciones: Record<string, unknown>; desafio: string };
  const autenticador = crearAutenticador({ rpId: 'atenea.ejemplo.com', origen: ORIGEN });
  const credencial = autenticador.registrar(datos.opciones);
  const verificacion = await pedir(`${url}/auth/registro/verificar`, {
    metodo: 'POST',
    json: { desafio: datos.desafio, codigo: codigo.valor, credencial },
  });
  if (verificacion.estado !== 200) throw new Error(`No registró la passkey: ${verificacion.texto}`);
  const cookie = cookieDeSesionDe(verificacion);
  if (cookie.length === 0) throw new Error('No vino la cookie de sesión.');
  const puestas = verificacion.cabeceras.getSetCookie?.() ?? [];
  const setCookie = puestas.find((puesta) => puesta.startsWith('atenea_sesion=')) ?? '';
  return { cookie, setCookie, autenticador, codigo: codigo.valor };
}

/** Una clave de agente, con sus permisos, para llamar como llamaría el comando `atenea`. */
export function crearAgente(
  base: BaseDeDatos,
  datos: { nombre?: string; permisos?: string[]; tipo?: 'agente' | 'dispositivo' } = {},
): { clave: string; id: string; sujeto: string } {
  const creado = crearDispositivo(base, {
    tipo: datos.tipo ?? 'agente',
    nombre: datos.nombre ?? 'Agente de pruebas',
    permisos: (datos.permisos ?? ['leer']).join(','),
    ahoraMs: Date.now(),
  });
  return { clave: creado.clave, id: creado.dispositivo.id, sujeto: creado.sujeto };
}

/** El objeto de una respuesta de error del contrato, para mirar el código. */
export function codigoDeError(cuerpo: unknown): string | undefined {
  if (typeof cuerpo !== 'object' || cuerpo === null) return undefined;
  const error = (cuerpo as Record<string, unknown>)['error'];
  if (typeof error !== 'object' || error === null) return undefined;
  const codigo = (error as Record<string, unknown>)['codigo'];
  return typeof codigo === 'string' ? codigo : undefined;
}
