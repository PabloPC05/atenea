// El lateral: la bandeja unificada, cada cuenta con su color y sus carpetas y etiquetas con los no leídos, y el filtro por
// cuenta. Los enlaces son de verdad (`<a href>`), así que cada bandeja tiene su URL y se puede recargar.

import { useState } from "preact/hooks";
import { Enlace } from "./Enlace";
import { direcciones, etiquetasDeCuenta, noLeidosDeEntrada, noLeidosDeUso, useAlmacen, nombreCorto } from "../estado/almacen";
import { tonoDeCuenta } from "../modelo/colores";
import { CARPETAS_DE_SIEMPRE, esLaMisma, tipoDeRuta, type Ruta } from "../modelo/rutas";

export function Lateral({ ruta, alBuscar }: { ruta: Ruta; alBuscar: (q: string) => void }) {
    const cuentas = useAlmacen((e) => e.cuentas);
    const carpetas = useAlmacen((e) => e.carpetas);
    const direccionesCuentas = direcciones(cuentas);
    const [abiertas, setAbiertas] = useState<Record<string, boolean>>({});
    // En el móvil el lateral se come la pantalla: empieza plegado (marca, «Escribir» y el botón de abrirlo) y se abre a mano.
    const [plegado, setPlegado] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 52rem)").matches);

    /** Las carpetas de siempre que tienen algo que enseñar (Recibidos, Enviados, Borradores, Papelera…). */
    const deSiempre = CARPETAS_DE_SIEMPRE.filter((c) => c.clave !== "destacados" || noLeidosDeUso(carpetas, "destacados") > 0);

    return (
        <aside class={`lateral${plegado ? " lateral--plegado" : ""}`} aria-label="Bandejas">
            <div class="lateral__marca">
                <strong>Atenea</strong>
                <span>Correo</span>
                <button type="button" class="lateral__menu" aria-expanded={!plegado} onClick={() => setPlegado(!plegado)}>
                    {plegado ? "Carpetas" : "Cerrar"}
                </button>
            </div>

            <Enlace ruta={{ tipo: "redactar", modo: "nuevo" }} clase="boton--principal" etiqueta="Escribir un correo (c)">
                Escribir
            </Enlace>

            <form
                class="buscador"
                role="search"
                onSubmit={(e) => {
                    e.preventDefault();
                    const campo = new FormData(e.currentTarget as HTMLFormElement).get("q");
                    alBuscar(String(campo ?? ""));
                }}
            >
                <input type="search" name="q" placeholder="Buscar…" aria-label="Buscar en todo el correo" />
                <button type="submit" aria-label="Buscar">
                    Ir
                </button>
            </form>

            <nav aria-label="Carpetas">
                <ul class="nav">
                    {deSiempre.map((carpeta) => {
                        const destino: Ruta = { tipo: "bandeja", contexto: { carpeta: carpeta.clave } };
                        const noLeidos = carpeta.uso === "entrada" ? noLeidosDeEntrada(carpetas) : noLeidosDeUso(carpetas, carpeta.uso);
                        return (
                            <li key={carpeta.clave}>
                                <Enlace ruta={destino} clase="nav__fila" actual={esLaMisma(ruta, destino)}>
                                    <span class="nav__nombre">{carpeta.nombre}</span>
                                    {noLeidos > 0 ? (
                                        <span class="nav__noLeidos" aria-label={`${noLeidos} sin leer`}>
                                            {noLeidos}
                                        </span>
                                    ) : null}
                                </Enlace>
                            </li>
                        );
                    })}
                </ul>
            </nav>

            <nav aria-label="Cuentas">
                <ul class="nav">
                    {cuentas.map((cuenta) => {
                        const tono = tonoDeCuenta(direccionesCuentas, cuenta.correo);
                        const noLeidos = noLeidosDeEntrada(carpetas, cuenta.correo);
                        const suyas = etiquetasDeCuenta(carpetas, cuenta.correo);
                        const abierta = abiertas[cuenta.correo] ?? false;
                        const destinoCuenta: Ruta = { tipo: "bandeja", contexto: { carpeta: "recibidos", cuenta: cuenta.correo } };
                        return (
                            <li key={cuenta.id}>
                                <div class={`nav__fila nav__fila--cuenta ${tono}`}>
                                    <button
                                        type="button"
                                        class="nav__flecha"
                                        aria-expanded={abierta}
                                        aria-label={`${abierta ? "Plegar" : "Desplegar"} las carpetas de ${cuenta.correo}`}
                                        onClick={() => setAbiertas({ ...abiertas, [cuenta.correo]: !abierta })}
                                    >
                                        {abierta ? "▾" : "▸"}
                                    </button>
                                    <span class="punto" aria-hidden="true" />
                                    <Enlace ruta={destinoCuenta} clase="nav__nombre" actual={esLaMisma(ruta, destinoCuenta)} titulo={cuenta.correo}>
                                        {nombreCorto(cuenta.correo)}
                                    </Enlace>
                                    {noLeidos > 0 ? (
                                        <span class="nav__noLeidos" aria-label={`${noLeidos} sin leer en ${cuenta.correo}`}>
                                            {noLeidos}
                                        </span>
                                    ) : null}
                                </div>
                                {abierta ? (
                                    <ul class="nav">
                                        {CARPETAS_DE_SIEMPRE.map((carpeta) => {
                                            const destino: Ruta = {
                                                tipo: "bandeja",
                                                contexto: { carpeta: carpeta.clave, cuenta: cuenta.correo }
                                            };
                                            const cuentaCarpetas = carpetas.find((c) => c.cuenta === cuenta.correo);
                                            const suya = cuentaCarpetas?.carpetas.find((x) => x.uso === carpeta.uso);
                                            return (
                                                <li key={`${cuenta.id}-${carpeta.clave}`}>
                                                    <Enlace ruta={destino} clase="nav__fila nav__carpeta" actual={esLaMisma(ruta, destino)}>
                                                        <span class="nav__nombre">{carpeta.nombre}</span>
                                                        {suya?.no_leidos ? (
                                                            <span class="nav__noLeidos" aria-label={`${suya.no_leidos} sin leer`}>
                                                                {suya.no_leidos}
                                                            </span>
                                                        ) : null}
                                                    </Enlace>
                                                </li>
                                            );
                                        })}
                                        {suyas.map((etiqueta) => {
                                            const destino: Ruta = {
                                                tipo: "bandeja",
                                                contexto: { carpeta: etiqueta.ruta, cuenta: cuenta.correo, etiqueta: etiqueta.ruta }
                                            };
                                            return (
                                                <li key={`${cuenta.id}-etiqueta-${etiqueta.ruta}`}>
                                                    <Enlace ruta={destino} clase="nav__fila nav__carpeta" actual={esLaMisma(ruta, destino)}>
                                                        <span class="nav__nombre">{etiqueta.nombre || etiqueta.ruta}</span>
                                                        {etiqueta.no_leidos ? (
                                                            <span class="nav__noLeidos" aria-label={`${etiqueta.no_leidos} sin leer`}>
                                                                {etiqueta.no_leidos}
                                                            </span>
                                                        ) : null}
                                                    </Enlace>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            </nav>

            <div class="lateral__pie">
                <Enlace ruta={{ tipo: "cuentas" }} clase="nav__fila" actual={tipoDeRuta(ruta) === "cuentas"}>
                    Cuentas
                </Enlace>
                <Enlace ruta={{ tipo: "ajustes" }} clase="nav__fila" actual={tipoDeRuta(ruta) === "ajustes"}>
                    Ajustes
                </Enlace>
                <Enlace ruta={{ tipo: "ayuda" }} clase="nav__fila" actual={tipoDeRuta(ruta) === "ayuda"}>
                    Atajos <kbd>?</kbd>
                </Enlace>
            </div>
        </aside>
    );
}
