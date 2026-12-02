// El banco del navegador para el CSS y el HTML del correo **sin la red de seguridad de la CSP**: una página sin ninguna política y un
// marco con el mismo `sandbox` que el de la web y el mismo documento (pero sin su `<meta>` de CSP). Lo que se cuele aquí sale de
// verdad a la red de la prueba. Se empaqueta con esbuild al arrancar la prueba.

import { aplicarEstilos } from "../../src/componentes/CorreoHtml";
import { documentoDelMensaje } from "../../src/modelo/correo-html";
import { auditar } from "./auditar";

export async function probar(html: string, imagenes: boolean): Promise<{ mal: string[]; imagenesOcultas: number; enlaces: number; estilos: number }> {
    const r = documentoDelMensaje({ html, texto: "" }, { imagenes, prefijo: "" });
    const documento = r.documento.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "");
    const marco = document.createElement("iframe");
    marco.setAttribute("sandbox", "allow-same-origin");
    marco.setAttribute("referrerpolicy", "no-referrer");
    marco.style.cssText = "width:600px;height:300px;border:0";
    document.body.appendChild(marco);
    await new Promise<void>((listo) => {
        marco.onload = () => listo();
        marco.srcdoc = documento;
    });
    const doc = marco.contentDocument as Document;
    aplicarEstilos(doc, { estilos: r.estilos, hoja: r.hoja, cuerpo: r.cuerpo }, { imagenes });
    await new Promise((listo) => setTimeout(listo, 350));
    const mal = auditar(doc, imagenes);
    marco.remove();
    return { mal, imagenesOcultas: r.imagenesOcultas, enlaces: r.enlaces.length, estilos: r.estilos.length };
}

(window as unknown as { __banco: { probar: typeof probar } }).__banco = { probar };
