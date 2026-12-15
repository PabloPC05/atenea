// SPDX-License-Identifier: AGPL-3.0
// El cuerpo en HTML de un correo, **aislado**: un WKWebView sin JavaScript, sin red y sin poder navegar a ningún sitio.
//
// El servidor manda el HTML tal cual viene del correo y no lo limpia (es su decisión, está en su `docs/API.md`): lo aísla quien lo
// pinta. Aquí eso son dos cosas que se pueden probar por separado:
//
//   - `HTMLAislado.documento(_:)`: el HTML dentro de una página con su CSP (`default-src 'none'`, ni scripts ni red).
//   - `HTMLAislado.configurar(_:)`: el `WKWebView` sin JavaScript, sin almacén y sin ventanas.
//
// Y una tercera que no se puede probar sin pantalla: cualquier navegación que no sea la carga inicial se cancela, y un enlace se
// abre fuera (en el navegador del sistema), nunca dentro.

import SwiftUI
import WebKit

/// Lo que hace que un HTML de un correo no pueda hacer nada.
public enum HTMLAislado {
    /// La política del documento: ni scripts, ni red, ni marcos, ni formularios. Los estilos en línea y las imágenes `data:` (un
    /// logo incrustado) sí, que es lo que necesita un correo para verse.
    public static let politica = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:"

    /// El documento completo: el HTML del correo, tal cual, dentro de una página con su CSP.
    public static func documento(_ html: String) -> String {
        """
        <!DOCTYPE html>
        <html><head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="\(politica)">
        <style>
          /* Siempre en claro, sobre blanco: un correo trae sus propios colores (texto gris oscuro, fondos) y en oscuro no se leía. */
          :root { color-scheme: light; }
          html { background: #FFFFFF; color: #1C1C1E; }
          body { font: -apple-system-body; margin: 0; padding: 14px; overflow-wrap: break-word; -webkit-text-size-adjust: 100%; }
          img { max-width: 100%; height: auto; }
          a { color: #0a67c2; }
          table { max-width: 100%; }
        </style>
        </head><body>\(html)</body></html>
        """
    }

    /// Las reglas del `WKWebView`: sin JavaScript (ni el de la página ni ventanas), sin almacén y sin datos de antes.
    public static func configurar(_ configuracion: WKWebViewConfiguration) {
        configuracion.defaultWebpagePreferences.allowsContentJavaScript = false
        configuracion.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuracion.websiteDataStore = .nonPersistent()
    }

    /// Si una navegación es la carga inicial del documento (y no un enlace del correo).
    public static func esLaCargaInicial(_ url: URL?) -> Bool {
        guard let esquema = url?.scheme?.lowercased() else { return true }
        return esquema == "about" || esquema == "data"
    }

    /// Los esquemas que se abren fuera; lo demás (un `javascript:`, un `file:`) no se abre.
    public static func seAbreFuera(_ url: URL) -> Bool {
        guard let esquema = url.scheme?.lowercased() else { return false }
        return ["http", "https", "mailto"].contains(esquema)
    }
}

/// El cuerpo HTML de un correo: crece hasta su alto (un solo scroll, el de la lectura) y va sobre blanco en una tarjeta, como en Mail.
public struct VistaCuerpoHTML: View {
    public var html: String
    @State private var alto: CGFloat = 120

    public init(html: String) {
        self.html = html
    }

    public var body: some View {
        WebAislada(html: html, alto: $alto)
            .frame(height: alto)
            #if os(macOS)
            .frame(minWidth: 200)
            #endif
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator.opacity(0.6)))
            .accessibilityLabel("Cuerpo del correo")
    }
}

/// El alto del documento, que mide la app en **su** mundo de JavaScript (`.defaultClient`): el del correo sigue apagado
/// (`allowsContentJavaScript = false`), así que esto no le da al HTML ninguna forma de ejecutar nada.
enum MedidaDelHTML {
    static let guion = "return Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);"
    /// Ni menos de una línea ni un documento sin fin (un correo con 100 000 px de alto se lee igual con su propio scroll).
    static func limitar(_ valor: Double) -> CGFloat {
        CGFloat(min(max(valor, 44), 30_000))
    }

    @MainActor
    static func medir(_ web: WKWebView, _ alto: Binding<CGFloat>) {
        web.callAsyncJavaScript(guion, arguments: [:], in: nil, in: .defaultClient) { resultado in
            guard case let .success(valor) = resultado, let numero = (valor as? NSNumber)?.doubleValue, numero > 0 else { return }
            let nuevo = limitar(numero)
            if abs(nuevo - alto.wrappedValue) > 1 { alto.wrappedValue = nuevo }
        }
    }
}

#if os(iOS)
import UIKit

/// El `WKWebView` que pinta el HTML, sin nada de fuera.
struct WebAislada: UIViewRepresentable {
    var html: String
    @Binding var alto: CGFloat

    func makeCoordinator() -> Coordinador { Coordinador(alto: $alto) }

    func makeUIView(context: Context) -> WKWebView {
        let configuracion = WKWebViewConfiguration()
        HTMLAislado.configurar(configuracion)
        let web = WKWebView(frame: .zero, configuration: configuracion)
        web.navigationDelegate = context.coordinator
        web.isOpaque = true
        web.backgroundColor = .white
        web.scrollView.backgroundColor = .white
        // Crece hasta su alto: el scroll es el de la lectura, no uno dentro de otro.
        web.scrollView.isScrollEnabled = false
        web.allowsLinkPreview = false
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.alto = $alto
        context.coordinator.pintar(html, en: web)
    }

    /// El delegado del web view: la carga inicial se deja, todo lo demás se cancela (y un enlace se abre fuera).
    final class Coordinador: NSObject, WKNavigationDelegate {
        private var pintado: String?
        var alto: Binding<CGFloat>

        init(alto: Binding<CGFloat>) {
            self.alto = alto
        }

        func pintar(_ html: String, en web: WKWebView) {
            guard pintado != html else { return }
            pintado = html
            web.loadHTMLString(HTMLAislado.documento(html), baseURL: nil)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            MedidaDelHTML.medir(webView, alto)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            let url = navigationAction.request.url
            if HTMLAislado.esLaCargaInicial(url) {
                decisionHandler(.allow)
                return
            }
            if let url, HTMLAislado.seAbreFuera(url) {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }
}
#elseif os(macOS)
import AppKit

/// El `WKWebView` que pinta el HTML, sin nada de fuera.
struct WebAislada: NSViewRepresentable {
    var html: String
    @Binding var alto: CGFloat

    func makeCoordinator() -> Coordinador { Coordinador(alto: $alto) }

    func makeNSView(context: Context) -> WKWebView {
        let configuracion = WKWebViewConfiguration()
        HTMLAislado.configurar(configuracion)
        let web = WKWebView(frame: .zero, configuration: configuracion)
        web.navigationDelegate = context.coordinator
        web.allowsLinkPreview = false
        return web
    }

    func updateNSView(_ web: WKWebView, context: Context) {
        context.coordinator.alto = $alto
        context.coordinator.pintar(html, en: web)
    }

    final class Coordinador: NSObject, WKNavigationDelegate {
        private var pintado: String?
        var alto: Binding<CGFloat>

        init(alto: Binding<CGFloat>) {
            self.alto = alto
        }

        func pintar(_ html: String, en web: WKWebView) {
            guard pintado != html else { return }
            pintado = html
            web.loadHTMLString(HTMLAislado.documento(html), baseURL: nil)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            MedidaDelHTML.medir(webView, alto)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            let url = navigationAction.request.url
            if HTMLAislado.esLaCargaInicial(url) {
                decisionHandler(.allow)
                return
            }
            if let url, HTMLAislado.seAbreFuera(url) {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }
}
#endif
