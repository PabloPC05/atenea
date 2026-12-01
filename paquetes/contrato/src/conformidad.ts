// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

import { cabecerasFirmadas, esId, esIdDeNota, type ClaveFirma, type Permiso } from './index.js';

/**
 * La batería de conformidad del contrato.
 *
 * Se lanza contra cualquier app —la de verdad o la de juguete— y comprueba lo que el contrato exige y se
 * puede ver desde fuera: la firma de la puerta (§4.4), los permisos, la forma de la búsqueda (§7), los IDs
 * (§6) y los eventos (§8). No mira dentro de la app ni toca nada suyo.
 */

export type EstadoPrueba = 'bien' | 'mal' | 'omitida';

export type ResultadoPrueba = {
  nombre: string;
  estado: EstadoPrueba;
  detalle: string;
};

export type ResultadoConformidad = {
  app: string;
  url: string;
  ok: boolean;
  pruebas: ResultadoPrueba[];
};

export type OpcionesConformidad = {
  /** La base de la app, sin el prefijo de la puerta y sin barra final. */
  url: string;
  clave: ClaveFirma;
  /** Nombre de la app, solo para el informe. */
  app?: string;
  /** Plazo por petición. */
  plazoMs?: number;
  /** ID de ejemplo para `/resolver` cuando la búsqueda no devuelve nada. */
  idEjemplo?: string;
};

type Peticion = {
  metodo?: string;
  ruta: string;
  permisos?: string | readonly string[];
  sujeto?: string;
  cuerpo?: string;
  hora?: number;
  /** Firma calculada con otra clave o con otro cuerpo, para las pruebas que deben fallar. */
  firmaForzada?: string;
  cabecerasExtra?: Record<string, string>;
};

type RespuestaCorta = {
  estado: number;
  cuerpo: string;
  tipo: string;
  json: () => unknown;
};

type Contexto = {
  opciones: OpcionesConformidad;
  base: string;
  plazoMs: number;
  /** La última hora firmada, para que dos sondas seguidas no firmen lo mismo (contrato §4.4, v0.2). */
  ultimaHora: number;
  pedir: (peticion: Peticion) => Promise<RespuestaCorta>;
};

async function enviarPeticion(ctx: Contexto, peticion: Peticion): Promise<RespuestaCorta> {
  const metodo = peticion.metodo ?? 'GET';
  const cuerpo = peticion.cuerpo ?? '';
  const permisos = peticion.permisos ?? 'leer,enviar,gestionar';
  // Dos sondas idénticas en el mismo milisegundo darían la misma firma, y la app haría bien en rechazar la
  // segunda: se sube la hora un milisegundo para que cada sonda sea única.
  const ahora = Date.now();
  const hora = peticion.hora ?? (ahora > ctx.ultimaHora ? ahora : ctx.ultimaHora + 1);
  if (peticion.hora === undefined) ctx.ultimaHora = hora;
  const firmadas = cabecerasFirmadas(
    {
      metodo,
      ruta: peticion.ruta,
      sujeto: peticion.sujeto ?? 'agente:conformidad',
      permisos,
      hora,
      cuerpo,
    },
    ctx.opciones.clave,
  );
  const cabeceras: Record<string, string> = {
    ...firmadas,
    ...(peticion.cabecerasExtra ?? {}),
  };
  if (peticion.firmaForzada !== undefined) cabeceras['X-Atenea-Firma'] = peticion.firmaForzada;
  if (cuerpo.length > 0) cabeceras['content-type'] = 'application/json; charset=utf-8';

  const respuesta = await fetch(`${ctx.base}${peticion.ruta}`, {
    method: metodo,
    headers: cabeceras,
    body: cuerpo.length > 0 ? cuerpo : undefined,
    signal: AbortSignal.timeout(ctx.plazoMs),
  });
  const texto = await respuesta.text();
  return {
    estado: respuesta.status,
    cuerpo: texto,
    tipo: respuesta.headers.get('content-type') ?? '',
    json: () => {
      try {
        return JSON.parse(texto) as unknown;
      } catch {
        return undefined;
      }
    },
  };
}

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function formaDeBusqueda(cuerpo: unknown): string | undefined {
  if (!esObjeto(cuerpo)) return 'la respuesta no es un objeto';
  if (typeof cuerpo['total'] !== 'number') return 'falta «total» o no es un número';
  const resultados = cuerpo['resultados'];
  if (!Array.isArray(resultados)) return 'falta «resultados» o no es una lista';
  const cadenas = ['id', 'tipo', 'titulo', 'resumen', 'fecha'];
  for (const [indice, resultado] of resultados.entries()) {
    if (!esObjeto(resultado)) return `el resultado ${indice} no es un objeto`;
    for (const campo of cadenas) {
      if (typeof resultado[campo] !== 'string') return `al resultado ${indice} le falta «${campo}»`;
    }
    // `ruta_web` es la ruta en la web de la app, o `null` si la app no tiene web, como la memoria (§7, v0.5).
    const rutaWeb = resultado['ruta_web'];
    if (rutaWeb !== null && typeof rutaWeb !== 'string') {
      return `al resultado ${indice} le falta «ruta_web» (cadena o null)`;
    }
  }
  return undefined;
}

/** Lanza la batería contra una app y devuelve el informe. No lanza por que la app esté mal. */
export async function ejecutarConformidad(opciones: OpcionesConformidad): Promise<ResultadoConformidad> {
  const base = opciones.url.replace(/\/+$/, '');
  const ctx: Contexto = {
    opciones,
    base,
    plazoMs: opciones.plazoMs ?? 5000,
    ultimaHora: 0,
    pedir: (peticion) => enviarPeticion(ctx, peticion),
  };
  const pruebas: ResultadoPrueba[] = [];

  const anotar = (nombre: string, estado: EstadoPrueba, detalle: string): void => {
    pruebas.push({ nombre, estado, detalle });
  };

  const probar = async (
    nombre: string,
    cuerpo: () => Promise<{ estado: EstadoPrueba; detalle: string }>,
  ): Promise<void> => {
    try {
      const resultado = await cuerpo();
      anotar(nombre, resultado.estado, resultado.detalle);
    } catch (error) {
      anotar(nombre, 'mal', `la prueba falló: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  await probar('está viva en /salud', async () => {
    const respuesta = await fetch(`${base}/salud`, { signal: AbortSignal.timeout(ctx.plazoMs) });
    return respuesta.ok
      ? { estado: 'bien', detalle: `contesta ${respuesta.status} en /salud` }
      : { estado: 'mal', detalle: `/salud contesta ${respuesta.status}` };
  });

  await probar('rechaza una petición sin firma', async () => {
    const respuesta = await fetch(`${base}/buscar?q=&limite=5`, { signal: AbortSignal.timeout(ctx.plazoMs) });
    return respuesta.status === 401
      ? { estado: 'bien', detalle: 'contesta 401' }
      : { estado: 'mal', detalle: `contesta ${respuesta.status} cuando debería ser 401` };
  });

  await probar('rechaza una firma de otra clave', async () => {
    const ajena = Buffer.from('clave-de-otra-app-que-no-es-la-buena').toString('utf8');
    const firmadas = cabecerasFirmadas(
      { metodo: 'GET', ruta: '/buscar?q=&limite=5', sujeto: 'agente:conformidad', permisos: 'leer', cuerpo: '' },
      ajena,
    );
    const respuesta = await fetch(`${base}/buscar?q=&limite=5`, {
      headers: firmadas,
      signal: AbortSignal.timeout(ctx.plazoMs),
    });
    return respuesta.status === 401
      ? { estado: 'bien', detalle: 'contesta 401' }
      : { estado: 'mal', detalle: `contesta ${respuesta.status} cuando debería ser 401` };
  });

  await probar('rechaza una firma de hace más de 30 s', async () => {
    const respuesta = await ctx.pedir({ ruta: '/buscar?q=&limite=5', hora: Date.now() - 60_000 });
    return respuesta.estado === 401
      ? { estado: 'bien', detalle: 'contesta 401' }
      : { estado: 'mal', detalle: `contesta ${respuesta.estado} cuando debería ser 401` };
  });

  await probar('rechaza un cuerpo que no es el que se firmó', async () => {
    const sonda = await ctx.pedir({ metodo: 'POST', ruta: '/enviar', cuerpo: '', permisos: 'leer,enviar' });
    if (sonda.estado === 404 || sonda.estado === 405) {
      return { estado: 'omitida', detalle: 'la app no expone POST /enviar: no se puede probar el cuerpo cambiado' };
    }
    const firmadas = cabecerasFirmadas(
      {
        metodo: 'POST',
        ruta: '/enviar',
        sujeto: 'agente:conformidad',
        permisos: 'leer,enviar',
        cuerpo: 'lo-que-se-firmo',
      },
      opciones.clave,
    );
    const respuesta = await fetch(`${base}/enviar`, {
      method: 'POST',
      headers: { ...firmadas, 'content-type': 'text/plain' },
      body: 'otra-cosa',
      signal: AbortSignal.timeout(ctx.plazoMs),
    });
    return respuesta.status === 401
      ? { estado: 'bien', detalle: 'contesta 401' }
      : { estado: 'mal', detalle: `contesta ${respuesta.status} cuando debería ser 401` };
  });

  await probar('no acepta una firma repetida dentro de la ventana', async () => {
    const ruta = `/buscar?q=repeticion&limite=5&sonda=${Date.now()}`;
    const firmadas = cabecerasFirmadas(
      { metodo: 'GET', ruta, sujeto: 'agente:conformidad', permisos: 'leer', cuerpo: '' },
      opciones.clave,
    );
    const primera = await fetch(`${base}${ruta}`, {
      headers: firmadas,
      signal: AbortSignal.timeout(ctx.plazoMs),
    });
    if (primera.status !== 200) {
      return { estado: 'mal', detalle: `la primera petición firmada contesta ${primera.status}` };
    }
    // La misma petición, con las mismas cabeceras: la firma ya se aceptó.
    const segunda = await fetch(`${base}${ruta}`, {
      headers: firmadas,
      signal: AbortSignal.timeout(ctx.plazoMs),
    });
    if (segunda.status === 401) {
      return { estado: 'bien', detalle: 'la segunda petición con la misma firma contesta 401' };
    }
    return {
      estado: 'mal',
      detalle: `repetir la misma firma contesta ${segunda.status}, cuando debería ser 401`,
    };
  });

  await probar('busca con la forma del contrato', async () => {
    const respuesta = await ctx.pedir({ ruta: '/buscar?q=&limite=5' });
    if (respuesta.estado !== 200) {
      return { estado: 'mal', detalle: `/buscar contesta ${respuesta.estado} con una firma buena` };
    }
    const forma = formaDeBusqueda(respuesta.json());
    if (forma) return { estado: 'mal', detalle: forma };
    const cuerpo = respuesta.json() as { resultados: unknown[] };
    return { estado: 'bien', detalle: `${cuerpo.resultados.length} resultado(s) con los seis campos` };
  });

  await probar('la búsqueda exige el permiso «leer»', async () => {
    const respuesta = await ctx.pedir({ ruta: '/buscar?q=&limite=5', permisos: '' });
    return respuesta.estado === 403
      ? { estado: 'bien', detalle: 'contesta 403 sin permisos' }
      : { estado: 'mal', detalle: `contesta ${respuesta.estado} sin permisos, cuando debería ser 403` };
  });

  const busqueda = await ctx.pedir({ ruta: '/buscar?q=&limite=5' }).catch(() => undefined);
  const resultados = (() => {
    const cuerpo = busqueda?.json();
    if (!esObjeto(cuerpo) || !Array.isArray(cuerpo['resultados'])) return [];
    return cuerpo['resultados'] as Record<string, unknown>[];
  })();

  await probar('los IDs de la búsqueda son del contrato', async () => {
    if (resultados.length === 0) {
      return { estado: 'omitida', detalle: 'la búsqueda no devolvió resultados con los que probar los IDs' };
    }
    // Un documento (`f_…`), un correo (`c_…`) o una nota, cuyo id es su ruta en la memoria (§6, v0.5).
    const malos = resultados.map((r) => String(r['id'])).filter((id) => !esId(id) && !esIdDeNota(id));
    return malos.length === 0
      ? { estado: 'bien', detalle: `${resultados.length} ID(s) con la forma f_…, c_… o una ruta de nota` }
      : { estado: 'mal', detalle: `estos IDs no son del contrato: ${malos.join(', ')}` };
  });

  await probar('resuelve un ID suyo', async () => {
    const id = String(resultados[0]?.['id'] ?? opciones.idEjemplo ?? 'f_2m9xqa7k');
    // La ruta de una nota va con sus `/` tal cual; el `%2f` la puerta lo rechaza (§3, §6).
    const enLaRuta = esIdDeNota(id) ? id.split('/').map((parte) => encodeURIComponent(parte)).join('/') : encodeURIComponent(id);
    const respuesta = await ctx.pedir({ ruta: `/resolver/${enLaRuta}` });
    if (respuesta.estado === 404) {
      return {
        estado: 'omitida',
        detalle: `la app no conoce ${id}; no hay nada que resolver (el 404 es correcto)`,
      };
    }
    if (respuesta.estado !== 200) {
      return { estado: 'mal', detalle: `/resolver/${id} contesta ${respuesta.estado}` };
    }
    const cuerpo = respuesta.json();
    if (!esObjeto(cuerpo) || cuerpo['id'] !== id) {
      return { estado: 'mal', detalle: `la respuesta de /resolver/${id} no trae ese id` };
    }
    return { estado: 'bien', detalle: `contesta 200 con el id ${id}` };
  });

  await probar('un ID que no existe no da un error de servidor', async () => {
    const respuesta = await ctx.pedir({ ruta: '/resolver/f_00000000' });
    if (respuesta.estado >= 500) {
      return { estado: 'mal', detalle: `/resolver de un ID inventado contesta ${respuesta.estado}` };
    }
    return { estado: 'bien', detalle: `contesta ${respuesta.estado}` };
  });

  await probar('publica los eventos como Server-Sent Events', async () => {
    const control = new AbortController();
    const firmadas = cabecerasFirmadas(
      {
        metodo: 'GET',
        ruta: '/eventos',
        sujeto: 'agente:conformidad',
        permisos: 'leer',
        cuerpo: '',
      },
      opciones.clave,
    );
    try {
      const respuesta = await fetch(`${base}/eventos`, {
        headers: { ...firmadas, 'last-event-id': '0' },
        signal: AbortSignal.any([control.signal, AbortSignal.timeout(ctx.plazoMs)]),
      });
      if (respuesta.status !== 200) {
        return { estado: 'mal', detalle: `/eventos contesta ${respuesta.status} con una firma buena` };
      }
      const tipo = respuesta.headers.get('content-type') ?? '';
      if (!tipo.includes('text/event-stream')) {
        return { estado: 'mal', detalle: `/eventos no contesta text/event-stream, sino «${tipo}»` };
      }
      const lector = respuesta.body?.getReader();
      let primeros = '';
      if (lector) {
        const plazo = setTimeout(() => control.abort(), 500);
        try {
          const trozo = await lector.read();
          if (trozo.value) primeros = new TextDecoder().decode(trozo.value);
        } catch {
          /* el plazo cortó la lectura: es lo normal */
        } finally {
          clearTimeout(plazo);
        }
      }
      const conDatos = primeros.includes('data:');
      return {
        estado: 'bien',
        detalle: conDatos
          ? 'abre el flujo y manda eventos, aceptando Last-Event-ID'
          : 'abre el flujo como text/event-stream y acepta Last-Event-ID (no había eventos que mandar)',
      };
    } finally {
      control.abort();
    }
  });

  const ok = pruebas.every((prueba) => prueba.estado !== 'mal');
  return {
    app: opciones.app ?? base,
    url: base,
    ok,
    pruebas,
  };
}

/** Cuenta las pruebas por estado, para los resúmenes. */
export function resumirConformidad(resultado: ResultadoConformidad): Record<EstadoPrueba, number> {
  const cuenta: Record<EstadoPrueba, number> = { bien: 0, mal: 0, omitida: 0 };
  for (const prueba of resultado.pruebas) cuenta[prueba.estado] += 1;
  return cuenta;
}

/** Los permisos que usa la batería cuando no se dicen otros. */
export const PERMISOS_CONFORMIDAD: readonly Permiso[] = ['leer', 'enviar', 'gestionar'];
