// El estado que comparten todas las pantallas: las cuentas, las carpetas con sus no leídos, los avisos cortos y si la sesión
// sigue valiendo. Es pequeño a propósito; cada pantalla se busca lo suyo (la lista, el correo, los borradores) y pide refresco
// con `refrescar()`.
//
// Sin dependencias: un almacén con sus suscriptores y un gancho (`useAlmacen`) para que las vistas se enteren.

import { api, esSinSesion, mensajeDe } from "../api/cliente";
import type { CarpetasDeCuenta, Cuenta } from "../api/tipos";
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
};

const inicial: Estado = {
    cuentas: [],
    carpetas: [],
    avisos: [],
    sinSesion: false,
    version: 0,
    enVivo: false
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
        poner({ sinSesion: true });
        return;
    }
    const texto = contexto ? `${contexto}: ${mensajeDe(e)}` : mensajeDe(e);
    avisar(texto, { error: true });
}

export async function cargarCuentas(): Promise<void> {
    try {
        const cuentas = await api.cuentas();
        poner({ cuentas });
    } catch (e) {
        alFallo(e, "no pude leer las cuentas");
    }
}

export async function cargarCarpetas(): Promise<void> {
    try {
        const carpetas = await api.carpetas();
        poner({ carpetas });
    } catch (e) {
        alFallo(e, "no pude leer las carpetas");
    }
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
