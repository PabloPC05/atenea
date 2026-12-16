// Las piezas de la pantalla, con Testing Library: que la lista y la cuadrícula enseñen lo que toca, que el clic y las
// casillas avisen de lo que se ha pulsado, que los diálogos se cierren como se espera y que los detalles enseñen la
// cita del contrato con su botón de copiar.

import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { afterEach, describe, expect, test, vi } from 'vitest';

import type { Documento, Elemento, ElementoDePapelera, Enlace, Usos } from '../src/api';
import { DialogoCarpeta, DialogoCompartir } from '../src/app';
import { BarraDeSubidas, BarraLateral, BotonCopiar, Detalles, Dialogo, ListaDePapelera, ListaDeRecientes, Migas, VistaDeCuadricula, VistaDeLista } from '../src/piezas';

afterEach(cleanup);

const carpeta: Elemento = { id: null, tipo: 'carpeta', titulo: 'Universidad', ruta: 'Universidad', tamano: null, fecha: '2026-11-20T09:12:00Z' };
const archivo: Elemento = { id: 'f_7k2m9xqa', tipo: 'archivo', titulo: 'tasa.pdf', ruta: 'tasa.pdf', tamano: 18_233, fecha: '2026-11-19T18:00:00Z' };
const lista = [carpeta, archivo];

/** Las props de una lista con lo que se quiera mirar. */
function propsDeLista(extra: Record<string, unknown> = {}) {
  return {
    elementos: lista,
    seleccion: { claves: [], ancla: null },
    alSeleccionar: vi.fn(),
    alMarcar: vi.fn(),
    alAbrir: vi.fn(),
    alOrdenar: vi.fn(),
    campo: 'nombre' as const,
    sentido: 'asc' as const,
    alElegirTodos: vi.fn(),
    ...extra,
  };
}

describe('la lista', () => {
  test('enseña las carpetas y los archivos, con su tamaño (las carpetas, un guion) y su fecha', () => {
    render(<VistaDeLista {...propsDeLista()} />);
    expect(screen.getByRole('link', { name: 'Universidad' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'tasa.pdf' })).toBeTruthy();
    expect(screen.getByText('18 KB')).toBeTruthy();
    expect(screen.getByText('—')).toBeTruthy();
  });

  test('un clic en la fila avisa, con los modificadores; el enlace abre y no selecciona', () => {
    const props = propsDeLista();
    render(<VistaDeLista {...props} />);

    fireEvent.click(screen.getByText('18 KB'), { shiftKey: true });
    expect(props.alSeleccionar).toHaveBeenCalledWith(archivo, expect.objectContaining({ shiftKey: true, type: 'click' }));

    const enlace = screen.getByRole('link', { name: 'tasa.pdf' });
    fireEvent.click(enlace);
    expect(props.alAbrir).toHaveBeenCalledWith(archivo);
    expect(props.alSeleccionar).toHaveBeenCalledTimes(1);
  });

  test('la casilla marca sin abrir ni elegir la fila', () => {
    const props = propsDeLista();
    render(<VistaDeLista {...props} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Elegir tasa.pdf' }));
    expect(props.alMarcar).toHaveBeenCalledWith(archivo, true);
    expect(props.alSeleccionar).not.toHaveBeenCalled();
  });

  test('las cabeceras ordenan, y la de la columna que manda repite el orden al revés', () => {
    const props = propsDeLista({ campo: 'nombre', sentido: 'asc' });
    render(<VistaDeLista {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Ordenar por nombre/ }));
    expect(props.alOrdenar).toHaveBeenCalledWith('nombre', 'desc');
    fireEvent.click(screen.getByRole('button', { name: /Ordenar por tamaño/ }));
    expect(props.alOrdenar).toHaveBeenCalledWith('tamano', 'asc');
  });

  test('la casilla de la cabecera elige todo', () => {
    const props = propsDeLista();
    render(<VistaDeLista {...props} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Elegir todo lo de la carpeta' }));
    expect(props.alElegirTodos).toHaveBeenCalledWith(true);
  });
});

describe('la cuadrícula', () => {
  test('enseña lo mismo en fichas, y la casilla no abre', () => {
    const alAbrir = vi.fn();
    const alMarcar = vi.fn();
    render(
      <VistaDeCuadricula
        elementos={lista}
        seleccion={{ claves: [], ancla: null }}
        alSeleccionar={vi.fn()}
        alMarcar={alMarcar}
        alAbrir={alAbrir}
        alOrdenar={vi.fn()}
        campo="nombre"
        sentido="asc"
      />,
    );
    expect(screen.getByRole('link', { name: /tasa\.pdf/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Elegir Universidad' }));
    expect(alMarcar).toHaveBeenCalledWith(carpeta, true);
    fireEvent.click(screen.getByRole('link', { name: /Universidad/ }));
    expect(alAbrir).toHaveBeenCalledWith(carpeta);
  });
});

describe('las migas', () => {
  test('cada trozo es un enlace, y el último dice dónde estás', () => {
    render(<Migas carpeta="Universidad/Matricula/2024" />);
    expect(screen.getByRole('link', { name: 'Mi unidad' }).getAttribute('href')).toBe('/archivos/');
    expect(screen.getByRole('link', { name: 'Universidad' }).getAttribute('href')).toBe('/archivos/Universidad');
    expect(screen.getByRole('link', { name: '2024' }).getAttribute('aria-current')).toBe('page');
  });
});

describe('la barra lateral', () => {
  test('dice en qué sección estás', () => {
    render(<BarraLateral vista={{ tipo: 'papelera' }} abierta alElegir={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'Papelera' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Compartidos por mí' }).getAttribute('href')).toBe('/archivos/compartidos');
  });
});

describe('un diálogo', () => {
  test('se cierra con Escape y pulsando fuera, no dentro', () => {
    const alCerrar = vi.fn();
    render(
      <Dialogo titulo="Carpeta nueva" alCerrar={alCerrar}>
        <p>contenido</p>
      </Dialogo>,
    );
    fireEvent.mouseDown(screen.getByText('contenido'));
    expect(alCerrar).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.querySelector('.dialogo-fondo') as Element);
    expect(alCerrar).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(alCerrar).toHaveBeenCalledTimes(2);
  });

  test('tiene su papel y su título, para los lectores de pantalla', () => {
    render(
      <Dialogo titulo="Compartir" alCerrar={vi.fn()}>
        <p>hola</p>
      </Dialogo>,
    );
    const dialogo = screen.getByRole('dialog', { name: 'Compartir' });
    expect(dialogo.getAttribute('aria-modal')).toBe('true');
  });

  test('no deja que el foco se salga, deja el fondo inerte y lo devuelve al abridor al cerrarse', () => {
    // `aria-modal="true"` promete dos cosas: que el fondo no se puede usar y que el foco no se va a ninguna parte.
    // Antes, con Tab se salía a la barra lateral y, al cerrar, el foco acababa en el buscador.
    function ConDialogo() {
      const [abierto, setAbierto] = useState(false);
      return (
        <div class="pagina">
          <button type="button" onClick={() => setAbierto(true)}>
            Compartir
          </button>
          <a href="/archivos/otra">Otra cosa del fondo</a>
          {abierto ? (
            <Dialogo titulo="Compartir «tasa.pdf»" alCerrar={() => setAbierto(false)}>
              <button type="button">Crear el enlace</button>
              <input aria-label="Caduca" />
              <button type="button">Cerrar</button>
            </Dialogo>
          ) : null}
        </div>
      );
    }

    render(<ConDialogo />);
    const abridor = screen.getByRole('button', { name: 'Compartir' }) as HTMLButtonElement;
    abridor.focus();
    fireEvent.click(abridor);

    // El foco empieza dentro, en lo primero que se puede usar, y el fondo queda inerte.
    const primero = screen.getByRole('button', { name: 'Crear el enlace' }) as HTMLButtonElement;
    const ultimo = screen.getByRole('button', { name: 'Cerrar' }) as HTMLButtonElement;
    expect(document.activeElement).toBe(primero);
    expect(abridor.hasAttribute('inert')).toBe(true);
    expect(screen.getByRole('link', { name: 'Otra cosa del fondo' }).hasAttribute('inert')).toBe(true);

    // Tab en el último vuelve al primero; Mayús+Tab en el primero, al último: no hay salida.
    ultimo.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(primero);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(ultimo);

    // Al cerrarse, el foco vuelve al botón que lo abrió y el fondo se puede volver a usar.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(abridor);
    expect(abridor.hasAttribute('inert')).toBe(false);
  });
});

describe('la carpeta nueva', () => {
  test('avisa con el nombre escrito, y no deja crearla vacía', () => {
    const alCrear = vi.fn();
    render(<DialogoCarpeta alCerrar={vi.fn()} alCrear={alCrear} />);
    const boton = screen.getByRole('button', { name: 'Crear' }) as HTMLButtonElement;
    expect(boton.disabled).toBe(true);
    fireEvent.input(screen.getByLabelText('Nombre'), { target: { value: 'Notas' } });
    expect(boton.disabled).toBe(false);
    fireEvent.click(boton);
    expect(alCrear).toHaveBeenCalledWith('Notas');
  });
});

describe('los detalles de un archivo', () => {
  const documento: Documento = {
    id: 'f_7k2m9xqa',
    tipo: 'archivo',
    titulo: 'tasa.pdf',
    ruta: 'Universidad/tasa.pdf',
    tamano: 18_233,
    fecha: '2026-11-19T18:00:00Z',
    sha256: 'a'.repeat(64),
    en_papelera: false,
    ruta_web: '/archivos/Universidad/tasa.pdf',
    cita: '[doc: f_7k2m9xqa · Universidad/tasa.pdf]',
  };
  const usos: Usos = { usos: [], sinMemoria: false };

  test('enseña el ID, la ruta, la cita y deja copiarla', async () => {
    const escrito = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: escrito }, configurable: true });
    render(<Detalles documento={documento} usos={usos} enlaces={[]} />);

    expect(screen.getByText('f_7k2m9xqa')).toBeTruthy();
    expect(screen.getByText('[doc: f_7k2m9xqa · Universidad/tasa.pdf]')).toBeTruthy();
    expect(screen.getByText('Ninguna nota de la memoria lo cita todavía.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Copiar la cita' }));
    await screen.findByText('Copiado');
    expect(escrito).toHaveBeenCalledWith('[doc: f_7k2m9xqa · Universidad/tasa.pdf]');
  });

  test('dice si no se han podido mirar los usos, y los enlaces que tiene', () => {
    const enlace: Enlace = {
      id: 'e_uno',
      tipo: 'descarga',
      documento: documento.id,
      ruta: documento.ruta,
      carpeta: null,
      nombre: null,
      creado: '2026-12-01T10:00:00Z',
      caduca: '2026-12-08T10:00:00Z',
      usos: 1,
      usos_hechos: 0,
      revocado: null,
      usado: null,
      bytes: null,
      caducado: false,
      vivo: true,
    };
    render(<Detalles documento={documento} usos={null} enlaces={[enlace]} />);
    expect(screen.getByText('No se han podido mirar los usos.')).toBeTruthy();
    expect(screen.getByText(/0 de 1 usos/)).toBeTruthy();
  });

  test('enseña los usos que da la memoria, con su nota y su línea (§6)', () => {
    const conUsos: Usos = {
      sinMemoria: false,
      usos: [
        {
          nota: 'temas/universidad.md',
          titulo: 'Universidad',
          linea: 12,
          texto: 'Fuentes: [doc: f_7k2m9xqa · Universidad/tasa.pdf]',
          cita: '[doc: f_7k2m9xqa · Universidad/tasa.pdf]',
        },
      ],
    };
    render(<Detalles documento={documento} usos={conUsos} enlaces={[]} />);
    const linea = screen.getByText((_, elemento) => elemento?.tagName === 'LI' && (elemento.textContent ?? '').includes('temas/universidad.md'));
    expect(linea.textContent).toContain('Universidad');
    expect(linea.textContent).toContain('línea 12');
    expect(linea.textContent).toContain('[doc: f_7k2m9xqa · Universidad/tasa.pdf]');
  });

  test('sin memoria, lo dice en vez de decir que no lo cita nadie', () => {
    render(<Detalles documento={documento} usos={{ usos: [], sinMemoria: true }} enlaces={[]} />);
    expect(screen.getByText(/La memoria no está instalada o no ha contestado/)).toBeTruthy();
    expect(screen.queryByText('Ninguna nota de la memoria lo cita todavía.')).toBeNull();
  });

  test('si el índice aún no calculó el SHA-256, lo dice en vez de enseñar un hueco', () => {
    render(<Detalles documento={{ ...documento, sha256: null }} usos={usos} enlaces={[]} />);
    expect(screen.getByText('Sin calcular todavía.')).toBeTruthy();
    expect(screen.queryByText('a'.repeat(64))).toBeNull();
  });
});

describe('el botón de copiar', () => {
  test('dice que no pudo si el navegador no deja', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          throw new Error('sin permiso');
        },
      },
      configurable: true,
    });
    render(<BotonCopiar texto="algo" que="el enlace" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copiar el enlace' }));
    await screen.findByText('No se pudo copiar');
  });
});

describe('la barra de subidas', () => {
  test('enseña el progreso de cada archivo y deja cancelar el que va', () => {
    const alCancelar = vi.fn();
    render(
      <BarraDeSubidas
        tareas={[
          { clave: 'a', nombre: 'foto.png', carpeta: '', total: 1000, hechos: 500, estado: 'subiendo' },
          { clave: 'b', nombre: 'nota.txt', carpeta: '', total: 10, hechos: 10, estado: 'hecha' },
          { clave: 'c', nombre: 'roto.bin', carpeta: '', total: 10, hechos: 0, estado: 'fallo', error: 'El servidor dijo que no.' },
        ]}
        alCancelar={alCancelar}
        alCerrar={vi.fn()}
      />,
    );
    expect(screen.getByText('foto.png')).toBeTruthy();
    expect(screen.getByText(/500 B de 1000 B/)).toBeTruthy();
    expect(screen.getByText(/El servidor dijo que no\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(alCancelar).toHaveBeenCalledWith('a');
  });

  test('sin nada que subir no hay barra', () => {
    const { container } = render(<BarraDeSubidas tareas={[]} alCancelar={vi.fn()} alCerrar={vi.fn()} />);
    expect(container.querySelector('aside.subidas')).toBeNull();
  });
});

describe('la papelera', () => {
  test('dice qué es, dónde estaba y cuántos días le quedan, y deja recuperarlo', () => {
    const alRecuperar = vi.fn();
    const elemento: ElementoDePapelera = {
      id: 'f_7k2m9xqa',
      ruta: 'Universidad/tasa.pdf',
      tipo: 'archivo',
      nombre: 'tasa.pdf',
      borrado: '2026-12-01T10:00:00Z',
      caduca: '2026-12-31T10:00:00Z',
    };
    render(<ListaDePapelera elementos={[elemento]} dias={() => 30} alRecuperar={alRecuperar} />);
    expect(screen.getByText('Universidad')).toBeTruthy();
    expect(screen.getByText(/30 días/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Recuperar/ }));
    expect(alRecuperar).toHaveBeenCalledWith(elemento);
  });
});

describe('compartir', () => {
  test('crea el enlace, enseña la dirección y deja revocar los que hay', async () => {
    const documento = { id: 'f_7k2m9xqa', titulo: 'tasa.pdf' } as Documento;
    const alCrear = vi.fn(async () => ({ url: 'https://atenea.ejemplo.com/api/v1/archivos/publico/token' }) as unknown as Enlace);
    const alRevocar = vi.fn();
    const enlace: Enlace = {
      id: 'e_uno',
      tipo: 'descarga',
      documento: documento.id,
      ruta: 'Universidad/tasa.pdf',
      carpeta: null,
      nombre: null,
      creado: '2026-12-01T10:00:00Z',
      caduca: '2026-12-08T10:00:00Z',
      usos: 1,
      usos_hechos: 0,
      revocado: null,
      usado: null,
      bytes: null,
      caducado: false,
      vivo: true,
    };
    render(<DialogoCompartir documento={documento} enlaces={[enlace]} alCerrar={vi.fn()} alCrear={alCrear} alRevocar={alRevocar} />);

    fireEvent.click(screen.getByRole('button', { name: 'Crear el enlace' }));
    const campo = (await screen.findByLabelText('El enlace para compartir')) as HTMLInputElement;
    expect(campo.value).toBe('https://atenea.ejemplo.com/api/v1/archivos/publico/token');
    expect(alCrear).toHaveBeenCalledWith(7 * 24 * 3600, 1);

    fireEvent.click(screen.getByRole('button', { name: 'Revocar' }));
    expect(alRevocar).toHaveBeenCalledWith('e_uno');
  });
});

describe('los recientes', () => {
  test('cada documento es un enlace, con dónde está, su tamaño y cuándo cambió', () => {
    render(
      <ListaDeRecientes
        elementos={[
          { ...archivo, id: 'f_7k2m9xqa', titulo: 'tasa.pdf', ruta: 'Universidad/tasa.pdf', tamano: 18_233, fecha: '2026-11-19T18:00:00Z' },
          { ...archivo, id: 'f_3p8n2wqz', titulo: 'lista.md', ruta: 'lista.md', tamano: 42, fecha: '2026-11-20T10:00:00Z' },
        ]}
      />,
    );
    expect(screen.getByRole('link', { name: 'tasa.pdf' }).getAttribute('href')).toBe('/archivos/Universidad/tasa.pdf');
    expect(screen.getByText('Universidad')).toBeTruthy();
    expect(screen.getByText('18 KB')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'lista.md' }).getAttribute('href')).toBe('/archivos/lista.md');
    expect(screen.getByText('Mi unidad')).toBeTruthy();
  });

  test('sin documentos lo dice en vez de una tabla vacía', () => {
    const { container } = render(<ListaDeRecientes elementos={[]} />);
    expect(container.querySelector('tbody tr')).toBeNull();
  });
});
