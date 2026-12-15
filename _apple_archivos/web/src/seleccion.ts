// La selección de la lista, como en cualquier explorador: un clic elige uno; con Mayúsculas, desde el último hasta el
// que se pulsa; con ⌘/Ctrl, se suma o se quita. Es lógica pura para poder probarla sin navegador.

export type Seleccion = {
  /** Las rutas elegidas. */
  claves: readonly string[];
  /** Por dónde va la última: de donde tira Mayúsculas. */
  ancla: string | null;
};

export const SELECCION_VACIA: Seleccion = { claves: [], ancla: null };

export type Modificadores = { mayusculas?: boolean; control?: boolean };

/** Las claves de una lista, en el orden en que se ven (que es el que manda en un rango). */
const orden = (lista: readonly { ruta: string }[]): string[] => lista.map((elemento) => elemento.ruta);

/**
 * Un clic en una fila. Sin modificadores, se queda sola; con ⌘/Ctrl, se suma o se quita; con Mayúsculas, entra el
 * tramo entre el ancla y la pulsada (y el ancla no se mueve, para poder estirar el tramo con más clics).
 */
export function alClic(seleccion: Seleccion, clave: string, lista: readonly { ruta: string }[], modificadores: Modificadores = {}): Seleccion {
  const claves = orden(lista);
  if (!claves.includes(clave)) return seleccion;

  if (modificadores.mayusculas && seleccion.ancla !== null && claves.includes(seleccion.ancla)) {
    const desde = claves.indexOf(seleccion.ancla);
    const hasta = claves.indexOf(clave);
    const [inicio, fin] = desde <= hasta ? [desde, hasta] : [hasta, desde];
    return { claves: claves.slice(inicio, fin + 1), ancla: seleccion.ancla };
  }

  if (modificadores.control) {
    const yaEstaba = seleccion.claves.includes(clave);
    const siguientes = yaEstaba ? seleccion.claves.filter((otra) => otra !== clave) : [...seleccion.claves, clave];
    return { claves: siguientes, ancla: clave };
  }

  return { claves: [clave], ancla: clave };
}

/** Con la casilla de una fila: suma o quita, sin tocar lo demás. */
export function alMarcar(seleccion: Seleccion, clave: string, marcada: boolean): Seleccion {
  const sin = seleccion.claves.filter((otra) => otra !== clave);
  return { claves: marcada ? [...sin, clave] : sin, ancla: marcada ? clave : seleccion.ancla };
}

/** Todo lo de la carpeta (⌘/Ctrl + A). */
export function seleccionarTodo(lista: readonly { ruta: string }[]): Seleccion {
  const claves = orden(lista);
  return { claves, ancla: claves[claves.length - 1] ?? null };
}

/** ¿Está elegida? */
export const estaElegida = (seleccion: Seleccion, clave: string): boolean => seleccion.claves.includes(clave);

/** Lo elegido, en el orden en que se ve (para mover, copiar o tirar a la papelera en ese orden). */
export function elegidos<T extends { ruta: string }>(seleccion: Seleccion, lista: readonly T[]): T[] {
  return lista.filter((elemento) => seleccion.claves.includes(elemento.ruta));
}
