// SPDX-License-Identifier: AGPL-3.0
// El buzón entre la extensión de compartir y la app.

@testable import AteneaArchivos
import XCTest

final class BuzonPruebas: XCTestCase {
    private func buzon() -> BuzonCompartido {
        BuzonCompartido(carpeta: FileManager.default.temporaryDirectory.appendingPathComponent("buzon-\(UUID().uuidString)", isDirectory: true))
    }

    func testDejarUnArchivoLoCopiaYQuedaEsperandoConSuDestino() throws {
        let buzon = buzon()
        let origen = try Ayudas.archivo(Data("hola".utf8), nombre: "nota.txt")
        let entrada = try buzon.dejar(origen, carpeta: "Documentos")
        XCTAssertTrue(FileManager.default.fileExists(atPath: origen.path), "el original es de la otra app: no se toca")
        let pendientes = buzon.pendientes()
        XCTAssertEqual(pendientes.map(\.id), [entrada.id])
        XCTAssertEqual(pendientes.first?.nombre, "nota.txt")
        XCTAssertEqual(pendientes.first?.carpeta, "Documentos")
        XCTAssertEqual(pendientes.first?.bytes, 4)
        XCTAssertEqual(try Data(contentsOf: buzon.archivo(de: entrada)), Data("hola".utf8))
        buzon.quitar(entrada)
        XCTAssertTrue(buzon.pendientes().isEmpty)
    }

    func testUnaEntradaSinNotaEstaAMediasYNoSeRecoge() throws {
        let buzon = buzon()
        try FileManager.default.createDirectory(at: buzon.carpeta, withIntermediateDirectories: true)
        try Data("a medias".utf8).write(to: buzon.carpeta.appendingPathComponent("x.datos"))
        XCTAssertTrue(buzon.pendientes().isEmpty)
    }

    func testLosNombresNoLlevanBarrasNiEmpiezanPorPunto() throws {
        XCTAssertEqual(BuzonCompartido.limpiarNombre("a/b.txt"), "a-b.txt")
        XCTAssertEqual(BuzonCompartido.limpiarNombre("..oculto"), "oculto")
        XCTAssertEqual(BuzonCompartido.limpiarNombre("  "), "Compartido")
        let buzon = buzon()
        let entrada = try buzon.dejar(datos: Data("x".utf8), nombre: ".secreto", carpeta: "")
        XCTAssertEqual(entrada.nombre, "secreto")
    }

    func testLasCarpetasConocidasLlegaALaExtension() {
        let buzon = buzon()
        buzon.guardarCarpetasConocidas(["Fotos", "", "Documentos", "Fotos"])
        XCTAssertEqual(buzon.carpetasConocidas(), ["", "Documentos", "Fotos"])
    }
}
