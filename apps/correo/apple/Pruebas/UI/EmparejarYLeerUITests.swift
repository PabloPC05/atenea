// SPDX-License-Identifier: AGPL-3.0
// La app de verdad, tocada como la tocaría una persona: emparejar con un código que da la puerta de verdad, ver la bandeja con las
// dos cuentas, abrir un correo con HTML (aislado en su web view) y archivarlo.
//
// Se salta si no hay servidores: `guion/pruebas-reales.sh` los pone (ATENEA_REAL_CONTROL y ATENEA_REAL_TESTIGO en el proceso de la
// prueba).

import XCTest

@MainActor
final class EmparejarYLeerUITests: XCTestCase {
    private var control: URL? {
        ProcessInfo.processInfo.environment["ATENEA_REAL_CONTROL"].flatMap(URL.init(string:))
    }

    private var testigo: String? { ProcessInfo.processInfo.environment["ATENEA_REAL_TESTIGO"] }

    private var servidor: String {
        ProcessInfo.processInfo.environment["ATENEA_REAL_SERVIDOR"] ?? "http://127.0.0.1:8790"
    }

    /// Una petición al control de las pruebas reales.
    private func pedirControl(_ ruta: String, _ cuerpo: [String: Any]) async throws -> [String: Any] {
        guard let control, let testigo, let url = URL(string: control.absoluteString + "/" + ruta) else {
            throw XCTSkip("faltan los servidores de verdad")
        }
        var peticion = URLRequest(url: url)
        peticion.httpMethod = "POST"
        peticion.setValue("Bearer \(testigo)", forHTTPHeaderField: "Authorization")
        peticion.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        peticion.httpBody = try JSONSerialization.data(withJSONObject: cuerpo)
        let (datos, respuesta) = try await URLSession.shared.data(for: peticion)
        XCTAssertEqual((respuesta as? HTTPURLResponse)?.statusCode, 201, String(decoding: datos, as: UTF8.self))
        return (try JSONSerialization.jsonObject(with: datos) as? [String: Any]) ?? [:]
    }

    /// Un código de emparejamiento de la puerta, pedido al control como lo pediría la web del dueño.
    private func codigoDeLaPuerta() async throws -> String {
        let respuesta = try await pedirControl("codigo", ["permisos": ["leer", "enviar", "gestionar"]])
        return try XCTUnwrap(respuesta["codigo"] as? String, "el control no dio código")
    }

    /// Un correo recién llegado (y ya sincronizado), para que esté el primero de la bandeja y se vea sin desplazar.
    private func correoNuevo(cuenta: String, asunto: String, html: String? = nil) async throws {
        var cuerpo: [String: Any] = ["cuenta": cuenta, "asunto": asunto, "texto": "Un correo para la prueba de interfaz."]
        if let html { cuerpo["html"] = html }
        if cuenta == "leo" {
            cuerpo["de"] = "Ana Ejemplo <ana@ejemplo.test>"
            cuerpo["para"] = "leo@ejemplo.test"
        }
        _ = try await pedirControl("nuevo", cuerpo)
    }

    func testEmparejarYLeerElCorreoConHtml() async throws {
        let entorno = ProcessInfo.processInfo.environment
        try XCTSkipUnless(entorno["ATENEA_REAL_CONTROL"] != nil && entorno["ATENEA_REAL_TESTIGO"] != nil,
                          "Faltan ATENEA_REAL_CONTROL y ATENEA_REAL_TESTIGO: pasa esto con guion/pruebas-reales.sh")
        #if os(macOS)
        // En este Mac el runner de XCUITest arranca la app con la ventana deshabilitada (no hay sesión gráfica que la ponga al
        // frente), y sin ver la pantalla no se puede tocar nada. Se deja el mismo camino escrito para poder pasarlo en una sesión
        // con escritorio: `ATENEA_UI_MAC=1 ./guion/pruebas-reales.sh`.
        try XCTSkipUnless(entorno["ATENEA_UI_MAC"] == "1",
                          "XCUITest en el Mac necesita una sesión gráfica (ATENEA_UI_MAC=1); aquí la app arranca deshabilitada")
        #endif

        let marca = String(UUID().uuidString.prefix(6))
        let asuntoHTML = "UI con HTML \(marca)"
        let asuntoOtra = "UI de la otra cuenta \(marca)"
        try await correoNuevo(
            cuenta: "ana",
            asunto: asuntoHTML,
            html: "<p>Hola <b>Ana</b></p><script>alert('no')</script><img src=\"https://ejemplo.test/lejos.png\">"
        )
        try await correoNuevo(cuenta: "leo", asunto: asuntoOtra)

        let codigo = try await codigoDeLaPuerta()
        let app = XCUIApplication()
        app.launch()

        // 1. La primera pantalla es la de emparejar: la dirección de la instalación, el código y el botón. Los campos van por su
        //    orden (instalación, código, nombre): en el Mac no llevan el texto de ejemplo como etiqueta accesible.
        let hayCampos = XCTNSPredicateExpectation(predicate: NSPredicate(format: "count >= 2"), object: app.textFields)
        await fulfillment(of: [hayCampos], timeout: 25)
        XCTAssertGreaterThanOrEqual(app.textFields.count, 2, "no ha salido la pantalla de emparejar")

        let campoDelServidor = app.textFields.element(boundBy: 0)
        campoDelServidor.tap()
        campoDelServidor.typeText(servidor)

        let campoDelCodigo = app.textFields.element(boundBy: 1)
        campoDelCodigo.tap()
        campoDelCodigo.typeText(codigo)

        let emparejar = app.buttons["Emparejar"]
        XCTAssertTrue(emparejar.waitForExistence(timeout: 5))
        // SwiftUI tarda un poco en darse cuenta de que el código ya no está vacío: el botón está deshabilitado hasta entonces.
        let habilitado = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: emparejar)
        await fulfillment(of: [habilitado], timeout: 10)
        emparejar.tap()

        // 2. Emparejado: los dos correos recién llegados, uno de cada cuenta, en la bandeja unificada.
        let conHTML = app.staticTexts[asuntoHTML]
        if !conHTML.waitForExistence(timeout: 30) {
            XCTFail("no se ha cargado la bandeja después de emparejar: \(app.debugDescription)")
        }
        XCTAssertTrue(app.staticTexts[asuntoOtra].exists, "falta la otra cuenta en la bandeja unificada")

        // 3. Abrir el mensaje: el HTML va en su web view aislada y la barra ofrece responder.
        conHTML.tap()
        XCTAssertTrue(app.buttons["Responder"].waitForExistence(timeout: 15), "no se ha abierto la lectura")
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 15), "el HTML del correo no está aislado en su web view")

        // 4. Archivar desde la lectura: el correo se va de la bandeja.
        let archivar = app.buttons["Archivar"]
        XCTAssertTrue(archivar.waitForExistence(timeout: 5))
        archivar.tap()
        let desaparece = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == false"),
            object: app.staticTexts[asuntoHTML]
        )
        await fulfillment(of: [desaparece], timeout: 20)
    }
}
