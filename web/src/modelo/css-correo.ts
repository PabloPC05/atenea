// El CSS de un correo, limpio.
//
// Un correo trae su estilo en `<style>` y en `style="…"`. Para que se vea como lo hizo quien lo mandó hay que dejarlo pasar, y como
// lo escribe cualquiera, aquí se filtra **antes** de que llegue a ningún sitio: lo que no está en la lista de lo que se admite, no
// pasa. Este filtro es la valla del CSS, igual que DOMPurify lo es del HTML.
//
// Lo que se quita siempre, por muy inocente que parezca:
//   · todo lo que pida algo de fuera: `url(…)` (salvo una imagen `https:` en un fondo, y solo cuando se ha pedido «mostrar
//     imágenes»; o una imagen que viene dentro del propio correo, `data:image/…`), `@import`, `@font-face` (fuentes), `image-set`,
//     `src()`, `element()`, `paint()`, `cross-fade()`… Ninguna fuente ni hoja de fuera entra;
//   · `position: fixed` y `sticky`: un correo no se puede pegar a la pantalla ni tapar la ventana;
//   · las unidades de alto de la ventana (`vh`, `vmin`…): el correo se ajusta a su alto, y un `100vh` lo haría crecer sin fin;
//   · las barras invertidas (`\75 rl(`): es la forma de escribir `url(` sin que se note, así que ninguna declaración las lleva;
//   · `expression()`, `behavior` y `-moz-binding` (ejecutables en navegadores viejos), `zoom` (lo manda la web) y las reglas
//     para el modo oscuro (el correo se ve siempre como un papel claro).
//
// Y, además de lo anterior, **el texto que el filtro no entiende no se emite**: un selector o una condición de `@media` solo pasan si
// no llevan barras invertidas, llaves, `;` ni `@`, y si sus comillas, paréntesis y corchetes cierran bien (con la misma disciplina
// de pila que el navegador); y de las funciones de un valor solo valen las de una lista corta (colores, `calc`, degradados,
// transformaciones, filtros de color…). Es lo que hace que lo que el filtro parte y lo que el navegador lee sea lo mismo: un
// selector como `.a\" ; background:image-set("…")` es, para el navegador, una declaración, y para un filtro de texto, solo un
// selector. Aparte, la web vuelve a mirar el CSS ya limpio con el propio navegador antes de ponerlo (`componentes/CorreoHtml.tsx`).
//
// Y se queda lo de siempre: colores, tipos de letra del sistema, márgenes, anchuras, tablas, bordes, `@media` de pantalla.

export type CssLimpio = {
    css: string;
    /** Cuántas cosas remotas (imágenes `https:` en fondos) se han dejado sin pedir; con ellas se avisa de las imágenes ocultas. */
    remotas: number;
};

const VACIO: CssLimpio = { css: "", remotas: 0 };

/** Funciones de CSS que piden algo de fuera o ejecutan: `url` va aparte (se admite en un caso). */
const FUNCIONES_DE_FUERA = /(?:^|[^a-z0-9_-])(?:-(?:webkit|moz|o|ms)-)?(?:image-set|cross-fade|element|paint|image|src|expression)\s*\(/i;
const URL_EN_VALOR = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;
const ALTO_DE_VENTANA = /(?:^|[^a-z0-9_.-])-?(?:\d+\.?\d*|\.\d+)(?:vh|vmin|vmax|dvh|svh|lvh|vb|cqh|cqb|cqmin|cqmax)(?![a-z])/i;
/**
 * Las únicas funciones que puede llevar un valor (sin el prefijo del fabricante). Todo lo demás (`attr()`, `if()`, `env()`,
 * `image()`, `image-set()`, `src()`, `element()`, `paint()`, `cross-fade()`, `anchor()`, las que se inventen mañana…) se va. `url()` va aparte.
 */
const FUNCIONES_ADMITIDAS = new Set([
    "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix", "light-dark",
    "calc", "min", "max", "clamp", "var", "abs", "sign", "round", "mod", "rem", "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "pow", "sqrt", "hypot", "log", "exp",
    "linear-gradient", "radial-gradient", "conic-gradient", "repeating-linear-gradient", "repeating-radial-gradient", "repeating-conic-gradient",
    "translate", "translatex", "translatey", "translatez", "translate3d", "scale", "scalex", "scaley", "scalez", "scale3d", "rotate", "rotatex", "rotatey", "rotatez", "rotate3d",
    "skew", "skewx", "skewy", "matrix", "matrix3d", "perspective",
    "blur", "brightness", "contrast", "drop-shadow", "grayscale", "hue-rotate", "invert", "opacity", "saturate", "sepia",
    "counter", "counters", "cubic-bezier", "steps", "rect", "inset", "circle", "ellipse", "polygon", "repeat", "minmax", "fit-content"
]);
const MAXIMO_DE_SELECTOR = 600;
const PROPIEDADES_PROHIBIDAS = new Set(["behavior", "-moz-binding", "-ms-behavior", "-webkit-behavior", "zoom"]);
/** Propiedades donde una imagen `https:` es aceptable (cuando se pide). En cualquier otra, un `url()` se va. */
const FONDOS = new Set(["background", "background-image"]);

/** Quita los comentarios de CSS y las marcas `<!--` y `-->` que se ponían en las hojas de antes. */
function sinComentarios(css: string): string {
    return css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ").replace(/<!--|-->/g, " ");
}

/**
 * Parte un texto por un separador en el primer nivel: ni dentro de comillas, ni de paréntesis, ni de llaves. Devuelve los trozos
 * con su separador omitido. Un texto sin cerrar se reparte como está.
 */
function partirPorNivel(texto: string, separador: string): string[] {
    const trozos: string[] = [];
    let actual = "";
    let comilla = "";
    let parentesis = 0;
    let llaves = 0;
    for (let i = 0; i < texto.length; i += 1) {
        const c = texto[i] as string;
        if (comilla) {
            actual += c;
            if (c === "\\" && i + 1 < texto.length) {
                i += 1;
                actual += texto[i] as string;
            } else if (c === comilla) comilla = "";
            continue;
        }
        if (c === '"' || c === "'") comilla = c;
        else if (c === "(") parentesis += 1;
        else if (c === ")") parentesis = Math.max(0, parentesis - 1);
        else if (c === "{") llaves += 1;
        else if (c === "}") llaves = Math.max(0, llaves - 1);
        if (c === separador && parentesis === 0 && llaves === 0) {
            trozos.push(actual);
            actual = "";
            continue;
        }
        actual += c;
    }
    if (actual.trim()) trozos.push(actual);
    return trozos;
}

/** ¿Una imagen que viene dentro del propio correo? No pide nada a nadie. */
const esImagenDentro = (url: string): boolean => /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml)[;,]/i.test(url.trim());


/** Espacios, saltos y tabuladores a un solo espacio: una cadena con un salto es, para el navegador, una cadena rota. */
const aplanar = (texto: string): string => texto.replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();

/**
 * ¿Cierran bien las comillas, los paréntesis y los corchetes? Con la disciplina del navegador: dentro de unos paréntesis, un `]`
 * suelto no cierra nada y un `(` sin cerrar se come el resto. Aquí no se admite nada de eso: cada cierre es el de la última
 * apertura, y no queda ninguna abierta. Sin barras invertidas (ya descartadas antes), las cadenas acaban en su comilla.
 */
function equilibrado(texto: string): boolean {
    const pila: string[] = [];
    let comilla = "";
    for (const c of texto) {
        if (comilla) {
            if (c === comilla) comilla = "";
            continue;
        }
        if (c === '"' || c === "'") comilla = c;
        else if (c === "(" || c === "[") pila.push(c === "(" ? ")" : "]");
        else if (c === ")" || c === "]") {
            if (pila.pop() !== c) return false;
        }
    }
    return !comilla && pila.length === 0;
}

/** Un selector que se puede escribir tal cual en la hoja de salida: sin nada que el navegador lea distinto a como lo parte este filtro. */
function selectorSeguro(crudo: string): string {
    const selector = aplanar(crudo);
    if (!selector || selector.length > MAXIMO_DE_SELECTOR) return "";
    if (/[\\;{}@`]/.test(selector)) return "";
    return equilibrado(selector) ? selector : "";
}

/** Las funciones de un valor (sin las cadenas ni el prefijo del fabricante): `calc(…)` → `calc`. */
function funcionesDe(valor: string): string[] {
    const sinCadenas = valor.replace(/"[^"]*"|'[^']*'/g, '""');
    return Array.from(sinCadenas.matchAll(/([a-z_-][a-z0-9_-]*)\s*\(/gi), (m) => (m[1] as string).toLowerCase().replace(/^-(?:webkit|moz|o|ms)-/, ""));
}

/**
 * Una declaración (`color: red`). Devuelve el texto limpio, o `""` si no pasa. `remotas` suma lo que se dejó sin pedir.
 */
function limpiarDeclaracion(cruda: string, imagenes: boolean, cuenta: { remotas: number }): string {
    const corte = cruda.indexOf(":");
    if (corte <= 0) return "";
    const propiedad = cruda.slice(0, corte).trim().toLowerCase();
    let valor = aplanar(cruda.slice(corte + 1));
    if (!propiedad || !valor) return "";
    if (!/^(?:--[a-z0-9_-]+|-?[a-z][a-z0-9-]*)$/.test(propiedad)) return "";
    if (PROPIEDADES_PROHIBIDAS.has(propiedad)) return "";
    // Las barras invertidas sirven para disfrazar `url(` o `expression(`: no se admiten en ninguna declaración.
    if (/\\/.test(valor)) return "";
    // Una llave dentro de una declaración es CSS anidado o un intento de salirse de la regla.
    if (/[{}]/.test(valor)) return "";
    // Comillas, paréntesis y corchetes que no cierran: el navegador y este filtro no leerían lo mismo (ver arriba).
    if (!equilibrado(valor)) return "";

    const importante = /\s*!\s*important\s*$/i.test(valor);
    if (importante) valor = valor.replace(/\s*!\s*important\s*$/i, "").trim();
    const minusculas = valor.toLowerCase();

    if (FUNCIONES_DE_FUERA.test(minusculas) || /javascript:|vbscript:/.test(minusculas)) return "";
    // Y de las funciones que quedan, solo las de la lista (menos `url`, que se mira más abajo).
    if (funcionesDe(valor).some((nombre) => nombre !== "url" && !FUNCIONES_ADMITIDAS.has(nombre))) return "";
    if (propiedad === "position" && /^(?:-webkit-)?(?:fixed|sticky)\b/.test(minusculas)) return "";
    if (ALTO_DE_VENTANA.test(minusculas)) return "";

    if (/url\s*\(/i.test(minusculas)) {
        let admitida = FONDOS.has(propiedad);
        let remotasAqui = 0;
        for (const hallazgo of valor.matchAll(URL_EN_VALOR)) {
            const url = (hallazgo[1] ?? hallazgo[2] ?? hallazgo[3] ?? "").trim();
            if (esImagenDentro(url)) continue;
            if (/^https:/i.test(url)) {
                remotasAqui += 1;
                if (!imagenes) admitida = false;
                continue;
            }
            // `http:`, rutas relativas, `javascript:`, `file:`…: nunca.
            admitida = false;
        }
        if (!admitida) {
            // Se cuenta lo remoto que se ha dejado sin pedir para que la web ofrezca «Mostrar imágenes».
            if (FONDOS.has(propiedad)) cuenta.remotas += remotasAqui;
            return "";
        }
    }
    return `${propiedad}: ${valor}${importante ? " !important" : ""}`;
}

/** Las declaraciones de un `style="…"` o del cuerpo de una regla, ya limpias y separadas por `;`. */
export function limpiarDeclaraciones(texto: string, { imagenes = false }: { imagenes?: boolean } = {}): CssLimpio {
    const entrada = sinComentarios(String(texto ?? ""));
    if (!entrada.trim()) return VACIO;
    const cuenta = { remotas: 0 };
    const buenas: string[] = [];
    for (const trozo of partirPorNivel(entrada, ";")) {
        const limpia = limpiarDeclaracion(trozo, imagenes, cuenta);
        if (limpia) buenas.push(limpia);
    }
    return { css: buenas.join("; "), remotas: cuenta.remotas };
}

/** Un trozo `preludio { cuerpo }` o `@regla preludio;` de una hoja. */
type Bloque = { preludio: string; cuerpo: string | null };

function bloquesDe(css: string): Bloque[] {
    const bloques: Bloque[] = [];
    let preludio = "";
    let comilla = "";
    let parentesis = 0;
    let i = 0;
    while (i < css.length) {
        const c = css[i] as string;
        if (comilla) {
            preludio += c;
            if (c === "\\" && i + 1 < css.length) {
                i += 1;
                preludio += css[i] as string;
            } else if (c === comilla) comilla = "";
            i += 1;
            continue;
        }
        if (c === "\\" && i + 1 < css.length) {
            // Una barra invertida escapa lo que sigue (un `\"` no abre una cadena, un `\{` no abre un bloque), igual que en el navegador.
            preludio += c + (css[i + 1] as string);
            i += 2;
            continue;
        }
        if (c === '"' || c === "'") {
            comilla = c;
            preludio += c;
        } else if (c === "(") {
            parentesis += 1;
            preludio += c;
        } else if (c === ")") {
            parentesis = Math.max(0, parentesis - 1);
            preludio += c;
        } else if (c === ";" && parentesis === 0) {
            if (preludio.trim().startsWith("@")) bloques.push({ preludio: preludio.trim(), cuerpo: null });
            preludio = "";
        } else if (c === "{" && parentesis === 0) {
            // El cuerpo llega hasta su llave de cierre, contando las anidadas y sin mirar lo que haya entre comillas.
            let profundidad = 1;
            let cuerpo = "";
            let q = "";
            i += 1;
            while (i < css.length) {
                const d = css[i] as string;
                if (q) {
                    cuerpo += d;
                    if (d === "\\" && i + 1 < css.length) {
                        i += 1;
                        cuerpo += css[i] as string;
                    } else if (d === q) q = "";
                    i += 1;
                    continue;
                }
                if (d === '"' || d === "'") q = d;
                else if (d === "{") profundidad += 1;
                else if (d === "}") {
                    profundidad -= 1;
                    if (profundidad === 0) break;
                }
                cuerpo += d;
                i += 1;
            }
            bloques.push({ preludio: preludio.trim(), cuerpo });
            preludio = "";
        } else preludio += c;
        i += 1;
    }
    return bloques;
}

/** Una consulta de `@media` que se admite: de pantalla, sin referencias a fuera y sin el modo oscuro. */
function mediaAdmitida(consulta: string): boolean {
    const texto = consulta.toLowerCase();
    // Lo que se escribe en una condición de pantalla (`screen and (max-width: 480px)`), y nada más: sin llaves, `;`, `@`, barras ni cadenas.
    if (!/^[a-z0-9\s,()\-:.<>=/%_]+$/.test(texto) || !equilibrado(texto)) return false;
    if (/url\s*\(|\\|@|prefers-color-scheme|forced-colors|prefers-contrast/.test(texto)) return false;
    // `print` solo: no aplica a la pantalla.
    return !/^\s*print\s*$/.test(texto);
}

/**
 * Una hoja de estilos (el texto de un `<style>`) limpia: solo reglas de estilo y `@media` de pantalla, y en ellas solo las
 * declaraciones que pasan el filtro. `@import`, `@font-face`, `@keyframes`, `@namespace`, `@page`… se van enteras.
 */
export function limpiarHoja(texto: string, { imagenes = false }: { imagenes?: boolean } = {}): CssLimpio {
    const entrada = sinComentarios(String(texto ?? ""));
    if (!entrada.trim()) return VACIO;
    const salida: string[] = [];
    let remotas = 0;
    for (const bloque of bloquesDe(entrada)) {
        if (bloque.cuerpo === null) continue;
        if (bloque.preludio.startsWith("@")) {
            const nombre = /^@([a-z-]+)/i.exec(bloque.preludio)?.[1]?.toLowerCase();
            if (nombre !== "media") continue;
            const consulta = aplanar(bloque.preludio.slice("@media".length));
            if (!mediaAdmitida(consulta)) continue;
            const dentro = limpiarHoja(bloque.cuerpo, { imagenes });
            remotas += dentro.remotas;
            if (dentro.css) salida.push(`@media ${consulta} { ${dentro.css} }`);
            continue;
        }
        // Un selector vacío, con una arroba, una llave, una barra invertida o sin cerrar bien no es una regla de estilo que se pueda copiar.
        const selector = selectorSeguro(bloque.preludio);
        if (!selector) continue;
        const declaraciones = limpiarDeclaraciones(bloque.cuerpo, { imagenes });
        remotas += declaraciones.remotas;
        if (declaraciones.css) salida.push(`${selector} { ${declaraciones.css} }`);
    }
    return { css: salida.join("\n"), remotas };
}

/**
 * ¿Admite el filtro esta declaración **tal como la entiende el navegador**? La segunda mirada: la web vuelve a leer con el propio
 * navegador el CSS ya limpio y le pasa a cada declaración que éste ha entendido el mismo filtro que a la primera. Si el filtro y el
 * navegador leyeran algo distinto, lo que sobra se quita aquí, antes de que nada se ponga en el marco.
 */
export function declaracionAdmitida(propiedad: string, valor: string, imagenes = false): boolean {
    if (!String(valor ?? "").trim()) return true;
    return limpiarDeclaraciones(`${propiedad}: ${valor}`, { imagenes }).css !== "";
}
