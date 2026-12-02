// Buscar en todo el correo (la copia local del servidor, contrato §7): el título, el extracto y la fecha, con su enlace para
// abrirlo. La búsqueda tiene su URL (`/buscar?q=…`), así que se puede recargar y guardar.

import { useEffect, useState } from "preact/hooks";
import { api, esSinSesion, mensajeDe } from "../api/cliente";
import type { ResultadoBusqueda } from "../api/tipos";
import { Enlace } from "../componentes/Enlace";
import { alFallo, nombreCorto } from "../estado/almacen";
import { fechaCorta } from "../modelo/fechas";
import { nombreDe } from "../modelo/remitente";
import { desdeRutaWeb, navegar } from "../modelo/rutas";

export function Buscar({ q }: { q: string }) {
    const [texto, setTexto] = useState(q);
    const [resultado, setResultado] = useState<ResultadoBusqueda | null>(null);
    const [cargando, setCargando] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        setTexto(q);
        if (!q.trim()) {
            setResultado(null);
            return undefined;
        }
        const control = new AbortController();
        setCargando(true);
        setError(null);
        api
            .buscar(q, 50, control.signal)
            .then(setResultado)
            .catch((e) => {
                if ((e as Error)?.name === "AbortError") return;
                if (esSinSesion(e)) return alFallo(e);
                setError(mensajeDe(e));
            })
            .finally(() => setCargando(false));
        return () => control.abort();
    }, [q]);

    return (
        <div>
            <div class="barra">
                <h1>Buscar</h1>
                <span class="barra__hueco" />
                {resultado ? <span class="barra__cuantos">{resultado.total} resultados</span> : null}
            </div>

            <form
                class="buscador formulario"
                role="search"
                onSubmit={(e) => {
                    e.preventDefault();
                    navegar({ tipo: "buscar", q: texto.trim() });
                }}
            >
                <input type="search" value={texto} aria-label="Qué buscar" onInput={(e) => setTexto(e.currentTarget.value)} />
                <button type="submit" class="boton--principal">
                    Buscar
                </button>
            </form>

            {cargando ? <p class="cargando">Buscando…</p> : null}
            {error ? (
                <p class="franja franja--error" role="alert">
                    {error}
                </p>
            ) : null}

            {!cargando && !error && resultado && resultado.resultados.length === 0 ? (
                <div class="vacio">
                    <h2>Nada con «{q}»</h2>
                    <p>La búsqueda mira todo el correo de la copia local: remitente, asunto, texto y adjuntos.</p>
                </div>
            ) : null}

            {resultado && resultado.resultados.length > 0 ? (
                <ul class="lista">
                    {resultado.resultados.map((fila) => (
                        <li key={fila.id} class="lista__fila">
                            {/* La ruta la manda la API (`ruta_web`, §7); si un día no la manda, se abre por su id. */}
                            <Enlace
                                ruta={desdeRutaWeb(fila.ruta_web) ?? { tipo: "correo", id: fila.id, contexto: { carpeta: "recibidos" } }}
                                clase="lista__enlace"
                            >
                                <span class="lista__linea">
                                    {/* Como en la lista: quien manda, no el asunto. */}
                                    <span class="lista__quien">{nombreDe(fila.de ?? "") || "(sin remitente)"}</span>
                                    <span class="lista__fecha">{fechaCorta(fila.fecha)}</span>
                                </span>
                                <span class="lista__asunto">{fila.titulo || "(sin asunto)"}</span>
                                <span class="lista__extracto">{fila.resumen}</span>
                                {fila.cuenta ? <span class="lista__cuentaNombre">{nombreCorto(fila.cuenta)}</span> : null}
                            </Enlace>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}
