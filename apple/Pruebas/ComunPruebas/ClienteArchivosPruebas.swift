// SPDX-License-Identifier: AGPL-3.0
// El cliente de Archivos contra el juguete, por HTTP de verdad en 127.0.0.1: rutas, cuerpos, idempotencia y errores.

import AteneaKit
@testable import AteneaArchivos
import XCTest

final class ClienteArchivosPruebas: XCTestCase {
    private func cliente(_ juguete: ArchivosJuguete, clave: String = "clave-de-juguete-0123456789") -> ClienteArchivos {
        ClienteArchivos(credencial: Ayudas.credencial(servidor: juguete.base, clave: clave))
    }

    func testListarLaRaizYUnaCarpeta() async throws {
        let juguete = try ArchivosJuguete()
        let cliente = cliente(juguete)
        let raiz = try await cliente.listar(carpeta: "")
        XCTAssertEqual(raiz.elementos.map(\.titulo), ["Documentos", "Fotos", "Léeme.md"])
        XCTAssertTrue(raiz.elementos[0].esCarpeta)
        let documentos = try await cliente.listarEntera(carpeta: "/Documentos/")
        XCTAssertEqual(documentos.elementos.map(\.ruta), ["Documentos/notas.txt", "Documentos/presupuesto.pdf"])
        XCTAssertTrue(juguete.peticiones.contains { $0.ruta.hasPrefix("/api/v1/archivos/archivos?carpeta=Documentos") }, "la carpeta va limpia y con el prefijo de la app")
    }

    func testLasLecturasNoLlevanClaveDeIdempotenciaYLasEscriturasSi() async throws {
        let juguete = try ArchivosJuguete()
        let cliente = cliente(juguete)
        _ = try await cliente.listar(carpeta: "")
        _ = try await cliente.crearCarpeta(en: "", nombre: "Nueva", idempotencia: "clave-1")
        let lectura = try XCTUnwrap(juguete.peticiones.first { $0.metodo == "GET" })
        XCTAssertNil(lectura.idempotencia)
        let escritura = try XCTUnwrap(juguete.peticiones.first { $0.metodo == "POST" })
        XCTAssertEqual(escritura.idempotencia, "clave-1")
    }

    func testLaMismaClaveNoCreaDosCarpetas() async throws {
        let juguete = try ArchivosJuguete()
        let cliente = cliente(juguete)
        let primera = try await cliente.crearCarpeta(en: "", nombre: "Una", idempotencia: "misma")
        let segunda = try await cliente.crearCarpeta(en: "", nombre: "Una", idempotencia: "misma")
        XCTAssertEqual(primera.ruta, "Una")
        XCTAssertEqual(segunda.ruta, "Una")
        XCTAssertFalse(juguete.existeCarpeta("Una (1)"))
    }

    func testMoverCopiarTirarYRecuperarPorID() async throws {
        let juguete = try ArchivosJuguete()
        let cliente = cliente(juguete)
        let id = try XCTUnwrap(juguete.id("Documentos/notas.txt"))
        let movido = try await cliente.mover(.id(id), a: "Fotos", nombre: "notas-2026.txt")
        XCTAssertEqual(movido.ruta, "Fotos/notas-2026.txt")
        XCTAssertEqual(juguete.id("Fotos/notas-2026.txt"), id, "mover no cambia el ID")

        let copia = try await cliente.copiar(.id(id), a: "Fotos")
        XCTAssertEqual(copia.ruta, "Fotos/notas-2026 (1).txt", "copiar no pisa")
        XCTAssertNotEqual(juguete.id(copia.ruta), id, "la copia tiene su ID")

        let tirado = try await cliente.tirar(.id(id))
        XCTAssertEqual(tirado.ruta, "Fotos/notas-2026.txt")
        XCTAssertNil(juguete.datos("Fotos/notas-2026.txt"))
        let papelera = try await cliente.papelera()
        XCTAssertEqual(papelera.elementos.map(\.id), [id])

        _ = try await cliente.recuperar(id: id)
        XCTAssertEqual(juguete.id("Fotos/notas-2026.txt"), id, "vuelve con su ID")
    }

    func testUnaCarpetaEnteraSeMuevePorSuRuta() async throws {
        let juguete = try ArchivosJuguete()
        let cliente = cliente(juguete)
        _ = try await cliente.mover(.ruta("Fotos"), a: "Documentos")
        XCTAssertNotNil(juguete.datos("Documentos/Fotos/playa.png"))
    }

    func testDescargarDaLosBytes() async throws {
        let juguete = try ArchivosJuguete()
        let cliente = cliente(juguete)
        let id = try XCTUnwrap(juguete.id("Léeme.md"))
        let url = try await cliente.descargar(id: id, ruta: "Léeme.md")
        XCTAssertEqual(try Data(contentsOf: url), Data("# Hola".utf8))
    }

    func testCompartirYRevocar() async throws {
        let juguete = try ArchivosJuguete()
        let cliente = cliente(juguete)
        let id = try XCTUnwrap(juguete.id("Documentos/presupuesto.pdf"))
        let enlace = try await cliente.compartir(id: id, caduca: 3600, usos: 1)
        XCTAssertNotNil(enlace.url, "la URL solo sale al crearlo")
        XCTAssertEqual(enlace.usos, 1)
        let lista = try await cliente.enlaces()
        XCTAssertNil(lista.elementos.first?.url, "el listado no trae el token")
        try await cliente.revocar(enlace: enlace.id)
        let otra = try await cliente.enlaces()
        XCTAssertNotNil(otra.elementos.first?.revocado)
        XCTAssertEqual(otra.elementos.first?.estadoLegible, "Revocado")
    }

    func testLosErroresSonLosDelContrato() async throws {
        let juguete = try ArchivosJuguete()
        do {
            _ = try await cliente(juguete, clave: "otra").listar(carpeta: "")
            XCTFail("sin la clave buena no se lista")
        } catch let error as ErrorAtenea {
            XCTAssertEqual(error.estado, 401)
            XCTAssertTrue(error.esDeSesion)
        }
        do {
            _ = try await cliente(juguete).listar(carpeta: "No existe")
            XCTFail("una carpeta que no está es un 404")
        } catch let error as ErrorAtenea {
            XCTAssertEqual(error.codigo, "no_encontrado")
        }
    }

    func testSinLaPuertaEsSinConexion() async throws {
        let juguete = try ArchivosJuguete()
        juguete.apagar()
        do {
            _ = try await cliente(juguete).listar(carpeta: "")
            XCTFail("con la puerta apagada no se llega")
        } catch {
            XCTAssertTrue(EstadoApp.esSinConexion(error), "\(error)")
        }
        do {
            _ = try await cliente(juguete).subirTrozo("s_x", desde: 0, datos: Data("x".utf8), idempotencia: "k")
            XCTFail("tampoco por el camino de los bytes")
        } catch {
            XCTAssertTrue(EstadoApp.esSinConexion(error), "\(error)")
        }
    }
}
