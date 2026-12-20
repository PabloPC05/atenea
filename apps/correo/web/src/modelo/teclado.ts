// El teclado de la web: qué es un atajo y cuándo no lo es (escribir en un campo no es un atajo).

/** ¿El evento viene de un campo donde se escribe? Entonces la tecla es para el campo y no para la app. */
export function escribiendo(objetivo: EventTarget | null): boolean {
    const el = objetivo as HTMLElement | null;
    if (!el || typeof el.tagName !== "string") return false;
    const etiqueta = el.tagName.toLowerCase();
    return etiqueta === "input" || etiqueta === "textarea" || etiqueta === "select" || el.isContentEditable === true;
}

/** Los atajos de la suite (los de Gmail como referencia). */
export const ATAJOS: { tecla: string; que: string }[] = [
    { tecla: "c", que: "Escribir un correo" },
    { tecla: "r", que: "Responder al correo abierto" },
    { tecla: "a", que: "Responder a todos" },
    { tecla: "f", que: "Reenviar" },
    { tecla: "e", que: "Archivar" },
    { tecla: "#", que: "A la papelera" },
    { tecla: "s", que: "Destacar (o quitar el destacado)" },
    { tecla: "j / k", que: "Bajar y subir por la lista" },
    { tecla: "x", que: "Seleccionar el correo de la lista" },
    { tecla: "Intro", que: "Abrir el correo seleccionado" },
    { tecla: "/", que: "Buscar en todo el correo" },
    { tecla: "Ctrl/⌘ K", que: "Paleta de comandos" },
    { tecla: "u", que: "Volver a la lista" },
    { tecla: "Esc", que: "Cerrar lo que esté abierto" },
    { tecla: "?", que: "Esta ayuda" }
];
