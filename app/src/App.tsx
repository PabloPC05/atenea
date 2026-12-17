// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState } from 'react';
import * as api from './api';
import { Archivos } from './pantallas/Archivos';
import { Correo } from './pantallas/Correo';
import { Emparejamiento } from './pantallas/Emparejamiento';
import { Sincronizacion } from './pantallas/Sincronizacion';
import {
  aplicarTema,
  etiquetaTema,
  guardarTema,
  leerTemaGuardado,
  siguienteTema,
  type Tema,
} from './tema';
import type { EstadoConexion } from './tipos';

type Seccion = 'correo' | 'archivos' | 'sync' | 'emparejar';

const SECCIONES: { id: Seccion; etiqueta: string }[] = [
  { id: 'correo', etiqueta: 'Correo' },
  { id: 'archivos', etiqueta: 'Archivos' },
  { id: 'sync', etiqueta: 'Sincronización' },
  { id: 'emparejar', etiqueta: 'Dispositivo' },
];

export function App() {
  const [seccion, setSeccion] = useState<Seccion>('emparejar');
  const [conexion, setConexion] = useState<EstadoConexion | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tema, setTema] = useState<Tema>(() => leerTemaGuardado());

  useEffect(() => {
    let vivo = true;
    async function cargar() {
      try {
        const estado = await api.estadoConexion();
        if (!vivo) return;
        setConexion(estado);
        setSeccion(estado.emparejado ? 'correo' : 'emparejar');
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
  }, []);

  useEffect(() => {
    aplicarTema(tema);
    guardarTema(tema);
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const alCambiar = () => aplicarTema(tema, document, media.matches);
    media.addEventListener?.('change', alCambiar);
    return () => media.removeEventListener?.('change', alCambiar);
  }, [tema]);

  const emparejado = Boolean(conexion?.emparejado);
  const mostrarEmparejamiento = seccion === 'emparejar' || !emparejado;

  return (
    <div className="app">
      <header className="cabecera">
        <div className="marca">
          <span className="logo" aria-hidden="true">
            Α
          </span>
          <div>
            <strong>Atenea</strong>
            <span className="subtitulo">
              {emparejado ? conexion?.servidor : 'suite autoalojada'}
            </span>
          </div>
        </div>
        <div className="cabecera-derecha">
          {emparejado && (
            <span
              className={`estado-bola ${conexion?.conectado ? 'en-linea' : 'sin-linea'}`}
              title={conexion?.conectado ? 'Conectado' : 'Sin conexión'}
            >
              {conexion?.conectado ? 'En línea' : 'Sin conexión'}
            </span>
          )}
          <button
            type="button"
            className="boton boton-suave"
            onClick={() => setTema(siguienteTema(tema))}
            title="Cambiar tema"
          >
            {etiquetaTema(tema)}
          </button>
        </div>
      </header>

      <nav className="nav" aria-label="Secciones de Atenea">
        {SECCIONES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-item ${seccion === item.id ? 'activo' : ''}`}
            onClick={() => setSeccion(item.id)}
          >
            <span>{item.etiqueta}</span>
          </button>
        ))}
      </nav>

      <main className="contenido">
        {cargando ? (
          <p className="suave">Cargando Atenea…</p>
        ) : (
          <>
            {error && (
              <p className="aviso aviso-error" role="alert">
                {error}
              </p>
            )}
            {mostrarEmparejamiento ? (
              <Emparejamiento conexion={conexion} onCambio={setConexion} />
            ) : seccion === 'correo' ? (
              <Correo />
            ) : seccion === 'archivos' ? (
              <Archivos />
            ) : (
              <Sincronizacion />
            )}
          </>
        )}
      </main>
    </div>
  );
}
