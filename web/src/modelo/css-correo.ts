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
const ALTO_DE_VENTANA = /(?:^|[^a-z0-9_.-])-?(?:\d+\.?\d*|\.\d+)(?:vh|vmin|vmax|dvh|svh|lvh|vb)(?![a-z])/i;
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

/**
 * Una declaración (`color: red`). Devuelve el texto limpio, o `""` si no pasa. `remotas` suma lo que se dejó sin pedir.
 */
function limpiarDeclaracion(cruda: string, imagenes: boolean, cuenta: { remotas: number }): string {
    const corte = cruda.indexOf(":");
    if (corte <= 0) return "";
    const propiedad = cruda.slice(0, corte).trim().toLowerCase();
    let valor = cruda.slice(corte + 1).trim();
    if (!propiedad || !valor) return "";
    if (!/^(?:--[a-z0-9_-]+|-?[a-z][a-z0-9-]*)$/.test(propiedad)) return "";
    if (PROPIEDADES_PROHIBIDAS.has(propiedad)) return "";
    // Las barras invertidas sirven para disfrazar `url(` o `expression(`: no se admiten en ninguna declaración.
    if (/\\/.test(valor)) return "";
    // Una llave dentro de una declaración es CSS anidado o un intento de salirse de la regla.
    if (/[{}]/.test(valor)) return "";

    const importante = /\s*!\s*important\s*$/i.test(valor);
    if (importante) valor = valor.replace(/\s*!\s*important\s*$/i, "").trim();
    const minusculas = valor.toLowerCase();

    if (FUNCIONES_DE_FUERA.test(minusculas) || /javascript:|vbscript:/.test(minusculas)) return "";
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
            const consulta = bloque.preludio.slice("@media".length).trim();
            if (!mediaAdmitida(consulta)) continue;
            const dentro = limpiarHoja(bloque.cuerpo, { imagenes });
            remotas += dentro.remotas;
            if (dentro.css) salida.push(`@media ${consulta} { ${dentro.css} }`);
            continue;
        }
        const selector = bloque.preludio;
        // Un selector vacío o con una arroba o una llave no es una regla de estilo.
        if (!selector || /[@{}]/.test(selector)) continue;
        const declaraciones = limpiarDeclaraciones(bloque.cuerpo, { imagenes });
        remotas += declaraciones.remotas;
        if (declaraciones.css) salida.push(`${selector} { ${declaraciones.css} }`);
    }
    return { css: salida.join("\n"), remotas };
}
