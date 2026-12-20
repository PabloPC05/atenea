// La paleta de comandos (Cmd/Ctrl+K): un diálogo modal accesible con un campo de filtro y la lista de navegación. Las flechas
// mueven la opción activa, Intro la abre, Escape o pulsar fuera la cierra y quien la abrió recupera el foco.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { navegar } from "../modelo/rutas";
import { filtrarComandos, type Comando } from "../modelo/paleta";

export function Paleta({
    comandos,
    alCerrar
}: {
    comandos: readonly Comando[];
    alCerrar: () => void;
}) {
    const [consulta, setConsulta] = useState("");
    const [activo, setActivo] = useState(0);
    const campo = useRef<HTMLInputElement | null>(null);
    const caja = useRef<HTMLDivElement | null>(null);
    const filtrados = useMemo(() => filtrarComandos(comandos, consulta), [comandos, consulta]);
    const indiceActivo = filtrados.length === 0 ? -1 : Math.min(Math.max(activo, 0), filtrados.length - 1);

    useEffect(() => {
        campo.current?.focus();
    }, []);

    // Si algo intenta llevarse el foco fuera del modal (teclado, un clic raro o un script), vuelve al campo de filtro.
    useEffect(() => {
        const alMoverFoco = (e: FocusEvent) => {
            const destino = e.target as Node | null;
            if (destino && caja.current && !caja.current.contains(destino)) campo.current?.focus();
        };
        document.addEventListener("focusin", alMoverFoco, true);
        return () => document.removeEventListener("focusin", alMoverFoco, true);
    }, []);

    useEffect(() => {
        if (indiceActivo < 0) return;
        document.getElementById(`paleta-opcion-${indiceActivo}`)?.scrollIntoView?.({ block: "nearest" });
    }, [indiceActivo, filtrados]);

    const mover = (paso: number) => {
        if (filtrados.length === 0) return;
        const desde = indiceActivo < 0 ? 0 : indiceActivo;
        setActivo((desde + paso + filtrados.length) % filtrados.length);
    };

    const elegir = (comando: Comando | undefined) => {
        if (!comando) return;
        navegar(comando.ruta);
        alCerrar();
    };

    return (
        <div class="dialogo" onClick={alCerrar}>
            <div
                ref={caja}
                class="dialogo__caja paleta"
                role="dialog"
                aria-modal="true"
                aria-labelledby="paleta-titulo"
                onMouseDown={(e) => {
                    // Un clic en el título o en un texto no interactivo no puede dejar el foco en <body>.
                    if ((e.target as HTMLElement | null)?.tagName !== "INPUT") e.preventDefault();
                }}
                onClick={(e) => {
                    e.stopPropagation();
                    if (!(e.target as HTMLElement | null)?.closest('[role="option"]')) campo.current?.focus();
                }}
                onKeyDown={(e) => {
                    const tecla = e.key;
                    if (tecla === "ArrowDown") {
                        e.preventDefault();
                        e.stopPropagation();
                        mover(1);
                    } else if (tecla === "ArrowUp") {
                        e.preventDefault();
                        e.stopPropagation();
                        mover(-1);
                    } else if (tecla === "Home") {
                        e.preventDefault();
                        e.stopPropagation();
                        setActivo(0);
                    } else if (tecla === "End") {
                        e.preventDefault();
                        e.stopPropagation();
                        setActivo(Math.max(filtrados.length - 1, 0));
                    } else if (tecla === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        elegir(filtrados[indiceActivo]);
                    } else if (tecla === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        alCerrar();
                    } else if (tecla === "Tab") {
                        // El foco se queda en el campo de filtro mientras la paleta está abierta (también con Mayús).
                        e.preventDefault();
                        e.stopPropagation();
                        campo.current?.focus();
                    }
                }}
            >
                <h2 id="paleta-titulo">Paleta de comandos</h2>
                <input
                    ref={campo}
                    class="paleta__campo"
                    type="text"
                    role="combobox"
                    aria-label="Filtrar comandos"
                    aria-autocomplete="list"
                    aria-expanded={filtrados.length > 0 ? "true" : "false"}
                    aria-controls={filtrados.length > 0 ? "paleta-lista" : undefined}
                    aria-activedescendant={indiceActivo >= 0 ? `paleta-opcion-${indiceActivo}` : undefined}
                    placeholder="Escribe para filtrar…"
                    autocomplete="off"
                    spellcheck={false}
                    value={consulta}
                    onInput={(e) => {
                        setConsulta((e.currentTarget as HTMLInputElement).value);
                        setActivo(0);
                    }}
                />
                <p class="solo-lectores" role="status">
                    {filtrados.length === 0
                        ? "Ningún comando coincide"
                        : `${filtrados.length} ${filtrados.length === 1 ? "comando" : "comandos"}`}
                </p>
                {filtrados.length > 0 ? (
                    <ul id="paleta-lista" class="paleta__lista" role="listbox" aria-label="Comandos">
                        {filtrados.map((comando, i) => (
                            <li
                                key={comando.id}
                                id={`paleta-opcion-${i}`}
                                role="option"
                                aria-selected={i === indiceActivo ? "true" : "false"}
                                class="nav__fila paleta__opcion"
                                onMouseDown={(e) => e.preventDefault()}
                                onMouseEnter={() => setActivo(i)}
                                onClick={() => elegir(comando)}
                            >
                                <span class="paleta__etiqueta">{comando.etiqueta}</span>
                                {comando.detalle ? <span class="paleta__detalle">{comando.detalle}</span> : null}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p class="paleta__vacio">Ningún comando coincide con «{consulta.trim()}».</p>
                )}
                <p class="paleta__pista">↑ ↓ para mover · Intro para abrir · Esc para cerrar</p>
            </div>
        </div>
    );
}
