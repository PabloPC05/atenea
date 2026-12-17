// La vista de un espacio de trabajo: explorar, descargar, subir y crear carpetas dentro de una raíz adicional. La
// bóveda principal sigue teniendo su propia vista de siempre; esta se enseña solo cuando se elige otro espacio.

import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';

import {
  crearCarpetaEnEspacio,
  FalloApi,
  listarEspacio,
  subirAEspacio,
  urlDeDescargaDeEspacio,
  type Espacio,
  type ListadoDeEspacio,
} from './api';
import { formatearFecha, formatearTamano, tipoDeIcono } from './formato';
import { Icono } from './iconos';
import { Dialogo } from './piezas';
import { ir, urlDeEspacio } from './rutas';

function mensajeDe(error: unknown): string {
  if (error instanceof FalloApi) return error.message;
  if (error instanceof Error) return error.message;
  return 'Ha pasado algo que no se esperaba.';
}

const unir = (carpeta: string, nombre: string): string => (carpeta === '' ? nombre : `${carpeta}/${nombre}`);

export function SelectorDeEspacio({
  espacios,
  actual,
  alCambiar,
}: {
  espacios: readonly Espacio[];
  actual: string;
  alCambiar: (id: string) => void;
}): JSX.Element | null {
  // Con solo la bóveda configurada no se enseña nada: la web queda exactamente como siempre.
  if (espacios.length <= 1) return null;
  return (
    <label class="selector-espacio">
      <span class="oculto-visual">Espacio de trabajo</span>
      <select
        aria-label="Espacio de trabajo"
        value={actual === '' ? 'boveda' : actual}
        onChange={(evento) => alCambiar((evento.currentTarget as HTMLSelectElement).value)}
      >
        {espacios.map((espacio) => (
          <option value={espacio.id}>{espacio.nombre}</option>
        ))}
      </select>
    </label>
  );
}

export function VistaDeEspacio({
  espacioId,
  espacio,
  ruta,
}: {
  espacioId: string;
  espacio: Espacio | null;
  ruta: string;
}) {
  const [listado, setListado] = useState<ListadoDeEspacio | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [subiendo, setSubiendo] = useState(false);
  const [dialogoCarpeta, setDialogoCarpeta] = useState(false);
  const [nombreCarpeta, setNombreCarpeta] = useState('');
  const entradaArchivos = useRef<HTMLInputElement>(null);
  const soloLectura = espacio?.soloLectura === true;

  const cargar = useCallback(async (): Promise<void> => {
    setCargando(true);
    setError(null);
    try {
      setListado(await listarEspacio(espacioId, ruta));
    } catch (fallo) {
      setListado(null);
      setError(mensajeDe(fallo));
    } finally {
      setCargando(false);
    }
  }, [espacioId, ruta]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const navegar = (destino: string): void => {
    ir(urlDeEspacio(espacioId, destino));
  };

  const subir = async (archivos: FileList | null): Promise<void> => {
    if (!archivos || archivos.length === 0) return;
    setSubiendo(true);
    setError(null);
    setAviso(null);
    try {
      for (const archivo of Array.from(archivos)) {
        await subirAEspacio(espacioId, unir(ruta, archivo.name), archivo);
      }
      setAviso(`Subido${archivos.length === 1 ? '' : `s ${archivos.length} archivos`}.`);
      await cargar();
    } catch (fallo) {
      setError(mensajeDe(fallo));
    } finally {
      setSubiendo(false);
    }
  };

  const crearCarpeta = async (): Promise<void> => {
    const limpio = nombreCarpeta.trim();
    if (limpio === '') return;
    setError(null);
    try {
      await crearCarpetaEnEspacio(espacioId, unir(ruta, limpio));
      setDialogoCarpeta(false);
      setNombreCarpeta('');
      setAviso(`Carpeta «${limpio}» creada.`);
      await cargar();
    } catch (fallo) {
      setError(mensajeDe(fallo));
    }
  };

  const trozos = ruta.split('/').filter(Boolean);
  const titulo = espacio?.nombre ?? espacioId;

  return (
    <>
      <nav class="migas" aria-label="Dónde estás">
        <ol>
          <li>
            <a
              href={urlDeEspacio(espacioId, '')}
              onClick={(evento) => {
                evento.preventDefault();
                navegar('');
              }}
            >
              {titulo}
            </a>
          </li>
          {trozos.map((trozo, indice) => {
            const camino = trozos.slice(0, indice + 1).join('/');
            const ultimo = indice === trozos.length - 1;
            return (
              <li>
                <span class="separador-miga" aria-hidden="true">
                  ›
                </span>
                <a
                  href={urlDeEspacio(espacioId, camino)}
                  aria-current={ultimo ? 'page' : undefined}
                  onClick={(evento) => {
                    evento.preventDefault();
                    navegar(camino);
                  }}
                >
                  {trozo}
                </a>
              </li>
            );
          })}
        </ol>
      </nav>
      <h1>{trozos[trozos.length - 1] ?? titulo}</h1>
      <p class="pista">
        Espacio «{titulo}»{soloLectura ? ' · solo lectura' : ''}
      </p>
      {error !== null ? (
        <p class="aviso" role="alert">
          {error}
        </p>
      ) : null}
      {aviso !== null ? (
        <p class="nota" role="status">
          {aviso}
        </p>
      ) : null}
      {!soloLectura ? (
        <div class="acciones">
          <button type="button" class="boton-principal" disabled={subiendo} onClick={() => entradaArchivos.current?.click()}>
            <span class="icono">
              <Icono tipo="subir" />
            </span>{' '}
            {subiendo ? 'Subiendo…' : 'Subir'}
          </button>
          <button type="button" onClick={() => setDialogoCarpeta(true)}>
            <span class="icono">
              <Icono tipo="carpeta-nueva" />
            </span>{' '}
            Carpeta nueva
          </button>
          <input
            ref={entradaArchivos}
            type="file"
            multiple
            class="oculto-visual"
            aria-label="Archivos para subir al espacio"
            onChange={(evento) => {
              const entrada = evento.currentTarget as HTMLInputElement;
              void subir(entrada.files);
              entrada.value = '';
            }}
          />
        </div>
      ) : null}
      {cargando ? (
        <p class="cargando">Cargando…</p>
      ) : listado === null ? null : listado.entradas.length === 0 ? (
        <p class="vacio">Esta carpeta está vacía.</p>
      ) : (
        <table class="tabla">
          <caption class="oculto-visual">Lo que hay en esta carpeta del espacio</caption>
          <thead>
            <tr>
              <th>Nombre</th>
              <th class="col-tamano">Tamaño</th>
              <th class="col-fecha">Modificado</th>
            </tr>
          </thead>
          <tbody>
            {listado.entradas.map((entrada) => {
              const tipo = tipoDeIcono({ tipo: 'archivo', titulo: entrada.nombre });
              return (
                <tr key={entrada.ruta}>
                  <td>
                    <span class="celda-nombre">
                      <span class="icono">
                        <Icono tipo={entrada.tipo === 'carpeta' ? 'carpeta' : tipo} />
                      </span>
                      {entrada.tipo === 'carpeta' ? (
                        <a
                          href={urlDeEspacio(espacioId, entrada.ruta)}
                          onClick={(evento) => {
                            evento.preventDefault();
                            navegar(entrada.ruta);
                          }}
                        >
                          {entrada.nombre}
                        </a>
                      ) : (
                        <a href={urlDeDescargaDeEspacio(espacioId, entrada.ruta)} download={entrada.nombre}>
                          {entrada.nombre}
                        </a>
                      )}
                    </span>
                  </td>
                  <td class="col-tamano">{entrada.tipo === 'carpeta' ? '—' : formatearTamano(entrada.tamano)}</td>
                  <td class="col-fecha">
                    <time datetime={entrada.modificado}>{formatearFecha(entrada.modificado)}</time>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {dialogoCarpeta ? (
        <Dialogo titulo="Carpeta nueva" alCerrar={() => setDialogoCarpeta(false)}>
          <form
            onSubmit={(evento) => {
              evento.preventDefault();
              void crearCarpeta();
            }}
          >
            <label for="nombre-carpeta-espacio">Nombre</label>
            <input
              id="nombre-carpeta-espacio"
              type="text"
              value={nombreCarpeta}
              onInput={(evento) => setNombreCarpeta((evento.currentTarget as HTMLInputElement).value)}
              required
            />
            <div class="botones">
              <button type="button" onClick={() => setDialogoCarpeta(false)}>
                Cancelar
              </button>
              <button type="submit" class="boton-principal" disabled={nombreCarpeta.trim() === ''}>
                Crear
              </button>
            </div>
          </form>
        </Dialogo>
      ) : null}
    </>
  );
}
