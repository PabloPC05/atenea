// Una fila por conversación: los correos de la lista que son de la misma conversación (mismo `hilo` en la misma cuenta) se juntan en
// una, con su contador. La lista llega ordenada del más nuevo al más viejo, así que el primero de cada conversación es el que
// la representa (su remitente, su asunto, su extracto y su fecha son los del último mensaje).

import type { Correo } from "../api/tipos";

export type Conversacion = {
    /** Una clave estable para la fila. */
    clave: string;
    /** El correo más nuevo de la conversación: el que se abre al pulsar la fila. */
    principal: Correo;
    /** Los ids de todos los correos de la conversación que están en la lista (para seleccionarlos y actuar sobre todos). */
    ids: string[];
    /** Cuántos mensajes tiene la conversación (el servidor cuenta todos; si no lo dice, los que hay en la lista). */
    mensajes: number;
    /** Si algún mensaje de la conversación está sin leer. */
    sinLeer: boolean;
    destacada: boolean;
    conAdjuntos: boolean;
};

export function agrupar(correos: readonly Correo[]): Conversacion[] {
    const porClave = new Map<string, Conversacion>();
    const orden: Conversacion[] = [];
    for (const correo of correos) {
        // Sin `hilo` (un servidor que no lo manda) cada correo es su propia conversación.
        const clave = correo.hilo ? `${correo.cuenta}|${correo.hilo}` : `solo|${correo.id}`;
        const hecha = porClave.get(clave);
        if (!hecha) {
            const nueva: Conversacion = {
                clave,
                principal: correo,
                ids: [correo.id],
                mensajes: Math.max(1, correo.mensajes_en_hilo ?? 1),
                sinLeer: !correo.leido || (correo.sin_leer_en_hilo ?? 0) > 0,
                destacada: correo.destacado === true,
                conAdjuntos: (correo.adjuntos?.length ?? 0) > 0
            };
            porClave.set(clave, nueva);
            orden.push(nueva);
            continue;
        }
        if (!hecha.ids.includes(correo.id)) hecha.ids.push(correo.id);
        hecha.mensajes = Math.max(hecha.mensajes, hecha.ids.length, correo.mensajes_en_hilo ?? 1);
        hecha.sinLeer = hecha.sinLeer || !correo.leido;
        hecha.destacada = hecha.destacada || correo.destacado === true;
        hecha.conAdjuntos = hecha.conAdjuntos || (correo.adjuntos?.length ?? 0) > 0;
    }
    return orden;
}
