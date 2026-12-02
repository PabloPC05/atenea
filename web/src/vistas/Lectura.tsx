// Leer: la conversación entera, en orden, con lo citado recogido; el cuerpo en su `iframe` con `sandbox`; los adjuntos para
// descargar; la cita del §6 con su botón de copiar; y las acciones del correo (responder, a todos, reenviar, destacar, archivar).

import { useEffect, useMemo, useState } from "preact/hooks";
import { FalloApi, api, mensajeDe } from "../api/cliente";
import type { CorreoEntero, MensajeDeHilo, ResultadoAccion } from "../api/tipos";
import { BotonMenu } from "../componentes/Barra";
import { CorreoHtml } from "../componentes/CorreoHtml";
import { Enlace } from "../componentes/Enlace";
import { alFallo, alFalloDeEscritura, avisar, avisarResultado, direcciones, nombreDeCuenta, refrescar, useAlmacen } from "../estado/almacen";
import { tonoDeCuenta } from "../modelo/colores";
import { separarCita } from "../modelo/correo-html";
import { fechaCompleta, fechaDeCita, fechaDeMensaje, tamanoLegible } from "../modelo/fechas";
import { direccionDe, nombreDe } from "../modelo/remitente";
import { navegar, nombreDeCarpeta, type Contexto } from "../modelo/rutas";

/** Lo primero que dice un mensaje, sin lo citado y en una línea: lo que se ve de un mensaje plegado. */
export function extractoDe(texto: string): string {
    const { principal } = separarCita(texto);
    const limpio = principal.replace(/\s+/g, " ").trim();
    return limpio.length > 140 ? `${limpio.slice(0, 140).trimEnd()}…` : limpio;
}

/** La cita del contrato (§6): `[correo: c_… · 2026-11-26 · «Asunto»]`. */
export function citaDe(correo: { id: string; fecha: string; asunto: string }): string {
    return `[correo: ${correo.id} · ${fechaDeCita(correo.fecha)} · «${correo.asunto}»]`;
}

/** Copiar sin dependencias: `navigator.clipboard` si la instalación lo deja, y si no, el truco del área de texto. */
export async function copiar(texto: string): Promise<boolean> {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(texto);
            return true;
        }
    } catch {
        /* sigue el camino de abajo */
    }
    try {
        const area = document.createElement("textarea");
        area.value = texto;
        area.setAttribute("readonly", "true");
        area.setAttribute("aria-hidden", "true");
        document.body.appendChild(area);
        area.select();
        const hecho = document.execCommand?.("copy") ?? false;
        document.body.removeChild(area);
        return hecho;
    } catch {
        return false;
    }
}

/** Los bytes de un adjunto, para descargarlo (la API los da en base64). */
async function descargarAdjunto(id: string, indice: number) {
    try {
        const contenido = await api.adjunto(id, indice);
        const crudo = contenido.base64 ?? contenido.texto ?? "";
        const bytes = contenido.base64 ? Uint8Array.from(atob(crudo), (c) => c.charCodeAt(0)) : new TextEncoder().encode(crudo);
        const blob = new Blob([bytes], { type: contenido.tipo || "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const enlace = document.createElement("a");
        enlace.href = url;
        enlace.download = contenido.nombre || `adjunto-${indice}`;
        document.body.appendChild(enlace);
        enlace.click();
        document.body.removeChild(enlace);
        // Se suelta el blob cuando el navegador ya lo ha cogido.
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
        alFallo(e, "no pude bajar el adjunto");
    }
}

export function Lectura({
    id,
    contexto,
    destacado
}: {
    id: string;
    contexto: Contexto;
    destacado?: boolean;
}) {
    const cuentas = useAlmacen((e) => e.cuentas);
    const direccionesCuentas = direcciones(cuentas);
    const [correo, setCorreo] = useState<CorreoEntero | null>(null);
    const [hilo, setHilo] = useState<MensajeDeHilo[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [abiertos, setAbiertos] = useState<Set<string>>(new Set());
    const [copiada, setCopiada] = useState(false);
    const [marcando, setMarcando] = useState(false);
    const [intento, setIntento] = useState(0);

    useEffect(() => {
        const control = new AbortController();
        setCorreo(null);
        setHilo([]);
        setError(null);
        setAbiertos(new Set());
        Promise.all([
            api.leer(id, control.signal),
            api.hilo(id, control.signal).catch(() => [] as MensajeDeHilo[])
        ])
            .then(([entero, conversacion]) => {
                setCorreo(entero);
                setHilo(conversacion);
            })
            .catch((e) => {
                if ((e as Error)?.name === "AbortError") return;
                // Un 404 es un correo que ya no está (borrado o de una cuenta que ya no existe).
                if (e instanceof FalloApi && e.estado === 404) {
                    setError("Este correo ya no está disponible. Puede que se haya borrado o movido a otra carpeta.");
                    return;
                }
                setError(mensajeDe(e));
                alFallo(e);
            });
        return () => control.abort();
    }, [id, intento]);

    // Al abrirlo se marca como leído (si hace falta `gestionar` y no se tiene, se queda como estaba y se dice por lo bajo).
    useEffect(() => {
        let vivo = true;
        void api
            .marcar([id], { leido: true })
            .then(() => {
                if (vivo) refrescar();
            })
            .catch(() => {});
        return () => {
            vivo = false;
        };
    }, [id]);

    const laCita = useMemo(() => (correo ? correo.cita ?? citaDe({ id: correo.id, fecha: correo.fecha, asunto: correo.asunto }) : ""), [correo]);

    const alCopiar = async () => {
        const hecho = await copiar(laCita);
        if (hecho) {
            setCopiada(true);
            setTimeout(() => setCopiada(false), 2500);
        } else {
            avisar("no pude copiar la cita: selecciónala y cópiala a mano", { error: true });
        }
    };

    const conElCorreo = async (que: string, hacer: () => Promise<unknown>) => {
        if (!correo || marcando) return;
        setMarcando(true);
        try {
            const r = await hacer();
            // `mover` y `marcar` contestan `{ hechos, errores, pendientes }`: si algo quedó en la cola, no se da por hecho.
            if (r && typeof r === "object" && ("errores" in r || "pendientes" in r)) avisarResultado(que, 1, r as ResultadoAccion);
            else avisar(que);
            refrescar();
        } catch (e) {
            alFalloDeEscritura(e);
        } finally {
            setMarcando(false);
        }
    };

    if (error) {
        return (
            <div class="derecha">
                <div class="barra">
                    <BotonMenu />
                    <h1>No se pudo abrir el correo</h1>
                </div>
                <p class="franja franja--error" role="alert">
                    <span>{error}</span>
                    <button type="button" onClick={() => setIntento((n) => n + 1)}>
                        Reintentar
                    </button>
                </p>
                <p class="lectura__volver">
                    <Enlace ruta={{ tipo: "bandeja", contexto }} clase="boton--secundario">
                        Volver a la lista
                    </Enlace>
                </p>
            </div>
        );
    }

    if (!correo) {
        return (
            <div class="derecha">
                <div class="barra barra--lectura">
                    <BotonMenu />
                    <Enlace ruta={{ tipo: "bandeja", contexto }} clase="barra__volver">
                        <span aria-hidden="true" class="barra__flecha">‹</span> {nombreDeCarpeta(contexto.carpeta)}
                    </Enlace>
                </div>
                <div class="esqueleto esqueleto--lectura" aria-hidden="true">
                    <span class="esqueleto__linea esqueleto__linea--titulo" />
                    <span class="esqueleto__linea esqueleto__linea--corta" />
                    <span class="esqueleto__linea" />
                    <span class="esqueleto__linea" />
                    <span class="esqueleto__linea esqueleto__linea--media" />
                </div>
                <p class="solo-lectores" role="status">Abriendo el correo…</p>
            </div>
        );
    }

    const conversacion: MensajeDeHilo[] = hilo.length > 0 ? hilo : [
        {
            id: correo.id,
            cuenta: correo.cuenta,
            fecha: correo.fecha,
            de: correo.de,
            para: correo.para ? correo.para.split(/,\s*(?![^<]*>)/) : [],
            asunto: correo.asunto,
            texto: correo.texto
        }
    ];
    const hayConversacion = conversacion.length > 1;

    // Si está destacado lo dice `leer`, igual que la lista: así se sabe también cuando el correo se abre por su enlace y no está en
    // la lista que hay cargada. El `destacado` de la fila queda de respaldo; al marcarlo se cambia aquí mismo, sin esperar al
    // refresco de la lista.
    const estaDestacado = correo.destacado ?? destacado === true;

    return (
        <div class="derecha">
            <div class="lectura">
                <div class="barra barra--lectura">
                    <BotonMenu />
                    <Enlace ruta={{ tipo: "bandeja", contexto }} clase="barra__volver" titulo="Volver a la lista (u)">
                        <span aria-hidden="true" class="barra__flecha">‹</span> {nombreDeCarpeta(contexto.carpeta)}
                    </Enlace>
                </div>
                <div class="lectura__cabecera">
                    <h1 class="lectura__asunto">{correo.asunto || "(sin asunto)"}</h1>
                    <p class="lectura__meta">
                        <span class={`lectura__cuenta ${tonoDeCuenta(direccionesCuentas, correo.cuenta)}`} title={correo.cuenta}>
                            <span class="punto" aria-hidden="true" /> en: {nombreDeCuenta(cuentas, correo.cuenta)}
                        </span>
                        {hayConversacion ? <span>{conversacion.length} mensajes en la conversación</span> : null}
                    </p>
                    <div class="lectura__acciones">
                        <Enlace ruta={{ tipo: "redactar", modo: "responder", id: correo.id }} clase="boton--secundario" titulo="Responder (r)">
                            Responder
                        </Enlace>
                        <Enlace ruta={{ tipo: "redactar", modo: "todos", id: correo.id }} clase="boton--secundario" titulo="Responder a todos (a)">
                            A todos
                        </Enlace>
                        <Enlace ruta={{ tipo: "redactar", modo: "reenviar", id: correo.id }} clase="boton--secundario" titulo="Reenviar (f)">
                            Reenviar
                        </Enlace>
                        <button
                            type="button"
                            disabled={marcando}
                            aria-pressed={estaDestacado}
                            onClick={() =>
                                void conElCorreo(estaDestacado ? "ya no está destacado" : "destacado", async () => {
                                    const r = await api.marcar([correo.id], { destacado: !estaDestacado });
                                    setCorreo((actual) => (actual ? { ...actual, destacado: !estaDestacado } : actual));
                                    return r;
                                })
                            }
                        >
                            {estaDestacado ? "Quitar destacado" : "Destacar"}
                        </button>
                        <button type="button" disabled={marcando} onClick={() => void conElCorreo("archivado", () => api.mover([correo.id], "archivo"))}>
                            Archivar
                        </button>
                        <button type="button" disabled={marcando} onClick={() => void conElCorreo("a la papelera", () => api.mover([correo.id], "papelera"))}>
                            Papelera
                        </button>
                        <button
                            type="button"
                            disabled={marcando}
                            onClick={() =>
                                void conElCorreo("marcado como no leído", () => api.marcar([correo.id], { leido: false })).then(() =>
                                    navegar({ tipo: "bandeja", contexto })
                                )
                            }
                        >
                            No leído
                        </button>
                    </div>
                </div>

                {conversacion.map((mensaje, indice) => {
                    const esElAbierto = mensaje.id === correo.id;
                    const expandido = esElAbierto || abiertos.has(mensaje.id);
                    const { principal, cita } = separarCita(mensaje.texto);
                    const alternar = () =>
                        setAbiertos((antes) => {
                            const otra = new Set(antes);
                            if (otra.has(mensaje.id)) otra.delete(mensaje.id);
                            else otra.add(mensaje.id);
                            return otra;
                        });
                    // Un mensaje plegado es una sola fila: quién, lo primero que dice y cuándo.
                    if (!expandido) {
                        return (
                            <article key={`${mensaje.id}-${indice}`} class="mensaje mensaje--plegado">
                                <button type="button" class="mensaje__resumen" aria-expanded={false} onClick={alternar}>
                                    <span class="mensaje__quien">{nombreDe(mensaje.de)}</span>
                                    <span class="mensaje__extracto">{extractoDe(mensaje.texto)}</span>
                                    <span class="mensaje__fecha" title={fechaCompleta(mensaje.fecha)}>
                                        {fechaDeMensaje(mensaje.fecha)}
                                    </span>
                                </button>
                            </article>
                        );
                    }
                    return (
                        <article key={`${mensaje.id}-${indice}`} class="mensaje">
                            <div class="mensaje__cabecera">
                                <h3 class="mensaje__de">
                                    <span class="mensaje__quien">{nombreDe(mensaje.de)}</span>{" "}
                                    <span class="mensaje__direccion">&lt;{direccionDe(mensaje.de)}&gt;</span>
                                </h3>
                                <span class="mensaje__fecha" title={fechaCompleta(mensaje.fecha)}>
                                    {fechaDeMensaje(mensaje.fecha)}
                                </span>
                                <span class="mensaje__para">para {mensaje.para.map((p) => direccionDe(p)).join(", ") || direccionDe(mensaje.de)}</span>
                                {!esElAbierto ? (
                                    <button type="button" aria-expanded={true} onClick={alternar}>
                                        Recoger
                                    </button>
                                ) : null}
                            </div>
                            <div class="mensaje__cuerpo">
                                <CorreoHtml
                                    texto={principal}
                                    html={esElAbierto ? correo.html ?? null : null}
                                    etiqueta={`Mensaje de ${nombreDe(mensaje.de)}`}
                                />
                                {cita ? (
                                    <details class="cita">
                                        <summary>Mostrar lo citado ({cita.split("\n").length} líneas)</summary>
                                        <pre>{cita}</pre>
                                    </details>
                                ) : null}
                            </div>
                        </article>
                    );
                })}

                {correo.adjuntos && correo.adjuntos.length > 0 ? (
                    <div class="mensaje__cuerpo">
                        <span class="tarjeta__meta">Adjuntos</span>
                        <ul class="adjuntos">
                            {correo.adjuntos.map((adjunto) => (
                                <li key={adjunto.indice}>
                                    <span>{adjunto.nombre}</span>
                                    <span class="tarjeta__meta">{tamanoLegible(adjunto.tamano)}</span>
                                    <button type="button" onClick={() => void descargarAdjunto(correo.id, adjunto.indice)}>
                                        Descargar
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}

                <div class="cita-id">
                    <code>{laCita}</code>
                    <button type="button" onClick={() => void alCopiar()}>
                        {copiada ? "Copiada" : "Copiar cita"}
                    </button>
                </div>
            </div>
        </div>
    );
}
