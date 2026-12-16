// SPDX-License-Identifier: AGPL-3.0
// Los tres bloqueantes de la revisión visual (`informe-visual-app.md`), tocados en el simulador como los tocaría una persona y
// contra la puerta y el servidor del correo de verdad:
//
//   1. Redactar cabe en la pantalla del iPhone: «Enviar» se ve, se pulsa y el correo llega una vez al juguete de SMTP.
//   2. «Responder» abre la respuesta (antes fallaba siempre: el servidor manda `para` como `{ name, address }`) y sale a quien toca.
//   3. Al abrir un correo se ve ese correo, nunca el que se abrió antes.
//
// Se saltan sin servidores (los pone `guion/pruebas-reales.sh`) y en el Mac (ver `EmparejarYLeerUITests`).

import XCTest

@MainActor
final class BloqueantesUITests: XCTestCase {
    private var entorno: [String: String] { ProcessInfo.processInfo.environment }
    private var control: URL? { entorno["ATENEA_REAL_CONTROL"].flatMap(URL.init(string:)) }
    private var testigo: String? { entorno["ATENEA_REAL_TESTIGO"] }
    private var servidor: String { entorno["ATENEA_REAL_SERVIDOR"] ?? "http://127.0.0.1:8790" }

    override func setUp() async throws {
        continueAfterFailure = false
        try XCTSkipUnless(control != nil && testigo != nil,
                          "Faltan ATENEA_REAL_CONTROL y ATENEA_REAL_TESTIGO: pasa esto con guion/pruebas-reales.sh")
        #if os(macOS)
        try XCTSkipUnless(entorno["ATENEA_UI_MAC"] == "1",
                          "XCUITest en el Mac necesita una sesión gráfica (ATENEA_UI_MAC=1)")
        #endif
    }

    // MARK: - El control de las pruebas reales

    private func pedirControl(_ ruta: String, metodo: String = "POST", _ cuerpo: [String: Any] = [:]) async throws -> [String: Any] {
        let url = try XCTUnwrap(control.flatMap { URL(string: $0.absoluteString + "/" + ruta) })
        var peticion = URLRequest(url: url)
        peticion.httpMethod = metodo
        peticion.setValue("Bearer \(try XCTUnwrap(testigo))", forHTTPHeaderField: "Authorization")
        if metodo != "GET" {
            peticion.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            peticion.httpBody = try JSONSerialization.data(withJSONObject: cuerpo)
        }
        let (datos, respuesta) = try await URLSession.shared.data(for: peticion)
        let estado = (respuesta as? HTTPURLResponse)?.statusCode ?? 0
        XCTAssertTrue((200 ..< 300).contains(estado), String(decoding: datos, as: UTF8.self))
        return (try JSONSerialization.jsonObject(with: datos) as? [String: Any]) ?? [:]
    }

    private func correoNuevo(asunto: String, de: String, texto: String) async throws {
        _ = try await pedirControl("nuevo", ["cuenta": "ana", "asunto": asunto, "de": de, "texto": texto])
    }

    /// Los que han llegado al juguete de SMTP con esa marca en el asunto.
    private func enviadosCon(_ marca: String) async throws -> [[String: Any]] {
        let respuesta = try await pedirControl("enviados?detalle=1", metodo: "GET")
        let recibidos = respuesta["recibidos"] as? [[String: Any]] ?? []
        return recibidos.filter { ($0["asunto"] as? String)?.contains(marca) == true }
    }

    private func esperarEnviado(_ marca: String, hasta segundos: Double = 40) async throws -> [String: Any] {
        let limite = Date().addingTimeInterval(segundos)
        while Date() < limite {
            if let primero = try await enviadosCon(marca).first { return primero }
            try await Task.sleep(for: .milliseconds(500))
        }
        XCTFail("no ha llegado nada con «\(marca)» al juguete de SMTP")
        return [:]
    }

    // MARK: - La app

    /// Arranca la app y la empareja con un código nuevo de la puerta. Devuelve la app con la bandeja cargada.
    private func abrirLaAppEmparejada(esperando asunto: String) async throws -> XCUIApplication {
        let respuesta = try await pedirControl("codigo", ["permisos": ["leer", "enviar", "gestionar"]])
        let codigo = try XCTUnwrap(respuesta["codigo"] as? String)
        let app = XCUIApplication()
        app.launch()
        let hayCampos = XCTNSPredicateExpectation(predicate: NSPredicate(format: "count >= 2"), object: app.textFields)
        await fulfillment(of: [hayCampos], timeout: 25)
        app.textFields.element(boundBy: 0).tap()
        app.textFields.element(boundBy: 0).typeText(servidor)
        app.textFields.element(boundBy: 1).tap()
        app.textFields.element(boundBy: 1).typeText(codigo)
        let emparejar = app.buttons["Emparejar"]
        let habilitado = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: emparejar)
        await fulfillment(of: [habilitado], timeout: 10)
        emparejar.tap()
        XCTAssertTrue(app.staticTexts[asunto].firstMatch.waitForExistence(timeout: 30), "no se ha cargado la bandeja: \(app.debugDescription)")
        return app
    }

    /// Un elemento entero dentro de la ventana: ni cortado por un lado ni fuera de la pantalla.
    private func cabeEnLaPantalla(_ elemento: XCUIElement, en app: XCUIApplication) -> Bool {
        let ventana = app.windows.firstMatch.frame
        return elemento.exists && elemento.isHittable && ventana.contains(elemento.frame)
    }

    // MARK: - 1. Redactar cabe y «Enviar» manda

    func testRedactarCabeEnElIPhoneYEnviarMandaUnaVez() async throws {
        let marca = String(UUID().uuidString.prefix(6))
        let asuntoDeLaBandeja = "Bandeja lista \(marca)"
        try await correoNuevo(asunto: asuntoDeLaBandeja, de: "Avisos <avisos@ejemplo.test>", texto: "Para que haya bandeja.")
        let app = try await abrirLaAppEmparejada(esperando: asuntoDeLaBandeja)

        app.buttons["Redactar"].firstMatch.tap()
        let enviar = app.buttons["boton-enviar"]
        XCTAssertTrue(enviar.waitForExistence(timeout: 10), "no se ha abierto la redacción")
        // Lo que fallaba: la hoja medía 520 pt y en el iPhone (402) se salían «Cancelar», «Enviar» y los campos.
        XCTAssertTrue(cabeEnLaPantalla(enviar, en: app), "«Enviar» no cabe en la pantalla: \(enviar.frame)")
        let cancelar = app.buttons["Cancelar"]
        XCTAssertTrue(cabeEnLaPantalla(cancelar, en: app), "«Cancelar» no cabe en la pantalla: \(cancelar.frame)")
        XCTAssertFalse(enviar.isEnabled, "sin destinatario ni asunto no se puede mandar")

        let para = app.textFields["campo-para"]
        XCTAssertTrue(cabeEnLaPantalla(para, en: app), "el campo «Para» no cabe: \(para.frame)")
        para.tap()
        para.typeText("eva@ejemplo.test")
        let asunto = app.descendants(matching: .any)["campo-asunto"]
        asunto.tap()
        asunto.typeText("Desde el iPhone \(marca)")
        let mensaje = app.textViews["campo-mensaje"]
        mensaje.tap()
        mensaje.typeText("Escrito y mandado desde la prueba de interfaz.")

        let listo = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: enviar)
        await fulfillment(of: [listo], timeout: 10)
        XCTAssertTrue(cabeEnLaPantalla(enviar, en: app), "con el teclado abierto, «Enviar» sigue a la vista")
        enviar.tap()

        // Se cierra la hoja y se ofrece deshacer; sin deshacer, sale una vez cuando acaba la retención del servidor.
        XCTAssertTrue(app.buttons["Deshacer"].waitForExistence(timeout: 10), "no se ofrece deshacer el envío")
        let llegado = try await esperarEnviado(marca)
        XCTAssertEqual(llegado["para"] as? [String], ["eva@ejemplo.test"])
        try await Task.sleep(for: .seconds(3))
        let veces = try await enviadosCon(marca).count
        XCTAssertEqual(veces, 1, "el correo sale una sola vez")
    }

    // MARK: - 2. Responder

    func testResponderAbreLaRespuestaYSaleAQuienToca() async throws {
        let marca = String(UUID().uuidString.prefix(6))
        let asunto = "Pregunta \(marca)"
        try await correoNuevo(asunto: asunto, de: "Lucía Fernández <lucia@ejemplo.test>", texto: "¿Me contestas? \(marca)")
        let app = try await abrirLaAppEmparejada(esperando: asunto)

        app.staticTexts[asunto].firstMatch.tap()
        let responder = app.buttons["Responder"].firstMatch
        XCTAssertTrue(responder.waitForExistence(timeout: 15), "no se ha abierto la lectura")
        responder.tap()

        // Lo que fallaba: «No he podido preparar la respuesta.» y no se abría nada.
        let enviar = app.buttons["boton-enviar"]
        XCTAssertTrue(enviar.waitForExistence(timeout: 15), "no se ha abierto la respuesta: \(app.debugDescription)")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'No he podido preparar'")).firstMatch.exists)
        XCTAssertTrue(app.buttons["Quitar Lucía Fernández"].exists, "la respuesta va a quien escribió, con su nombre")
        let mensaje = app.textViews["campo-mensaje"]
        mensaje.tap()
        mensaje.typeText("Te contesto desde la prueba.")
        let listo = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: enviar)
        await fulfillment(of: [listo], timeout: 10)
        enviar.tap()

        let llegado = try await esperarEnviado(marca)
        XCTAssertEqual(llegado["para"] as? [String], ["lucia@ejemplo.test"], "a quien escribió")
        XCTAssertEqual(llegado["asunto"] as? String, "RE: \(asunto)")
        XCTAssertTrue((llegado["cabeceraDe"] as? String)?.contains("ana@ejemplo.test") == true, "desde la cuenta que lo recibió")
        let texto = llegado["texto"] as? String ?? ""
        XCTAssertTrue(texto.contains("Te contesto desde la prueba."))
        XCTAssertEqual(texto.components(separatedBy: "¿Me contestas? \(marca)").count - 1, 1, "el original citado, una vez")
    }

    // MARK: - 3. El correo que se abre es el que se ve

    func testAlAbrirUnCorreoSeVeEseYNoElAnterior() async throws {
        let marca = String(UUID().uuidString.prefix(6))
        let primero = "Primero \(marca)"
        let segundo = "Segundo \(marca)"
        try await correoNuevo(asunto: primero, de: "Marcos Ruiz <marcos@ejemplo.test>", texto: "Cuerpo del primero \(marca).")
        // El final del cuerpo queda lejos del extracto: lo que se ve mientras carga es el extracto, y el final solo al llegar entero.
        let relleno = String(repeating: "Un párrafo de relleno para que el cuerpo sea más largo que el extracto de la lista. ", count: 6)
        try await correoNuevo(
            asunto: segundo,
            de: "Carmen López <carmen@ejemplo.test>",
            texto: "Cuerpo del segundo \(marca).\n\n\(relleno)\n\nFinal del segundo \(marca)."
        )
        let app = try await abrirLaAppEmparejada(esperando: segundo)

        app.staticTexts[primero].firstMatch.tap()
        // La lectura es un `ScrollView`; la lista, otra cosa (y sigue debajo): se mira solo dentro de la lectura.
        let lectura = app.scrollViews.firstMatch
        let cuerpoDelPrimero = lectura.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Cuerpo del primero \(marca)")).firstMatch
        XCTAssertTrue(cuerpoDelPrimero.waitForExistence(timeout: 15), "no se ha abierto el primero: \(app.debugDescription)")

        // Volver a la lista y abrir el segundo **con el servidor lento** (la puerta en pausa: la petición se queda colgada). Lo
        // que fallaba: mientras cargaba (o si fallaba) se veía el primero. Lo que se ve tiene que ser el segundo, con su indicador.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.staticTexts[segundo].firstMatch.waitForExistence(timeout: 10))
        _ = try await pedirControl("puerta/pausar")
        // Pase lo que pase, la puerta vuelve a andar al acabar.
        let seguir = try XCTUnwrap(control.flatMap { URL(string: $0.absoluteString + "/puerta/seguir") })
        let clave = try XCTUnwrap(testigo)
        addTeardownBlock {
            var peticion = URLRequest(url: seguir)
            peticion.httpMethod = "POST"
            peticion.setValue("Bearer \(clave)", forHTTPHeaderField: "Authorization")
            _ = try? await URLSession.shared.data(for: peticion)
        }
        app.staticTexts[segundo].firstMatch.tap()
        let lecturaNueva = app.scrollViews.firstMatch
        XCTAssertTrue(lecturaNueva.staticTexts[segundo].waitForExistence(timeout: 5), "mientras carga, no se ve el asunto del correo tocado")
        XCTAssertTrue(lecturaNueva.activityIndicators.firstMatch.waitForExistence(timeout: 5) || lecturaNueva.otherElements["Cargando el correo"].exists,
                      "no se dice que está cargando")
        XCTAssertFalse(lecturaNueva.staticTexts[primero].exists, "mientras carga se ve el correo anterior")
        XCTAssertFalse(
            lecturaNueva.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Cuerpo del primero \(marca)")).firstMatch.exists,
            "mientras carga se ve el cuerpo del correo anterior"
        )

        // Vuelve el servidor y llega el cuerpo del segundo. Si la espera fue larga y la app dijo «sin conexión», se reintenta
        // como lo haría una persona, con el botón de la propia lectura.
        _ = try await pedirControl("puerta/seguir")
        let reintentar = lecturaNueva.buttons["Reintentar"]
        if reintentar.waitForExistence(timeout: 3) { reintentar.tap() }
        let finalDelSegundo = lecturaNueva.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Final del segundo \(marca)")).firstMatch
        XCTAssertTrue(finalDelSegundo.waitForExistence(timeout: 30), "no ha llegado el cuerpo entero del segundo: \(app.debugDescription)")
        XCTAssertFalse(lecturaNueva.staticTexts[primero].exists)
    }
}
