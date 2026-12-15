// La auditoría del CSS del marco con el motor de verdad. Sin dependencias, sin cierres y sin nada de Node: la usan las pruebas de punta
// a punta (como texto, dentro del marco) y el banco del navegador.

/**
 * Lo que mira el motor sobre el CSS que le llegó al marco, sin fiarse de lo que el filtro dice que dejó: cada regla de cada hoja
 * adoptada, el `style` de cada elemento y el estilo ya calculado. Devuelve los problemas (vacío si no hay). Va **sin cierres**: se
 * le pasa a `frame.evaluate` como texto y también se usa dentro del banco de pruebas del navegador.
 */
export function auditar(doc: Document, imagenes: boolean): string[] {
    const mal: string[] = [];
    const vista = doc.defaultView as Window & typeof globalThis;
    const PROHIBIDO = /(?:^|[^a-z0-9_-])(?:-(?:webkit|moz|o|ms)-)?(?:image-set|cross-fade|element|paint|image|src|expression|attr|if|env)\s*\(|@import|@font-face|behavior|binding/i;
    const UNIDADES_DE_VENTANA = /\d(?:vh|vmin|vmax|dvh|svh|lvh|vb|cqh|cqb|cqmin|cqmax)(?![a-z])/i;
    const urlsDe = (valor: string) => Array.from(valor.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi), (m) => (m[1] ?? m[2] ?? m[3] ?? "").trim());
    const revisar = (donde: string, propiedad: string, valor: string) => {
        if (PROHIBIDO.test(valor)) mal.push(`${donde}: ${propiedad}: ${valor.slice(0, 120)}`);
        for (const url of urlsDe(valor)) {
            const admitida = /^data:image\//i.test(url) || (imagenes && /^https:/i.test(url) && /^(?:background|background-image)$/.test(propiedad));
            if (!admitida) mal.push(`${donde}: url no admitida en ${propiedad}: ${url.slice(0, 100)}`);
        }
        if (propiedad === "position" && /^(?:fixed|sticky|-webkit-sticky)$/i.test(valor.trim())) mal.push(`${donde}: position: ${valor}`);
        if (UNIDADES_DE_VENTANA.test(valor)) mal.push(`${donde}: unidad de ventana en ${propiedad}: ${valor.slice(0, 80)}`);
    };
    const reglas = (lista: CSSRuleList, donde: string) => {
        for (const regla of Array.from(lista)) {
            const tipo = regla.constructor.name;
            if (tipo === "CSSStyleRule") {
                const e = regla as CSSStyleRule;
                if (e.cssRules && e.cssRules.length > 0) mal.push(`${donde}: regla anidada en «${e.selectorText}»`);
                for (let i = 0; i < e.style.length; i += 1) {
                    const p = e.style[i] as string;
                    revisar(`${donde} ${e.selectorText}`, p, e.style.getPropertyValue(p));
                }
            } else if (tipo === "CSSMediaRule") {
                reglas((regla as CSSMediaRule).cssRules, `${donde} @media`);
            } else {
                mal.push(`${donde}: regla de otro tipo (${tipo}): ${regla.cssText.slice(0, 120)}`);
            }
        }
    };
    for (const hoja of Array.from(doc.adoptedStyleSheets)) reglas(hoja.cssRules, "hoja");
    for (const elemento of Array.from(doc.querySelectorAll<HTMLElement>("*"))) {
        const s = elemento.style;
        for (let i = 0; i < s.length; i += 1) {
            const p = s[i] as string;
            revisar(`<${elemento.tagName.toLowerCase()}> style`, p, s.getPropertyValue(p));
        }
        const calculado = vista.getComputedStyle(elemento);
        for (const p of ["background-image", "list-style-image", "border-image-source", "mask-image", "-webkit-mask-image", "shape-outside", "cursor", "clip-path", "filter", "offset-path", "-webkit-box-reflect"]) {
            const valor = calculado.getPropertyValue(p);
            for (const url of urlsDe(valor)) {
                if (!/^data:image\//i.test(url) && !(imagenes && /^https:/i.test(url))) mal.push(`<${elemento.tagName.toLowerCase()}> calculado ${p}: ${url.slice(0, 100)}`);
            }
        }
        if (calculado.position === "fixed" || calculado.position === "sticky") mal.push(`<${elemento.tagName.toLowerCase()}> calculado position: ${calculado.position}`);
    }
    return mal;
}
