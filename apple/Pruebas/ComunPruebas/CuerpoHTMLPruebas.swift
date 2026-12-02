// SPDX-License-Identifier: AGPL-3.0
// El HTML de un correo, aislado: lo que se puede probar sin pantalla (el documento con su CSP, el web view sin JavaScript y la regla
// de no navegar). Lo que no se puede probar aquí es que se vea: eso es la app.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
import WebKit
import XCTest

@MainActor
final class CuerpoHTMLPruebas: XCTestCase {
    func testElDocumentoPoneElHtmlDentroDeUnaPaginaSinScriptsNiRed() {
        let html = "<p>Hola <b>Ana</b></p><script>alert('no')</script><img src=\"https://ejemplo.test/lejos.png\">"
        let documento = HTMLAislado.documento(html)
        XCTAssertTrue(documento.contains(html), "el HTML del correo va tal cual: la CSP es la que lo para")
        XCTAssertTrue(documento.contains("Content-Security-Policy"))
        XCTAssertTrue(documento.contains("default-src 'none'"))
        XCTAssertTrue(documento.contains("img-src data:"))
        XCTAssertFalse(documento.contains("script-src"))
        XCTAssertTrue(documento.hasPrefix("<!DOCTYPE html>"))
        XCTAssertTrue(documento.contains("charset=\"utf-8\""))
    }

    func testElWebViewNoDejaJavaScriptNiGuardaNada() {
        let configuracion = WKWebViewConfiguration()
        HTMLAislado.configurar(configuracion)
        XCTAssertFalse(configuracion.defaultWebpagePreferences.allowsContentJavaScript)
        XCTAssertFalse(configuracion.preferences.javaScriptCanOpenWindowsAutomatically)
        XCTAssertFalse(configuracion.websiteDataStore.isPersistent, "ni un almacén que sobreviva a la app")
    }

    func testSoloSeDejaLaCargaInicialYLosEnlacesSeAbrenFuera() {
        XCTAssertTrue(HTMLAislado.esLaCargaInicial(URL(string: "about:blank")))
        XCTAssertTrue(HTMLAislado.esLaCargaInicial(nil))
        XCTAssertFalse(HTMLAislado.esLaCargaInicial(URL(string: "https://ejemplo.test/pagar")))
        XCTAssertTrue(HTMLAislado.seAbreFuera(URL(string: "https://ejemplo.test/pagar")!))
        XCTAssertTrue(HTMLAislado.seAbreFuera(URL(string: "mailto:ana@ejemplo.test")!))
        XCTAssertFalse(HTMLAislado.seAbreFuera(URL(string: "javascript:alert(1)")!))
        XCTAssertFalse(HTMLAislado.seAbreFuera(URL(fileURLWithPath: "/etc/passwd")))
    }

    func testUnMensajeConHtmlSeLeeDelServidorYUnNuloNoRompe() throws {
        let conHTML = Data(#"""
        {"id":"c_000000000001","cuenta":"ana@ejemplo.test","fecha":"2026-11-26T09:30:00Z","de":"Leo <leo@ejemplo.test>",
         "para":"ana@ejemplo.test","asunto":"Factura","texto":"la versión de texto","html":"<p>Hola</p>","destacado":true}
        """#.utf8)
        let mensaje = try JSONDecoder().decode(MensajeCompleto.self, from: conHTML)
        XCTAssertEqual(mensaje.html, "<p>Hola</p>")
        XCTAssertTrue(mensaje.destacado)

        let sinHTML = Data(#"""
        {"id":"c_000000000002","fecha":"2026-11-26T09:30:00Z","texto":"solo texto","html":null}
        """#.utf8)
        let otro = try JSONDecoder().decode(MensajeCompleto.self, from: sinHTML)
        XCTAssertNil(otro.html)
    }

    func testLaVistaDelCuerpoSePuedeMontarConSuAlto() {
        let vista = VistaCuerpoHTML(html: "<p>Hola</p>", alto: 220)
        XCTAssertEqual(vista.alto, 220)
        XCTAssertEqual(vista.html, "<p>Hola</p>")
    }
}
