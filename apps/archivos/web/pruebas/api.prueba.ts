// El cliente de la API: la clave de idempotencia en las escrituras (contrato §5), el cuerpo de cada tipo y los errores
// con su código y su frase, que es lo que se enseña.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { claveNueva, escucharEventos, FalloApi, listarRecientes, pedir, usosDeDocumento, vaciarPapelera } from '../src/api';

/** La respuesta que daría `fetch`, montada a mano. */
function respuesta(estado: number, cuerpo: unknown, cabeceras: Record<string, string> = {}): Response {
  const texto = cuerpo === undefined ? '' : typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo);
  return new Response(texto, { status: estado, headers: { 'content-type': 'application/json', ...cabeceras } });
}

let llamadas: Array<{ url: string; opciones: RequestInit }> = [];

beforeEach(() => {
  llamadas = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, opciones: RequestInit) => {
      llamadas.push({ url, opciones });
      return respuesta(200, { bien: true });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pedir', () => {
  test('va a la API de Archivos, en el mismo origen y con JSON', async () => {
    const datos = await pedir<{ bien: boolean }>('/archivos?carpeta=Universidad');
    expect(datos).toEqual({ bien: true });
    expect(llamadas[0]?.url).toBe('/api/v1/archivos/archivos?carpeta=Universidad');
    expect((llamadas[0]?.opciones.headers as Record<string, string>).accept).toBe('application/json');
    expect(llamadas[0]?.opciones.method).toBe('GET');
  });

  test('una lectura no lleva clave de idempotencia; una escritura, sí, y una sola por acción', async () => {
    await pedir('/carpetas', { metodo: 'POST', cuerpo: { carpeta: '', nombre: 'Notas' } });
    const cabeceras = llamadas[0]?.opciones.headers as Record<string, string>;
    expect(cabeceras['idempotency-key']).toMatch(/^[0-9a-zA-Z-]{8,}$/);
    expect(cabeceras['content-type']).toBe('application/json');
    expect(llamadas[0]?.opciones.body).toBe('{"carpeta":"","nombre":"Notas"}');

    await pedir('/subidas/s_1/trozos?desde=0', { metodo: 'PUT', crudo: new Blob([new Uint8Array([1, 2, 3])]) });
    const otra = llamadas[1]?.opciones.headers as Record<string, string>;
    expect(otra['content-type']).toBe('application/octet-stream');
    expect(otra['idempotency-key']).not.toBe(cabeceras['idempotency-key']);

    // Y la misma clave se puede reutilizar si quien llama la trae.
    await pedir('/mover', { metodo: 'POST', cuerpo: {}, clave: 'la-misma' });
    expect((llamadas[2]?.opciones.headers as Record<string, string>)['idempotency-key']).toBe('la-misma');
  });

  test('un error se cuenta con el código y el mensaje del servidor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => respuesta(403, { error: { codigo: 'sin_permiso', mensaje: 'Esta acción necesita el permiso «gestionar».' } })),
    );
    await expect(pedir('/carpetas', { metodo: 'POST', cuerpo: {} })).rejects.toMatchObject({
      name: 'FalloApi',
      estado: 403,
      codigo: 'sin_permiso',
      message: 'Esta acción necesita el permiso «gestionar».',
    });
  });

  test('un error sin cuerpo entendible no se queda sin frase', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respuesta(502, 'no es json')));
    await expect(pedir('/archivos')).rejects.toBeInstanceOf(FalloApi);
    await expect(pedir('/archivos')).rejects.toMatchObject({ estado: 502, codigo: 'error_desconocido' });
  });

  test('si no hay con quién hablar, se dice', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fallo de red');
      }),
    );
    await expect(pedir('/archivos')).rejects.toMatchObject({ estado: 0, codigo: 'sin_conexion' });
  });

  test('una respuesta sin cuerpo (204) no se intenta leer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await expect(pedir('/compartir/e_1', { metodo: 'DELETE' })).resolves.toBeUndefined();
  });
});

describe('los usos de un documento', () => {
  test('se piden a la memoria, no a Archivos (§6, v0.6)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        llamadas.push({ url, opciones: {} });
        return respuesta(200, {
          id: 'f_7k2m9xqa',
          total: 1,
          usos: [{ nota: 'temas/universidad.md', titulo: 'Universidad', linea: 12, texto: 'Fuentes: …', cita: '[doc: f_7k2m9xqa · Universidad/tasa.pdf]' }],
        });
      }),
    );

    const usos = await usosDeDocumento('f_7k2m9xqa');
    expect(llamadas[0]?.url).toBe('/api/v1/memoria/usos/f_7k2m9xqa');
    expect(usos.sinMemoria).toBe(false);
    expect(usos.usos).toHaveLength(1);
    expect(usos.usos[0]?.nota).toBe('temas/universidad.md');
  });

  test('sin memoria instalada (404) o sin que conteste (502), se dice y no se rompe', async () => {
    for (const estado of [404, 502, 504]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => respuesta(estado, { error: { codigo: estado === 404 ? 'no_encontrado' : 'app_no_disponible', mensaje: 'No está.' } })),
      );
      await expect(usosDeDocumento('f_7k2m9xqa')).resolves.toEqual({ usos: [], sinMemoria: true });
    }
  });

  test('un 401 sí sale: es que no hay sesión y la web se va a entrar', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respuesta(401, { error: { codigo: 'sin_firma', mensaje: 'Falta la firma de la puerta.' } })));
    await expect(usosDeDocumento('f_7k2m9xqa')).rejects.toMatchObject({ name: 'FalloApi', estado: 401 });
  });
});

describe('la clave de idempotencia', () => {
  test('es distinta cada vez', () => {
    const claves = new Set(Array.from({ length: 50 }, () => claveNueva()));
    expect(claves.size).toBe(50);
  });
});

describe('los eventos', () => {
  test('sin EventSource (o sin conexión) no se rompe nada: devuelve cómo parar', () => {
    vi.stubGlobal('EventSource', undefined);
    const parar = escucharEventos(() => {});
    expect(typeof parar).toBe('function');
    expect(() => parar()).not.toThrow();
  });

  test('lo que llega por el flujo, ya leído, se le pasa a quien escucha', () => {
    const escuchas: Array<(mensaje: { data: string }) => void> = [];
    class FuenteFalsa {
      onmessage: ((mensaje: { data: string }) => void) | null = null;
      cerrada = false;
      constructor(readonly url: string) {
        escuchas.push((mensaje) => this.onmessage?.(mensaje));
      }
      close(): void {
        this.cerrada = true;
      }
    }
    vi.stubGlobal('EventSource', FuenteFalsa as unknown as typeof EventSource);
    const eventos: unknown[] = [];
    const parar = escucharEventos((evento) => eventos.push(evento));
    escuchas[0]?.({ data: JSON.stringify({ tipo: 'archivo_nuevo', id: 'f_7k2m9xqa', fecha: '2026-12-01T14:05:00Z', datos: { ruta: 'a.txt' } }) });
    escuchas[0]?.({ data: 'esto no es json' });
    expect(eventos).toHaveLength(1);
    expect(eventos[0]).toMatchObject({ tipo: 'archivo_nuevo', datos: { ruta: 'a.txt' } });
    parar();
  });
});

describe('recientes y vaciar la papelera', () => {
  test('recientes pide la página con su límite y su cursor, y devuelve lo que da el servidor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        llamadas.push({ url, opciones: {} });
        return respuesta(200, { total: 1, elementos: [{ id: 'f_7k2m9xqa', tipo: 'archivo', titulo: 'tasa.pdf', ruta: 'Universidad/tasa.pdf', tamano: 123, fecha: '2026-11-20T10:00:00Z', en_papelera: false, sha256: null, ruta_web: '/archivos/Universidad/tasa.pdf', cita: '[doc: f_7k2m9xqa · Universidad/tasa.pdf]' }], siguiente: null });
      }),
    );
    const datos = await listarRecientes('cursor-1');
    expect(llamadas[0]?.url).toBe('/api/v1/archivos/recientes?limite=200&despues=cursor-1');
    expect(datos.elementos[0]?.ruta).toBe('Universidad/tasa.pdf');
    expect(datos.siguiente).toBeNull();
  });

  test('vaciar la papelera es un DELETE con su Idempotency-Key', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, opciones: RequestInit) => {
        llamadas.push({ url, opciones });
        return respuesta(200, { eliminados: 3 });
      }),
    );
    const datos = await vaciarPapelera();
    expect(datos).toEqual({ eliminados: 3 });
    expect(llamadas[0]?.url).toBe('/api/v1/archivos/papelera');
    expect(llamadas[0]?.opciones.method).toBe('DELETE');
    expect((llamadas[0]?.opciones.headers as Record<string, string>)['idempotency-key']).toMatch(/^[0-9a-zA-Z-]{8,}$/);
  });
});
