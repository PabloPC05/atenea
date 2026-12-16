// Las piezas de la pantalla que no saben nada de la API: la barra lateral, las migas, la lista, la cuadrícula, los
// diálogos, la barra de subidas y el panel de detalles. Se les pasa lo que enseñan y lo que hay que hacer al pulsar.

import type { ComponentChildren, JSX, TargetedMouseEvent } from 'preact';
import { useEffect, useRef } from 'preact/hooks';

import type { Documento, Elemento, ElementoDePapelera, Enlace, Usos } from './api';
import { formatearFecha, formatearFechaHora, formatearTamano, NOMBRE_DEL_TIPO, tipoDeIcono } from './formato';
import { Icono } from './iconos';
import type { Seleccion } from './seleccion';
import { carpetaDe, urlDeCarpeta, urlDeVista, type Vista } from './rutas';

// --- la barra lateral ----------------------------------------------------------------------------------------

type PropsDeBarra = {
  vista: Vista;
  abierta: boolean;
  alElegir: () => void;
};

/** Las secciones de la web: la raíz, lo reciente, lo que se ha compartido y la papelera. */
export function BarraLateral({ vista, abierta, alElegir }: PropsDeBarra) {
  const actual = (destino: Vista): boolean => {
    if (destino.tipo === 'carpeta' && vista.tipo === 'carpeta') return destino.carpeta === vista.carpeta;
    if (destino.tipo === 'ruta') return false;
    return destino.tipo === vista.tipo;
  };

  const enlace = (destino: Vista, texto: string, icono: Parameters<typeof Icono>[0]['tipo']) => {
    const url = destino.tipo === 'carpeta' ? urlDeCarpeta(destino.carpeta) : urlDeVista(destino.tipo as 'recientes' | 'compartidos' | 'papelera');
    return (
      <li>
        <a href={url} aria-current={actual(destino) ? 'page' : undefined} onClick={alElegir}>
          <span class="icono">
            <Icono tipo={icono} />
          </span>
          {texto}
        </a>
      </li>
    );
  };

  return (
    <nav id="barra-lateral" class="barra-lateral" aria-label="Secciones" data-abierta={abierta ? 'si' : 'no'}>
      <ul>
        {enlace({ tipo: 'carpeta', carpeta: '' }, 'Mi unidad', 'carpeta')}
        {enlace({ tipo: 'recientes' }, 'Recientes', 'orden')}
        {enlace({ tipo: 'compartidos' }, 'Compartidos por mí', 'compartir')}
        {enlace({ tipo: 'papelera' }, 'Papelera', 'papelera')}
      </ul>
    </nav>
  );
}

// --- las migas de pan ----------------------------------------------------------------------------------------

/** El camino hasta la carpeta que se está viendo, cada trozo un enlace («Mi unidad › Universidad › 2024»). */
export function Migas({ carpeta }: { carpeta: string }) {
  const trozos = carpeta.split('/').filter((trozo) => trozo.length > 0);
  return (
    <nav class="migas" aria-label="Dónde estás">
      <ol>
        <li>
          <a href={urlDeCarpeta('')}>Mi unidad</a>
        </li>
        {trozos.map((trozo, indice) => {
          const camino = trozos.slice(0, indice + 1).join('/');
          const ultimo = indice === trozos.length - 1;
          return (
            <li>
              <span class="separador-miga" aria-hidden="true">
                ›
              </span>
              <a href={urlDeCarpeta(camino)} aria-current={ultimo ? 'page' : undefined}>
                {trozo}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// --- la lista y la cuadrícula --------------------------------------------------------------------------------

type PropsDeElementos = {
  elementos: readonly Elemento[];
  seleccion: Seleccion;
  alSeleccionar: (elemento: Elemento, evento: TargetedMouseEvent<HTMLElement>) => void;
  alMarcar: (elemento: Elemento, marcado: boolean) => void;
  alAbrir: (elemento: Elemento) => void;
  alOrdenar: (campo: 'nombre' | 'fecha' | 'tamano', sentido: 'asc' | 'desc') => void;
  campo: 'nombre' | 'fecha' | 'tamano';
  sentido: 'asc' | 'desc';
  /** Marca o desmarca todo lo de la carpeta (la casilla de la cabecera). */
  alElegirTodos?: (marcado: boolean) => void;
};

/** La lista: una fila por cosa, con su icono, su tamaño y su fecha; las columnas de tamaño y fecha ordenan. */
export function VistaDeLista({ elementos, seleccion, alSeleccionar, alMarcar, alAbrir, alOrdenar, campo, sentido, alElegirTodos }: PropsDeElementos) {
  const flecha = (columna: 'nombre' | 'fecha' | 'tamano') =>
    campo !== columna ? '' : sentido === 'asc' ? ' ↑' : ' ↓';

  const ordenar = (columna: 'nombre' | 'fecha' | 'tamano') => alOrdenar(columna, campo === columna && sentido === 'asc' ? 'desc' : 'asc');

  const todoElegido = elementos.length > 0 && elementos.every((elemento) => seleccion.claves.includes(elemento.ruta));

  return (
    <table class="tabla">
      <caption class="oculto-visual">Lo que hay en esta carpeta</caption>
      <thead>
        <tr>
          <th class="celda-check">
            <input
              type="checkbox"
              checked={todoElegido}
              aria-label="Elegir todo lo de la carpeta"
              onChange={(evento) => alElegirTodos?.((evento.currentTarget as HTMLInputElement).checked)}
            />
          </th>
          <th>
            <button type="button" onClick={() => ordenar('nombre')} aria-label={`Ordenar por nombre${flecha('nombre')}`}>
              Nombre{flecha('nombre')}
            </button>
          </th>
          <th class="col-tamano">
            <button type="button" onClick={() => ordenar('tamano')} aria-label={`Ordenar por tamaño${flecha('tamano')}`}>
              Tamaño{flecha('tamano')}
            </button>
          </th>
          <th class="col-fecha">
            <button type="button" onClick={() => ordenar('fecha')} aria-label={`Ordenar por fecha${flecha('fecha')}`}>
              Fecha{flecha('fecha')}
            </button>
          </th>
        </tr>
      </thead>
      <tbody>
        {elementos.map((elemento) => {
          const elegida = seleccion.claves.includes(elemento.ruta);
          const tipo = tipoDeIcono(elemento);
          return (
            <tr class={elegida ? 'seleccionada' : undefined} onClick={(evento) => alSeleccionar(elemento, evento)}>
              <td class="celda-check">
                <input
                  type="checkbox"
                  checked={elegida}
                  aria-label={`Elegir ${elemento.titulo}`}
                  onClick={(evento) => evento.stopPropagation()}
                  onChange={(evento) => alMarcar(elemento, (evento.currentTarget as HTMLInputElement).checked)}
                />
              </td>
              <td>
                <span class="celda-nombre">
                  <span class="icono">
                    <Icono tipo={tipo} etiqueta={NOMBRE_DEL_TIPO[tipo]} />
                  </span>
                  <a
                    href={urlDeCarpeta(elemento.ruta)}
                    onClick={(evento) => {
                      // El enlace abre: no tiene que elegir además la fila.
                      evento.preventDefault();
                      evento.stopPropagation();
                      alAbrir(elemento);
                    }}
                  >
                    {elemento.titulo}
                  </a>
                </span>
              </td>
              <td class="col-tamano">{elemento.tipo === 'carpeta' ? '—' : formatearTamano(elemento.tamano)}</td>
              <td class="col-fecha">
                <time datetime={elemento.fecha}>{formatearFecha(elemento.fecha)}</time>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** La cuadrícula: lo mismo, en fichas, para las pantallas estrechas o para quien lo prefiera así. */
export function VistaDeCuadricula({ elementos, seleccion, alSeleccionar, alMarcar, alAbrir }: PropsDeElementos) {
  return (
    <ul class="cuadricula">
      {elementos.map((elemento) => {
        const elegida = seleccion.claves.includes(elemento.ruta);
        const tipo = tipoDeIcono(elemento);
        return (
          <li class={elegida ? 'seleccionada' : undefined} onClick={(evento) => alSeleccionar(elemento, evento)}>
            <input
              class="marca-seleccion"
              type="checkbox"
              checked={elegida}
              aria-label={`Elegir ${elemento.titulo}`}
              onClick={(evento) => evento.stopPropagation()}
              onChange={(evento) => alMarcar(elemento, (evento.currentTarget as HTMLInputElement).checked)}
            />
            <a
              class="ficha"
              href={urlDeCarpeta(elemento.ruta)}
              onClick={(evento) => {
                evento.preventDefault();
                evento.stopPropagation();
                alAbrir(elemento);
              }}
            >
              <span class="icono">
                <Icono tipo={tipo} etiqueta={NOMBRE_DEL_TIPO[tipo]} />
              </span>
              <span class="nombre">{elemento.titulo}</span>
              <span class="pista">{elemento.tipo === 'carpeta' ? 'Carpeta' : formatearTamano(elemento.tamano)}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

// --- los diálogos --------------------------------------------------------------------------------------------

type PropsDeDialogo = { titulo: string; alCerrar: () => void; children: ComponentChildren };

/** Lo que se puede usar con el teclado dentro del diálogo, en el orden en que se llega a ello con Tab. */
const ENFOCABLES = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Un diálogo modal: se cierra con Escape o pulsando fuera, se lleva el foco a lo primero que se pueda usar, no deja que
 * el foco se salga (con `aria-modal="true"` eso está prometido), deja el resto de la página `inert` mientras está
 * abierto y, al cerrarse, devuelve el foco a quien lo abrió.
 */
export function Dialogo({ titulo, alCerrar, children }: PropsDeDialogo) {
  const caja = useRef<HTMLDivElement>(null);
  const identificador = `dialogo-${titulo.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
  // El último `alCerrar`, sin reiniciar el efecto: si no, cada re-render de la app volvería a «abrir» el diálogo (foco
  // al primero) y el abridor que hay que recordar se perdería por el camino.
  const cerrar = useRef(alCerrar);
  cerrar.current = alCerrar;

  useEffect(() => {
    const abridor = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const enfocables = (): HTMLElement[] => [...(caja.current?.querySelectorAll<HTMLElement>(ENFOCABLES) ?? [])].filter((uno) => !uno.hasAttribute('disabled'));

    const alPulsar = (evento: KeyboardEvent) => {
      if (evento.key === 'Escape') {
        evento.stopPropagation();
        cerrar.current();
        return;
      }
      if (evento.key !== 'Tab') return;
      // Tab y Mayús+Tab dan la vuelta dentro del diálogo en vez de salirse al fondo.
      const lista = enfocables();
      if (lista.length === 0) {
        evento.preventDefault();
        return;
      }
      const primero = lista[0] as HTMLElement;
      const ultimo = lista[lista.length - 1] as HTMLElement;
      const dentro = caja.current?.contains(document.activeElement) === true;
      if (evento.shiftKey && (!dentro || document.activeElement === primero)) {
        evento.preventDefault();
        ultimo.focus();
      } else if (!evento.shiftKey && (!dentro || document.activeElement === ultimo)) {
        evento.preventDefault();
        primero.focus();
      }
    };
    document.addEventListener('keydown', alPulsar);

    // El fondo no es del teclado ni de los lectores de pantalla mientras el diálogo está abierto.
    const inertes: HTMLElement[] = [];
    for (let nodo = caja.current?.parentElement ?? null; nodo !== null && nodo.parentElement !== null && nodo.parentElement !== document.body; nodo = nodo.parentElement) {
      for (const hermano of nodo.parentElement.children) {
        if (hermano === nodo || !(hermano instanceof HTMLElement)) continue;
        hermano.setAttribute('inert', '');
        inertes.push(hermano);
      }
    }

    enfocables()[0]?.focus();

    return () => {
      document.removeEventListener('keydown', alPulsar);
      for (const inerte of inertes) inerte.removeAttribute('inert');
      // El foco vuelve a donde estaba: si no, se queda en el fondo (y con lector de pantalla, en ninguna parte).
      if (abridor !== null && abridor !== document.body && abridor.isConnected) abridor.focus();
    };
  }, []);

  return (
    <div
      class="dialogo-fondo"
      onMouseDown={(evento) => {
        if (evento.target === evento.currentTarget) alCerrar();
      }}
    >
      <div class="dialogo" role="dialog" aria-modal="true" aria-labelledby={identificador} ref={caja}>
        <h2 id={identificador}>{titulo}</h2>
        {children}
      </div>
    </div>
  );
}

// --- la barra de subidas -------------------------------------------------------------------------------------

export type TareaDeSubida = {
  clave: string;
  nombre: string;
  carpeta: string;
  total: number;
  hechos: number;
  estado: 'esperando' | 'subiendo' | 'hecha' | 'cancelada' | 'fallo';
  error?: string;
};

const ESTADOS: Record<TareaDeSubida['estado'], string> = {
  esperando: 'en cola',
  subiendo: 'subiendo',
  hecha: 'subida',
  cancelada: 'cancelada',
  fallo: 'no se pudo',
};

/** Lo que está subiendo, con su progreso y su botón de cancelar. */
export function BarraDeSubidas({ tareas, alCancelar, alCerrar }: { tareas: TareaDeSubida[]; alCancelar: (clave: string) => void; alCerrar: () => void }) {
  if (tareas.length === 0) return null;
  return (
    <aside class="subidas" aria-label="Subidas">
      <h2>Subidas</h2>
      <ul>
        {tareas.map((tarea) => {
          const parte = tarea.total > 0 ? Math.round((tarea.hechos / tarea.total) * 100) : tarea.estado === 'hecha' ? 100 : 0;
          return (
            <li>
              <span class="nombre-subida" title={`${tarea.carpeta}/${tarea.nombre}`}>
                {tarea.nombre}
              </span>
              {tarea.estado === 'subiendo' || tarea.estado === 'esperando' ? (
                <button type="button" onClick={() => alCancelar(tarea.clave)}>
                  Cancelar
                </button>
              ) : (
                <span class="estado-subida">{ESTADOS[tarea.estado]}</span>
              )}
              <span class="progreso" aria-hidden="true">
                <span style={{ width: `${parte}%` }} />
              </span>
              <span class="estado-subida">
                {tarea.estado === 'fallo' ? tarea.error ?? ESTADOS.fallo : `${formatearTamano(tarea.hechos)} de ${formatearTamano(tarea.total)} · ${ESTADOS[tarea.estado]}`}
              </span>
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={alCerrar}>
        Cerrar
      </button>
    </aside>
  );
}

// --- los detalles de un archivo ------------------------------------------------------------------------------

/** Copia un texto al portapapeles y lo dice un momento. */
export function BotonCopiar({ texto, que }: { texto: string; que: string }) {
  const estado = useRef<HTMLSpanElement>(null);

  const copiar = async (evento: TargetedMouseEvent<HTMLButtonElement>) => {
    evento.stopPropagation();
    try {
      await navigator.clipboard.writeText(texto);
      if (estado.current) estado.current.textContent = 'Copiado';
    } catch {
      if (estado.current) estado.current.textContent = 'No se pudo copiar';
    }
    setTimeout(() => {
      if (estado.current) estado.current.textContent = '';
    }, 2000);
  };

  return (
    <>
      <button type="button" onClick={copiar}>
        Copiar {que}
      </button>{' '}
      <span class="pista" role="status" ref={estado}></span>
    </>
  );
}

/** Todo lo que se sabe de un documento: su ID, su ruta, su tamaño, sus fechas, su cita y sus usos (§6). */
export function Detalles({ documento, usos, enlaces }: { documento: Documento; usos: Usos | null; enlaces: Enlace[] }) {
  return (
    <section class="detalles" aria-label="Detalles del archivo">
      <h2>Detalles</h2>
      <dl>
        <dt>Nombre</dt>
        <dd>{documento.titulo}</dd>
        <dt>Ruta</dt>
        <dd>
          <a href={urlDeCarpeta(carpetaDe(documento.ruta))}>{carpetaDe(documento.ruta) || 'Mi unidad'}</a> / {documento.titulo}
        </dd>
        <dt>ID</dt>
        <dd>
          <code>{documento.id}</code>
        </dd>
        <dt>Tamaño</dt>
        <dd>{formatearTamano(documento.tamano)}</dd>
        <dt>Fecha</dt>
        <dd>{formatearFechaHora(documento.fecha)}</dd>
        <dt>Cita</dt>
        <dd>
          <span class="cita">
            <code>{documento.cita}</code>
            <BotonCopiar texto={documento.cita} que="la cita" />
          </span>
        </dd>
        <dt>SHA-256</dt>
        <dd>
          {documento.sha256 === null || documento.sha256 === '' ? (
            <span class="pista">Sin calcular todavía.</span>
          ) : (
            <code>{documento.sha256}</code>
          )}
        </dd>
      </dl>

      <h2>Usos</h2>
      {usos === null ? (
        <p class="pista">No se han podido mirar los usos.</p>
      ) : usos.sinMemoria ? (
        <p class="pista">La memoria no está instalada o no ha contestado, así que no se sabe qué notas lo citan.</p>
      ) : usos.usos.length === 0 ? (
        <p class="pista">Ninguna nota de la memoria lo cita todavía.</p>
      ) : (
        <ul class="usos">
          {usos.usos.map((uso) => (
            <li key={`${uso.nota}:${uso.linea}`}>
              <strong>{uso.titulo || uso.nota}</strong> ({uso.nota}, línea {uso.linea}): <code>{uso.cita}</code>
            </li>
          ))}
        </ul>
      )}

      <h2>Enlaces de este archivo</h2>
      {enlaces.length === 0 ? (
        <p class="pista">Ninguno activo. Los que se creen aquí se pueden revocar cuando se quiera.</p>
      ) : (
        <ul>
          {enlaces.map((enlace) => (
            <li key={enlace.id}>
              {enlace.vivo ? 'Vale' : enlace.revocado !== null ? 'Revocado' : enlace.caducado ? 'Caducado' : 'Gastado'} hasta el{' '}
              {formatearFecha(enlace.caduca)} · {enlace.usos_hechos} de {enlace.usos} usos
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// --- los recientes ------------------------------------------------------------------------------------------

/** Lo último que se ha tocado en cualquier carpeta: un enlace por documento, con dónde está y cuándo cambió. */
export function ListaDeRecientes({ elementos }: { elementos: readonly Elemento[] }) {
  return (
    <table class="tabla">
      <caption class="oculto-visual">Lo último que se ha tocado</caption>
      <thead>
        <tr>
          <th>Nombre</th>
          <th>Dónde está</th>
          <th class="col-tamano">Tamaño</th>
          <th class="col-fecha">Fecha</th>
        </tr>
      </thead>
      <tbody>
        {elementos.map((elemento) => {
          const tipo = tipoDeIcono(elemento);
          return (
            <tr key={elemento.ruta}>
              <td>
                <span class="celda-nombre">
                  <span class="icono">
                    <Icono tipo={tipo} etiqueta={NOMBRE_DEL_TIPO[tipo]} />
                  </span>
                  <a href={urlDeCarpeta(elemento.ruta)}>{elemento.titulo}</a>
                </span>
              </td>
              <td>{carpetaDe(elemento.ruta) || 'Mi unidad'}</td>
              <td class="col-tamano">{formatearTamano(elemento.tamano)}</td>
              <td class="col-fecha">
                <time datetime={elemento.fecha}>{formatearFechaHora(elemento.fecha)}</time>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// --- la papelera ---------------------------------------------------------------------------------------------

/** Lo que hay en la papelera: qué es, dónde estaba y cuántos días le quedan antes de purgarse. */
export function ListaDePapelera({
  elementos,
  dias,
  alRecuperar,
}: {
  elementos: readonly ElementoDePapelera[];
  dias: (caduca: string) => number;
  alRecuperar: (elemento: ElementoDePapelera) => void;
}) {
  return (
    <table class="tabla">
      <caption class="oculto-visual">Lo que hay en la papelera</caption>
      <thead>
        <tr>
          <th>Nombre</th>
          <th>Dónde estaba</th>
          <th class="col-fecha">Se purga</th>
          <th>
            <span class="oculto-visual">Acciones</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {elementos.map((elemento) => (
          <tr>
            <td>
              <span class="celda-nombre">
                <span class="icono">
                  <Icono tipo={tipoDeIcono({ tipo: elemento.tipo === 'carpeta' ? 'carpeta' : 'archivo', titulo: elemento.nombre })} />
                </span>
                {elemento.nombre}
              </span>
            </td>
            <td>{carpetaDe(elemento.ruta) || 'Mi unidad'}</td>
            <td class="col-fecha">
              <time datetime={elemento.caduca}>{formatearFecha(elemento.caduca)}</time> ({dias(elemento.caduca)} días)
            </td>
            <td>
              <button type="button" onClick={() => alRecuperar(elemento)}>
                <span class="icono">
                  <Icono tipo="recuperar" />
                </span>{' '}
                Recuperar
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
