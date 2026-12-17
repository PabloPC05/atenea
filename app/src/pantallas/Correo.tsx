// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState, type FormEvent } from 'react';
import * as api from '../api';
import { formatearFecha } from '../formato';
import type {
  CarpetasCuenta,
  Correo,
  CorreoResumen,
  CuentaCorreo,
} from '../tipos';

export function Correo() {
  const [cuentas, setCuentas] = useState<CuentaCorreo[]>([]);
  const [carpetas, setCarpetas] = useState<CarpetasCuenta[]>([]);
  const [cuenta, setCuenta] = useState('');
  const [carpeta, setCarpeta] = useState('');
  const [filtro, setFiltro] = useState('');
  const [correos, setCorreos] = useState<CorreoResumen[]>([]);
  const [seleccionado, setSeleccionado] = useState<Correo | null>(null);
  const [vistaHtml, setVistaHtml] = useState(false);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const [redactar, setRedactar] = useState(false);
  const [nuevo, setNuevo] = useState({ para: '', asunto: '', texto: '', cc: '', cco: '' });
  const [respondiendo, setRespondiendo] = useState(false);
  const [respuestaTexto, setRespuestaTexto] = useState('');

  useEffect(() => {
    let vivo = true;
    async function cargar() {
      try {
        const [listaCuentas, listaCarpetas] = await Promise.all([
          api.correoCuentas(),
          api.correoCarpetas(null),
        ]);
        if (!vivo) return;
        setCuentas(listaCuentas);
        setCarpetas(listaCarpetas);
        if (listaCuentas.length > 0) setCuenta(listaCuentas[0].correo);
        setError(null);
      } catch (e) {
        if (vivo) setError(e instanceof Error ? e.message : String(e));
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
      try {
        const lista = await api.correoListar({
          cuenta: cuenta || null,
          carpeta: carpeta || null,
          q: filtro.trim() || null,
          limite: 50,
        });
        if (!vivo) return;
        setCorreos(lista.correos);
        setError(null);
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
  }, [cuenta, carpeta, filtro]);

  const carpetasDeLaCuenta =
    carpetas.find((c) => c.cuenta === cuenta)?.carpetas ??
    carpetas[0]?.carpetas ??
    [];

  async function abrir(resumen: CorreoResumen) {
    setError(null);
    try {
      const completo = await api.correoLeer(resumen.id, {
        cuenta: resumen.cuenta,
        copia: resumen.copia,
        marcarLeido: true,
      });
      setSeleccionado(completo);
      setVistaHtml(false);
      setRespondiendo(false);
      setRespuestaTexto('');
      setCorreos((lista) =>
        lista.map((c) => (c.id === resumen.id ? { ...c, leido: true } : c)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function recargar() {
    try {
      const lista = await api.correoListar({
        cuenta: cuenta || null,
        carpeta: carpeta || null,
        q: filtro.trim() || null,
        limite: 50,
      });
      setCorreos(lista.correos);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function borrarSeleccionado() {
    if (!seleccionado) return;
    setError(null);
    try {
      await api.correoBorrar({
        ids: [seleccionado.id],
        cuenta: seleccionado.cuenta || cuenta || null,
        copia: seleccionado.copia ?? null,
      });
      setSeleccionado(null);
      setAviso('Correo movido a la papelera.');
      await recargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function alternarDestacado() {
    if (!seleccionado) return;
    setError(null);
    try {
      await api.correoMarcar({
        ids: [seleccionado.id],
        destacado: !seleccionado.destacado,
        cuenta: seleccionado.cuenta || cuenta || null,
        copia: seleccionado.copia ?? null,
      });
      setSeleccionado({ ...seleccionado, destacado: !seleccionado.destacado });
      await recargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function enviarNuevo(evento: FormEvent) {
    evento.preventDefault();
    setError(null);
    setAviso(null);
    try {
      const resultado = await api.correoEnviar({
        para: nuevo.para,
        asunto: nuevo.asunto,
        texto: nuevo.texto,
        cc: nuevo.cc || null,
        cco: nuevo.cco || null,
        cuenta: cuenta || null,
      });
      setAviso(
        `Envío ${resultado.estado}${resultado.aviso ? `: ${resultado.aviso}` : ''} (${resultado.id})`,
      );
      setNuevo({ para: '', asunto: '', texto: '', cc: '', cco: '' });
      setRedactar(false);
      await recargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function enviarRespuesta(evento: FormEvent) {
    evento.preventDefault();
    if (!seleccionado) return;
    setError(null);
    setAviso(null);
    try {
      const resultado = await api.correoResponder({
        id: seleccionado.id,
        texto: respuestaTexto,
        aTodos: false,
        cuenta: seleccionado.cuenta || cuenta || null,
      });
      setAviso(
        `Respuesta ${resultado.estado}${resultado.aviso ? `: ${resultado.aviso}` : ''}`,
      );
      setRespuestaTexto('');
      setRespondiendo(false);
      await recargar();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="pantalla correo">
      <div className="cabecera-pantalla con-acciones">
        <div>
          <h1>Correo</h1>
          <p className="ayuda">Todas tus cuentas en una bandeja, con copia local en la app.</p>
        </div>
        <button type="button" className="boton boton-primario" onClick={() => setRedactar((v) => !v)}>
          {redactar ? 'Cerrar redactor' : 'Redactar'}
        </button>
      </div>

      {error && (
        <p className="aviso aviso-error" role="alert">
          {error}
        </p>
      )}
      {aviso && <p className="aviso aviso-ok">{aviso}</p>}

      {redactar && (
        <form className="tarjeta formulario redactor" onSubmit={(e) => void enviarNuevo(e)}>
          <h2>Nuevo correo</h2>
          <div className="rejilla-dos">
            <label>
              Para
              <input
                value={nuevo.para}
                onChange={(e) => setNuevo({ ...nuevo, para: e.target.value })}
                placeholder="destinatario@ejemplo.com"
                required
              />
            </label>
            <label>
              Asunto
              <input
                value={nuevo.asunto}
                onChange={(e) => setNuevo({ ...nuevo, asunto: e.target.value })}
                placeholder="Asunto"
                required
              />
            </label>
            <label>
              Cc
              <input
                value={nuevo.cc}
                onChange={(e) => setNuevo({ ...nuevo, cc: e.target.value })}
                placeholder="opcional"
              />
            </label>
            <label>
              Cco
              <input
                value={nuevo.cco}
                onChange={(e) => setNuevo({ ...nuevo, cco: e.target.value })}
                placeholder="opcional"
              />
            </label>
          </div>
          <label>
            Mensaje
            <textarea
              rows={5}
              value={nuevo.texto}
              onChange={(e) => setNuevo({ ...nuevo, texto: e.target.value })}
            />
          </label>
          <div className="fila-botones">
            <button type="submit" className="boton boton-primario">
              Enviar
            </button>
            <button type="button" className="boton" onClick={() => setRedactar(false)}>
              Cancelar
            </button>
          </div>
        </form>
      )}

      <div className="rejilla-correo">
        <aside className="panel panel-carpetas">
          <h2>Cuentas y carpetas</h2>
          <div className="lista-cuentas">
            {cuentas.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`elem-lista ${cuenta === c.correo ? 'activo' : ''}`}
                onClick={() => {
                  setCuenta(c.correo);
                  setCarpeta('');
                  setSeleccionado(null);
                }}
              >
                <strong>{c.nombre || c.correo}</strong>
                <span className="suave">{c.correo}</span>
              </button>
            ))}
          </div>
          <div className="lista-carpetas">
            <button
              type="button"
              className={`elem-lista ${carpeta === '' ? 'activo' : ''}`}
              onClick={() => {
                setCarpeta('');
                setSeleccionado(null);
              }}
            >
              Todas
            </button>
            {carpetasDeLaCuenta.map((c) => (
              <button
                key={c.ruta}
                type="button"
                className={`elem-lista ${carpeta === c.ruta ? 'activo' : ''}`}
                onClick={() => {
                  setCarpeta(c.ruta);
                  setSeleccionado(null);
                }}
              >
                <span>{c.nombre || c.ruta}</span>
                {c.no_leidos ? <span className="contador">{c.no_leidos}</span> : null}
              </button>
            ))}
          </div>
        </aside>

        <div className="panel panel-lista">
          <div className="buscador">
            <input
              value={filtro}
              onChange={(e) => setFiltro(e.target.value)}
              placeholder="Buscar en el correo…"
              aria-label="Buscar correo"
            />
          </div>
          <div className="lista-correos">
            {cargando && <p className="suave">Cargando…</p>}
            {!cargando && correos.length === 0 && (
              <p className="suave">No hay correos en esta vista.</p>
            )}
            {correos.map((c) => (
              <button
                key={`${c.cuenta}-${c.id}-${c.copia ?? ''}`}
                type="button"
                className={`fila-correo ${!c.leido ? 'sin-leer' : ''} ${
                  seleccionado?.id === c.id ? 'activo' : ''
                }`}
                onClick={() => void abrir(c)}
              >
                <span className="fila-cabecera">
                  <span className="remitente">{c.de}</span>
                  <span className="suave">{formatearFecha(c.fecha)}</span>
                </span>
                <strong>{c.asunto || '(sin asunto)'}</strong>
                <span className="suave extracto">{c.extracto}</span>
                {c.cuenta && <span className="etiqueta-cuenta">{c.cuenta}</span>}
              </button>
            ))}
          </div>
        </div>

        <article className="panel lector">
          {!seleccionado ? (
            <div className="vacio">
              <h2>Lector seguro</h2>
              <p className="suave">Elige un correo para leerlo. El HTML se pinta aislado, sin scripts.</p>
            </div>
          ) : (
            <>
              <header className="lector-cabecera">
                <h2>{seleccionado.asunto || '(sin asunto)'}</h2>
                <dl className="datos">
                  <div>
                    <dt>De</dt>
                    <dd>{seleccionado.de}</dd>
                  </div>
                  <div>
                    <dt>Para</dt>
                    <dd>{seleccionado.para}</dd>
                  </div>
                  {seleccionado.cc && (
                    <div>
                      <dt>Cc</dt>
                      <dd>{seleccionado.cc}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Fecha</dt>
                    <dd>{formatearFecha(seleccionado.fecha)}</dd>
                  </div>
                </dl>
                <div className="fila-botones">
                  <button
                    type="button"
                    className="boton boton-primario"
                    onClick={() => setRespondiendo((v) => !v)}
                  >
                    Responder
                  </button>
                  <button type="button" className="boton" onClick={() => void alternarDestacado()}>
                    {seleccionado.destacado ? 'Quitar destacado' : 'Destacar'}
                  </button>
                  <button
                    type="button"
                    className="boton boton-peligro"
                    onClick={() => void borrarSeleccionado()}
                  >
                    A la papelera
                  </button>
                  {seleccionado.html && (
                    <button type="button" className="boton" onClick={() => setVistaHtml((v) => !v)}>
                      {vistaHtml ? 'Ver texto' : 'Ver HTML seguro'}
                    </button>
                  )}
                </div>
              </header>

              {seleccionado.adjuntos.length > 0 && (
                <div className="adjuntos">
                  <strong>Adjuntos:</strong>
                  <ul>
                    {seleccionado.adjuntos.map((a) => (
                      <li key={a.indice}>{a.nombre} · {a.tipo}</li>
                    ))}
                  </ul>
                </div>
              )}

              {respondiendo && (
                <form className="formulario responder" onSubmit={(e) => void enviarRespuesta(e)}>
                  <textarea
                    rows={4}
                    value={respuestaTexto}
                    onChange={(e) => setRespuestaTexto(e.target.value)}
                    placeholder="Escribe tu respuesta…"
                    required
                  />
                  <div className="fila-botones">
                    <button type="submit" className="boton boton-primario">
                      Enviar respuesta
                    </button>
                    <button type="button" className="boton" onClick={() => setRespondiendo(false)}>
                      Cancelar
                    </button>
                  </div>
                </form>
              )}

              {vistaHtml && seleccionado.html ? (
                <iframe
                  className="correo-html"
                  title="Contenido HTML del correo"
                  sandbox=""
                  referrerPolicy="no-referrer"
                  srcDoc={seleccionado.html}
                />
              ) : (
                <pre className="texto-correo">{seleccionado.texto || '(sin texto)'}</pre>
              )}

              {seleccionado.cita && <p className="suave cita">{seleccionado.cita}</p>}
            </>
          )}
        </article>
      </div>
    </section>
  );
}
