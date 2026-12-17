// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState, type FormEvent } from 'react';
import * as api from '../api';
import { partirLineasIgnorar } from '../formato';
import type {
  AccionSync,
  EjecucionSync,
  PerfilSync,
  PlanSync,
  ResultadoEspacios,
} from '../tipos';

type ResultadoVista = {
  perfilId: string;
  plan?: PlanSync;
  ejecucion?: EjecucionSync;
  error?: string;
};

function descripcionAccion(accion: AccionSync): string {
  const motivo = accion.motivo ? ` — ${accion.motivo}` : '';
  switch (accion.tipo) {
    case 'descargar':
      return `Descargar ${accion.ruta}${motivo}`;
    case 'subir':
      return `Subir ${accion.ruta}${motivo}`;
    case 'conflicto':
      return `Conflicto en ${accion.ruta}${accion.en_git ? ' [dentro de .git]' : ''}${motivo}`;
    case 'crear_carpeta_local':
      return `Crear carpeta local ${accion.ruta}`;
    case 'crear_carpeta_remota':
      return `Crear carpeta remota ${accion.ruta}`;
    default:
      return `${accion.tipo} ${accion.ruta}`;
  }
}

export function Sincronizacion() {
  const [espacios, setEspacios] = useState<ResultadoEspacios | null>(null);
  const [perfiles, setPerfiles] = useState<PerfilSync[]>([]);
  const [nombre, setNombre] = useState('');
  const [espacio, setEspacio] = useState('boveda');
  const [carpeta, setCarpeta] = useState('');
  const [ignorarTexto, setIgnorarTexto] = useState('node_modules\ntarget\n.venv\n/*/codigo/*');
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [resultado, setResultado] = useState<ResultadoVista | null>(null);

  async function cargarPerfiles() {
    try {
      setPerfiles(await api.syncPerfilesListar());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  useEffect(() => {
    let vivo = true;
    async function cargar() {
      try {
        const [listaEspacios] = await Promise.all([
          api.espaciosListar(),
          api.syncPerfilesListar(),
        ]);
        if (!vivo) return;
        setEspacios(listaEspacios);
      } catch (e) {
        if (vivo) setError(e instanceof Error ? e.message : String(e));
      }
      if (vivo) await cargarPerfiles();
    }
    void cargar();
    return () => {
      vivo = false;
    };
  }, []);

  async function guardar(evento: FormEvent) {
    evento.preventDefault();
    setError(null);
    setAviso(null);
    if (!nombre.trim()) {
      setError('Ponle un nombre al perfil.');
      return;
    }
    if (!carpeta.trim()) {
      setError('Escribe la carpeta local que quieres sincronizar en este dispositivo.');
      return;
    }
    setTrabajando(true);
    try {
      const perfil: PerfilSync = {
        ...(editandoId ? { id: editandoId } : {}),
        nombre: nombre.trim(),
        espacio: espacio || 'boveda',
        carpeta: carpeta.trim(),
        ignorar: partirLineasIgnorar(ignorarTexto),
      };
      const guardado = await api.syncPerfilGuardar(perfil);
      setAviso(
        `Perfil «${guardado.perfil.nombre}» guardado${
          guardado.disponible ? ' en este dispositivo y en el servidor' : ' solo en este dispositivo'
        }.${guardado.aviso ? ` ${guardado.aviso}` : ''}`,
      );
      setEditandoId(null);
      setNombre('');
      setCarpeta('');
      await cargarPerfiles();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setTrabajando(false);
    }
  }

  function editar(perfil: PerfilSync) {
    setEditandoId(perfil.id ?? null);
    setNombre(perfil.nombre);
    setEspacio(perfil.espacio || 'boveda');
    setCarpeta(perfil.carpeta);
    setIgnorarTexto(perfil.ignorar.join('\n'));
  }

  async function borrar(id: string) {
    setError(null);
    try {
      await api.syncPerfilBorrar(id);
      if (resultado?.perfilId === id) setResultado(null);
      await cargarPerfiles();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function planificar(perfil: PerfilSync) {
    if (!perfil.id) return;
    setTrabajando(true);
    setError(null);
    setAviso(null);
    try {
      const plan = await api.syncPlanificar(perfil.id);
      setResultado({ perfilId: perfil.id, plan });
    } catch (e) {
      setResultado({
        perfilId: perfil.id,
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setTrabajando(false);
    }
  }

  async function sincronizar(perfil: PerfilSync) {
    if (!perfil.id) return;
    setTrabajando(true);
    setError(null);
    setAviso(null);
    try {
      const ejecucion = await api.syncEjecutar(perfil.id, false);
      setResultado({ perfilId: perfil.id, ejecucion });
    } catch (e) {
      setResultado({
        perfilId: perfil.id,
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setTrabajando(false);
    }
  }

  return (
    <section className="pantalla sincronizacion">
      <div className="cabecera-pantalla">
        <h1>Sincronización</h1>
        <p className="ayuda">
          Configura carpetas locales y reglas de exclusión por espacio en este dispositivo. Se
          sincroniza lo nuevo o modificado en cada lado y, si cambian los dos, se guarda copia de
          conflicto sin destruir datos.
        </p>
      </div>

      {error && (
        <p className="aviso aviso-error" role="alert">
          {error}
        </p>
      )}
      {aviso && <p className="aviso aviso-ok">{aviso}</p>}
      {espacios?.disponible === false && espacios.aviso && (
        <p className="aviso aviso-info">{espacios.aviso}</p>
      )}

      <form className="tarjeta formulario" onSubmit={(e) => void guardar(e)}>
        <h2>{editandoId ? 'Editar perfil' : 'Nuevo perfil de sincronización'}</h2>
        <div className="rejilla-dos">
          <label>
            Nombre
            <input
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              placeholder="Proyectos del portátil"
              required
            />
          </label>
          <label>
            Espacio
            <select value={espacio} onChange={(e) => setEspacio(e.target.value)}>
              <option value="boveda">Bóveda</option>
              {espacios?.disponible &&
                espacios.espacios.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.nombre || e.id}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <label>
          Carpeta local en este dispositivo
          <input
            value={carpeta}
            onChange={(e) => setCarpeta(e.target.value)}
            placeholder="/home/usuario/proyectos o C:\\Usuarios\\…\\proyectos"
            required
          />
        </label>
        <label>
          Reglas de exclusión (una por línea, estilo .stignore)
          <textarea
            rows={5}
            value={ignorarTexto}
            onChange={(e) => setIgnorarTexto(e.target.value)}
            spellCheck={false}
          />
          <span className="pista">
            Ejemplos: <code>node_modules</code>, <code>target</code>, <code>.venv</code> o{' '}
            <code>{'/*/codigo/*'}</code> (ignora el interior de codigo preservando la carpeta).
          </span>
        </label>
        <div className="fila-botones">
          <button type="submit" className="boton boton-primario" disabled={trabajando}>
            {editandoId ? 'Guardar cambios' : 'Guardar perfil'}
          </button>
          {editandoId && (
            <button
              type="button"
              className="boton"
              onClick={() => {
                setEditandoId(null);
                setNombre('');
                setCarpeta('');
              }}
            >
              Cancelar
            </button>
          )}
        </div>
      </form>

      <div className="tarjeta">
        <h2>Perfiles en este dispositivo</h2>
        {perfiles.length === 0 && (
          <p className="suave">Todavía no hay perfiles. Crea uno arriba.</p>
        )}
        <ul className="lista-perfiles">
          {perfiles.map((perfil) => (
            <li key={perfil.id} className="perfil">
              <div>
                <strong>{perfil.nombre}</strong>
                <p className="suave">
                  Espacio: {perfil.espacio} · Carpeta: {perfil.carpeta}
                </p>
                <p className="suave">
                  Excluye: {perfil.ignorar.length === 0 ? 'nada' : perfil.ignorar.join(', ')}
                </p>
              </div>
              <div className="fila-botones">
                <button
                  type="button"
                  className="boton"
                  disabled={trabajando}
                  onClick={() => void planificar(perfil)}
                >
                  Dry-run
                </button>
                <button
                  type="button"
                  className="boton boton-primario"
                  disabled={trabajando}
                  onClick={() => void sincronizar(perfil)}
                >
                  Sincronizar
                </button>
                <button type="button" className="boton" onClick={() => editar(perfil)}>
                  Editar
                </button>
                <button
                  type="button"
                  className="boton boton-peligro"
                  onClick={() => perfil.id && void borrar(perfil.id)}
                >
                  Eliminar
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {resultado && (
        <div className="tarjeta resultado-sync">
          <h2>
            {resultado.ejecucion
              ? 'Resultado de la sincronización'
              : resultado.plan
                ? 'Plan (dry-run)'
                : 'Error'}
          </h2>
          {resultado.error && (
            <p className="aviso aviso-error" role="alert">
              {resultado.error}
            </p>
          )}
          {resultado.plan && (
            <>
              {!resultado.plan.disponible && (
                <p className="aviso aviso-info">
                  {resultado.plan.avisos.join(' ') || 'El servidor no expone este espacio.'}
                </p>
              )}
              {resultado.plan.disponible && (
                <>
                  <p>
                    Acciones: <strong>{resultado.plan.acciones.length}</strong> · Conflictos:{' '}
                    <strong>{resultado.plan.conflictos}</strong>
                    {resultado.plan.conflictos_en_git > 0 && (
                      <span className="aviso-error"> (en .git: {resultado.plan.conflictos_en_git})</span>
                    )}
                    {resultado.plan.ignorados > 0 && <> · Ignorados: {resultado.plan.ignorados}</>}
                  </p>
                  <ul className="lista-acciones">
                    {resultado.plan.acciones.map((accion, indice) => (
                      <li key={`${accion.tipo}-${accion.ruta}-${indice}`}>
                        {descripcionAccion(accion)}
                      </li>
                    ))}
                    {resultado.plan.acciones.length === 0 && (
                      <li className="suave">No hay cambios que hacer.</li>
                    )}
                  </ul>
                </>
              )}
              {resultado.plan.avisos.length > 0 && resultado.plan.disponible && (
                <ul className="avisos-lista">
                  {resultado.plan.avisos.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          {resultado.ejecucion && (
            <>
              <p>
                {resultado.ejecucion.simulado ? 'Simulado' : 'Hecho'}:{' '}
                <strong>{resultado.ejecucion.descargados}</strong> descargas,{' '}
                <strong>{resultado.ejecucion.subidos}</strong> subidas,{' '}
                <strong>{resultado.ejecucion.conflictos.length}</strong> conflictos.
              </p>
              {resultado.ejecucion.conflictos.map((conflicto, i) => (
                <p key={i} className="aviso aviso-info">
                  Conflicto en {conflicto.ruta}
                  {conflicto.en_git ? ' [dentro de .git]' : ''}: {conflicto.motivo}
                  {conflicto.copia ? ` · copia local en ${conflicto.copia}` : ''}
                </p>
              ))}
              {resultado.ejecucion.errores.length > 0 && (
                <ul className="avisos-lista aviso-error">
                  {resultado.ejecucion.errores.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              )}
              {resultado.ejecucion.avisos.length > 0 && (
                <ul className="avisos-lista">
                  {resultado.ejecucion.avisos.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
