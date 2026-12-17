// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only

// Tema claro/oscuro: sigue al sistema por defecto y se puede fijar a mano (se recuerda).

export type Tema = 'sistema' | 'claro' | 'oscuro';
export type TemaResuelto = 'claro' | 'oscuro';

export const CLAVE_TEMA = 'atenea-tema';

export function normalizarTema(valor: string | null | undefined): Tema {
  if (valor === 'claro' || valor === 'oscuro' || valor === 'sistema') return valor;
  return 'sistema';
}

export function siguienteTema(tema: Tema): Tema {
  if (tema === 'sistema') return 'claro';
  if (tema === 'claro') return 'oscuro';
  return 'sistema';
}

export function etiquetaTema(tema: Tema): string {
  if (tema === 'claro') return 'Tema: claro';
  if (tema === 'oscuro') return 'Tema: oscuro';
  return 'Tema: sistema';
}

export function resolverTema(tema: Tema, prefiereOscuro: boolean): TemaResuelto {
  if (tema === 'sistema') return prefiereOscuro ? 'oscuro' : 'claro';
  return tema;
}

/** Aplica el tema resuelto al `<html>` con `data-tema`, que es lo que leen los estilos. */
export function aplicarTema(
  tema: Tema,
  doc: Document = document,
  prefiereOscuro?: boolean,
): TemaResuelto {
  const prefiere =
    prefiereOscuro ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false);
  const resuelto = resolverTema(tema, prefiere);
  doc.documentElement.dataset.tema = resuelto;
  doc.documentElement.style.colorScheme = resuelto;
  return resuelto;
}

export function leerTemaGuardado(): Tema {
  try {
    return normalizarTema(localStorage.getItem(CLAVE_TEMA));
  } catch {
    return 'sistema';
  }
}

export function guardarTema(tema: Tema): void {
  try {
    localStorage.setItem(CLAVE_TEMA, tema);
  } catch {
    // Almacenamiento no disponible: el tema se queda para esta sesión.
  }
}
