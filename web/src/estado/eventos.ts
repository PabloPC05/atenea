// Los eventos del servidor (§8), en vivo: `EventSource` a `/api/v1/correo/eventos`, del mismo origen. Cuando llega un
// `correo_nuevo`, la lista y los no leídos se refrescan solos (y se avisa, con un enlace para ir a verlo); con un `correo_cambiado`
// (leído, destacado o borrado desde otro cliente), también se refrescan, sin aviso.
//
// El navegador reconecta solo y manda `Last-Event-ID`, así que no se pierde nada al caerse la conexión (contrato §8).

import { PREFIJO_API } from "../api/cliente";
import { avisar, cargarCarpetas, poner, refrescar } from "./almacen";

export type Evento = { tipo: string; id: number; fecha: string; datos?: Record<string, unknown> };

export const RUTA_EVENTOS = `${PREFIJO_API}/eventos`;

/** Abre el flujo de eventos y devuelve cómo cerrarlo. */
export function abrirEventos({ alLlegar }: { alLlegar?: (e: Evento) => void } = {}): () => void {
    if (typeof EventSource !== "function") return () => {};
    let fuente: EventSource | null = null;
    let cerrado = false;

    try {
        fuente = new EventSource(RUTA_EVENTOS);
    } catch {
        return () => {};
    }

    fuente.onopen = () => poner({ enVivo: true });
    fuente.onerror = () => poner({ enVivo: false });

    fuente.onmessage = (mensaje) => {
        let evento: Evento | null = null;
        try {
            evento = JSON.parse(mensaje.data) as Evento;
        } catch {
            return;
        }
        if (!evento) return;
        alLlegar?.(evento);
        if (evento.tipo === "correo_nuevo") {
            const cuantos = Number(evento.datos?.cuantos ?? 1);
            avisar(cuantos > 1 ? `${cuantos} correos nuevos` : "Correo nuevo", {
                accion: { texto: "Ver", hacer: () => window.dispatchEvent(new Event("atenea:correo-nuevo")) }
            });
            refrescar();
        } else if (evento.tipo === "correo_cambiado") {
            // Algo se leyó, se marcó o se borró en otro sitio: la lista y los no leídos se actualizan, sin avisar de nada.
            refrescar();
        } else if (evento.tipo !== "latido") {
            void cargarCarpetas();
        }
    };

    return () => {
        if (cerrado) return;
        cerrado = true;
        fuente?.close();
        poner({ enVivo: false });
    };
}
