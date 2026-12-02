// La web de Correo entera: el lateral, lo que pida la dirección y los avisos. Aquí viven los atajos que no son de la lista
// (`c`, `/`, `?`, `u`, `Esc`), los eventos en vivo y la sesión (un 401 lleva a la página de entrar de la puerta).

import { useEffect, useState } from "preact/hooks";
import { Avisos } from "./componentes/Avisos";
import { Lateral } from "./componentes/Lateral";
import { abrirEventos } from "./estado/eventos";
import { cargarCarpetas, cargarCuentas, useAlmacen } from "./estado/almacen";
import { portadaDeLaPuerta } from "./modelo/portada";
import { escribiendo } from "./modelo/teclado";
import { analizar, navegar, rutaActual, type Ruta } from "./modelo/rutas";
import { Ajustes } from "./vistas/Ajustes";
import { Ayuda, DialogoDeAyuda } from "./vistas/Ayuda";
import { Bandeja } from "./vistas/Bandeja";
import { Buscar } from "./vistas/Buscar";
import { Cuentas } from "./vistas/Cuentas";
import { Redactar } from "./vistas/Redactar";

type RutaBandeja = Extract<Ruta, { tipo: "bandeja" }> | Extract<Ruta, { tipo: "correo" }>;

/** La ruta de la dirección, ya analizada. */
export function rutaDeLaDireccion(): Ruta {
    const { relativa, params } = rutaActual();
    return analizar(relativa, params);
}

export function App() {
    const [ruta, setRuta] = useState<Ruta>(() => rutaDeLaDireccion());
    const [ayuda, setAyuda] = useState(false);
    const sinSesion = useAlmacen((e) => e.sinSesion);
    const enVivo = useAlmacen((e) => e.enVivo);
    const avisos = useAlmacen((e) => e.avisos.length);

    // La dirección manda: al cambiar (un enlace, el botón de atrás), se vuelve a pintar.
    useEffect(() => {
        const alCambiar = () => setRuta(rutaDeLaDireccion());
        const alLlegarCorreo = () => navegar({ tipo: "bandeja", contexto: { carpeta: "recibidos" } });
        window.addEventListener("popstate", alCambiar);
        window.addEventListener("atenea:navegar", alCambiar);
        window.addEventListener("atenea:correo-nuevo", alLlegarCorreo);
        return () => {
            window.removeEventListener("popstate", alCambiar);
            window.removeEventListener("atenea:navegar", alCambiar);
            window.removeEventListener("atenea:correo-nuevo", alLlegarCorreo);
        };
    }, []);

    // Las cuentas y las carpetas, una vez, y después los eventos del servidor.
    useEffect(() => {
        void cargarCuentas();
        void cargarCarpetas();
        return abrirEventos();
    }, []);

    // Los atajos que no son de la lista.
    useEffect(() => {
        const alPulsar = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                setAyuda(false);
                if (ruta.tipo === "correo") navegar({ tipo: "bandeja", contexto: ruta.contexto });
                return;
            }
            if (escribiendo(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === "?" || (e.key === "/" && e.shiftKey)) {
                e.preventDefault();
                setAyuda(true);
            } else if (e.key === "c") {
                e.preventDefault();
                navegar({ tipo: "redactar", modo: "nuevo" });
            } else if (e.key === "/") {
                e.preventDefault();
                document.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
            } else if (e.key === "u" && ruta.tipo === "correo") {
                e.preventDefault();
                navegar({ tipo: "bandeja", contexto: ruta.contexto });
            }
        };
        window.addEventListener("keydown", alPulsar);
        return () => window.removeEventListener("keydown", alPulsar);
    });

    const alBuscar = (q: string) => {
        const limpio = q.trim();
        if (limpio) navegar({ tipo: "buscar", q: limpio });
    };

    const conLista = ruta.tipo === "bandeja" || ruta.tipo === "correo";
    const clases = `principal${conLista ? (ruta.tipo === "correo" ? " principal--lectura" : " principal--lista") : " principal--sola"}`;

    return (
        <div class="app">
            <Lateral ruta={ruta} alBuscar={alBuscar} />

            {sinSesion ? (
                <div class="derecha">
                    <div class="barra">
                        <h1>Hace falta volver a entrar</h1>
                    </div>
                    <div class="vacio">
                        <h2>La sesión de esta instalación ya no vale</h2>
                        <p>
                            La puerta de Atenea es la que guarda la sesión, y ha contestado que no la da por buena. Vuelve a entrar con tu
                            passkey.
                        </p>
                        <p>
                            <a href={portadaDeLaPuerta()} class="boton--principal">
                                Entrar por la puerta
                            </a>
                        </p>
                        <p class="tarjeta__meta">
                            Si acabas de cambiar de dominio, es lo que toca: las passkeys se registran otra vez (contrato §4.1).
                        </p>
                    </div>
                </div>
            ) : (
                <div class={clases}>
                    {conLista ? <Bandeja ruta={ruta as RutaBandeja} /> : null}
                    {ruta.tipo === "buscar" ? <Buscar q={ruta.q} /> : null}
                    {ruta.tipo === "redactar" ? <Redactar modo={ruta.modo} id={ruta.id} /> : null}
                    {ruta.tipo === "cuentas" ? <Cuentas /> : null}
                    {ruta.tipo === "ajustes" ? <Ajustes /> : null}
                    {ruta.tipo === "ayuda" ? <Ayuda /> : null}
                    {!enVivo && conLista ? (
                        <p class="solo-lectores">los eventos en vivo no están llegando</p>
                    ) : null}
                </div>
            )}

            {ayuda ? <DialogoDeAyuda alCerrar={() => setAyuda(false)} /> : null}
            {avisos > 0 ? <Avisos /> : null}
        </div>
    );
}
