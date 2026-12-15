// SPDX-License-Identifier: AGPL-3.0
// Las capturas de diseño: recorre todas las pantallas de la app contra la puerta y Archivos de verdad y deja un PNG de cada una en
// la carpeta de ATENEA_CAPTURAS. La lanza `guion/capturas.sh` (en claro, en oscuro y con la letra muy grande); sin esa variable se
// salta. No comprueba nada que no compruebe ya la de interfaz: si una pantalla no sale, se sigue con la siguiente.

import XCTest

@MainActor
final class CapturasUITests: XCTestCase {
    private var entorno: [String: String] { ProcessInfo.processInfo.environment }
    private var app: XCUIApplication!
    private var carpeta: URL!

    private func alControl(_ ruta: String, _ cuerpo: [String: Any]) async throws -> [String: Any]? {
        guard let control = entorno["ATENEA_REAL_CONTROL"], let testigo = entorno["ATENEA_REAL_TESTIGO"],
              let url = URL(string: control + ruta)
        else { throw XCTSkip("faltan los servidores de verdad") }
        var peticion = URLRequest(url: url)
        peticion.httpMethod = "POST"
        peticion.setValue("Bearer \(testigo)", forHTTPHeaderField: "Authorization")
        peticion.setValue("application/json", forHTTPHeaderField: "Content-Type")
        peticion.httpBody = try JSONSerialization.data(withJSONObject: cuerpo)
        let (datos, _) = try await URLSession.shared.data(for: peticion)
        return try JSONSerialization.jsonObject(with: datos) as? [String: Any]
    }

    private func capturar(_ nombre: String) async {
        try? await Task.sleep(for: .milliseconds(900))
        let datos = XCUIScreen.main.screenshot().pngRepresentation
        try? datos.write(to: carpeta.appendingPathComponent("\(nombre).png"))
    }

    private func boton(_ empieza: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", empieza)).firstMatch
    }

    /// Con la letra muy grande, lo de abajo queda fuera: se desplaza hasta que se pueda tocar.
    private func alcanzar(_ elemento: XCUIElement) {
        var vueltas = 0
        while (!elemento.exists || !elemento.isHittable) && vueltas < 8 {
            app.swipeUp(velocity: .slow)
            vueltas += 1
        }
    }

    /// Cierra un menú abierto sin elegir nada que cambie algo: «Información» (una hoja que se cierra) si la tiene, y si no, un toque
    /// en el título. (Deslizar con un menú abierto elige lo que haya debajo del dedo.)
    private func cerrarMenu() async {
        let informacion = app.buttons["Información"].firstMatch
        let cita = app.buttons["Copiar la cita"].firstMatch
        if informacion.exists && informacion.isHittable {
            informacion.tap()
            await pausa(900)
            await cerrarHoja()
        } else if cita.exists && cita.isHittable {
            // Con la letra muy grande el menú se desplaza y «Información» queda abajo: copiar la cita no cambia nada.
            cita.tap()
            await pausa()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.15)).tap()
            await pausa()
        }
    }

    private func pausa(_ ms: Int = 700) async { try? await Task.sleep(for: .milliseconds(ms)) }

    private func cerrarHoja() async {
        for nombre in ["Cerrar", "Close", "Hecho", "Cancelar"] {
            let candidato = app.buttons[nombre].firstMatch
            if candidato.exists && candidato.isHittable {
                candidato.tap()
                await pausa(800)
                return
            }
        }
        app.swipeDown(velocity: .fast)
        await pausa(800)
    }

    /// Mantiene pulsado un elemento y, si sale la opción del menú contextual, la toca.
    @discardableResult
    private func delMenu(_ elemento: XCUIElement, _ opcion: String) async -> Bool {
        guard elemento.exists else { return false }
        alcanzar(elemento)
        elemento.press(forDuration: 1.2)
        let boton = app.buttons[opcion].firstMatch
        guard boton.waitForExistence(timeout: 4) else {
            await cerrarMenu()
            return false
        }
        boton.tap()
        await pausa(900)
        return true
    }

    private func volver() async {
        app.navigationBars.buttons.element(boundBy: 0).tap()
        await pausa(900)
    }

    func testCapturas() async throws {
        guard let destino = entorno["ATENEA_CAPTURAS"] else { throw XCTSkip("sin ATENEA_CAPTURAS") }
        continueAfterFailure = true
        carpeta = URL(fileURLWithPath: destino, isDirectory: true)
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        let servidor = entorno["ATENEA_REAL_SERVIDOR"] ?? "http://127.0.0.1:8890"
        let respuesta = try await alControl("/codigo", ["permisos": ["leer", "enviar", "gestionar"]])
        let codigo = try XCTUnwrap(respuesta?["codigo"] as? String)
        // Algo que tirar a la papelera en cada pasada.
        _ = try await alControl("/sembrar", ["ruta": "Borrador antiguo.txt", "texto": "Borrador de muestra.\n"])
        app = XCUIApplication()
        app.launch()

        // 1. Emparejar.
        let direccion = app.textFields["Dirección de la instalación"]
        XCTAssertTrue(app.staticTexts["Emparejar"].firstMatch.waitForExistence(timeout: 25))
        await pausa(1200)
        await capturar("01-emparejar")
        alcanzar(direccion)
        direccion.tap()
        direccion.typeText(servidor)
        let campo = app.textFields["Código de emparejamiento"]
        alcanzar(campo)
        campo.tap()
        campo.typeText(codigo)
        let emparejar = app.buttons["Emparejar"].firstMatch
        alcanzar(emparejar)
        emparejar.tap()

        // 2. Mi unidad y el «+».
        let documentos = boton("Documentos")
        XCTAssertTrue(documentos.waitForExistence(timeout: 30))
        await pausa(1500)
        await capturar("02-mi-unidad")
        if app.buttons["Añadir"].exists {
            app.buttons["Añadir"].tap()
            await capturar("03-nuevo")
            app.buttons["Carpeta nueva"].firstMatch.tap()
            let alerta = app.alerts.firstMatch
            if alerta.waitForExistence(timeout: 4) {
                await capturar("03b-carpeta-nueva")
                alerta.buttons["Cancelar"].tap()
                await pausa()
            }
        }

        // 3. Una carpeta, su menú, su «⋯», compartir y mover.
        let borrador = boton("Borrador antiguo.txt")
        if borrador.waitForExistence(timeout: 10) {
            await delMenu(borrador, "A la papelera")
            let confirmar = app.buttons.matching(NSPredicate(format: "label == 'A la papelera'")).firstMatch
            if confirmar.waitForExistence(timeout: 4) { confirmar.tap() }
            await pausa(1500)
        }
        app.swipeDown(velocity: .slow)
        alcanzar(documentos)
        documentos.tap()
        let presupuesto = boton("presupuesto.pdf")
        XCTAssertTrue(presupuesto.waitForExistence(timeout: 20))
        await pausa(1200)
        await capturar("04-carpeta")

        await delMenu(boton("Contrato de alquiler.pdf"), "Destacar")
        alcanzar(presupuesto)
        presupuesto.press(forDuration: 1.2)
        await capturar("05-menu-contextual")
        await cerrarMenu()

        let mas = app.buttons["Más acciones de presupuesto.pdf"].firstMatch
        if mas.waitForExistence(timeout: 5) {
            alcanzar(mas)
            mas.tap()
            await capturar("06-acciones-e-informacion")
            app.swipeUp(velocity: .slow)
            await capturar("06b-acciones-entera")
            await cerrarHoja()
        }
        if await delMenu(presupuesto, "Compartir con enlace") {
            await capturar("07-compartir")
            let crear = app.buttons["Crear el enlace"].firstMatch
            if crear.waitForExistence(timeout: 4) {
                crear.tap()
                _ = app.buttons["Copiar el enlace"].waitForExistence(timeout: 10)
                await capturar("07b-enlace-creado")
            }
            await cerrarHoja()
        }
        if await delMenu(presupuesto, "Mover…") {
            await capturar("08-mover")
            await cerrarHoja()
        }
        alcanzar(presupuesto)
        presupuesto.tap()
        if app.buttons["Compartir el archivo"].waitForExistence(timeout: 15) {
            await pausa(2000)
            await capturar("09-vista-previa")
            app.buttons["Hecho"].firstMatch.tap()
            await pausa(900)
        }
        await volver()

        // 4. Fotos en cuadrícula, con miniaturas de lo que está en el aparato, y la selección.
        app.swipeDown(velocity: .slow)
        let fotos = boton("Fotos")
        alcanzar(fotos)
        fotos.tap()
        let playa = boton("playa.png")
        if playa.waitForExistence(timeout: 15) {
            await pausa(900)
            playa.tap()
            if app.buttons["Compartir el archivo"].waitForExistence(timeout: 15) { app.buttons["Hecho"].firstMatch.tap() }
            await pausa(900)
            await delMenu(boton("montaña.png"), "Disponible sin conexión")
            await delMenu(boton("atardecer.png"), "Disponible sin conexión")
            await pausa(1500)
        }
        app.swipeDown(velocity: .slow)
        let aCuadricula = app.buttons["Ver como cuadrícula"].firstMatch
        if aCuadricula.waitForExistence(timeout: 5) {
            aCuadricula.tap()
            await pausa(1500)
            await capturar("10-cuadricula")
            if await delMenu(boton("atardecer.png"), "Seleccionar") {
                boton("montaña.png").tap()
                await capturar("10b-seleccion")
                app.buttons["Hecho"].firstMatch.tap()
                await pausa()
            }
            app.swipeDown(velocity: .slow)
            let aLista = app.buttons["Ver como lista"].firstMatch
            if aLista.exists { aLista.tap() }
        }
        await volver()

        // 5. Las otras pestañas, buscar, la papelera y la cuenta.
        for (pestana, nombre) in [("Recientes", "11-recientes"), ("Destacados", "12-destacados"), ("Compartidos", "13-compartidos")] {
            app.tabBars.buttons[pestana].tap()
            await pausa(1200)
            await capturar(nombre)
        }
        app.tabBars.buttons["Archivos"].tap()
        await pausa()
        let buscar = app.searchFields.firstMatch
        if buscar.waitForExistence(timeout: 5) {
            buscar.tap()
            buscar.typeText("factura")
            await pausa(2500)
            await capturar("14-buscar")
            let tipo = app.buttons["Tipo"].firstMatch
            if tipo.exists {
                tipo.tap()
                if app.buttons["PDF"].waitForExistence(timeout: 3) {
                    app.buttons["PDF"].tap()
                    await pausa()
                    await capturar("14b-buscar-con-filtro")
                }
            }
            for nombre in ["Cancelar", "Cerrar", "Close"] where app.buttons[nombre].firstMatch.exists {
                app.buttons[nombre].firstMatch.tap()
                break
            }
            await pausa()
        }
        let menu = app.navigationBars.buttons["Más"].firstMatch
        if menu.waitForExistence(timeout: 5) {
            menu.tap()
            if app.buttons["Papelera"].waitForExistence(timeout: 5) {
                app.buttons["Papelera"].tap()
                await pausa(1500)
                await capturar("15-papelera")
                await cerrarHoja()
            }
        }
        let cuenta = app.buttons["Cuenta y ajustes"].firstMatch
        if cuenta.waitForExistence(timeout: 5) {
            cuenta.tap()
            await pausa(1200)
            await capturar("16-ajustes")
            await cerrarHoja()
        }
    }
}
