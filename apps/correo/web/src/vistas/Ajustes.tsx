// Ajustes: los envíos «sin confirmar» (los que pudieron salir y no se reintentan solos, para mirarlos) y las reglas del buzón
// (ver, crear, editar, borrar y aplicar).

import { BotonMenu } from "../componentes/Barra";
import { useEffect, useState } from "preact/hooks";
import { api } from "../api/cliente";
import type { EnvioSinConfirmar, Regla } from "../api/tipos";
import { alFallo, avisar, useAlmacen } from "../estado/almacen";

type BorradorDeRegla = {
    id?: string;
    nombre: string;
    cuenta: string;
    de: string;
    para: string;
    asunto: string;
    texto: string;
    conAdjuntos: boolean;
    mover: string;
    etiquetar: string;
    leido: "" | "si" | "no";
    destacado: "" | "si" | "no";
};

const reglaVacia: BorradorDeRegla = {
    nombre: "",
    cuenta: "",
    de: "",
    para: "",
    asunto: "",
    texto: "",
    conAdjuntos: false,
    mover: "",
    etiquetar: "",
    leido: "",
    destacado: ""
};

const texto = (valor: unknown): string => (typeof valor === "string" ? valor : "");

/** Una regla, a los campos del formulario. */
export function aFormulario(regla: Regla): BorradorDeRegla {
    const si = regla.si ?? {};
    const hacer = regla.hacer ?? {};
    return {
        id: regla.id,
        nombre: regla.nombre ?? "",
        cuenta: regla.cuenta_correo ?? "",
        de: texto(si.de),
        para: texto(si.para),
        asunto: texto(si.asunto),
        texto: texto(si.texto),
        conAdjuntos: si.con_adjuntos === true,
        mover: texto(hacer.mover),
        etiquetar: texto(hacer.categoria),
        leido: hacer.leido === true ? "si" : hacer.leido === false ? "no" : "",
        destacado: hacer.destacado === true ? "si" : hacer.destacado === false ? "no" : ""
    };
}

/** Los argumentos de `crear_regla`/`editar_regla` a partir del formulario. */
export function aArgumentos(formulario: BorradorDeRegla): Record<string, unknown> {
    const si: Record<string, unknown> = {};
    for (const clave of ["de", "para", "asunto", "texto"] as const) {
        if (formulario[clave].trim()) si[clave] = formulario[clave].trim();
    }
    if (formulario.conAdjuntos) si.con_adjuntos = true;
    const hacer: Record<string, unknown> = {};
    if (formulario.mover.trim()) hacer.mover = formulario.mover.trim();
    if (formulario.etiquetar.trim()) hacer.categoria = formulario.etiquetar.trim();
    if (formulario.leido) hacer.leido = formulario.leido === "si";
    if (formulario.destacado) hacer.destacado = formulario.destacado === "si";
    return {
        ...(formulario.id ? { id: formulario.id } : {}),
        nombre: formulario.nombre.trim() || "Regla",
        ...(formulario.cuenta ? { cuenta: formulario.cuenta } : {}),
        si,
        hacer
    };
}

export function Ajustes() {
    const cuentas = useAlmacen((e) => e.cuentas);
    const [sinConfirmar, setSinConfirmar] = useState<EnvioSinConfirmar[]>([]);
    const [reglas, setReglas] = useState<Regla[]>([]);
    const [formulario, setFormulario] = useState<BorradorDeRegla>(reglaVacia);
    const [editando, setEditando] = useState(false);
    const [ocupada, setOcupada] = useState(false);

    const cargar = async () => {
        try {
            const [envios, lista] = await Promise.all([api.sinConfirmar(), api.reglas()]);
            setSinConfirmar(envios.envios ?? []);
            setReglas(Array.isArray(lista) ? lista : []);
        } catch (e) {
            alFallo(e, "no pude leer los ajustes");
        }
    };

    useEffect(() => {
        void cargar();
    }, []);

    const cambiar = (parcial: Partial<BorradorDeRegla>) => setFormulario({ ...formulario, ...parcial });

    const guardar = async (e: Event) => {
        e.preventDefault();
        setOcupada(true);
        try {
            const argumentos = aArgumentos(formulario);
            if (formulario.id) await api.editarRegla(argumentos);
            else await api.crearRegla(argumentos);
            avisar(formulario.id ? "Regla guardada" : "Regla creada");
            setFormulario(reglaVacia);
            setEditando(false);
            await cargar();
        } catch (fallo) {
            alFallo(fallo, "no pude guardar la regla");
        } finally {
            setOcupada(false);
        }
    };

    const borrar = async (regla: Regla) => {
        setOcupada(true);
        try {
            await api.borrarRegla(regla.id);
            avisar("Regla borrada");
            await cargar();
        } catch (fallo) {
            alFallo(fallo, "no pude borrar la regla");
        } finally {
            setOcupada(false);
        }
    };

    const aplicar = async (regla: Regla) => {
        setOcupada(true);
        try {
            const r = await api.aplicarRegla(regla.id);
            // `aplicar_regla` contesta `{ revisados, aplicada_a, mirados, aplicados, errores? }` (docs/API.md): a cuántos de los
            // revisados se aplicó de verdad, y lo que no se pudo.
            const aplicados = r.aplicados ?? r.aplicada_a ?? 0;
            const revisados = r.revisados ?? r.mirados;
            avisar(
                `Regla aplicada: ${aplicados === 1 ? "1 correo" : `${aplicados} correos`}${revisados !== undefined ? ` (de ${revisados} revisados)` : ""}` +
                    `${r.errores?.length ? `, ${r.errores.length} con error` : ""}`
            );
        } catch (fallo) {
            alFallo(fallo, "no pude aplicar la regla");
        } finally {
            setOcupada(false);
        }
    };

    const descartarAvisos = async () => {
        setOcupada(true);
        try {
            const r = await api.descartarSinConfirmar(true);
            avisar(`${r.descartados ?? 0} avisos descartados`);
            await cargar();
        } catch (fallo) {
            alFallo(fallo, "no pude descartarlos");
        } finally {
            setOcupada(false);
        }
    };

    return (
        <div>
            <div class="barra">
                <BotonMenu />
                <h1>Ajustes</h1>
            </div>

            <section class="tarjetas" aria-label="Envíos sin confirmar">
                <h2>Envíos sin confirmar</h2>
                <p class="tarjeta__meta">
                    Los que pudieron salir y no se reintentan solos. Antes de volver a mandarlos se mira en Enviados si de verdad salieron:
                    nunca se mandan dos veces a ciegas.
                </p>
                {sinConfirmar.length === 0 ? <p class="vacio">Ninguno: todo lo que se envió, se sabe.</p> : null}
                {sinConfirmar.length > 0 ? (
                    <table class="tabla">
                        <thead>
                            <tr>
                                <th>Cuenta</th>
                                <th>Acción</th>
                                <th>Intentos</th>
                                <th>Error</th>
                            </tr>
                        </thead>
                        <tbody>
                            {sinConfirmar.map((envio) => (
                                <tr key={envio.id}>
                                    <td>{envio.cuenta ?? "—"}</td>
                                    <td>{envio.accion ?? "enviar"}</td>
                                    <td>{envio.intentos ?? 0}</td>
                                    <td>{envio.error ?? "—"}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : null}
                {sinConfirmar.length > 0 ? (
                    <p>
                        <button type="button" disabled={ocupada} onClick={() => void descartarAvisos()}>
                            Descartar los avisos (no manda nada)
                        </button>
                    </p>
                ) : null}
            </section>

            <section class="tarjetas" aria-label="Reglas">
                <h2>Reglas</h2>
                <p class="tarjeta__meta">Lo que se hace solo con el correo que llega: mover, etiquetar, marcar leído o destacar.</p>
                {reglas.length === 0 ? <p class="vacio">Todavía no hay reglas.</p> : null}
                {reglas.length > 0 ? (
                    <table class="tabla">
                        <thead>
                            <tr>
                                <th>Nombre</th>
                                <th>Cuándo</th>
                                <th>Qué hace</th>
                                <th>Acciones</th>
                            </tr>
                        </thead>
                        <tbody>
                            {reglas.map((regla) => (
                                <tr key={regla.id}>
                                    <td>
                                        {regla.nombre}
                                        {regla.activa === false || regla.activa === 0 ? <span class="tarjeta__meta"> (parada)</span> : null}
                                    </td>
                                    <td>
                                        {Object.entries(regla.si ?? {})
                                            .map(([clave, valor]) => `${clave} = ${String(valor)}`)
                                            .join(" · ") || "—"}
                                    </td>
                                    <td>
                                        {Object.entries(regla.hacer ?? {})
                                            .map(([clave, valor]) => `${clave}: ${String(valor)}`)
                                            .join(" · ") || "—"}
                                    </td>
                                    <td>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setFormulario(aFormulario(regla));
                                                setEditando(true);
                                            }}
                                        >
                                            Editar
                                        </button>
                                        <button type="button" disabled={ocupada} onClick={() => void aplicar(regla)}>
                                            Aplicar
                                        </button>
                                        <button type="button" disabled={ocupada} onClick={() => void borrar(regla)}>
                                            Borrar
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : null}

                <form class="formulario" onSubmit={(e) => void guardar(e)}>
                    <h3>{editando ? `Editar «${formulario.nombre}»` : "Nueva regla"}</h3>
                    <div class="campo--mitad">
                        <label class="campo">
                            <span>Nombre</span>
                            <input type="text" value={formulario.nombre} onInput={(e) => cambiar({ nombre: e.currentTarget.value })} />
                        </label>
                        <label class="campo">
                            <span>Cuenta</span>
                            <select value={formulario.cuenta} onChange={(e) => cambiar({ cuenta: e.currentTarget.value })}>
                                <option value="">Todas</option>
                                {cuentas.map((cuenta) => (
                                    <option key={cuenta.id} value={cuenta.correo}>
                                        {cuenta.correo}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <p class="tarjeta__meta">Cuándo (al menos una condición):</p>
                    <div class="campo--mitad">
                        <label class="campo">
                            <span>De</span>
                            <input type="text" value={formulario.de} onInput={(e) => cambiar({ de: e.currentTarget.value })} />
                        </label>
                        <label class="campo">
                            <span>Para</span>
                            <input type="text" value={formulario.para} onInput={(e) => cambiar({ para: e.currentTarget.value })} />
                        </label>
                    </div>
                    <div class="campo--mitad">
                        <label class="campo">
                            <span>Asunto</span>
                            <input type="text" value={formulario.asunto} onInput={(e) => cambiar({ asunto: e.currentTarget.value })} />
                        </label>
                        <label class="campo">
                            <span>Texto</span>
                            <input type="text" value={formulario.texto} onInput={(e) => cambiar({ texto: e.currentTarget.value })} />
                        </label>
                    </div>
                    <label class="campo--mitad">
                        <span class="tarjeta__meta">
                            <input type="checkbox" checked={formulario.conAdjuntos} onChange={(e) => cambiar({ conAdjuntos: e.currentTarget.checked })} /> con
                            adjuntos
                        </span>
                    </label>
                    <p class="tarjeta__meta">Qué hace (al menos una acción):</p>
                    <div class="campo--mitad">
                        <label class="campo">
                            <span>Mover a</span>
                            <input type="text" value={formulario.mover} placeholder="archivo" onInput={(e) => cambiar({ mover: e.currentTarget.value })} />
                        </label>
                        <label class="campo">
                            <span>Etiquetar con</span>
                            <input type="text" value={formulario.etiquetar} onInput={(e) => cambiar({ etiquetar: e.currentTarget.value })} />
                        </label>
                    </div>
                    <div class="campo--mitad">
                        <label class="campo">
                            <span>Leído</span>
                            <select value={formulario.leido} onChange={(e) => cambiar({ leido: e.currentTarget.value as BorradorDeRegla["leido"] })}>
                                <option value="">No tocar</option>
                                <option value="si">Marcar leído</option>
                                <option value="no">Marcar no leído</option>
                            </select>
                        </label>
                        <label class="campo">
                            <span>Destacado</span>
                            <select value={formulario.destacado} onChange={(e) => cambiar({ destacado: e.currentTarget.value as BorradorDeRegla["destacado"] })}>
                                <option value="">No tocar</option>
                                <option value="si">Destacar</option>
                                <option value="no">Quitar destacado</option>
                            </select>
                        </label>
                    </div>
                    <div class="redaccion__pie">
                        <button type="submit" class="boton--principal" disabled={ocupada}>
                            {editando ? "Guardar los cambios" : "Crear la regla"}
                        </button>
                        {editando ? (
                            <button
                                type="button"
                                onClick={() => {
                                    setFormulario(reglaVacia);
                                    setEditando(false);
                                }}
                            >
                                Cancelar
                            </button>
                        ) : null}
                    </div>
                </form>
            </section>
        </div>
    );
}

