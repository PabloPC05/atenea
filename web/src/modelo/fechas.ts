// Las fechas, en español y en la zona del navegador (contrato §5: la API manda ISO 8601 con zona). En la lista, lo corto; en el
// correo, la fecha entera; y la cita de la memoria usa `AAAA-MM-DD` (§6).

const CON_HORA = new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit" });
const DIA_Y_MES = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short" });
const CON_ANIO = new Intl.DateTimeFormat("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
const ENTERA = new Intl.DateTimeFormat("es-ES", { dateStyle: "full", timeStyle: "short" });

function comoFecha(iso: string | number | Date): Date | null {
    const fecha = iso instanceof Date ? iso : new Date(iso);
    return Number.isNaN(fecha.getTime()) ? null : fecha;
}

/** El mismo día (en la zona del navegador). */
function esHoy(fecha: Date): boolean {
    const hoy = new Date();
    return fecha.getFullYear() === hoy.getFullYear() && fecha.getMonth() === hoy.getMonth() && fecha.getDate() === hoy.getDate();
}

/** Lo que se ve en la lista: la hora si es de hoy, el día si es de este año y la fecha entera si es más viejo. */
export function fechaCorta(iso: string | number | Date): string {
    const fecha = comoFecha(iso);
    if (!fecha) return "";
    if (esHoy(fecha)) return CON_HORA.format(fecha);
    if (fecha.getFullYear() === new Date().getFullYear()) return DIA_Y_MES.format(fecha);
    return CON_ANIO.format(fecha);
}

const DIA_MES_HORA = new Intl.DateTimeFormat("es-ES", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Ayer (en la zona del navegador). */
function esAyer(fecha: Date): boolean {
    const ayer = new Date();
    ayer.setDate(ayer.getDate() - 1);
    return fecha.getFullYear() === ayer.getFullYear() && fecha.getMonth() === ayer.getMonth() && fecha.getDate() === ayer.getDate();
}

/**
 * La fecha de un mensaje en su cabecera, sin ocupar media línea: «hoy 19:32», «ayer 19:32», «mié 2 dic, 19:32» y, si es de otro
 * año, «02/12/2025». La fecha entera, con su día de la semana, queda en `fechaCompleta` (para el `title`).
 */
export function fechaDeMensaje(iso: string | number | Date): string {
    const fecha = comoFecha(iso);
    if (!fecha) return "";
    if (esHoy(fecha)) return `hoy ${CON_HORA.format(fecha)}`;
    if (esAyer(fecha)) return `ayer ${CON_HORA.format(fecha)}`;
    if (fecha.getFullYear() === new Date().getFullYear()) return DIA_MES_HORA.format(fecha).replace(".", "");
    return CON_ANIO.format(fecha);
}

/** La fecha entera, con su día de la semana: la de la cabecera del correo. */
export function fechaCompleta(iso: string | number | Date): string {
    const fecha = comoFecha(iso);
    if (!fecha) return "";
    return ENTERA.format(fecha);
}

/** La fecha de la cita (§6): `2026-11-26`, sin hora. */
export function fechaDeCita(iso: string | number | Date): string {
    const fecha = comoFecha(iso);
    if (!fecha) return "";
    const dos = (n: number) => String(n).padStart(2, "0");
    return `${fecha.getFullYear()}-${dos(fecha.getMonth() + 1)}-${dos(fecha.getDate())}`;
}

/** Los segundos que quedan hasta un instante (nunca menos de cero). */
export function segundosHasta(iso: string | undefined | null, ahora = Date.now()): number {
    if (!iso) return 0;
    const fecha = comoFecha(iso);
    if (!fecha) return 0;
    return Math.max(0, Math.ceil((fecha.getTime() - ahora) / 1000));
}

/** Un tamaño en bytes, legible. */
export function tamanoLegible(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const unidades = ["B", "KiB", "MiB", "GiB"];
    let valor = bytes;
    let i = 0;
    while (valor >= 1024 && i < unidades.length - 1) {
        valor /= 1024;
        i += 1;
    }
    return `${valor < 10 && i > 0 ? valor.toFixed(1) : Math.round(valor)} ${unidades[i]}`;
}
