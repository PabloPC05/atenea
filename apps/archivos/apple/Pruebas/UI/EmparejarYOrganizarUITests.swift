// SPDX-License-Identifier: AGPL-3.0
// La app de verdad, tocada como la tocaría una persona en el simulador: emparejar con un código de la puerta de verdad, entrar en una
// carpeta, abrir un PDF en la vista previa, crear una carpeta, renombrarla y tirarla a la papelera.
//
// Se salta si no hay servidores: `guion/pruebas-reales.sh` los pone (ATENEA_REAL_* en el proceso de la prueba).

import XCTest

@MainActor
final class EmparejarYOrganizarUITests: XCTestCase {
    private var entorno: [String: String] { ProcessInfo.processInfo.environment }

    private func codigoDeLaPuerta() async throws -> String {
        guard let control = entorno["ATENEA_REAL_CONTROL"], let testigo = entorno["ATENEA_REAL_TESTIGO"],
              let url = URL(string: control + "/codigo")
        else { throw XCTSkip("faltan los servidores de verdad") }
        var peticion = URLRequest(url: url)
        peticion.httpMethod = "POST"
        peticion.setValue("Bearer \(testigo)", forHTTPHeaderField: "Authorization")
        peticion.setValue("application/json", forHTTPHeaderField: "Content-Type")
        peticion.httpBody = try JSONSerialization.data(withJSONObject: ["permisos": ["leer", "enviar", "gestionar"]])
        let (datos, _) = try await URLSession.shared.data(for: peticion)
        let json = try JSONSerialization.jsonObject(with: datos) as? [String: Any]
        return try XCTUnwrap(json?["codigo"] as? String, "el control no dio código")
    }

    private func esperar(_ elemento: XCUIElement, _ predicado: String, _ segundos: Double = 20) async {
        let expectativa = XCTNSPredicateExpectation(predicate: NSPredicate(format: predicado), object: elemento)
        await fulfillment(of: [expectativa], timeout: segundos)
    }

    func testEmparejarAbrirYOrganizar() async throws {
        try XCTSkipUnless(entorno["ATENEA_REAL_CONTROL"] != nil && entorno["ATENEA_REAL_TESTIGO"] != nil,
                          "Faltan ATENEA_REAL_CONTROL y ATENEA_REAL_TESTIGO: pasa esto con guion/pruebas-reales.sh")
        let servidor = entorno["ATENEA_REAL_SERVIDOR"] ?? "http://127.0.0.1:8890"
        let codigo = try await codigoDeLaPuerta()
        let app = XCUIApplication()
        app.launch()

        // 1. Emparejar: la dirección, el código y el botón.
        let direccion = app.textFields["Dirección de la instalación"]
        XCTAssertTrue(direccion.waitForExistence(timeout: 25), "no ha salido la pantalla de emparejar")
        direccion.tap()
        direccion.typeText(servidor)
        let campoDelCodigo = app.textFields["Código de emparejamiento"]
        campoDelCodigo.tap()
        campoDelCodigo.typeText(codigo)
        let emparejar = app.buttons["Emparejar"]
        await esperar(emparejar, "isEnabled == true", 10)
        emparejar.tap()

        // 2. La raíz de la instalación, con lo sembrado por el control.
        let documentos = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Documentos'")).firstMatch
        XCTAssertTrue(documentos.waitForExistence(timeout: 30), "no se ha cargado la raíz: \(app.debugDescription)")
        documentos.tap()

        // 3. Abrir el PDF en la vista previa (QuickLook) y volver.
        let presupuesto = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'presupuesto.pdf'")).firstMatch
        XCTAssertTrue(presupuesto.waitForExistence(timeout: 20))
        // Que acabe la animación de entrar en la carpeta antes de tocar.
        await esperar(presupuesto, "isHittable == true", 10)
        try await Task.sleep(for: .milliseconds(600))
        presupuesto.tap()
        // La vista previa (QuickLook en su hoja, con el nombre en la barra y «Hecho»).
        let hecho = app.navigationBars["presupuesto.pdf"].buttons["Hecho"]
        if !hecho.waitForExistence(timeout: 15) {
            // Un toque que cae a mitad de una animación se pierde: se toca otra vez.
            presupuesto.tap()
        }
        XCTAssertTrue(hecho.waitForExistence(timeout: 20), "no se ha abierto la vista previa: \(app.debugDescription)")
        XCTAssertTrue(app.buttons["Compartir el archivo"].exists, "se puede compartir el archivo desde la vista previa")
        hecho.tap()
        XCTAssertTrue(hecho.waitForNonExistence(timeout: 10), "no se ha cerrado la vista previa")
        XCTAssertTrue(presupuesto.waitForExistence(timeout: 10), "no se ha vuelto a la carpeta")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // 4. Una carpeta nueva desde «Añadir».
        let nombre = "Aaa UI \(UUID().uuidString.prefix(6))"  // que salga arriba, sin desplazar
        let anadir = app.buttons["Añadir"]
        XCTAssertTrue(anadir.waitForExistence(timeout: 10))
        anadir.tap()
        app.buttons["Carpeta nueva"].tap()
        let dialogo = app.alerts.firstMatch
        XCTAssertTrue(dialogo.waitForExistence(timeout: 5))
        let campoDeCarpeta = dialogo.textFields.firstMatch
        campoDeCarpeta.tap()
        campoDeCarpeta.typeText(nombre)
        dialogo.buttons["Crear"].tap()
        let nueva = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", nombre)).firstMatch
        XCTAssertTrue(nueva.waitForExistence(timeout: 20), "no sale la carpeta nueva: \(app.debugDescription)")

        // 5. Renombrarla desde el menú contextual.
        nueva.press(forDuration: 1.2)
        let renombrar = app.buttons["Renombrar"]
        XCTAssertTrue(renombrar.waitForExistence(timeout: 5))
        renombrar.tap()
        let dialogoRenombrar = app.alerts.firstMatch
        XCTAssertTrue(dialogoRenombrar.waitForExistence(timeout: 5))
        let campo = dialogoRenombrar.textFields.firstMatch
        campo.tap()
        campo.typeText(" bis")
        dialogoRenombrar.buttons["Renombrar"].tap()
        let renombrada = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "\(nombre) bis")).firstMatch
        XCTAssertTrue(renombrada.waitForExistence(timeout: 20), "no sale con el nombre nuevo")

        // 6. A la papelera desde el menú contextual, con su confirmación.
        renombrada.press(forDuration: 1.2)
        let aLaPapelera = app.buttons["A la papelera"]
        XCTAssertTrue(aLaPapelera.waitForExistence(timeout: 5))
        aLaPapelera.tap()
        let confirmar = app.buttons.matching(NSPredicate(format: "label == 'A la papelera'")).firstMatch
        XCTAssertTrue(confirmar.waitForExistence(timeout: 5))
        confirmar.tap()
        await esperar(renombrada, "exists == false", 20)
    }
}
