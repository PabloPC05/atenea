// Los IDs del correo en Atenea: `c_` + 12 caracteres base32 en minúscula, **derivados del `Message-ID` normalizado** (contrato
// común, §6). Son fijos aunque el correo se mueva de carpeta, se marque, se reetiquete o se vuelva a bajar: dos instalaciones que
// vean el mismo correo le ponen el mismo id, y la memoria puede citarlo sin miedo a que cambie.
//
//   [correo: c_3hq8z0v2k1ma · 2026-11-26 · «Asunto»]
//
// - **Sin `Message-ID` no hay derivación posible**: se usa el sustituto que manda el contrato (cuenta + fecha + remitente +
//   asunto). Ese id sigue siendo fijo, pero solo dentro de esta instalación (dos servidores no tienen por qué ponerse de acuerdo
//   en la fecha que le pusieron a un correo que llegó sin cabecera).
// - El alfabeto es **base32 de Crockford en minúscula** (`0123456789abcdefghjkmnpqrstvwxyz`), sin relleno: es el que usa el paquete
//   `@atenea/contrato` de la puerta, y el que encaja con los ejemplos del §6 (`c_3hq8z0v2k1ma` lleva `0` y `1`, que no están en el
//   alfabeto de la RFC 4648). 12 caracteres son 60 bits de un sha256: de sobra para no chocar y estable entre ejecuciones y
//   versiones de Node. Un id con `i`, `l`, `o` o `u` no es del contrato (auditoría del PR #2: la batería de la puerta lo comprueba).
//
// Sin dependencias.

import { createHash } from "node:crypto";

/** El alfabeto de base32 de Crockford en minúscula (sin relleno), el mismo que el paquete del contrato de la puerta. */
const ALFABETO = "0123456789abcdefghjkmnpqrstvwxyz";
/** Los caracteres del id, sin el prefijo. */
export const LARGO_ID = 12;
/** El prefijo de los ids de correo (contrato, §6). */
export const PREFIJO_CORREO = "c_";

/** Los primeros `LARGO_ID` caracteres de un sha256 en base32 minúscula. */
export function base32De(datos, largo = LARGO_ID) {
    const bytes = Buffer.isBuffer(datos) ? datos : createHash("sha256").update(String(datos)).digest();
    let salida = "";
    let bits = 0;
    let valor = 0;
    for (let i = 0; i < bytes.length && salida.length < largo; i += 1) {
        valor = (valor << 8) | bytes[i];
        bits += 8;
        while (bits >= 5 && salida.length < largo) {
            salida += ALFABETO[(valor >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (salida.length < largo && bits > 0) salida += ALFABETO[(valor << (5 - bits)) & 31];
    return salida.slice(0, largo);
}

/**
 * El `Message-ID` normalizado: sin espacios, sin los ángulos y en minúscula. Un `Message-ID` es insensible a mayúsculas según la
 * RFC 5322 (el servidor que lo puso puede haber usado cualquier cosa), así que normalizarlo es lo que hace que el mismo correo dé
 * el mismo id aunque se vuelva a bajar con otra caja.
 */
export function normalizarMessageId(valor) {
    const texto = String(valor ?? "").trim();
    if (!texto) return "";
    // Puede venir con la cabecera entera («Message-ID: <a@b>») o con basura alrededor.
    const conAngulos = /<([^<>]+)>/.exec(texto);
    const dentro = (conAngulos ? conAngulos[1] : texto).replace(/\s+/g, "");
    return dentro.toLowerCase();
}

/** El id `c_…` de un `Message-ID` ya normalizado (o de un texto cualquiera, si se llama así a propósito). */
export function idDeSemilla(semilla) {
    return PREFIJO_CORREO + base32De(String(semilla));
}

/**
 * El id de un correo: del `Message-ID` normalizado si lo tiene; si no, del sustituto del contrato (cuenta + fecha + remitente +
 * asunto). `fecha` va en milisegundos (o como fecha parseable) y se redondea al segundo: el mismo correo bajado por dos
 * instalaciones no coincide al milisegundo, pero sí al segundo.
 */
export function idDeCorreo({ messageId = null, cuenta = "", fecha = 0, de = "", asunto = "" } = {}) {
    const normal = normalizarMessageId(messageId);
    if (normal) return idDeSemilla(normal);
    const t = Number.isFinite(fecha) ? fecha : Date.parse(String(fecha ?? ""));
    const segundos = Number.isFinite(t) ? Math.floor(t / 1000) : 0;
    return idDeSemilla([cuenta, segundos, String(de ?? "").trim().toLowerCase(), String(asunto ?? "").trim()].join("\u0000"));
}

/** ¿Tiene la forma de un id de correo de Atenea? (base32 de Crockford: sin `i`, `l`, `o` ni `u`.) */
export const esIdCorreo = valor => new RegExp(`^${PREFIJO_CORREO}[${ALFABETO}]{${LARGO_ID}}$`).test(String(valor ?? ""));

/** La cita de la memoria para un correo (contrato, §6): `[correo: c_… · 2026-11-26 · «Asunto»]`. */
export function citaDe({ id, fecha = null, asunto = "" } = {}) {
    const dia = fecha ? new Date(fecha).toISOString().slice(0, 10) : "";
    const titulo = String(asunto ?? "").replace(/[«»]/g, "").replace(/\s+/g, " ").trim();
    return `[correo: ${id}${dia ? ` · ${dia}` : ""}${titulo ? ` · «${titulo}»` : ""}]`;
}

/** `true` si un texto cita este id (la cita o el id suelto). */
export function textoCitaId(texto, id) {
    const t = String(texto ?? "");
    if (!t.includes(id)) return false;
    return t.includes(`[correo: ${id}`) || new RegExp(`(^|[^a-z0-9_])${id}($|[^a-z0-9_])`).test(t);
}
