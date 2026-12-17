// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { useState, type FormEvent } from 'react';
import * as api from '../api';
import { codigoLegible, normalizarCodigoEmparejamiento, validarServidor } from '../formato';
import type { EstadoConexion } from '../tipos';

type Props = {
  conexion: EstadoConexion | null;
  onCambio: (estado: EstadoConexion) => void;
};

export function Emparejamiento({ conexion, onCambio }: Props) {
  const [servidor, setServidor] = useState(conexion?.servidor ?? 'https://atenea.ejemplo.com');
  const [codigo, setCodigo] = useState('');
  const [nombre, setNombre] = useState(conexion?.nombre ?? 'Mi dispositivo');
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    setError(null);
    setAviso(null);
    const falloUrl = validarServidor(servidor);
    if (falloUrl) {
      setError(falloUrl);
      return;
    }
    const normalizado = normalizarCodigoEmparejamiento(codigo);
    if (!normalizado) {
      setError('El código tiene que tener 8 caracteres del alfabeto de Crockford (sin I, L, O ni U).');
      return;
    }
    if (!nombre.trim()) {
      setError('Escribe un nombre para este dispositivo.');
      return;
    }
    setOcupado(true);
    try {
      const estado = await api.emparejar(servidor.trim(), normalizado, nombre.trim());
      onCambio(estado);
      setCodigo('');
      setAviso('Dispositivo emparejado. La clave se ha guardado en este aparato.');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setOcupado(false);
    }
  }

  async function salir() {
    setError(null);
    setAviso(null);
    try {
      await api.cerrarSesion();
      onCambio({ emparejado: false, conectado: false });
      setAviso('Sesión cerrada. La clave de este dispositivo se ha borrado.');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="pantalla emparejamiento">
      <div className="cabecera-pantalla">
        <h1>Emparejar este dispositivo</h1>
        <p className="ayuda">
          Pide en la web de tu instalación un código de 8 caracteres (Añadir dispositivo) y escríbelo
          aquí con la dirección de la API. La clave se guarda solo en este aparato.
        </p>
      </div>

      {conexion?.emparejado && (
        <div className="tarjeta estado-sesion">
          <h2>Dispositivo emparejado</h2>
          <dl className="datos">
            <div>
              <dt>Nombre</dt>
              <dd>{conexion.nombre ?? '—'}</dd>
            </div>
            <div>
              <dt>Servidor</dt>
              <dd>{conexion.servidor ?? '—'}</dd>
            </div>
            <div>
              <dt>Permisos</dt>
              <dd>{conexion.permisos ?? '—'}</dd>
            </div>
            <div>
              <dt>Estado</dt>
              <dd>{conexion.conectado ? 'Conectado' : `Sin conexión${conexion.error ? `: ${conexion.error}` : ''}`}</dd>
            </div>
          </dl>
          <button type="button" className="boton boton-peligro" onClick={() => void salir()}>
            Cerrar sesión en este dispositivo
          </button>
        </div>
      )}

      <form className="tarjeta formulario" onSubmit={(evento) => void enviar(evento)}>
        <label>
          Dirección de la API
          <input
            type="url"
            value={servidor}
            onChange={(e) => setServidor(e.target.value)}
            placeholder="https://atenea.ejemplo.com"
            autoComplete="url"
            required
          />
        </label>
        <label>
          Código de emparejamiento
          <input
            value={codigo}
            onChange={(e) => setCodigo(e.target.value)}
            placeholder="ABCD-2345"
            autoCapitalize="characters"
            autoComplete="one-time-code"
            spellCheck={false}
            required
          />
          {codigo.trim().length > 0 && (
            <span className="pista">
              {normalizarCodigoEmparejamiento(codigo)
                ? `Se enviará como ${codigoLegible(codigo)}`
                : 'Todavía no es un código válido (8 caracteres, sin I, L, O ni U)'}
            </span>
          )}
        </label>
        <label>
          Nombre del dispositivo
          <input
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            placeholder="Portátil, móvil…"
            required
          />
        </label>
        {error && (
          <p className="aviso aviso-error" role="alert">
            {error}
          </p>
        )}
        {aviso && <p className="aviso aviso-ok">{aviso}</p>}
        <button type="submit" className="boton boton-primario" disabled={ocupado}>
          {ocupado ? 'Emparejando…' : 'Emparejar'}
        </button>
      </form>
    </section>
  );
}
