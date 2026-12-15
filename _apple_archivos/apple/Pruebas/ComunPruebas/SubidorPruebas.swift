// SPDX-License-Identifier: AGPL-3.0
// Subir por trozos: que siga donde se quedó si se corta, con su progreso, y que un reintento no deje el archivo dos veces.

import AteneaKit
@testable import AteneaArchivos
import XCTest

final class SubidorPruebas: XCTestCase {
    /// Prepara una subida encolada: el archivo en la copia y su petición.
    private func preparar(_ datos: Data, copia: CopiaArchivos, cambio: String = Idempotencia.nueva(), nombre: String = "grande.bin", carpeta: String = "Documentos") throws -> (String, PeticionDeSubida) {
        try datos.write(to: copia.archivoDeSubida(cambio))
        return (cambio, PeticionDeSubida(carpeta: carpeta, nombre: nombre, bytes: Int64(datos.count)))
    }

    func testSubePorTrozosYDaElProgresoHastaElFinal() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let cliente = ClienteArchivos(credencial: Ayudas.credencial(servidor: juguete.base))
        let datos = Ayudas.bytes(10_000)
        let (cambio, peticion) = try preparar(datos, copia: copia)
        let visto = Visto()
        let fin = try await Subidor(cliente: cliente, copia: copia, tamanoDeTrozo: 3000).subir(cambio: cambio, peticion: peticion) { hecho, total in
            visto.apuntar(hecho, total)
        }
        XCTAssertEqual(fin.ruta, "Documentos/grande.bin")
        XCTAssertEqual(juguete.datos("Documentos/grande.bin"), datos)
        XCTAssertEqual(juguete.peticiones.filter { $0.metodo == "PUT" }.count, 4, "10 000 bytes en trozos de 3000 son cuatro")
        XCTAssertEqual(visto.ultimo, 10_000)
        XCTAssertEqual(visto.total, 10_000)
        XCTAssertFalse(FileManager.default.fileExists(atPath: copia.archivoDeSubida(cambio).path), "al acabar se borra la copia del aparato")
        let estado = try await copia.estadoDeSubida(cambio)
        XCTAssertNil(estado)
    }

    func testSiSeCortaSigueDondeSeQuedoSinVolverAMandarLoQueYaEstaba() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let cliente = ClienteArchivos(credencial: Ayudas.credencial(servidor: juguete.base))
        let datos = Ayudas.bytes(10_000)
        let (cambio, peticion) = try preparar(datos, copia: copia)
        let subidor = Subidor(cliente: cliente, copia: copia, tamanoDeTrozo: 3000)

        juguete.trozosAntesDeCortar = 2
        do {
            _ = try await subidor.subir(cambio: cambio, peticion: peticion) { _, _ in }
            XCTFail("con el corte no puede acabar")
        } catch let error as ErrorAtenea {
            XCTAssertTrue(error.convieneReintentar, "un 503 es pasajero")
        }
        let aMedias = try await copia.estadoDeSubida(cambio)
        XCTAssertEqual(aMedias?.recibidos, 6000, "lo que el servidor confirmó queda apuntado")

        juguete.trozosAntesDeCortar = nil
        let antes = juguete.peticiones.count
        _ = try await subidor.subir(cambio: cambio, peticion: peticion) { _, _ in }
        let despues = Array(juguete.peticiones.dropFirst(antes))
        XCTAssertFalse(despues.contains { $0.metodo == "POST" && $0.ruta == "/api/v1/archivos/subidas" }, "no se abre otra subida")
        XCTAssertEqual(despues.filter { $0.metodo == "PUT" }.map(\.ruta).first?.hasSuffix("desde=6000"), true, "sigue desde 6000")
        XCTAssertEqual(juguete.datos("Documentos/grande.bin"), datos)
        XCTAssertEqual(juguete.nombres(en: "Documentos").filter { $0.hasPrefix("grande") }, ["grande.bin"])
    }

    func testSiSePierdeLaRespuestaDeCerrarElReintentoNoDejaDosArchivos() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let cliente = ClienteArchivos(credencial: Ayudas.credencial(servidor: juguete.base))
        let datos = Ayudas.bytes(5000)
        let (cambio, peticion) = try preparar(datos, copia: copia)
        let subidor = Subidor(cliente: cliente, copia: copia, tamanoDeTrozo: 4096)
        juguete.perderRespuestaDe = ["/subidas/cerrar"]
        do {
            _ = try await subidor.subir(cambio: cambio, peticion: peticion) { _, _ in }
            XCTFail("la respuesta se ha perdido")
        } catch {}
        let fin = try await subidor.subir(cambio: cambio, peticion: peticion) { _, _ in }
        XCTAssertEqual(fin.ruta, "Documentos/grande.bin")
        XCTAssertEqual(juguete.nombres(en: "Documentos").filter { $0.hasPrefix("grande") }, ["grande.bin"], "ni «grande (1).bin»")
    }

    func testUnArchivoVacioTambienSeSube() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let cliente = ClienteArchivos(credencial: Ayudas.credencial(servidor: juguete.base))
        let (cambio, peticion) = try preparar(Data(), copia: copia, nombre: "vacio.txt")
        let fin = try await Subidor(cliente: cliente, copia: copia).subir(cambio: cambio, peticion: peticion) { _, _ in }
        XCTAssertEqual(fin.ruta, "Documentos/vacio.txt")
        XCTAssertEqual(juguete.datos("Documentos/vacio.txt"), Data())
    }
}

/// Lo que ha visto el progreso (llega de otro hilo).
final class Visto: @unchecked Sendable {
    private let bloqueo = NSLock()
    private var _ultimo: Int64 = 0
    private var _total: Int64 = 0
    private var _veces = 0
    func apuntar(_ hecho: Int64, _ total: Int64) {
        bloqueo.withLock { _ultimo = max(_ultimo, hecho); _total = total; _veces += 1 }
    }
    var ultimo: Int64 { bloqueo.withLock { _ultimo } }
    var total: Int64 { bloqueo.withLock { _total } }
    var veces: Int { bloqueo.withLock { _veces } }
}
