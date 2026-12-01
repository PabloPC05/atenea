// El color de cada cuenta: **los mismos colores que la app de iPhone y Mac**, para reconocer una cuenta de un vistazo en todas
// las pantallas de la suite. La paleta y la regla están copiadas de `apple/Fuentes/Comun/Vistas/EstiloAtenea.swift`
// (`ColorDeCuenta`) y de `EstadoApp.colorDeCuenta`: el color es el **índice de la cuenta en la lista**, y una cuenta que no está
// en la lista (un correo viejo) coge el suyo de un hash estable de su dirección.
//
// Las clases `tono-0` … `tono-7` del CSS son las que pintan (la CSP de la suite no deja estilos en línea).

/** Los ocho colores, en el mismo orden que la app: azul, verde, naranja, morado, granate, oliva, turquesa y gris. */
export const PALETA: readonly (readonly [number, number, number])[] = [
    [0.16, 0.47, 0.86],
    [0.1, 0.6, 0.45],
    [0.82, 0.35, 0.12],
    [0.55, 0.25, 0.72],
    [0.8, 0.18, 0.35],
    [0.35, 0.45, 0.2],
    [0.12, 0.55, 0.65],
    [0.45, 0.45, 0.55]
];

/** Un color de la paleta en `#rrggbb` (redondeando como Swift, que también redondea al pintar). */
export function colorDeTono(indice: number): string {
    const [r, g, b] = PALETA[Math.abs(indice) % PALETA.length] as readonly [number, number, number];
    const hex = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0");
    return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** FNV-1a de 64 bits: el mismo texto da el mismo número en todas las ejecuciones (como el `hashEstable` de la app). */
export function hashEstable(texto: string): bigint {
    const MASCARA = 0xffffffffffffffffn;
    let valor = 14695981039346656037n;
    for (const byte of new TextEncoder().encode(texto)) {
        valor = (valor ^ BigInt(byte)) & MASCARA;
        valor = (valor * 1099511628211n) & MASCARA;
    }
    return valor;
}

/**
 * El índice de color de una cuenta: su sitio en la lista o, si no está (un correo de una cuenta que ya no está dada de alta), el
 * hash de su dirección. Es la misma regla que `EstadoApp.colorDeCuenta` de la app.
 */
export function indiceDeCuenta(cuentas: readonly string[], cuenta: string): number {
    const indice = cuentas.indexOf(cuenta);
    // Los índices dan la vuelta a la paleta: con nueve cuentas, la novena repite el color de la primera.
    if (indice >= 0) return indice % PALETA.length;
    return Number(hashEstable(cuenta) % BigInt(PALETA.length));
}

/** La clase del CSS que pinta el color de esa cuenta. */
export function tonoDeCuenta(cuentas: readonly string[], cuenta: string): string {
    return `tono-${indiceDeCuenta(cuentas, cuenta)}`;
}
