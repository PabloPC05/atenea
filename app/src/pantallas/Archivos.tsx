// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import * as api from '../api';
import { entradasDeManifiesto } from '../archivos';
import {
  archivoABase64,
  descargarBase64,
  formatearFecha,
  formatearTamano,
  unirRuta,
} from '../formato';
import type { ElementoArchivo, RespuestaManifiesto, ResultadoEspacios } from '../tipos';

type Modo = 'boveda' | 'espacio';

export function Archivos() {
  const [modo, setModo] = useState<Modo>('boveda');
  const [espacios, setEspacios] = useState<ResultadoEspacios | null>(null);
  const [espacioId, setEspacioId] = useState('');
  const [carpeta, setCarpeta] = useState('');
  const [elementos, setElementos] = useState<ElementoArchivo[]>([]);
  const [manifiesto, setManifiesto] = useState<RespuestaManifiesto | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [nuevaCarpeta, setNuevaCarpeta] = useState('');
  const [recarga, setRecarga] = useState(0);

  const espacioParam = modo === 'boveda' ? undefined : espacioId || undefined;

  useEffect(() => {
    let vivo = true;
    async function cargar() {
      try {
        const resultado = await api.espaciosListar();
        if (!vivo) return;
        setEspacios(resultado);
        if (resultado.disponible && resultado.espacios.length > 0) {
          setEspacioId((actual) => actual || resultado.espacios[0].id);
        }
      } catch (e) {
        if (vivo) setEspacios({ disponible: false, espacios: [], aviso: e instanceof Error ? e.message : String(e) });
      }
    }
    void cargar();
    return () => {
      vivo = false;
    };
  }, []);

  useEffect(() => {
    let vivo = true;
    async function cargar() {
      setCargando(true);
      setError(null);
      try {
        if (modo === 'boveda') {
          const listado = await api.archivosListar({ carpeta, limite: 200 });
          if (vivo) {
            setElementos(listado.elementos);
            setManifiesto(null);
          }
        } else if (espacioId) {
          try {
            const listado = await api.archivosListar({
              carpeta,
              limite: 200,
              espacio: espacioId,
            });
            if (vivo) {
              setElementos(listado.elementos);
              setManifiesto(null);
            }
          } catch (errorListar) {
            // Servidor anterior sin `/espacios/:id/listar`: se cae al manifiesto si lo expone.
            try {
              const respuesta = await api.espaciosManifiesto(espacioId);
              if (vivo) {
                setManifiesto(respuesta);
                if (respuesta.disponible) {
                  setElementos(entradasDeManifiesto(respuesta.manifiesto.elementos, carpeta));
                } else {
                  setElementos([]);
                  if (respuesta.aviso) setAviso(respuesta.aviso);
                  else throw errorListar;
                }
              }
            } catch (errorManifiesto) {
              if (vivo) {
                setElementos([]);
                setError(
                  errorManifiesto instanceof Error
                    ? errorManifiesto.message
                    : String(errorManifiesto),
                );
              }
            }
          }
        } else {
          if (vivo) {
            setElementos([]);
            setManifiesto(null);
          }
        }
      } catch (e) {
        if (vivo) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (vivo) setCargando(false);
      }
    }
    void cargar();
    return () => {
      vivo = false;
    };
  }, [modo, espacioId, carpeta, recarga]);

  const migas = useMemo(() => {
    if (!carpeta) return [] as { nombre: string; ruta: string }[];
    const segmentos = carpeta.split('/');
    return segmentos.map((segmento, indice) => ({
      nombre: segmento,
      ruta: segmentos.slice(0, indice + 1).join('/'),
    }));
  }, [carpeta]);

  function recargar() {
    setRecarga((n) => n + 1);
  }

  function elegirModo(nuevo: Modo) {
    setModo(nuevo);
    setCarpeta('');
    setAviso(null);
    setError(null);
  }

  async function subirArchivo(evento: ChangeEvent<HTMLInputElement>) {
    const archivo = evento.target.files?.[0];
    evento.target.value = '';
    if (!archivo) return;
    setError(null);
    setAviso(null);
    try {
      const datos = await archivoABase64(archivo);
      const resultado = await api.archivosSubir({
        carpeta,
        nombre: archivo.name,
        datos,
        espacio: espacioParam ?? null,
      });
      setAviso(`Subido: ${resultado.ruta || archivo.name}`);
      recargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function crearCarpeta() {
    const nombre = nuevaCarpeta.trim();
    if (!nombre) return;
    setError(null);
    setAviso(null);
    try {
      const ruta = await api.archivosCrearCarpeta({
        carpeta,
        nombre,
        espacio: espacioParam ?? null,
      });
      setAviso(`Carpeta creada: ${ruta}`);
      setNuevaCarpeta('');
      recargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function descargar(elemento: ElementoArchivo) {
    setError(null);
    setAviso(null);
    try {
      const descarga = await api.archivosDescargar({
        id: elemento.id ?? null,
        ruta: elemento.ruta,
        espacio: espacioParam ?? null,
      });
      descargarBase64(descarga.nombre || elemento.titulo, descarga.tipo, descarga.base64);
      setAviso(`Descargado: ${descarga.nombre}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function compartir(elemento: ElementoArchivo) {
    setError(null);
    setAviso(null);
    try {
      const enlace = await api.archivosCompartir({
        id: elemento.id ?? null,
        ruta: elemento.ruta,
        espacio: espacioParam ?? null,
      });
      setAviso(
        `Enlace compartido: ${enlace.url ?? enlace.id} (caduca ${formatearFecha(enlace.caduca)})`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function borrar(elemento: ElementoArchivo) {
    setError(null);
    setAviso(null);
    try {
      await api.archivosBorrar({
        id: elemento.id ?? null,
        ruta: elemento.ruta,
        espacio: espacioParam ?? null,
      });
      setAviso(`Enviado a la papelera: ${elemento.ruta}`);
      recargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function mover(elemento: ElementoArchivo) {
    const destino = window.prompt(
      `Carpeta de destino para «${elemento.titulo}» (vacío para la raíz):`,
      carpeta,
    );
    if (destino === null) return;
    setError(null);
    setAviso(null);
    try {
      await api.archivosMover({
        id: elemento.id ?? null,
        ruta: elemento.ruta,
        carpeta: destino.trim(),
        espacio: espacioParam ?? null,
      });
      setAviso(`Movido: ${elemento.titulo} a ${destino.trim() || 'la raíz'}`);
      recargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const avisoEspacios = espacios?.disponible === false ? espacios.aviso : null;
  const manifiestoNoDisponible =
    modo === 'espacio' && manifiesto && !manifiesto.disponible ? manifiesto.aviso : null;

  return (
    <section className="pantalla archivos">
      <div className="cabecera-pantalla con-acciones">
        <div>
          <h1>Archivos y Espacios</h1>
          <p className="ayuda">
            Tu bóveda personal y los espacios compartidos, con navegación por carpetas.
          </p>
        </div>
        <label className="boton boton-primario subir">
          Subir archivo
          <input type="file" onChange={(e) => void subirArchivo(e)} />
        </label>
      </div>

      <div className="selector-modos" role="tablist" aria-label="Bóveda o espacios">
        <button
          type="button"
          role="tab"
          aria-selected={modo === 'boveda'}
          className={`pestana ${modo === 'boveda' ? 'activa' : ''}`}
          onClick={() => elegirModo('boveda')}
        >
          Bóveda
        </button>
        {espacios?.disponible &&
          espacios.espacios.map((espacio) => (
            <button
              key={espacio.id}
              type="button"
              role="tab"
              aria-selected={modo === 'espacio' && espacioId === espacio.id}
              className={`pestana ${modo === 'espacio' && espacioId === espacio.id ? 'activa' : ''}`}
              onClick={() => {
                setModo('espacio');
                setEspacioId(espacio.id);
                setCarpeta('');
              }}
            >
              {espacio.nombre || espacio.id}
            </button>
          ))}
        {espacios?.disponible &&
          espacios.espacios.length === 0 && (
            <span className="suave">No hay espacios en este servidor.</span>
          )}
      </div>

      {avisoEspacios && (
        <p className="aviso aviso-info">
          {avisoEspacios} (se muestra solo la Bóveda)
        </p>
      )}
      {manifiestoNoDisponible && <p className="aviso aviso-info">{manifiestoNoDisponible}</p>}
      {error && (
        <p className="aviso aviso-error" role="alert">
          {error}
        </p>
      )}
      {aviso && <p className="aviso aviso-ok">{aviso}</p>}

      <div className="barra-ruta">
        <button type="button" className="miga" onClick={() => setCarpeta('')}>
          {modo === 'boveda' ? 'Bóveda' : espacios?.espacios.find((e) => e.id === espacioId)?.nombre || espacioId || 'Espacio'}
        </button>
        {migas.map((miga) => (
          <span key={miga.ruta} className="miga-bloque">
            <span className="separador">/</span>
            <button type="button" className="miga" onClick={() => setCarpeta(miga.ruta)}>
              {miga.nombre}
            </button>
          </span>
        ))}
      </div>

      <div className="herramientas-archivos">
        <input
          value={nuevaCarpeta}
          onChange={(e) => setNuevaCarpeta(e.target.value)}
          placeholder="Nombre de carpeta nueva"
          aria-label="Nombre de carpeta nueva"
        />
        <button type="button" className="boton" onClick={() => void crearCarpeta()}>
          Crear carpeta
        </button>
      </div>

      <div className="tabla-envoltura">
        <table className="tabla-archivos">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Tipo</th>
              <th>Tamaño</th>
              <th>Fecha</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {cargando && (
              <tr>
                <td colSpan={5} className="suave">
                  Cargando…
                </td>
              </tr>
            )}
            {!cargando && elementos.length === 0 && (
              <tr>
                <td colSpan={5} className="suave">
                  Esta carpeta está vacía.
                </td>
              </tr>
            )}
            {elementos.map((elemento) => (
              <tr key={elemento.ruta}>
                <td>
                  {elemento.tipo === 'carpeta' ? (
                    <button
                      type="button"
                      className="enlace-carpeta"
                      onClick={() => setCarpeta(elemento.ruta)}
                    >
                      {elemento.titulo}
                    </button>
                  ) : (
                    <span>{elemento.titulo}</span>
                  )}
                </td>
                <td>{elemento.tipo}</td>
                <td>{formatearTamano(elemento.tamano)}</td>
                <td>{formatearFecha(elemento.fecha)}</td>
                <td className="acciones-fila">
                  {elemento.tipo === 'archivo' && (
                    <>
                      <button type="button" className="boton boton-pequeno" onClick={() => void descargar(elemento)}>
                        Descargar
                      </button>
                      <button type="button" className="boton boton-pequeno" onClick={() => void compartir(elemento)}>
                        Compartir
                      </button>
                      <button type="button" className="boton boton-pequeno" onClick={() => void mover(elemento)}>
                        Mover
                      </button>
                    </>
                  )}
                  <button type="button" className="boton boton-pequeno boton-peligro" onClick={() => void borrar(elemento)}>
                    Borrar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {modo === 'boveda' && (
        <p className="suave pista">
          Ruta actual: {carpeta ? unirRuta(carpeta, '…') : 'raíz de la Bóveda'}
        </p>
      )}
    </section>
  );
}
