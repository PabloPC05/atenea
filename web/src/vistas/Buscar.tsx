// Buscar en todo el correo (la copia local del servidor): quién lo manda, el asunto, el extracto y la fecha, con su enlace para
// abrirlo, y una sola fila por conversación como en la lista. Se pide por la lista (`correos` con `q`) y no por el resultado
// genérico de la búsqueda de la suite, que no dice quién manda. La búsqueda tiene su URL (`/buscar?q=…`), así que se puede recargar
// y guardar.

import { useEffect, useMemo, useState } from "preact/hooks";
import { api, esSinSesion, mensajeDe } from "../api/cliente";
import type { Correo } from "../api/tipos";
import { BotonMenu, Esqueleto, MensajeDeError } from "../componentes/Barra";
import { Enlace } from "../componentes/Enlace";
import { alFallo, direcciones, nombreDeCuenta, useAlmacen } from "../estado/almacen";
import { tonoDeCuenta } from "../modelo/colores";
import { agrupar } from "../modelo/conversaciones";
import { fechaCorta } from "../modelo/fechas";
import { nombreDe } from "../modelo/remitente";
import { navegar } from "../modelo/rutas";
import { IconoAdjunto } from "./Bandeja";

const TAMANO_PAGINA = 50;

export function Buscar({ q }: { q: string }) {
    const cuentas = useAlmacen((e) => e.cuentas);
    const direccionesCuentas = direcciones(cuentas);
    const [texto, setTexto] = useState(q);
    const [correos, setCorreos] = useState<Correo[] | null>(null);
    const [siguiente, setSiguiente] = useState<unknown>(null);
    const [cargando, setCargando] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [intento, setIntento] = useState(0);

    useEffect(() => {
        setTexto(q);
        if (!q.trim()) {
            setCorreos(null);
            setSiguiente(null);
            return undefined;
        }
        const control = new AbortController();
        setCargando(true);
        setError(null);
        api
            .correos({ q, limite: TAMANO_PAGINA }, control.signal)
            .then((pagina) => {
                setCorreos(pagina.correos);
                setSiguiente(pagina.siguiente);
            })
            .catch((e) => {
                if ((e as Error)?.name === "AbortError") return;
                if (esSinSesion(e)) return alFallo(e);
                setError(mensajeDe(e));
                setCorreos(null);
                setSiguiente(null);
            })
            .finally(() => setCargando(false));
        return () => control.abort();
    }, [q, intento]);

    const cargarMas = async () => {
        if (!siguiente) return;
        try {
            const pagina = await api.correos({ q, limite: TAMANO_PAGINA, despues: siguiente });
            setCorreos((antes) => [...(antes ?? []), ...pagina.correos]);
            setSiguiente(pagina.siguiente);
        } catch (e) {
            alFallo(e, "No se pudieron cargar más resultados");
        }
    };

    const conversaciones = useMemo(() => agrupar(correos ?? []), [correos]);

    return (
        <div>
            <div class="barra">
                <BotonMenu />
                <h1>Buscar</h1>
                <span class="barra__hueco" />
                {correos && !error ? (
                    <span class="barra__cuantos">
                        {conversaciones.length}
                        {siguiente ? "+" : ""} {conversaciones.length === 1 && !siguiente ? "resultado" : "resultados"}
                    </span>
                ) : null}
            </div>

            <form
                class="buscador buscador--pagina"
                role="search"
                onSubmit={(e) => {
                    e.preventDefault();
                    navegar({ tipo: "buscar", q: texto.trim() });
                }}
            >
                <input type="search" value={texto} aria-label="Qué buscar" placeholder="Remitente, asunto o texto…" onInput={(e) => setTexto(e.currentTarget.value)} />
                <button type="submit" class="boton--principal">
                    Buscar
                </button>
            </form>

            {cargando ? <Esqueleto filas={5} /> : null}
            {error ? <MensajeDeError texto={error} alReintentar={() => setIntento((n) => n + 1)} /> : null}

            {!cargando && !error && correos && correos.length === 0 ? (
                <div class="vacio">
                    <h2>Nada con «{q}»</h2>
                    <p>La búsqueda mira todo el correo: quién lo manda, el asunto, el texto y los adjuntos.</p>
                </div>
            ) : null}

            {!cargando && conversaciones.length > 0 ? (
                <ul class="lista">
                    {conversaciones.map((conversacion) => {
                        const fila = conversacion.principal;
                        return (
                            <li key={conversacion.clave} class="lista__fila lista__fila--simple">
                                <Enlace
                                    ruta={{ tipo: "correo", id: fila.id, contexto: { carpeta: "recibidos" } }}
                                    clase={`lista__enlace${conversacion.sinLeer ? " lista__enlace--noLeido" : ""} ${tonoDeCuenta(direccionesCuentas, fila.cuenta)}`}
                                >
                                    <span class="lista__linea">
                                        <span class="lista__quien">
                                            <span class="lista__nombre">{nombreDe(fila.de)}</span>
                                            {conversacion.mensajes > 1 ? (
                                                <span class="lista__contador" aria-label={`${conversacion.mensajes} mensajes`}>
                                                    {conversacion.mensajes}
                                                </span>
                                            ) : null}
                                        </span>
                                        {conversacion.conAdjuntos ? <IconoAdjunto /> : null}
                                        <span class="lista__fecha">{fechaCorta(fila.fecha)}</span>
                                    </span>
                                    <span class="lista__asunto">{fila.asunto || "(sin asunto)"}</span>
                                    <span class="lista__extracto">{fila.extracto}</span>
                                    <span class="lista__cuentaNombre">
                                        <span class="punto" aria-hidden="true" />
                                        {nombreDeCuenta(cuentas, fila.cuenta)}
                                    </span>
                                </Enlace>
                            </li>
                        );
                    })}
                </ul>
            ) : null}

            {siguiente && !cargando ? (
                <p class="cargando">
                    <button type="button" onClick={() => void cargarMas()}>
                        Más resultados
                    </button>
                </p>
            ) : null}
        </div>
    );
}
