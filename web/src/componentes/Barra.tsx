// Piezas pequeñas que comparten las pantallas: el botón de abrir las carpetas (solo se ve en pantallas estrechas), las filas de
// esqueleto mientras carga y el mensaje único de «no se pudo» con su «Reintentar».

import { poner, reintentar, useAlmacen } from "../estado/almacen";

/** El botón que abre el lateral como panel. En pantallas anchas el lateral ya está a la vista y el botón no se ve. */
export function BotonMenu() {
    const abierto = useAlmacen((e) => e.menuAbierto);
    return (
        <button
            type="button"
            class="barra__menu"
            aria-label="Carpetas y cuentas"
            aria-expanded={abierto}
            onClick={() => poner({ menuAbierto: !abierto })}
        >
            <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false">
                <path d="M3 5.5h14M3 10h14M3 14.5h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
        </button>
    );
}

/** Filas grises que ocupan el sitio de la lista mientras llega. */
export function Esqueleto({ filas = 7 }: { filas?: number }) {
    return (
        <ul class="lista esqueleto" aria-hidden="true">
            {Array.from({ length: filas }, (_, i) => (
                <li key={i} class="esqueleto__fila">
                    <span class="esqueleto__linea esqueleto__linea--corta" />
                    <span class="esqueleto__linea" />
                    <span class="esqueleto__linea esqueleto__linea--media" />
                </li>
            ))}
        </ul>
    );
}

/** Un solo mensaje de lo que no se pudo cargar, con cómo volver a intentarlo. */
export function MensajeDeError({ texto, alReintentar = reintentar }: { texto: string; alReintentar?: () => void }) {
    return (
        <p class="franja franja--error" role="alert">
            <span>{texto}</span>
            <button type="button" onClick={alReintentar}>
                Reintentar
            </button>
        </p>
    );
}
