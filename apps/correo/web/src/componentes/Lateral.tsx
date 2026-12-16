// El lateral: la bandeja unificada, cada cuenta con su color y sus carpetas y etiquetas con los no leídos, y el filtro por
// cuenta. Los enlaces son de verdad (`<a href>`), así que cada bandeja tiene su URL y se puede recargar.

import { useState } from "preact/hooks";
import { Enlace } from "./Enlace";
import { MensajeDeError } from "./Barra";
import { direcciones, etiquetasDeCuenta, nombreDeCuenta, noLeidosDeEntrada, noLeidosDeUso, poner, reintentar, useAlmacen } from "../estado/almacen";
import { tonoDeCuenta } from "../modelo/colores";
import { portadaDeLaPuerta } from "../modelo/portada";
import { estaEmbebido } from "../modelo/embebido";
import { CARPETAS_DE_SIEMPRE, esLaMisma, tipoDeRuta, type Ruta } from "../modelo/rutas";

export function Lateral({ ruta, alBuscar }: { ruta: Ruta; alBuscar: (q: string) => void }) {
    const cuentas = useAlmacen((e) => e.cuentas);
    const carpetas = useAlmacen((e) => e.carpetas);
    const direccionesCuentas = direcciones(cuentas);
    const errorLateral = useAlmacen((e) => e.errorLateral);
    const errorLista = useAlmacen((e) => e.errorLista);
    const menuAbierto = useAlmacen((e) => e.menuAbierto);
    const otrasApps = useAlmacen((e) => e.otrasApps);
    const embebido = estaEmbebido();
    const [abiertas, setAbiertas] = useState<Record<string, boolean>>({});
    // Estando en un correo, la carpeta de la que se viene sigue marcada.
    const rutaMarcada: Ruta = ruta.tipo === "correo" ? { tipo: "bandeja", contexto: ruta.contexto } : ruta;

    /** Las carpetas de siempre que tienen algo que enseñar (Recibidos, Enviados, Borradores, Papelera…). */
    const deSiempre = CARPETAS_DE_SIEMPRE.filter((c) => c.clave !== "destacados" || noLeidosDeUso(carpetas, "destacados") > 0);

    return (
        <>
        {menuAbierto ? <div class="lateral__velo" onClick={() => poner({ menuAbierto: false })} aria-hidden="true" /> : null}
        <aside id="lateral" class={`lateral${menuAbierto ? " lateral--abierto" : ""}`} aria-label="Bandejas">
            <div class="lateral__marca">
                {/* El logo lleva a la puerta (su portada, la de `X-Atenea-Portada`); y, si hay más apps con web, un salto a cada una.
                    Embebida en otra web, la cabecera y la navegación de marca las lleva la anfitriona: aquí sobran. */}
                {embebido ? null : (
                    <a class="lateral__logo" href={portadaDeLaPuerta()} title="Ir a Atenea" aria-label="Atenea: ir a la portada">
                        <strong>Atenea</strong>
                    </a>
                )}
                <span>Correo</span>
                {!embebido && otrasApps.length > 0 ? (
                    <nav class="lateral__apps" aria-label="Otras apps de Atenea">
                        {otrasApps.map((a) => (
                            <a key={a.nombre} href={a.ruta}>
                                {a.titulo}
                            </a>
                        ))}
                    </nav>
                ) : null}
                <button type="button" class="lateral__cerrar" aria-label="Cerrar las carpetas" onClick={() => poner({ menuAbierto: false })}>
                    Cerrar
                </button>
            </div>

            <Enlace
                ruta={{ tipo: "redactar", modo: "nuevo" }}
                clase="boton--principal lateral__escribir"
                actual={ruta.tipo === "redactar"}
                etiqueta="Escribir un correo (c)"
            >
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
                                <Enlace ruta={destino} clase="nav__fila" actual={esLaMisma(rutaMarcada, destino)}>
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

            {errorLateral && !errorLista ? <MensajeDeError texto="No se pudieron cargar tus cuentas." alReintentar={reintentar} /> : null}

            <nav aria-label="Cuentas">
                <ul class="nav">
                    {cuentas.map((cuenta) => {
                        const tono = tonoDeCuenta(direccionesCuentas, cuenta.correo);
                        const noLeidos = noLeidosDeEntrada(carpetas, cuenta.correo);
                        const suyas = etiquetasDeCuenta(carpetas, cuenta.correo);
                        // La cuenta de la bandeja que se está viendo se despliega sola, para que se vea dónde estás entre sus carpetas y etiquetas.
                        const esLaActual = rutaMarcada.tipo === "bandeja" && (rutaMarcada.contexto.cuenta === cuenta.correo || rutaMarcada.contexto.cuenta === cuenta.id);
                        const abierta = abiertas[cuenta.correo] ?? esLaActual;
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
                                    <Enlace ruta={destinoCuenta} clase="nav__nombre" actual={esLaMisma(rutaMarcada, destinoCuenta)} titulo={cuenta.correo}>
                                        {nombreDeCuenta(cuentas, cuenta.correo)}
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
                                                    <Enlace ruta={destino} clase="nav__fila nav__carpeta" actual={esLaMisma(rutaMarcada, destino)}>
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
                                                    <Enlace ruta={destino} clase="nav__fila nav__carpeta" actual={esLaMisma(rutaMarcada, destino)}>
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
        </>
    );
}
