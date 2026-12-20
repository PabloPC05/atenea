// La paleta de comandos: solo navegación (carpetas, cuentas, etiquetas y pantallas), sin acciones que cambien el correo.
// Las rutas son las mismas que usan el lateral y los enlaces, así que cada comando lleva a una dirección de verdad.

import type { CarpetasDeCuenta, Cuenta } from "../api/tipos";
import { CARPETAS_DE_SIEMPRE, type Ruta } from "./rutas";

export type Comando = {
    id: string;
    etiqueta: string;
    detalle?: string;
    terminos: string;
    ruta: Ruta;
};

const nombreCortoDe = (cuenta: Cuenta): string => cuenta.nombre?.trim() || cuenta.correo.split("@")[0] || cuenta.correo;

const USOS_DE_SIEMPRE = new Set(["entrada", "enviados", "borradores", "papelera", "spam", "archivo", "destacados", "todos"]);

/** Los comandos de la paleta, con las cuentas y etiquetas que ya hay en el estado. */
export function comandosDePaleta(cuentas: readonly Cuenta[], carpetas: readonly CarpetasDeCuenta[]): Comando[] {
    const comandos: Comando[] = [];

    for (const carpeta of CARPETAS_DE_SIEMPRE) {
        // La papelera se ve en el lateral, pero la paleta no ofrece acciones destructivas.
        if (carpeta.clave === "papelera") continue;
        comandos.push({
            id: `carpeta-${carpeta.clave}`,
            etiqueta: `Ir a ${carpeta.nombre}`,
            detalle: "Carpeta",
            terminos: `ir a ${carpeta.nombre} ${carpeta.clave} bandeja carpeta`,
            ruta: { tipo: "bandeja", contexto: { carpeta: carpeta.clave } }
        });
    }

    for (const cuenta of cuentas) {
        const nombre = nombreCortoDe(cuenta);
        comandos.push({
            id: `cuenta-${cuenta.id}`,
            etiqueta: `Bandeja de ${nombre}`,
            detalle: cuenta.correo,
            terminos: `ir a bandeja cuenta ${nombre} ${cuenta.correo} recibidos`,
            ruta: { tipo: "bandeja", contexto: { carpeta: "recibidos", cuenta: cuenta.correo } }
        });

        const suyas = carpetas.find((c) => c.cuenta === cuenta.correo)?.carpetas ?? [];
        for (const etiqueta of suyas) {
            if (!etiqueta.ruta || USOS_DE_SIEMPRE.has(etiqueta.uso ?? "")) continue;
            const nombreEtiqueta = etiqueta.nombre || etiqueta.ruta;
            comandos.push({
                id: `etiqueta-${cuenta.id}-${etiqueta.ruta}`,
                etiqueta: `Etiqueta «${nombreEtiqueta}»`,
                detalle: `En ${nombre}`,
                terminos: `ir a etiqueta ${nombreEtiqueta} ${nombre} ${cuenta.correo}`,
                ruta: { tipo: "bandeja", contexto: { carpeta: etiqueta.ruta, cuenta: cuenta.correo, etiqueta: etiqueta.ruta } }
            });
        }
    }

    comandos.push(
        {
            id: "vista-escribir",
            etiqueta: "Escribir un correo",
            detalle: "Abrir el formulario",
            terminos: "ir a escribir redactar nuevo correo mensaje",
            ruta: { tipo: "redactar", modo: "nuevo" }
        },
        {
            id: "vista-cuentas",
            etiqueta: "Cuentas",
            detalle: "Cuentas y direcciones",
            terminos: "ir a cuentas direcciones configurar",
            ruta: { tipo: "cuentas" }
        },
        {
            id: "vista-ajustes",
            etiqueta: "Ajustes",
            detalle: "Reglas, envíos y preferencias",
            terminos: "ir a ajustes configuración preferencias reglas",
            ruta: { tipo: "ajustes" }
        },
        {
            id: "vista-ayuda",
            etiqueta: "Atajos de teclado",
            detalle: "Ayuda",
            terminos: "ir a ayuda atajos teclado",
            ruta: { tipo: "ayuda" }
        }
    );

    return comandos;
}

const normalizar = (texto: string): string =>
    String(texto ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();

/** Filtra por palabras: todas las de la consulta tienen que estar en la etiqueta, el detalle o sus términos. */
export function filtrarComandos(comandos: readonly Comando[], consulta: string): Comando[] {
    const palabras = normalizar(consulta).split(/\s+/).filter(Boolean);
    if (palabras.length === 0) return [...comandos];
    return comandos.filter((c) => {
        const texto = normalizar(`${c.etiqueta} ${c.detalle ?? ""} ${c.terminos}`);
        return palabras.every((p) => texto.includes(p));
    });
}
