// El estado que comparten todas las pantallas: las cuentas, las carpetas con sus no leídos, los avisos cortos y si la sesión
// sigue valiendo. Es pequeño a propósito; cada pantalla se busca lo suyo (la lista, el correo, los borradores) y pide refresco
// con `refrescar()`.
//
// Sin dependencias: un almacén con sus suscriptores y un gancho (`useAlmacen`) para que las vistas se enteren.

import { FalloApi, api, esSinSesion, mensajeDe } from "../api/cliente";
import type { CarpetasDeCuenta, Cuenta, ResultadoAccion } from "../api/tipos";
import { pedirOtrasApps, type AppDeLaSuite } from "../modelo/suite";
import { avisarSinSesionAlPadre } from "../modelo/embebido";
import { useEffect, useState } from "preact/hooks";

export type AccionAviso = { texto: string; hacer: () => void };

export type Aviso = {
    id: number;
    texto: string;
    error?: boolean;
    accion?: AccionAviso;
};

export type Estado = {
    cuentas: Cuenta[];
    carpetas: CarpetasDeCuenta[];
    avisos: Aviso[];
    /** Si la puerta ya no da la sesión por buena (401): hay que volver a entrar. */
    sinSesion: boolean;
    /** Sube cada vez que algo cambia en el buzón: las listas que lo miran se vuelven a pedir. */
    version: number;
    /** Si el flujo de eventos está abierto (para poder decirlo en la barra). */
    enVivo: boolean;
    /** Si no se pudieron leer las cuentas o las carpetas (el lateral lo dice y deja reintentar; no hay aviso aparte). */
    errorLateral: string | null;
    /** Si la lista que se está viendo ha fallado (ella ya lo dice: el lateral no lo repite). */
    errorLista: boolean;
    /** El lateral como panel que se abre y se cierra (solo en pantallas estrechas). */
    menuAbierto: boolean;
    /** Las otras apps de la suite con web (Archivos…), según la puerta: vacío con una sola app, y no se les deja hueco. */
    otrasApps: AppDeLaSuite[];
};

const inicial: Estado = {
    cuentas: [],
    carpetas: [],
    avisos: [],
    sinSesion: false,
    version: 0,
    enVivo: false,
    errorLateral: null,
    errorLista: false,
    menuAbierto: false,
    otrasApps: []
};

let estado: Estado = inicial;
const suscriptores = new Set<() => void>();
let siguienteAviso = 1;

export const leerEstado = (): Estado => estado;

export function suscribir(fn: () => void): () => void {
    suscriptores.add(fn);
    return () => suscriptores.delete(fn);
}

export function poner(parcial: Partial<Estado>): void {
    estado = { ...estado, ...parcial };
    for (const fn of suscriptores) fn();
}

/** Vuelve a pedir la lista y los no leídos (después de mover, marcar, borrar o enviar). */
export function refrescar(): void {
    poner({ version: estado.version + 1 });
    void cargarCarpetas();
}

let avisosVivos = new Map<number, ReturnType<typeof setTimeout>>();

export function avisar(texto: string, { error = false, accion }: { error?: boolean; accion?: AccionAviso } = {}): number {
    const id = siguienteAviso++;
    // Con mayúscula inicial, como una frase (los avisos se arman con trozos que empiezan en minúscula).
    texto = texto.charAt(0).toUpperCase() + texto.slice(1);
    poner({ avisos: [...estado.avisos, { id, texto, ...(error ? { error: true } : {}), ...(accion ? { accion } : {}) }] });
    // Los avisos se van solos a los seis segundos (el que tiene acción, a los diez: da tiempo a leerlo y pulsarlo).
    const plazo = setTimeout(() => cerrarAviso(id), accion ? 10_000 : 6_000);
    plazo.unref?.();
    avisosVivos.set(id, plazo);
    return id;
}

export function cerrarAviso(id: number): void {
    const plazo = avisosVivos.get(id);
    if (plazo) clearTimeout(plazo);
    avisosVivos.delete(id);
    poner({ avisos: estado.avisos.filter((a) => a.id !== id) });
}

/** Un fallo de la API, contado como toca: un 401 es que la sesión ya no vale; el resto, su frase del contrato (§5). */
export function alFallo(e: unknown, contexto?: string): void {
    if ((e as Error)?.name === "AbortError") return;
    if (esSinSesion(e)) {
        avisarSinSesionAlPadre();
        poner({ sinSesion: true });
        return;
    }
    const texto = contexto ? `${contexto}: ${mensajeDe(e)}` : mensajeDe(e);
    avisar(texto, { error: true });
}

const correos = (n: number) => (n === 1 ? "1 correo" : `${n} correos`);

/**
 * Lo que se cuenta de una acción que cambia correo (`mover`, `etiquetar`, `marcar`) que **sí** se hizo (200). Antes se decía «N
 * correos: <lo que fuera>» con el N de los que se pidieron, y si el servidor había hecho solo una parte, o la había dejado en la
 * cola, se daba todo por bueno. Ahora: si todo salió, lo de siempre; si una parte falló, cuántos y por qué (la frase del primero);
 * si algo quedó en la cola, que no está hecho todavía.
 */
export function avisarResultado(nombre: string, total: number, r?: ResultadoAccion | null): void {
    const errores = r?.errores ?? [];
    const pendientes = r?.pendientes?.length ?? 0;
    if (!errores.length && !pendientes) {
        avisar(`${correos(total)}: ${nombre}`);
        return;
    }
    const hechos = r?.hechos?.length ?? Math.max(0, total - errores.length - pendientes);
    const partes = [`${hechos} de ${correos(total)}: ${nombre}`];
    if (pendientes) partes.push(`${pendientes === 1 ? "1 queda" : `${pendientes} quedan`} en la cola hasta que el proveedor conteste`);
    if (errores.length) partes.push(`${errores.length === 1 ? "1 no se pudo" : `${errores.length} no se pudieron`}: ${errores[0]?.error ?? "sin motivo"}`);
    // Con todo en la cola y nada hecho, no es un fallo: es «se hará». Cualquier error, sí.
    avisar(hechos === 0 && !errores.length ? `${correos(pendientes)}: ${nombre} en cuanto el proveedor conteste (quedan en la cola)` : partes.join("; "), {
        error: errores.length > 0
    });
}

/**
 * Cuando una escritura sobre correos no se hizo (el servidor contesta un error del §5, no un 200 con `hechos: []`): **`404 no_esta`**
 * es que ninguno de esos correos está ya en la copia (se borró o se movió desde otro sitio: se dice y se refresca la lista, que
 * seguía enseñándolo) y **`422 no_se_hizo`** que estaban y no se pudo (se enseña la frase del servidor, que ya dice qué y por qué).
 */
export function alFalloDeEscritura(e: unknown): void {
    if (e instanceof FalloApi && e.codigo === "no_esta") {
        avisar(`${mensajeDe(e)}. Ya no está en la copia (¿se borró o se movió desde otro sitio?): se actualiza la lista.`, { error: true });
        refrescar();
        return;
    }
    alFallo(e);
}

/**
 * Las cuentas y las carpetas del lateral. Si fallan no sale ningún aviso suelto: si la lista también falla ya lo dice ella, con su
 * «Reintentar», y si solo falla esto lo dice el lateral. Un 401 sí es cosa de toda la página.
 */
/** Las otras apps de la suite, para la cabecera: se preguntan una vez a la puerta y, si no dice nada, no se enseña nada. */
export async function cargarOtrasApps(): Promise<void> {
    poner({ otrasApps: await pedirOtrasApps() });
}

export async function cargarCuentas(): Promise<void> {
    try {
        const cuentas = await api.cuentas();
        poner({ cuentas, errorLateral: null });
    } catch (e) {
        if (esSinSesion(e)) return alFallo(e);
        if ((e as Error)?.name !== "AbortError") poner({ errorLateral: mensajeDe(e) });
    }
}

export async function cargarCarpetas(): Promise<void> {
    try {
        const carpetas = await api.carpetas();
        poner({ carpetas, errorLateral: null });
    } catch (e) {
        if (esSinSesion(e)) return alFallo(e);
        if ((e as Error)?.name !== "AbortError") poner({ errorLateral: mensajeDe(e) });
    }
}

/** Vuelve a pedirlo todo (cuentas, carpetas y la lista que se mira): el «Reintentar» de los mensajes de error. */
export function reintentar(): void {
    void cargarCuentas();
    refrescar();
}

/** El nombre que se enseña de una cuenta: el que tiene configurado, o lo de antes de la `@`. `quien` es su dirección o su id. */
export function nombreDeCuenta(cuentas: readonly Cuenta[], quien: string): string {
    const cuenta = cuentas.find((c) => c.correo === quien || c.id === quien);
    if (!cuenta) return nombreCorto(quien);
    return cuenta.nombre?.trim() || nombreCorto(cuenta.correo);
}

/** Las direcciones de las cuentas, en el orden de la lista: con eso se calcula el color de cada una. */
export const direcciones = (cuentas: readonly Cuenta[]): string[] => cuentas.map((c) => c.correo);

/** El nombre corto de una cuenta: lo de antes de la `@`. */
export function nombreCorto(correo: string): string {
    return String(correo ?? "").split("@")[0] || correo;
}

/** Los no leídos de la bandeja de entrada de una cuenta (o de todas). */
export function noLeidosDeEntrada(carpetas: readonly CarpetasDeCuenta[], cuenta?: string): number {
    return carpetas
        .filter((c) => !cuenta || c.cuenta === cuenta)
        .reduce((total, c) => total + (c.carpetas.find((x) => x.uso === "entrada")?.no_leidos ?? 0), 0);
}

/** Los no leídos de una carpeta de siempre, sumando todas las cuentas. */
export function noLeidosDeUso(carpetas: readonly CarpetasDeCuenta[], uso: string): number {
    return carpetas.reduce((total, c) => total + c.carpetas.filter((x) => x.uso === uso).reduce((n, x) => n + (x.no_leidos ?? 0), 0), 0);
}

/** Las carpetas y etiquetas de una cuenta que no son las de siempre (para el lateral). */
export function etiquetasDeCuenta(carpetas: readonly CarpetasDeCuenta[], cuenta: string): CarpetasDeCuenta["carpetas"] {
    const suyas = carpetas.find((c) => c.cuenta === cuenta)?.carpetas ?? [];
    const deSiempre = new Set(["entrada", "enviados", "borradores", "papelera", "spam", "archivo", "destacados", "todos"]);
    return suyas.filter((c) => !deSiempre.has(c.uso ?? "") && c.ruta);
}

/** Un gancho para leer un trozo del estado y volver a pintar cuando cambie. */
export function useAlmacen<T>(elegir: (e: Estado) => T): T {
    const [, forzar] = useState(0);
    useEffect(() => suscribir(() => forzar((n: number) => n + 1)), []);
    return elegir(leerEstado());
}
