// Escribir: redactar, responder, responder a todos y reenviar, eligiendo desde qué cuenta. Los borradores se guardan solos **con
// su versión** (si el mismo borrador se editó en otro sitio, se avisa en vez de pisarlo), y al enviar se ve la retención del
// servidor con su cuenta atrás y su «deshacer» (§5 y `docs/API.md`).

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { FalloApi, api, claveIdempotencia } from "../api/cliente";
import type { ResultadoEnvio } from "../api/tipos";
import { Enlace } from "../componentes/Enlace";
import { alFallo, avisar, useAlmacen } from "../estado/almacen";
import { segundosHasta } from "../modelo/fechas";
import { comoDirecciones } from "../modelo/remitente";
import { navegar } from "../modelo/rutas";

type AdjuntoParaEnviar = { nombre: string; tipo: string; base64: string; tamano: number };

/** Los campos del mensaje que se está escribiendo. */
type Datos = {
    de: string;
    para: string;
    cc: string;
    cco: string;
    asunto: string;
    texto: string;
    adjuntos: AdjuntoParaEnviar[];
};

const vacio: Datos = { de: "", para: "", cc: "", cco: "", asunto: "", texto: "", adjuntos: [] };

/** Las direcciones de una cabecera escrita a mano (`Ana <a@x>, b@y`). */
const direccionesEscritas = (texto: string): string[] =>
    String(texto ?? "")
        .split(/[,;]/)
        .map((x) => x.trim())
        .filter(Boolean);

/** Leer un archivo como base64 (para adjuntarlo). */
function comoBase64(archivo: File): Promise<AdjuntoParaEnviar> {
    return new Promise((resolver, rechazar) => {
        const lector = new FileReader();
        lector.onerror = () => rechazar(new Error(`no pude leer ${archivo.name}`));
        lector.onload = () => {
            const resultado = String(lector.result ?? "");
            const base64 = resultado.slice(resultado.indexOf(",") + 1);
            resolver({ nombre: archivo.name, tipo: archivo.type || "application/octet-stream", base64, tamano: archivo.size });
        };
        lector.readAsDataURL(archivo);
    });
}

export function Redactar({
    modo,
    id
}: {
    modo: "nuevo" | "responder" | "todos" | "reenviar" | "borrador";
    id?: string;
}) {
    const cuentas = useAlmacen((e) => e.cuentas);

    const [datos, setDatos] = useState<Datos>(vacio);
    const [cargando, setCargando] = useState(modo !== "nuevo");
    const [borradorId, setBorradorId] = useState<string | undefined>(modo === "borrador" ? id : undefined);
    const [version, setVersion] = useState<number | undefined>(undefined);
    const [guardando, setGuardando] = useState<"no" | "guardando" | "guardado">("no");
    const [conflicto, setConflicto] = useState<string | null>(null);
    const [enviando, setEnviando] = useState(false);
    const [resultado, setResultado] = useState<ResultadoEnvio | null>(null);
    const [respuestaA, setRespuestaA] = useState<{ enRespuestaA?: string; referencias?: string[]; hilo?: string }>({});
    const [quedan, setQuedan] = useState(0);

    const claveEnvio = useRef<string | null>(null);
    const loGuardado = useRef<string>("");
    const adjuntosEntrada = useRef<HTMLInputElement | null>(null);

    // La cuenta de la que se manda: la primera (o la que toque, si se está editando un borrador o contestando).
    useEffect(() => {
        if (cuentas.length === 0) return;
        setDatos((antes) => (antes.de ? antes : { ...antes, de: cuentas[0]?.correo ?? "" }));
    }, [cuentas]);

    // Rellenar lo que pide la pantalla: un borrador que se edita, o lo que monta `preparar` para contestar o reenviar.
    useEffect(() => {
        if (modo === "nuevo") {
            setCargando(false);
            return;
        }
        if (!id) {
            setCargando(false);
            return;
        }
        const control = new AbortController();
        setCargando(true);
        const pedir =
            modo === "borrador"
                ? api.leerBorrador(id).then((b) => ({
                    de: b.de,
                    para: comoDirecciones(b.para).join(", "),
                    cc: comoDirecciones(b.cc).join(", "),
                    cco: comoDirecciones(b.cco).join(", "),
                    asunto: b.asunto,
                    texto: b.texto,
                    adjuntos: [] as AdjuntoParaEnviar[],
                    version: b.version,
                    borradorId: b.id
                }))
                : api.preparar(id, modo === "reenviar" ? "reenviar" : "responder", modo === "todos", control.signal).then((p) => ({
                    de: p.deSugerido ?? "",
                    para: comoDirecciones(p.para).join(", "),
                    cc: comoDirecciones(p.cc).join(", "),
                    cco: "",
                    asunto: p.asunto,
                    texto: p.citado ? `\n\n${p.citado}` : "",
                    adjuntos: [] as AdjuntoParaEnviar[],
                    version: undefined,
                    borradorId: undefined,
                    respuesta: { enRespuestaA: p.enRespuestaA ?? undefined, referencias: p.referencias, hilo: p.hilo ?? undefined }
                }));

        pedir
            .then((relleno) => {
                setDatos({
                    de: relleno.de || cuentas[0]?.correo || "",
                    para: relleno.para,
                    cc: relleno.cc,
                    cco: relleno.cco,
                    asunto: relleno.asunto,
                    texto: relleno.texto,
                    adjuntos: relleno.adjuntos
                });
                if (relleno.version !== undefined) setVersion(relleno.version);
                if (relleno.borradorId) setBorradorId(relleno.borradorId);
                if ("respuesta" in relleno && relleno.respuesta) setRespuestaA(relleno.respuesta);
                loGuardado.current = JSON.stringify({ ...relleno, version: undefined, borradorId: undefined, respuesta: undefined });
            })
            .catch((e) => {
                if ((e as Error)?.name === "AbortError") return;
                alFallo(e, "no pude preparar el mensaje");
            })
            .finally(() => setCargando(false));
        return () => control.abort();
        // Solo al entrar en la pantalla (el id y el modo son la pantalla).
        // eslint-disable-next-line
    }, [modo, id]);

    /** Lo que se manda a `guardar_borrador`: sin lo que no hace falta. */
    const carga = useMemo(
        () => ({
            cuenta: datos.de || cuentas[0]?.correo,
            de: datos.de || undefined,
            para: direccionesEscritas(datos.para),
            cc: direccionesEscritas(datos.cc),
            cco: direccionesEscritas(datos.cco),
            asunto: datos.asunto,
            texto: datos.texto,
            adjuntos: datos.adjuntos.map((a) => ({ nombre: a.nombre, tipo: a.tipo, base64: a.base64 }))
        }),
        [datos, cuentas]
    );

    const hayAlgo = datos.asunto.trim().length > 0 || datos.texto.trim().length > 0 || datos.para.trim().length > 0;

    // El guardado solo: en cuanto se deja de escribir, se guarda el borrador con su versión.
    useEffect(() => {
        if (modo === "borrador" && cargando) return;
        if (cargando || conflicto || resultado || enviando) return;
        if (!hayAlgo) return;
        const huella = JSON.stringify(carga);
        if (huella === loGuardado.current) return;
        const plazo = setTimeout(() => {
            void (async () => {
                setGuardando("guardando");
                try {
                    const r = await api.guardarBorrador({
                        ...(borradorId ? { id: borradorId } : {}),
                        ...(borradorId && version !== undefined ? { version } : {}),
                        ...carga
                    });
                    setBorradorId(r.id);
                    setVersion(r.version);
                    loGuardado.current = huella;
                    setGuardando("guardado");
                } catch (e) {
                    if (e instanceof FalloApi && e.estado === 409) {
                        setConflicto(e.message);
                        setGuardando("no");
                        return;
                    }
                    if (e instanceof FalloApi && (e.codigo === "falta_version" || e.codigo === "no_es_borrador")) {
                        setConflicto(e.message);
                        setGuardando("no");
                        return;
                    }
                    // El borrador que teníamos delante ya no está en la copia porque otro aparato lo reemplazó (IMAP lo guarda como
                    // un mensaje nuevo, con otro id): lo escrito no se pierde, se guarda como un borrador nuevo, y se dice.
                    if (e instanceof FalloApi && e.estado === 400 && borradorId && /no hay el correo .* en la copia/i.test(e.message)) {
                        setBorradorId(undefined);
                        setVersion(undefined);
                        loGuardado.current = "";
                        setGuardando("no");
                        avisar("El borrador de antes ya no está en el servidor: lo tuyo se guarda como uno nuevo");
                        return;
                    }
                    setGuardando("no");
                    alFallo(e, "no pude guardar el borrador");
                }
            })();
        }, 1200);
        return () => clearTimeout(plazo);
        // eslint-disable-next-line
    }, [carga, hayAlgo, conflicto, resultado, enviando, cargando, borradorId, version]);

    // La cuenta atrás de la retención.
    useEffect(() => {
        if (!resultado?.retiene_hasta) {
            setQuedan(0);
            return undefined;
        }
        const calcular = () => setQuedan(segundosHasta(resultado.retiene_hasta));
        calcular();
        const reloj = setInterval(calcular, 500);
        return () => clearInterval(reloj);
    }, [resultado]);

    // Cuando se acaba la cuenta atrás, el que manda el correo es el servidor: se le pregunta cómo fue hasta saberlo (o hasta que el
    // reloj de los envíos lo cuente). Sin esto la franja se quedaría diciendo «Se manda en 0 s» para siempre.
    useEffect(() => {
        if (!resultado || resultado.estado !== "retenido" || !resultado.envio || quedan > 0) return undefined;
        let vivo = true;
        const mirar = async () => {
            try {
                const envios = await api.envios({ cuenta: resultado.de });
                if (!vivo) return;
                const suyo = envios.find((e) => e.envio === resultado.envio);
                if (suyo && suyo.estado !== "retenido") {
                    setResultado({ ...resultado, estado: suyo.estado, ...(suyo.error ? { aviso: suyo.error } : {}) });
                }
            } catch {
                // Si la pregunta falla, se repite en el siguiente latido: aquí no hay nada que contar.
            }
        };
        void mirar();
        const reloj = setInterval(() => void mirar(), 2000);
        return () => {
            vivo = false;
            clearInterval(reloj);
        };
        // eslint-disable-next-line
    }, [resultado, quedan]);

    const puedeEnviar = datos.para.trim().length > 0 && datos.asunto.trim().length > 0 && !enviando && !resultado;

    const enviar = async () => {
        if (!puedeEnviar) return;
        setEnviando(true);
        // La misma clave si se reintenta (un corte de red no puede mandar el correo dos veces); una nueva por envío.
        claveEnvio.current ??= claveIdempotencia();
        try {
            const r = await api.enviar(
                {
                    ...carga,
                    ...(respuestaA.enRespuestaA ? { en_respuesta_a: respuestaA.enRespuestaA } : {}),
                    ...(respuestaA.referencias?.length ? { referencias: respuestaA.referencias } : {}),
                    ...(respuestaA.hilo ? { hilo: respuestaA.hilo } : {})
                },
                claveEnvio.current
            );
            setResultado(r);
            // La cuenta atrás se pinta ya, sin esperar al primer latido del reloj.
            setQuedan(segundosHasta(r.retiene_hasta));
            // El borrador que se había guardado solo ya no hace falta: se quita del servidor (si se puede).
            if (borradorId) await api.borrarBorrador(borradorId).catch(() => {});
            // El estado y la retención se cuentan en la franja de arriba: un aviso más sería el mismo recado dos veces.
        } catch (e) {
            // Si el fallo es de los que se arreglan cambiando algo, la clave se tira: si no, el servidor devolvería el mismo error.
            if (e instanceof FalloApi && e.estado >= 400 && e.estado < 500) claveEnvio.current = null;
            alFallo(e, "no se pudo enviar");
        } finally {
            setEnviando(false);
        }
    };

    const deshacer = async () => {
        if (!resultado?.envio) return;
        try {
            await api.deshacerEnvio(resultado.envio);
            setResultado(null);
            claveEnvio.current = null;
            avisar("Envío deshecho: no ha salido nada");
        } catch (e) {
            alFallo(e, "no pude deshacer el envío");
        }
    };

    const descartar = async () => {
        if (borradorId) await api.borrarBorrador(borradorId).catch(() => {});
        navegar({ tipo: "bandeja", contexto: { carpeta: modo === "borrador" ? "borradores" : "recibidos" } });
    };

    const titulo = modo === "responder" ? "Responder" : modo === "todos" ? "Responder a todos" : modo === "reenviar" ? "Reenviar" : modo === "borrador" ? "Borrador" : "Escribir";

    if (cargando) return <p class="cargando">Preparando el mensaje…</p>;

    if (cuentas.length === 0) {
        return (
            <div class="vacio">
                <h2>Todavía no hay ninguna cuenta</h2>
                <p>
                    Para escribir hace falta una cuenta de correo. <Enlace ruta={{ tipo: "cuentas" }}>Da una de alta</Enlace>.
                </p>
            </div>
        );
    }

    return (
        <div>
            <div class="barra">
                <h1>{titulo}</h1>
                <span class="barra__hueco" />
                {guardando === "guardando" ? <span class="barra__cuantos">Guardando…</span> : null}
                {guardando === "guardado" ? <span class="barra__cuantos">Borrador guardado</span> : null}
            </div>

            {conflicto ? (
                <p class="franja franja--error" role="alert">
                    {conflicto}
                    <button type="button" onClick={() => window.location.reload()}>
                        Volver a leerlo
                    </button>
                </p>
            ) : null}

            {resultado ? (
                <p class="franja" role="status">
                    {resultado.estado === "retenido"
                        ? quedan > 0
                            ? `Se manda en ${quedan} s`
                            : "Mandándolo…"
                        : resultado.estado === "enviado"
                          ? "Enviado"
                          : `Estado: ${resultado.estado}`}
                    {resultado.rechazados?.length ? ` · rechazados: ${resultado.rechazados.join(", ")}` : ""}
                    {resultado.aviso ? ` · ${resultado.aviso}` : ""}
                    {resultado.estado === "retenido" && resultado.envio ? (
                        <button type="button" class="boton--principal" onClick={() => void deshacer()}>
                            Deshacer
                        </button>
                    ) : null}
                    {resultado.estado !== "retenido" ? (
                        <Enlace ruta={{ tipo: "bandeja", contexto: { carpeta: "enviados" } }} clase="boton--secundario">
                            Ver enviados
                        </Enlace>
                    ) : null}
                </p>
            ) : null}

            <form
                class="formulario"
                onSubmit={(e) => {
                    e.preventDefault();
                    void enviar();
                }}
            >
                <label class="campo">
                    <span>Desde</span>
                    <select value={datos.de} disabled={!!resultado} onChange={(e) => setDatos({ ...datos, de: e.currentTarget.value })}>
                        {cuentas.map((cuenta) => (
                            <option key={cuenta.id} value={cuenta.correo}>
                                {cuenta.correo} · {cuenta.tipo}
                            </option>
                        ))}
                    </select>
                </label>
                <label class="campo">
                    <span>Para</span>
                    <input
                        type="text"
                        value={datos.para}
                        disabled={!!resultado}
                        placeholder="ana@ejemplo.com, Bea <bea@ejemplo.com>"
                        onInput={(e) => setDatos({ ...datos, para: e.currentTarget.value })}
                    />
                </label>
                <div class="campo--mitad">
                    <label class="campo">
                        <span>Cc</span>
                        <input type="text" value={datos.cc} disabled={!!resultado} onInput={(e) => setDatos({ ...datos, cc: e.currentTarget.value })} />
                    </label>
                    <label class="campo">
                        <span>Cco</span>
                        <input type="text" value={datos.cco} disabled={!!resultado} onInput={(e) => setDatos({ ...datos, cco: e.currentTarget.value })} />
                    </label>
                </div>
                <label class="campo">
                    <span>Asunto</span>
                    <input
                        type="text"
                        value={datos.asunto}
                        disabled={!!resultado}
                        onInput={(e) => setDatos({ ...datos, asunto: e.currentTarget.value })}
                    />
                </label>
                <label class="campo">
                    <span>Mensaje</span>
                    <textarea
                        value={datos.texto}
                        disabled={!!resultado}
                        placeholder="Escribe aquí… lo que empieza por «>» se manda como cita"
                        onInput={(e) => setDatos({ ...datos, texto: e.currentTarget.value })}
                    />
                </label>

                <div class="redaccion__pie">
                    <input
                        ref={adjuntosEntrada}
                        type="file"
                        multiple
                        hidden
                        aria-label="Adjuntar archivos"
                        onChange={async (e) => {
                            const archivos = Array.from(e.currentTarget.files ?? []);
                            e.currentTarget.value = "";
                            try {
                                const nuevos = await Promise.all(archivos.map(comoBase64));
                                setDatos((antes) => ({ ...antes, adjuntos: [...antes.adjuntos, ...nuevos] }));
                            } catch (fallo) {
                                alFallo(fallo, "no pude adjuntar el archivo");
                            }
                        }}
                    />
                    <button type="button" class="boton--secundario" disabled={!!resultado} onClick={() => adjuntosEntrada.current?.click()}>
                        Adjuntar
                    </button>
                    {datos.adjuntos.length > 0 ? (
                        <ul class="adjuntos">
                            {datos.adjuntos.map((adjunto, indice) => (
                                <li key={`${adjunto.nombre}-${indice}`}>
                                    <span>{adjunto.nombre}</span>
                                    <button
                                        type="button"
                                        aria-label={`Quitar ${adjunto.nombre}`}
                                        onClick={() =>
                                            setDatos((antes) => ({ ...antes, adjuntos: antes.adjuntos.filter((_, i) => i !== indice) }))
                                        }
                                    >
                                        Quitar
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </div>

                <div class="redaccion__pie">
                    <button type="submit" class="boton--principal" disabled={!puedeEnviar}>
                        {enviando ? "Enviando…" : "Enviar"}
                    </button>
                    <button type="button" class="boton--secundario" onClick={() => void descartar()}>
                        Descartar
                    </button>
                    <span class="redaccion__pista">
                        {datos.para.trim() && datos.asunto.trim()
                            ? "Se guarda solo: si lo editas en otro sitio, te aviso en vez de pisarlo."
                            : "Hacen falta «Para» y «Asunto» para enviar."}
                    </span>
                </div>
            </form>
        </div>
    );
}
