// SPDX-License-Identifier: AGPL-3.0
// Regresiones de la copia sin conexión de Archivos: lo descargado sobrevive a reiniciar sin red, no se pierde si falla una
// descarga o al reemplazarlo y no se confunde entre dos cuentas.

import AteneaKit
@testable import AteneaArchivos
import XCTest

@MainActor
final class SinConexionRegresionPruebas: XCTestCase {
    private func carpetaTemporal(_ nombre: String) -> URL {
        let carpeta = FileManager.default.temporaryDirectory
            .appendingPathComponent("archivos-regresion-\(nombre)-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        return carpeta
    }

    private func bytes(_ url: URL?) throws -> Data? {
        try url.map { try Data(contentsOf: $0) }
    }

    // MARK: - Reiniciar sin conexión

    func testLoMarcadoSigueAbriendoseSinRedTrasReabrirLaCopia() async throws {
        let juguete = try ArchivosJuguete()
        let carpeta = carpetaTemporal("reinicio")
        var id = ""
        do {
            let copia = try CopiaArchivos.abrir(en: carpeta)
            let estado = Ayudas.estado(juguete, copia: copia)
            await estado.cargar(carpeta: "Documentos")
            let notas = try XCTUnwrap(estado.contenido(de: "Documentos").first { $0.titulo == "notas.txt" })
            id = try XCTUnwrap(notas.idDocumento)
            await estado.marcarSinConexion(notas, true)
            XCTAssertTrue(estado.estaMarcado(notas))
        }

        juguete.apagar()
        // Otra ejecución: se vuelve a abrir el SQLite y la carpeta de la copia, sin red.
        let copia = try CopiaArchivos.abrir(en: carpeta)
        let guardado = try await copia.archivoSinConexion(id)
        XCTAssertEqual(try bytes(guardado), Data("Notas de la reunión.".utf8))
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargarLoLocal()
        XCTAssertTrue(estado.marcados.contains(id))
        await estado.cargar(carpeta: "Documentos")
        let notas = try XCTUnwrap(estado.contenido(de: "Documentos").first { $0.titulo == "notas.txt" })
        XCTAssertTrue(estado.estaMarcado(notas))
        let resultado = await estado.abrir(notas)
        let abierto = try XCTUnwrap(resultado)
        XCTAssertEqual(try Data(contentsOf: abierto.url), Data("Notas de la reunión.".utf8))
        XCTAssertTrue(abierto.desdeLaCopia)
        XCTAssertEqual(abierto.url.lastPathComponent, "notas.txt")
    }

    func testLoAbiertoEnCacheSigueAbriendoseSinRedTrasReiniciar() async throws {
        let juguete = try ArchivosJuguete()
        let carpeta = carpetaTemporal("cache")
        do {
            let copia = try CopiaArchivos.abrir(en: carpeta)
            let estado = Ayudas.estado(juguete, copia: copia)
            await estado.cargar(carpeta: "")
            let leeme = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })
            let resultado = await estado.abrir(leeme)
            let abierto = try XCTUnwrap(resultado)
            XCTAssertEqual(try Data(contentsOf: abierto.url), Data("# Hola".utf8))
            XCTAssertFalse(estado.estaMarcado(leeme))
        }

        juguete.apagar()
        let copia = try CopiaArchivos.abrir(en: carpeta)
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargar(carpeta: "")
        let leeme = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })
        let resultado = await estado.abrir(leeme)
        let abierto = try XCTUnwrap(resultado)
        XCTAssertEqual(try Data(contentsOf: abierto.url), Data("# Hola".utf8))
        XCTAssertTrue(abierto.desdeLaCopia)
        XCTAssertEqual(estado.aviso?.esError, false)
    }

    // MARK: - Conservar lo guardado si falla la descarga

    func testSiFallaUnaDescargaSeConservaLoGuardadoSinConexion() async throws {
        let juguete = try ArchivosJuguete()
        let carpeta = carpetaTemporal("descarga-fallida")
        let copia = try CopiaArchivos.abrir(en: carpeta)
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargar(carpeta: "")
        let leeme = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })
        let id = try XCTUnwrap(leeme.idDocumento)
        await estado.marcarSinConexion(leeme, true)
        let antes = try await copia.archivoSinConexion(id)
        XCTAssertEqual(try bytes(antes), Data("# Hola".utf8))

        // El servidor tiene otra versión, pero la descarga falla: la copia anterior sigue y se puede abrir sin red.
        juguete.reescribir("Léeme.md", "# Hola, versión dos")
        juguete.rechazar["/descargar"] = 503
        await estado.ponerAlDiaLoMarcado()
        let trasFalloDeActualizacion = try await copia.archivoSinConexion(id)
        XCTAssertEqual(try bytes(trasFalloDeActualizacion), Data("# Hola".utf8))

        // Otro fallo de descarga: volver a marcar el mismo documento ya guardado sin conexión.
        juguete.apagar()
        await estado.marcarSinConexion(leeme, true)
        XCTAssertTrue(estado.estaMarcado(leeme))
        let trasFalloDeDescarga = try await copia.archivoSinConexion(id)
        XCTAssertEqual(try bytes(trasFalloDeDescarga), Data("# Hola".utf8))

        // Al reabrir sin red, la copia sigue siendo la buena.
        let reabierta = try CopiaArchivos.abrir(en: carpeta)
        let estadoNuevo = Ayudas.estado(juguete, copia: reabierta)
        await estadoNuevo.cargarLoLocal()
        XCTAssertTrue(estadoNuevo.marcados.contains(id))
        let local = try await reabierta.archivoSinConexion(id)
        XCTAssertEqual(try bytes(local), Data("# Hola".utf8))
    }

    func testGuardarSinConexionNoPierdeLaCopiaAnteriorSiFallaLaNueva() async throws {
        let carpeta = carpetaTemporal("atomico")
        let copia = try CopiaArchivos.abrir(en: carpeta)
        let elemento = Elemento(idDocumento: "f_regresion1", titulo: "informe.pdf", ruta: "Documentos/informe.pdf")
        let v1 = try Ayudas.archivo(Data("versión uno".utf8), nombre: "v1.pdf")
        let primera = try await copia.guardarSinConexion(elemento, id: "f_regresion1", desde: v1)
        XCTAssertEqual(try Data(contentsOf: primera), Data("versión uno".utf8))

        // Una descarga que no llegó a dejar el temporal (o un movimiento que falla) no toca la versión buena.
        let falta = FileManager.default.temporaryDirectory.appendingPathComponent("no-existe-\(UUID().uuidString).pdf")
        do {
            _ = try await copia.guardarSinConexion(elemento, id: "f_regresion1", desde: falta)
            XCTFail("debía fallar al mover un origen que no existe")
        } catch {
            // La copia anterior sigue en su sitio.
        }
        let guardada = try await copia.archivoSinConexion("f_regresion1")
        XCTAssertEqual(try bytes(guardada), Data("versión uno".utf8))

        let reabierta = try CopiaArchivos.abrir(en: carpeta)
        let trasReabrir = try await reabierta.archivoSinConexion("f_regresion1")
        XCTAssertEqual(try bytes(trasReabrir), Data("versión uno".utf8))
    }

    func testGuardarSinConexionReemplazaSinDejarLaVersionAnterior() async throws {
        let carpeta = carpetaTemporal("reemplazo")
        let copia = try CopiaArchivos.abrir(en: carpeta)
        let elemento = Elemento(idDocumento: "f_regresion2", titulo: "informe.pdf", ruta: "Documentos/informe.pdf")
        let v1 = try Ayudas.archivo(Data("versión uno".utf8), nombre: "v1.pdf")
        _ = try await copia.guardarSinConexion(elemento, id: "f_regresion2", desde: v1)

        let v2 = try Ayudas.archivo(Data("versión dos".utf8), nombre: "v2.pdf")
        let segunda = try await copia.guardarSinConexion(elemento, id: "f_regresion2", desde: v2)
        XCTAssertEqual(try Data(contentsOf: segunda), Data("versión dos".utf8))

        var renombrado = elemento
        renombrado.titulo = "informe-final.pdf"
        renombrado.ruta = "Documentos/informe-final.pdf"
        let v3 = try Ayudas.archivo(Data("versión tres".utf8), nombre: "v3.pdf")
        let tercera = try await copia.guardarSinConexion(renombrado, id: "f_regresion2", desde: v3)
        XCTAssertEqual(tercera.lastPathComponent, "informe-final.pdf")
        XCTAssertEqual(try Data(contentsOf: tercera), Data("versión tres".utf8))

        let idCarpeta = carpeta.appendingPathComponent("SinConexion/f_regresion2", isDirectory: true)
        let versiones = try FileManager.default.contentsOfDirectory(atPath: idCarpeta.path)
        XCTAssertEqual(versiones.count, 1, "solo queda la versión nueva")

        let reabierta = try CopiaArchivos.abrir(en: carpeta)
        let trasReabrir = try await reabierta.archivoSinConexion("f_regresion2")
        XCTAssertEqual(try bytes(trasReabrir), Data("versión tres".utf8))
        let marcados = try await reabierta.marcadosSinConexion()
        XCTAssertEqual(marcados.first { $0.elemento.idDocumento == "f_regresion2" }?.elemento.titulo, "informe-final.pdf")
    }

    // MARK: - Dos cuentas con el mismo ID y la misma ruta

    func testDosCuentasConElMismoDocumentoNoSeConfunden() async throws {
        let jugueteA = try ArchivosJuguete(archivos: ["Documentos/notas.txt": "Notas de la cuenta A."])
        let jugueteB = try ArchivosJuguete(archivos: ["Documentos/notas.txt": "Notas de la cuenta B."])
        let idA = try XCTUnwrap(jugueteA.id("Documentos/notas.txt"))
        let idB = try XCTUnwrap(jugueteB.id("Documentos/notas.txt"))
        XCTAssertEqual(idA, idB, "las dos cuentas usan el mismo ID de juguete")
        let carpetaA = carpetaTemporal("cuenta-a")
        let carpetaB = carpetaTemporal("cuenta-b")
        do {
            let copiaA = try CopiaArchivos.abrir(en: carpetaA)
            let copiaB = try CopiaArchivos.abrir(en: carpetaB)
            let estadoA = Ayudas.estado(jugueteA, copia: copiaA)
            let estadoB = Ayudas.estado(jugueteB, copia: copiaB)
            await estadoA.cargar(carpeta: "Documentos")
            await estadoB.cargar(carpeta: "Documentos")
            let notasA = try XCTUnwrap(estadoA.contenido(de: "Documentos").first)
            let notasB = try XCTUnwrap(estadoB.contenido(de: "Documentos").first)
            XCTAssertEqual(notasA.idDocumento, idA)
            XCTAssertEqual(notasB.idDocumento, idB)
            await estadoA.marcarSinConexion(notasA, true)
            await estadoB.marcarSinConexion(notasB, true)
        }

        jugueteA.apagar()
        jugueteB.apagar()
        let copiaA = try CopiaArchivos.abrir(en: carpetaA)
        let copiaB = try CopiaArchivos.abrir(en: carpetaB)
        let estadoA = Ayudas.estado(jugueteA, copia: copiaA)
        let estadoB = Ayudas.estado(jugueteB, copia: copiaB)
        await estadoA.cargarLoLocal()
        await estadoB.cargarLoLocal()
        XCTAssertTrue(estadoA.marcados.contains(idA))
        XCTAssertTrue(estadoB.marcados.contains(idB))

        await estadoA.cargar(carpeta: "Documentos")
        await estadoB.cargar(carpeta: "Documentos")
        let filaA = try XCTUnwrap(estadoA.contenido(de: "Documentos").first)
        let filaB = try XCTUnwrap(estadoB.contenido(de: "Documentos").first)
        let resultadoA = await estadoA.abrir(filaA)
        let resultadoB = await estadoB.abrir(filaB)
        let abiertoA = try XCTUnwrap(resultadoA)
        let abiertoB = try XCTUnwrap(resultadoB)
        XCTAssertEqual(try Data(contentsOf: abiertoA.url), Data("Notas de la cuenta A.".utf8))
        XCTAssertEqual(try Data(contentsOf: abiertoB.url), Data("Notas de la cuenta B.".utf8))
        XCTAssertTrue(abiertoA.desdeLaCopia)
        XCTAssertTrue(abiertoB.desdeLaCopia)

        try await copiaA.quitarSinConexion(idA)
        let quitadaA = try await copiaA.archivoSinConexion(idA)
        XCTAssertNil(quitadaA)
        let sigueB = try await copiaB.archivoSinConexion(idB)
        XCTAssertEqual(try bytes(sigueB), Data("Notas de la cuenta B.".utf8))
        let reabiertaB = try CopiaArchivos.abrir(en: carpetaB)
        let trasReabrirB = try await reabiertaB.archivoSinConexion(idB)
        XCTAssertEqual(try bytes(trasReabrirB), Data("Notas de la cuenta B.".utf8))
    }
}
