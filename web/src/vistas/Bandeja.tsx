// La lista de correos de una bandeja: remitente, asunto, extracto, fecha, adjuntos y cuenta; los no leídos en negrita y
// destacados; paginación al bajar; selección múltiple con sus acciones en bloque y los atajos `j`/`k`/`x`/Intro.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, esSinSesion, mensajeDe } from "../api/cliente";
import type { Correo, ResultadoAccion } from "../api/tipos";
import { Enlace } from "../componentes/Enlace";
import { alFallo, alFalloDeEscritura, avisarResultado, direcciones, refrescar, useAlmacen, nombreCorto } from "../estado/almacen";
import { tonoDeCuenta } from "../modelo/colores";
import { fechaCorta } from "../modelo/fechas";
import { nombreDe } from "../modelo/remitente";
import { navegar, nombreDeCarpeta, type Contexto, type Ruta } from "../modelo/rutas";
import { escribiendo } from "../modelo/teclado";
import { Lectura } from "./Lectura";

const TAMANO_PAGINA = 50;

type RutaBandeja = Extract<Ruta, { tipo: "bandeja" }> | Extract<Ruta, { tipo: "correo" }>;

export function Bandeja({ ruta }: { ruta: RutaBandeja }) {
    const contexto: Contexto = ruta.contexto;
    const abierto = ruta.tipo === "correo" ? ruta.id : null;

    const version = useAlmacen((e) => e.version);
    const cuentas = useAlmacen((e) => e.cuentas);
    const carpetas = useAlmacen((e) => e.carpetas);
    const direccionesCuentas = direcciones(cuentas);

    const [correos, setCorreos] = useState<Correo[]>([]);
    const [siguiente, setSiguiente] = useState<unknown>(null);
    const [cargando, setCargando] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
    const [foco, setFoco] = useState(-1);
    const [ocupada, setOcupada] = useState(false);
    const fin = useRef<HTMLDivElement | null>(null);

    const clave = `${contexto.cuenta ?? ""}|${contexto.carpeta}|${contexto.etiqueta ?? ""}`;

    // La lista, cada vez que cambia la bandeja o algo del buzón.
    useEffect(() => {
        const control = new AbortController();
        setCargando(true);
        setError(null);
        const pedir = contexto.carpeta === "destacados"
            ? api.destacados(contexto.cuenta, control.signal).then((lista) => ({ correos: lista, siguiente: null }))
            : api.correos(
                {
                    carpeta: contexto.etiqueta ?? contexto.carpeta,
                    ...(contexto.cuenta ? { cuenta: contexto.cuenta } : {}),
                    limite: TAMANO_PAGINA
                },
                control.signal
            );
        pedir
            .then((pagina) => {
                setCorreos(pagina.correos);
                setSiguiente(pagina.siguiente ?? null);
            })
            .catch((e) => {
                if ((e as Error)?.name === "AbortError") return;
                // Un 401 no es un fallo de la lista: es que la sesión ya no vale, y eso se cuenta en el panel de la app.
                if (esSinSesion(e)) return alFallo(e);
                setError(mensajeDe(e));
                setCorreos([]);
            })
            .finally(() => setCargando(false));
        return () => control.abort();
        // La lista se vuelve a pedir al cambiar de bandeja o cuando algo del buzón cambia (`version`).
    }, [clave, version]);

    // Al cambiar de bandeja, se limpia la selección y el foco.
    useEffect(() => {
        setSeleccion(new Set());
        setFoco(-1);
    }, [clave]);

    const cargarMas = async () => {
        if (!siguiente || cargando) return;
        try {
            const pagina = await api.correos({
                carpeta: contexto.etiqueta ?? contexto.carpeta,
                ...(contexto.cuenta ? { cuenta: contexto.cuenta } : {}),
                limite: TAMANO_PAGINA,
                despues: siguiente
            });
            setCorreos((antes) => [...antes, ...pagina.correos]);
            setSiguiente(pagina.siguiente ?? null);
        } catch (e) {
            alFallo(e, "no pude seguir la lista");
        }
    };

    // Paginación al bajar: cuando el final de la lista asoma, se pide la página siguiente.
    useEffect(() => {
        const centinela = fin.current;
        if (!centinela || typeof IntersectionObserver !== "function") return undefined;
        const observador = new IntersectionObserver(
            (entradas) => {
                if (entradas.some((e) => e.isIntersecting)) void cargarMas();
            },
            { rootMargin: "300px" }
        );
        observador.observe(centinela);
        return () => observador.disconnect();
    }, [siguiente, correos.length]);

    // El foco de la lista, a la vista.
    useEffect(() => {
        if (foco < 0) return;
        document.querySelector<HTMLElement>('[data-foco="true"]')?.scrollIntoView?.({ block: "nearest" });
    }, [foco]);

    /** La acción en bloque, con su idempotencia y su refresco. Los ids van explícitos: los atajos actúan sobre el correo abierto
     *  o el que tiene el foco, sin necesidad de seleccionar nada. */
    const enBloque = async (nombre: string, ids: string[], hacer: (ids: string[]) => Promise<ResultadoAccion>) => {
        if (ids.length === 0 || ocupada) return;
        setOcupada(true);
        try {
            const r = await hacer(ids);
            avisarResultado(nombre, ids.length, r);
            setSeleccion(new Set());
            refrescar();
        } catch (e) {
            // 404 `no_esta` y 422 `no_se_hizo`: no se hizo nada, y se dice por qué (la selección se queda para poder reintentar).
            alFalloDeEscritura(e);
        } finally {
            setOcupada(false);
        }
    };

    /** Lo que se puede hacer con el correo abierto o con el que tiene el foco (los atajos). */
    const objetivo = useMemo(() => {
        if (seleccion.size > 0) return [...seleccion];
        if (abierto) return [abierto];
        const fila = foco >= 0 ? correos[foco] : undefined;
        return fila ? [fila.id] : [];
    }, [seleccion, abierto, foco, correos]);

    const accionesDelCorreo = {
        archivar: (ids: string[] = [...seleccion]) => enBloque("archivados", ids, (los) => api.mover(los, "archivo")),
        papelera: (ids: string[] = [...seleccion]) => enBloque("a la papelera", ids, (los) => api.mover(los, "papelera")),
        destacar: (ids: string[] = [...seleccion]) => enBloque("destacados", ids, (los) => api.marcar(los, { destacado: true })),
        leido: (ids: string[] = [...seleccion]) => enBloque("leídos", ids, (los) => api.marcar(los, { leido: true })),
        noLeido: (ids: string[] = [...seleccion]) => enBloque("sin leer", ids, (los) => api.marcar(los, { leido: false })),
        moverA: (destino: string, ids: string[] = [...seleccion]) =>
            enBloque(`a ${nombreDeCarpeta(destino)}`, ids, (los) => api.mover(los, destino)),
        etiquetar: (etiqueta: string, ids: string[] = [...seleccion]) =>
            enBloque(`con «${etiqueta}»`, ids, (los) => api.etiquetar(los, etiqueta))
    };

    // Los atajos de la lista: `j`/`k` para bajar y subir, `x` para seleccionar, Intro para abrir.
    useEffect(() => {
        const alPulsar = (e: KeyboardEvent) => {
            if (escribiendo(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
            const tecla = e.key;
            if (tecla === "j" || tecla === "k") {
                e.preventDefault();
                setFoco((i) => {
                    const siguienteIndice = tecla === "j" ? Math.min(i + 1, correos.length - 1) : Math.max(i - 1, 0);
                    return siguienteIndice;
                });
            } else if (tecla === "x" && foco >= 0) {
                const fila = correos[foco];
                if (!fila) return;
                e.preventDefault();
                setSeleccion((antes) => {
                    const otra = new Set(antes);
                    if (otra.has(fila.id)) otra.delete(fila.id);
                    else otra.add(fila.id);
                    return otra;
                });
            } else if (tecla === "Enter" && foco >= 0) {
                const fila = correos[foco];
                if (!fila) return;
                e.preventDefault();
                filaDeLaLista(fila.id)?.click();
            } else if (tecla === "e" && objetivo.length > 0) {
                e.preventDefault();
                void accionesDelCorreo.archivar(objetivo);
            } else if (tecla === "#" && objetivo.length > 0) {
                e.preventDefault();
                void accionesDelCorreo.papelera(objetivo);
            } else if (tecla === "s" && objetivo.length > 0) {
                e.preventDefault();
                void accionesDelCorreo.destacar(objetivo);
            } else if ((tecla === "r" || tecla === "a" || tecla === "f") && abierto) {
                e.preventDefault();
                const modo = tecla === "r" ? "responder" : tecla === "a" ? "todos" : "reenviar";
                navegar({ tipo: "redactar", modo, id: abierto });
            }
        };
        window.addEventListener("keydown", alPulsar);
        return () => window.removeEventListener("keydown", alPulsar);
    });

    const filaAbierta = abierto ? correos.find((c) => c.id === abierto) : undefined;

    const titulo = contexto.etiqueta
        ? nombreDeCarpeta(contexto.etiqueta)
        : nombreDeCarpeta(contexto.carpeta);
    const cuentaDelContexto = contexto.cuenta ? cuentas.find((c) => c.correo === contexto.cuenta) : undefined;

    /** Las carpetas a las que se puede mover o etiquetar: las de las cuentas que se ven. */
    const carpetasDisponibles = useMemo(() => {
        const suyas = carpetas.filter((c) => !contexto.cuenta || c.cuenta === contexto.cuenta);
        const rutas = new Set<string>();
        for (const c of suyas) for (const carpeta of c.carpetas) if (carpeta.ruta) rutas.add(carpeta.ruta);
        return [...rutas].sort((a, b) => a.localeCompare(b, "es"));
    }, [carpetas, contexto.cuenta]);

    return (
        <>
        <div class="centro" aria-label={`Lista de ${titulo}`}>
            <div class="barra">
                <h1>{titulo}</h1>
                {cuentaDelContexto ? (
                    <span class={`barra__cuenta ${tonoDeCuenta(direccionesCuentas, cuentaDelContexto.correo)}`}>
                        <span class="punto" aria-hidden="true" />
                        {cuentaDelContexto.correo}
                    </span>
                ) : null}
                <span class="barra__hueco" />
                {!cargando ? (
                    <span class="barra__cuantos">
                        {correos.length === 0 ? "nada" : `${correos.length}${siguiente ? "+" : ""} correos`}
                    </span>
                ) : null}
            </div>

            {seleccion.size > 0 ? (
                <div class="seleccion" role="toolbar" aria-label="Acciones con los correos seleccionados">
                    <span class="seleccion__texto">{seleccion.size === 1 ? "1 seleccionado" : `${seleccion.size} seleccionados`}</span>
                    <button type="button" disabled={ocupada} onClick={() => void accionesDelCorreo.archivar()}>
                        Archivar
                    </button>
                    <button type="button" disabled={ocupada} onClick={() => void accionesDelCorreo.papelera()}>
                        Papelera
                    </button>
                    <button type="button" disabled={ocupada} onClick={() => void accionesDelCorreo.destacar()}>
                        Destacar
                    </button>
                    <button type="button" disabled={ocupada} onClick={() => void accionesDelCorreo.leido()}>
                        Leído
                    </button>
                    <button type="button" disabled={ocupada} onClick={() => void accionesDelCorreo.noLeido()}>
                        No leído
                    </button>
                    <select
                        aria-label="Mover a una carpeta"
                        disabled={ocupada}
                        onChange={(e) => {
                            const destino = e.currentTarget.value;
                            e.currentTarget.value = "";
                            if (destino) void accionesDelCorreo.moverA(destino);
                        }}
                    >
                        <option value="">Mover a…</option>
                        {carpetasDisponibles.map((ruta) => (
                            <option key={ruta} value={ruta}>
                                {nombreDeCarpeta(ruta)}
                            </option>
                        ))}
                    </select>
                    <select
                        aria-label="Etiquetar con una carpeta o etiqueta"
                        disabled={ocupada}
                        onChange={(e) => {
                            const etiqueta = e.currentTarget.value;
                            e.currentTarget.value = "";
                            if (etiqueta) void accionesDelCorreo.etiquetar(etiqueta);
                        }}
                    >
                        <option value="">Etiquetar…</option>
                        {carpetasDisponibles.map((ruta) => (
                            <option key={ruta} value={ruta}>
                                {nombreDeCarpeta(ruta)}
                            </option>
                        ))}
                    </select>
                    <button type="button" onClick={() => setSeleccion(new Set())}>
                        Quitar selección
                    </button>
                </div>
            ) : null}

            {error ? (
                <p class="franja franja--error" role="alert">
                    {error}
                    <button type="button" onClick={() => refrescar()}>
                        Reintentar
                    </button>
                </p>
            ) : null}

            {cargando && correos.length === 0 ? <p class="cargando">Cargando correos…</p> : null}

            {!cargando && correos.length === 0 && !error ? (
                <div class="vacio">
                    <h2>No hay correos aquí</h2>
                    <p>
                        {contexto.cuenta ? `Nada en ${nombreDeCarpeta(contexto.carpeta)} de ${contexto.cuenta}.` : `Nada en ${titulo}.`}
                    </p>
                </div>
            ) : null}

            <ul class="lista">
                {correos.map((correo, indice) => {
                    const destino: Ruta = { tipo: "correo", id: correo.id, contexto };
                    const de = nombreDe(correo.de);
                    const noLeido = !correo.leido;
                    const seleccionado = seleccion.has(correo.id);
                    return (
                        <li
                            key={correo.id}
                            class={`lista__fila${foco === indice ? " lista__fila--foco" : ""}`}
                            data-foco={foco === indice ? "true" : undefined}
                            data-id={correo.id}
                        >
                            <div class="lista__laterales">
                                <input
                                    type="checkbox"
                                    checked={seleccionado}
                                    aria-label={`Seleccionar «${correo.asunto || "(sin asunto)"}»`}
                                    onChange={() =>
                                        setSeleccion((antes) => {
                                            const otra = new Set(antes);
                                            if (otra.has(correo.id)) otra.delete(correo.id);
                                            else otra.add(correo.id);
                                            return otra;
                                        })
                                    }
                                />
                                <button
                                    type="button"
                                    class="lista__marca"
                                    aria-pressed={correo.destacado === true}
                                    aria-label={correo.destacado ? "Quitar destacado" : "Destacar"}
                                    title={correo.destacado ? "Quitar destacado" : "Destacar"}
                                    onClick={() => void api.marcar([correo.id], { destacado: correo.destacado !== true }).then(refrescar).catch((e) => alFallo(e, "no pude destacarlo"))}
                                >
                                    {correo.destacado ? "★" : "☆"}
                                </button>
                            </div>
                            <Enlace ruta={destino} clase={`lista__enlace${noLeido ? " lista__enlace--noLeido" : ""} ${tonoDeCuenta(direccionesCuentas, correo.cuenta)}`}>
                                <span class="lista__linea">
                                    <span class="lista__quien">{de}</span>
                                    <span class="lista__fecha">{fechaCorta(correo.fecha)}</span>
                                </span>
                                <span class="lista__asunto">
                                    {correo.asunto || "(sin asunto)"}
                                    {correo.adjuntos && correo.adjuntos.length > 0 ? (
                                        <span class="lista__adjunto" aria-label={`con ${correo.adjuntos.length} adjuntos`}>
                                            {" · adjunto"}
                                        </span>
                                    ) : null}
                                </span>
                                <span class="lista__extracto">{correo.extracto}</span>
                                {!contexto.cuenta ? (
                                    <span class="lista__cuentaNombre">{nombreCorto(correo.cuenta)}</span>
                                ) : null}
                            </Enlace>
                        </li>
                    );
                })}
            </ul>

            <div ref={fin} aria-hidden="true" />

            {siguiente ? (
                <p class="cargando">
                    <button type="button" onClick={() => void cargarMas()}>
                        Más correos
                    </button>
                </p>
            ) : null}
        </div>

        {abierto ? (
            <Lectura id={abierto} contexto={contexto} destacado={filaAbierta?.destacado === true} />
        ) : (
            <div class="derecha">
                <div class="vacio">
                    <h2>Elige un correo</h2>
                    <p>
                        La bandeja unificada de todas tus cuentas, en el lateral. <kbd>j</kbd> y <kbd>k</kbd> para bajar y subir,{" "}
                        <kbd>Intro</kbd> para abrir y <kbd>?</kbd> para los atajos.
                    </p>
                </div>
            </div>
        )}
        </>
    );
}

/** La fila de la lista (su `<a>`) de un correo, para abrirla desde los atajos. */
export function filaDeLaLista(id: string): HTMLAnchorElement | null {
    const filas = Array.from(document.querySelectorAll<HTMLElement>("li.lista__fila"));
    const fila = filas.find((f) => f.dataset.id === id);
    return (fila?.querySelector("a") as HTMLAnchorElement | undefined) ?? null;
}
