// Las subidas por trozos: que cada trozo vaya a su sitio, que un corte de red no obligue a empezar de cero y que lo que
// se cancela no se quede ocupando sitio en el servidor (docs/API.md §5.2).

import { describe, expect, test, vi } from 'vitest';

import { FalloApi } from '../src/api';
import { asegurarCarpetas, Cancelada, desdeQuePideElServidor, subirArchivo, type Cliente } from '../src/subidas';

/** Un archivo de juguete: `bytes` bytes, con su nombre. */
function archivoDe(bytes: number, nombre = 'x.bin'): File {
  return new File([new Uint8Array(bytes).fill(7)], nombre);
}

/** Lo que se le ha pedido al servidor, para poder mirarlo después. */
type Llamada = { ruta: string; metodo: string; cuerpo?: unknown; crudo?: Blob | Uint8Array; desde?: number };

/**
 * Un servidor de mentira que se apunta de lo que le llegan y contesta como el de verdad. `guion` permite romper una
 * llamada concreta (un corte de red, un 409 que dice por dónde va...).
 */
function servidorDeMentira(guion: (llamada: Llamada, veces: number) => unknown | undefined = () => undefined) {
  const llamadas: Llamada[] = [];
  const recibidos = { total: 0 };
  const cliente: Cliente = async <T>(ruta: string, opciones: { metodo?: string; cuerpo?: unknown; crudo?: Blob | Uint8Array } = {}): Promise<T> => {
    const url = new URL(ruta, 'http://local');
    const llamada: Llamada = {
      ruta: url.pathname,
      metodo: opciones.metodo ?? 'GET',
      cuerpo: opciones.cuerpo,
      crudo: opciones.crudo,
      desde: url.searchParams.has('desde') ? Number(url.searchParams.get('desde')) : undefined,
    };
    llamadas.push(llamada);
    const veces = llamadas.filter((otra) => otra.ruta === llamada.ruta && otra.desde === llamada.desde).length;

    const roto = guion(llamada, veces);
    if (roto !== undefined) throw roto;

    if (llamada.ruta === '/subidas' && llamada.metodo === 'POST') {
      const cuerpo = llamada.cuerpo as { carpeta: string; nombre: string; bytes: number };
      return { id: 's_uno', carpeta: cuerpo.carpeta, nombre: cuerpo.nombre, bytes: cuerpo.bytes, recibidos: 0, caduca: '2026-12-02T00:00:00Z' } as T;
    }
    if (llamada.ruta === '/subidas/s_uno/trozos') {
      recibidos.total = Math.max(recibidos.total, (llamada.desde ?? 0) + (llamada.crudo as Blob).size);
      return { id: 's_uno', recibidos: recibidos.total, bytes: null, completo: false } as T;
    }
    if (llamada.ruta === '/subidas/s_uno/cerrar') {
      return { id: 'f_7k2m9xqa', ruta: 'Universidad/x.bin', tamano: recibidos.total } as T;
    }
    if (llamada.ruta === '/subidas/s_uno' && llamada.metodo === 'DELETE') return { cancelada: true } as T;
    if (llamada.ruta === '/carpetas') return { ruta: 'hecha' } as T;
    throw new Error(`llamada que no se esperaba: ${llamada.metodo} ${llamada.ruta}`);
  };
  return { cliente, llamadas, recibidos };
}

describe('subirArchivo', () => {
  test('manda cada trozo en su sitio, con su `desde`, y avisa del progreso hasta el final', async () => {
    const servidor = servidorDeMentira();
    const progreso: number[] = [];
    const resultado = await subirArchivo({
      archivo: archivoDe(10),
      carpeta: 'Universidad',
      nombre: 'x.bin',
      cliente: servidor.cliente,
      trozo: 4,
      avisar: (recibidos) => progreso.push(recibidos),
    });

    expect(resultado).toEqual({ id: 'f_7k2m9xqa', ruta: 'Universidad/x.bin', tamano: 10 });
    const trozos = servidor.llamadas.filter((llamada) => llamada.metodo === 'PUT');
    expect(trozos.map((trozo) => [trozo.desde, (trozo.crudo as Blob).size])).toEqual([
      [0, 4],
      [4, 4],
      [8, 2],
    ]);
    expect(progreso).toEqual([0, 4, 8, 10]);
    // Y se cierra la subida, que es lo que le da su ID del contrato.
    expect(servidor.llamadas.at(-1)?.ruta).toBe('/subidas/s_uno/cerrar');
  });

  test('un corte de red se reintenta desde el mismo sitio, sin volver a empezar', async () => {
    let roto = false;
    const servidor = servidorDeMentira((llamada, veces) => {
      if (llamada.metodo === 'PUT' && llamada.desde === 4 && veces === 1) {
        roto = true;
        return new FalloApi(0, 'sin_conexion', 'no hay red');
      }
      return undefined;
    });
    const esperas: number[] = [];
    const resultado = await subirArchivo({
      archivo: archivoDe(8),
      carpeta: '',
      nombre: 'x.bin',
      cliente: servidor.cliente,
      trozo: 4,
      esperar: async (ms) => {
        esperas.push(ms);
      },
    });

    expect(roto).toBe(true);
    expect(resultado.tamano).toBe(8);
    const conDesdeCuatro = servidor.llamadas.filter((llamada) => llamada.metodo === 'PUT' && llamada.desde === 4);
    expect(conDesdeCuatro).toHaveLength(2);
    expect(esperas).toEqual([250]);
  });

  test('si el servidor dice por dónde va (409), se sigue desde ahí', async () => {
    let avisadoUnaVez = false;
    const servidor = servidorDeMentira((llamada) => {
      if (llamada.metodo === 'PUT' && llamada.desde === 0 && !avisadoUnaVez) {
        avisadoUnaVez = true;
        return new FalloApi(409, 'conflicto', 'Esta subida va por 8 bytes: el trozo tiene que empezar ahí («desde=8»).');
      }
      return undefined;
    });
    const progreso: number[] = [];
    await subirArchivo({
      archivo: archivoDe(12),
      carpeta: '',
      nombre: 'x.bin',
      cliente: servidor.cliente,
      trozo: 4,
      avisar: (recibidos) => progreso.push(recibidos),
    });

    const trozos = servidor.llamadas.filter((llamada) => llamada.metodo === 'PUT').map((llamada) => llamada.desde);
    expect(trozos).toEqual([0, 8]);
    expect(progreso).toContain(8);
  });

  test('un fallo que no se arregla reintentando no se reintenta, y deja la subida borrada', async () => {
    const servidor = servidorDeMentira((llamada) => (llamada.metodo === 'PUT' ? new FalloApi(413, 'demasiado_grande', 'El archivo pasa del límite.') : undefined));
    await expect(
      subirArchivo({ archivo: archivoDe(4), carpeta: '', nombre: 'x.bin', cliente: servidor.cliente, trozo: 4, reintentos: 3 }),
    ).rejects.toMatchObject({ estado: 413 });
    expect(servidor.llamadas.some((llamada) => llamada.metodo === 'DELETE' && llamada.ruta === '/subidas/s_uno')).toBe(true);
  });

  test('cancelar corta la petición, borra lo que había y no se confunde con un fallo', async () => {
    const control = new AbortController();
    const servidor = servidorDeMentira();
    const promesa = subirArchivo({
      archivo: archivoDe(8),
      carpeta: '',
      nombre: 'x.bin',
      cliente: servidor.cliente,
      trozo: 4,
      senal: control.signal,
      avisar: (recibidos) => {
        if (recibidos > 0) control.abort();
      },
    });
    await expect(promesa).rejects.toBeInstanceOf(Cancelada);
    expect(servidor.llamadas.some((llamada) => llamada.metodo === 'DELETE')).toBe(true);
  });

  test('sin bytes también se puede cerrar (un archivo vacío)', async () => {
    const servidor = servidorDeMentira();
    const resultado = await subirArchivo({ archivo: archivoDe(0), carpeta: '', nombre: 'vacio.txt', cliente: servidor.cliente });
    expect(resultado.id).toBe('f_7k2m9xqa');
    expect(servidor.llamadas.filter((llamada) => llamada.metodo === 'PUT')).toHaveLength(0);
  });
});

describe('asegurarCarpetas', () => {
  test('crea las que faltan, de madre a hija, y no se queja de las que ya estaban', async () => {
    const creadas: Array<{ carpeta: string; nombre: string }> = [];
    const cliente = (async (_ruta: string, opciones?: { cuerpo?: unknown }) => {
      const cuerpo = opciones?.cuerpo as { carpeta: string; nombre: string };
      creadas.push(cuerpo);
      // «Universidad» ya estaba: el servidor contesta 409 y no es un problema.
      if (cuerpo.nombre === 'Universidad') throw new FalloApi(409, 'conflicto', 'Ya hay algo que se llama así.');
      return { ruta: `${cuerpo.carpeta}/${cuerpo.nombre}` };
    }) as Cliente;
    await asegurarCarpetas(cliente, 'Universidad/Matricula/2024');
    expect(creadas).toEqual([
      { carpeta: '', nombre: 'Universidad' },
      { carpeta: 'Universidad', nombre: 'Matricula' },
      { carpeta: 'Universidad/Matricula', nombre: '2024' },
    ]);
  });

  test('en la raíz no hay nada que crear', async () => {
    const cliente = vi.fn(async () => ({}));
    await asegurarCarpetas(cliente as unknown as Cliente, '');
    expect(cliente).not.toHaveBeenCalled();
  });
});

describe('el mensaje del servidor', () => {
  test('se entiende el «desde» que pide, de las dos formas en que lo dice', () => {
    expect(desdeQuePideElServidor('Esta subida va por 1024 bytes: el trozo tiene que empezar ahí («desde=1024»).')).toBe(1024);
    expect(desdeQuePideElServidor('Esos primeros 10 bytes ya estaban recibidos y no son los mismos.')).toBeNull();
    expect(desdeQuePideElServidor('la subida va por 8 bytes')).toBe(8);
    expect(desdeQuePideElServidor('otra cosa')).toBeNull();
  });
});
