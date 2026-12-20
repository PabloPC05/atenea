// La web de Correo entera: el lateral, lo que pida la dirección y los avisos. Aquí viven los atajos que no son de la lista
// (`c`, `/`, `?`, `u`, `Esc`), los eventos en vivo y la sesión (un 401 lleva a la página de entrar de la puerta).

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Avisos } from "./componentes/Avisos";
import { BotonMenu } from "./componentes/Barra";
import { Lateral } from "./componentes/Lateral";
import { Paleta } from "./componentes/Paleta";
import { abrirEventos } from "./estado/eventos";
import { cargarCarpetas, cargarCuentas, cargarOtrasApps, leerEstado, poner, useAlmacen } from "./estado/almacen";
import { Enlace } from "./componentes/Enlace";
import { portadaDeLaPuerta } from "./modelo/portada";
import { escribiendo } from "./modelo/teclado";
import { comandosDePaleta } from "./modelo/paleta";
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
    const [paletaAbierta, setPaletaAbierta] = useState(false);
    const sinSesion = useAlmacen((e) => e.sinSesion);
    const enVivo = useAlmacen((e) => e.enVivo);
    const avisos = useAlmacen((e) => e.avisos.length);
    const cuentas = useAlmacen((e) => e.cuentas);
    const carpetas = useAlmacen((e) => e.carpetas);
    const comandos = useMemo(() => comandosDePaleta(cuentas, carpetas), [cuentas, carpetas]);
    // Quien tenía el foco antes de abrir la paleta lo recupera al cerrarla.
    const focoAntesDePaleta = useRef<HTMLElement | null>(null);
    const paletaEstabaAbierta = useRef(false);

    useEffect(() => {
        if (paletaEstabaAbierta.current && !paletaAbierta) {
            const previo = focoAntesDePaleta.current;
            focoAntesDePaleta.current = null;
            if (previo?.isConnected) previo.focus();
            else document.getElementById("principal")?.focus();
        }
        paletaEstabaAbierta.current = paletaAbierta;
    }, [paletaAbierta]);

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

    // Al ir a otra pantalla, el lateral (si estaba abierto como panel) se cierra.
    const dondeEstoy = JSON.stringify(ruta);
    useEffect(() => poner({ menuAbierto: false }), [dondeEstoy]);

    // Las cuentas y las carpetas, una vez, y después los eventos del servidor.
    useEffect(() => {
        void cargarCuentas();
        void cargarCarpetas();
        void cargarOtrasApps();
        return abrirEventos();
    }, []);

    const abrirPaleta = () => {
        const activo = document.activeElement;
        focoAntesDePaleta.current = activo instanceof HTMLElement && activo !== document.body ? activo : null;
        setPaletaAbierta(true);
    };

    // Los atajos que no son de la lista (y la paleta de comandos con Cmd/Ctrl+K).
    useEffect(() => {
        const alPulsar = (e: KeyboardEvent) => {
            const conPaleta = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k";
            if (paletaAbierta) {
                if (e.key === "Tab") {
                    // Aunque el foco se haya quedado en <body> (un clic en el título), Tab y Mayús+Tab no salen del modal.
                    e.preventDefault();
                    document.querySelector<HTMLInputElement>(".paleta__campo")?.focus();
                } else if (e.key === "Escape" || (conPaleta && !e.repeat)) {
                    e.preventDefault();
                    setPaletaAbierta(false);
                }
                return;
            }
            if (conPaleta) {
                // Escribiendo en un campo, las teclas son para el campo: la paleta no se mete en medio.
                if (e.repeat || escribiendo(e.target)) return;
                e.preventDefault();
                abrirPaleta();
                return;
            }
            if (e.key === "Escape") {
                setAyuda(false);
                if (leerEstado().menuAbierto) {
                    poner({ menuAbierto: false });
                    return;
                }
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
            <a
                href="#principal"
                class="saltar"
                onClick={(e) => {
                    // El `<base>` de la web haría de `#principal` otra página: se enfoca a mano.
                    e.preventDefault();
                    document.getElementById("principal")?.focus();
                }}
            >
                Saltar al contenido
            </a>
            <Lateral ruta={ruta} alBuscar={alBuscar} />

            {sinSesion ? (
                <div class="derecha">
                    <div class="barra">
                        <BotonMenu />
                        <h1>Hace falta volver a entrar</h1>
                    </div>
                    <div class="vacio">
                        <h2>Tu sesión ha caducado</h2>
                        <p>Por seguridad, hay que volver a entrar. Entra con tu passkey para seguir con tu correo.</p>
                        <p>
                            <a href={portadaDeLaPuerta()} class="boton--principal">
                                Entrar de nuevo
                            </a>
                        </p>
                    </div>
                </div>
            ) : (
                <div class={clases} id="principal" tabIndex={-1}>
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

            {ruta.tipo !== "redactar" && !sinSesion ? (
                <Enlace ruta={{ tipo: "redactar", modo: "nuevo" }} clase="boton--principal fab" etiqueta="Escribir un correo">
                    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
                        <path d="M3 17l1-4L14.5 2.5a1.8 1.8 0 012.5 0l.5.5a1.8 1.8 0 010 2.5L7 16z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
                    </svg>
                    <span>Escribir</span>
                </Enlace>
            ) : null}

            {ayuda ? <DialogoDeAyuda alCerrar={() => setAyuda(false)} /> : null}
            {paletaAbierta ? <Paleta comandos={comandos} alCerrar={() => setPaletaAbierta(false)} /> : null}
            {avisos > 0 ? <Avisos /> : null}
        </div>
    );
}
