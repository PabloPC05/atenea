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
          :root { color-scheme: light dark; }
          body { font: -apple-system-body; margin: 0; padding: 12px; overflow-wrap: break-word; -webkit-text-size-adjust: 100%; }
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

/// El cuerpo HTML de un correo, con su alto y sus reglas.
public struct VistaCuerpoHTML: View {
    public var html: String
    /// El alto del recuadro: el HTML se desplaza dentro, para que una lista no crezca sin fin.
    public var alto: CGFloat

    public init(html: String, alto: CGFloat = 340) {
        self.html = html
        self.alto = alto
    }

    public var body: some View {
        WebAislada(html: html)
            .frame(height: alto)
            #if os(macOS)
            .frame(minWidth: 200)
            #endif
    }
}

#if os(iOS)
import UIKit

/// El `WKWebView` que pinta el HTML, sin nada de fuera.
struct WebAislada: UIViewRepresentable {
    var html: String

    func makeCoordinator() -> Coordinador { Coordinador() }

    func makeUIView(context: Context) -> WKWebView {
        let configuracion = WKWebViewConfiguration()
        HTMLAislado.configurar(configuracion)
        let web = WKWebView(frame: .zero, configuration: configuracion)
        web.navigationDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.allowsLinkPreview = false
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.pintar(html, en: web)
    }

    /// El delegado del web view: la carga inicial se deja, todo lo demás se cancela (y un enlace se abre fuera).
    final class Coordinador: NSObject, WKNavigationDelegate {
        private var pintado: String?

        func pintar(_ html: String, en web: WKWebView) {
            guard pintado != html else { return }
            pintado = html
            web.loadHTMLString(HTMLAislado.documento(html), baseURL: nil)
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

    func makeCoordinator() -> Coordinador { Coordinador() }

    func makeNSView(context: Context) -> WKWebView {
        let configuracion = WKWebViewConfiguration()
        HTMLAislado.configurar(configuracion)
        let web = WKWebView(frame: .zero, configuration: configuracion)
        web.navigationDelegate = context.coordinator
        web.setValue(false, forKey: "drawsBackground")
        web.allowsLinkPreview = false
        return web
    }

    func updateNSView(_ web: WKWebView, context: Context) {
        context.coordinator.pintar(html, en: web)
    }

    final class Coordinador: NSObject, WKNavigationDelegate {
        private var pintado: String?

        func pintar(_ html: String, en web: WKWebView) {
            guard pintado != html else { return }
            pintado = html
            web.loadHTMLString(HTMLAislado.documento(html), baseURL: nil)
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
