// SPDX-License-Identifier: AGPL-3.0
// Pruebas de modelo para la copia sin conexión de los hilos: leído, cerrado, reabierto sin red y con la conexión de vuelta.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
import XCTest

@MainActor
final class OfflineHiloPruebas: XCTestCase {
    private static let sinRed = URL(string: "http://127.0.0.1:9")!
    private static let claveDeJuguete = "clave-de-juguete-0123456789"

    private func carpetaTemporal(_ nombre: String) throws -> URL {
        let carpeta = FileManager.default.temporaryDirectory
            .appendingPathComponent("atenea-b2-\(nombre)-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        addTeardownBlock {
            try? FileManager.default.removeItem(at: carpeta)
        }
        return carpeta
    }

    private func estado(servidor: URL, carpeta: URL, llavero: LlaveroEnMemoria = LlaveroEnMemoria()) throws -> EstadoApp {
        let credencial = CredencialDispositivo(
            dispositivoID: "d_1",
            clave: Self.claveDeJuguete,
            servidor: servidor,
            nombre: "Pruebas de offline",
            permisos: [.leer, .enviar, .gestionar]
        )
        return EstadoApp(
            credencial: credencial,
            copia: try CopiaCorreo.abrir(en: carpeta),
            llavero: llavero
        )
    }

    private func resumen(
        _ id: String,
        cuenta: String,
        fecha: String = "2026-11-26T09:30:00Z",
        asunto: String = "Asunto",
        extracto: String = "Extracto"
    ) throws -> MensajeResumen {
        MensajeResumen(
            id: id,
            cuenta: cuenta,
            fecha: try XCTUnwrap(FormatoFecha.leerIso(fecha)),
            de: "Remitente <remitente@ejemplo.com>",
            asunto: asunto,
            extracto: extracto
        )
    }

    /// Leer un hilo, cerrar, reabrir sin red y recuperar la conexión: el hilo cacheado se lee entero, sin repetidos.
    func testUnHiloLeidoSeReabreSinRedYSeVuelveALeerAlRecuperarLaConexion() async throws {
        let juguete = try CorreoJuguete()
        // El tercer correo del juguete pasa a ser el otro mensaje del hilo del primero.
        juguete.retocar("c_000000000003", hilo: "hilo-0")
        let carpeta = try carpetaTemporal("hilo")

        // 1. En línea: se abre el hilo y se guarda entero en la copia.
        let enLinea = try estado(servidor: juguete.base, carpeta: carpeta)
        await enLinea.cargarTodo()
        XCTAssertEqual(enLinea.mensajes.count, 3)
        let primero = try XCTUnwrap(enLinea.mensajes.first { $0.id == "c_000000000001" })
        await enLinea.abrir(primero)
        XCTAssertEqual(enLinea.abierto?.id, primero.id)
        XCTAssertTrue(enLinea.abierto?.texto.contains("presupuesto cerrado") ?? false)
        XCTAssertEqual(enLinea.conversacion.map(\.id).sorted(), ["c_000000000001", "c_000000000003"])
        XCTAssertEqual(Set(enLinea.conversacion.map(\.id)).count, enLinea.conversacion.count, "el hilo no puede venir repetido")
        enLinea.cerrarMensaje()
        XCTAssertNil(enLinea.abierto)
        XCTAssertTrue(enLinea.conversacion.isEmpty)

        // 2. Sin red, en otra apertura de la app sobre la misma carpeta: se lee el cuerpo y el hilo cacheados.
        let sinRed = try estado(servidor: Self.sinRed, carpeta: carpeta)
        await sinRed.cargarTodo()
        XCTAssertTrue(sinRed.sinConexion)
        let cacheado = try XCTUnwrap(sinRed.mensajes.first { $0.id == primero.id })
        XCTAssertTrue(cacheado.leido, "el leído de la primera apertura sigue en la bandeja de la copia")
        await sinRed.abrir(cacheado)
        XCTAssertNil(sinRed.errorAlAbrir)
        XCTAssertEqual(sinRed.abierto?.id, primero.id)
        XCTAssertTrue(sinRed.abierto?.texto.contains("presupuesto cerrado") ?? false)
        XCTAssertEqual(sinRed.conversacion.map(\.id).sorted(), ["c_000000000001", "c_000000000003"])
        XCTAssertEqual(Set(sinRed.conversacion.map(\.id)).count, sinRed.conversacion.count)
        XCTAssertEqual(
            sinRed.conversacion.first { $0.id == "c_000000000003" }?.texto.contains("boletín"),
            true,
            "el otro mensaje del hilo también se puede leer de la copia"
        )

        // También se puede abrir directamente el otro mensaje del hilo desde la bandeja cacheada.
        sinRed.cerrarMensaje()
        let otro = try XCTUnwrap(sinRed.mensajes.first { $0.id == "c_000000000003" })
        await sinRed.abrir(otro)
        XCTAssertEqual(sinRed.abierto?.id, otro.id)
        XCTAssertTrue(sinRed.abierto?.texto.contains("boletín") ?? false)
        XCTAssertEqual(sinRed.conversacion.map(\.id).sorted(), ["c_000000000001", "c_000000000003"])
        XCTAssertEqual(Set(sinRed.conversacion.map(\.id)).count, sinRed.conversacion.count)

        // 3. Vuelve la conexión: la bandeja del servidor y el hilo se leen sin duplicados.
        let recuperado = try estado(servidor: juguete.base, carpeta: carpeta)
        await recuperado.cargarTodo()
        XCTAssertFalse(recuperado.sinConexion)
        XCTAssertEqual(recuperado.mensajes.count, 3)
        let deNuevo = try XCTUnwrap(recuperado.mensajes.first { $0.id == primero.id })
        await recuperado.abrir(deNuevo)
        XCTAssertEqual(recuperado.conversacion.map(\.id).sorted(), ["c_000000000001", "c_000000000003"])
        XCTAssertEqual(Set(recuperado.conversacion.map(\.id)).count, recuperado.conversacion.count)
    }

    /// Un hilo no mezcla mensajes de otra cuenta aunque compartan conversación; la copia separa el mismo `c_` por cuenta.
    func testElHiloYLaCopiaNoMezclanCuentasAunqueCompartanHiloOId() async throws {
        // El juguete devuelve el hilo filtrando solo por `hilo` (no por cuenta): la app tiene que filtrar por la cuenta abierta.
        let juguete = try CorreoJuguete(mensajes: [
            ("c_000000000101", "ana@ejemplo.com", "2026-11-20T09:30:00Z", "Leo <leo@ejemplo.com>", "Hilo de Ana 1", "Cuerpo de Ana uno.\n"),
            ("c_000000000102", "ana@ejemplo.com", "2026-11-21T09:30:00Z", "Leo <leo@ejemplo.com>", "Hilo de Ana 2", "Cuerpo de Ana dos.\n"),
            ("c_000000000103", "leo@ejemplo.com", "2026-11-22T09:30:00Z", "Ana <ana@ejemplo.com>", "Hilo de Leo", "Cuerpo de Leo.\n"),
        ])
        juguete.retocar("c_000000000101", hilo: "compartido")
        juguete.retocar("c_000000000102", hilo: "compartido")
        juguete.retocar("c_000000000103", hilo: "compartido")
        let carpeta = try carpetaTemporal("cuentas-hilo")

        let enLinea = try estado(servidor: juguete.base, carpeta: carpeta)
        await enLinea.cargarTodo()
        let deAna = try XCTUnwrap(enLinea.mensajes.first { $0.id == "c_000000000101" })
        await enLinea.abrir(deAna)
        XCTAssertEqual(Set(enLinea.conversacion.map(\.id)), ["c_000000000101", "c_000000000102"])
        XCTAssertFalse(enLinea.conversacion.contains { $0.id == "c_000000000103" || $0.cuenta == "leo@ejemplo.com" })
        enLinea.cerrarMensaje()

        let sinRed = try estado(servidor: Self.sinRed, carpeta: carpeta)
        await sinRed.cargarTodo()
        let cacheado = try XCTUnwrap(sinRed.mensajes.first { $0.id == "c_000000000101" })
        await sinRed.abrir(cacheado)
        XCTAssertEqual(Set(sinRed.conversacion.map(\.id)), ["c_000000000101", "c_000000000102"])
        XCTAssertFalse(sinRed.conversacion.contains { $0.id == "c_000000000103" || $0.cuenta == "leo@ejemplo.com" })

        // El mismo `c_` en dos cuentas: la copia los guarda por separado y el filtro sin red no los mezcla.
        let carpetaCompartida = try carpetaTemporal("cuentas-id")
        let copia = try CopiaCorreo.abrir(en: carpetaCompartida)
        let fecha = try XCTUnwrap(FormatoFecha.leerIso("2026-11-26T09:30:00Z"))
        let resumenAna = try resumen("c_000000000200", cuenta: "ana@ejemplo.com", asunto: "Para Ana")
        let resumenLeo = try resumen("c_000000000200", cuenta: "leo@ejemplo.com", asunto: "Para Leo")
        try await copia.guardarBandeja([resumenAna, resumenLeo])
        try await copia.guardarCompleto(MensajeCompleto(
            id: "c_000000000200", cuenta: "ana@ejemplo.com", fecha: fecha,
            de: "Leo", asunto: "Para Ana", texto: "Texto de Ana", mensajesEnHilo: 2
        ))
        try await copia.guardarCompleto(MensajeCompleto(
            id: "c_000000000200", cuenta: "leo@ejemplo.com", fecha: fecha,
            de: "Ana", asunto: "Para Leo", texto: "Texto de Leo", mensajesEnHilo: 2
        ))
        try await copia.guardarHilo([
            MensajeDeHilo(id: "c_000000000200", cuenta: "ana@ejemplo.com", fecha: fecha, de: "Leo", asunto: "Para Ana", texto: "Texto de Ana"),
            MensajeDeHilo(id: "c_000000000201", cuenta: "ana@ejemplo.com", fecha: fecha.addingTimeInterval(60), de: "Leo", asunto: "Para Ana", texto: "Seguimiento de Ana"),
        ], de: "ana@ejemplo.com", para: "c_000000000200")
        try await copia.guardarHilo([
            MensajeDeHilo(id: "c_000000000200", cuenta: "leo@ejemplo.com", fecha: fecha, de: "Ana", asunto: "Para Leo", texto: "Texto de Leo"),
            MensajeDeHilo(id: "c_000000000202", cuenta: "leo@ejemplo.com", fecha: fecha.addingTimeInterval(60), de: "Ana", asunto: "Para Leo", texto: "Seguimiento de Leo"),
        ], de: "leo@ejemplo.com", para: "c_000000000200")

        let bandeja = try await copia.bandeja()
        XCTAssertEqual(bandeja.filter { $0.id == "c_000000000200" }.count, 2, "el mismo c_ en dos cuentas son dos filas, no una pisada")
        let anaGuardado = try await copia.completo("c_000000000200", cuenta: "ana@ejemplo.com")
        let leoGuardado = try await copia.completo("c_000000000200", cuenta: "leo@ejemplo.com")
        let anaCompleto = try XCTUnwrap(anaGuardado)
        let leoCompleto = try XCTUnwrap(leoGuardado)
        XCTAssertEqual(anaCompleto.texto, "Texto de Ana")
        XCTAssertEqual(leoCompleto.texto, "Texto de Leo")
        let hiloDeAna = try await copia.hilo("c_000000000200", cuenta: "ana@ejemplo.com")
        let hiloDeLeo = try await copia.hilo("c_000000000200", cuenta: "leo@ejemplo.com")
        XCTAssertEqual(hiloDeAna.map(\.id), ["c_000000000200", "c_000000000201"])
        XCTAssertEqual(hiloDeLeo.map(\.id), ["c_000000000200", "c_000000000202"])

        // Sin red, filtrar por cuenta no enseña la otra; y cada una abre su propio cuerpo e hilo.
        let offline = try estado(servidor: Self.sinRed, carpeta: carpetaCompartida)
        offline.cuentaFiltrada = "ana@ejemplo.com"
        await offline.cargarBandeja()
        XCTAssertEqual(offline.mensajes.map(\.cuenta), ["ana@ejemplo.com"])
        XCTAssertEqual(offline.mensajes.first?.asunto, "Para Ana")
        offline.cuentaFiltrada = nil
        await offline.cargarBandeja()
        XCTAssertEqual(offline.mensajes.count, 2)

        let abrirAna = try XCTUnwrap(offline.mensajes.first { $0.cuenta == "ana@ejemplo.com" })
        await offline.abrir(abrirAna)
        XCTAssertEqual(offline.abierto?.texto, "Texto de Ana")
        XCTAssertEqual(offline.conversacion.map(\.id), ["c_000000000200", "c_000000000201"])
        XCTAssertFalse(offline.conversacion.contains { $0.cuenta == "leo@ejemplo.com" })

        let abrirLeo = try XCTUnwrap(offline.mensajes.first { $0.cuenta == "leo@ejemplo.com" })
        await offline.abrir(abrirLeo)
        XCTAssertEqual(offline.abierto?.texto, "Texto de Leo")
        XCTAssertEqual(offline.conversacion.map(\.id), ["c_000000000200", "c_000000000202"])
        XCTAssertFalse(offline.conversacion.contains { $0.cuenta == "ana@ejemplo.com" })
    }

    /// Lo hecho sin red espera en la cola, se respeta al reabrir y al volver la red, y no resucita lo archivado.
    func testLasAccionesPendientesSeRespetanAlReabrirYAlRecuperarLaConexion() async throws {
        let juguete = try CorreoJuguete()
        juguete.retocar("c_000000000003", hilo: "hilo-0")
        let carpeta = try carpetaTemporal("pendientes")

        // Primero se lee el hilo con red para que quede en la copia.
        let enLinea = try estado(servidor: juguete.base, carpeta: carpeta)
        await enLinea.cargarTodo()
        let primero = try XCTUnwrap(enLinea.mensajes.first { $0.id == "c_000000000001" })
        await enLinea.abrir(primero)
        XCTAssertEqual(Set(enLinea.conversacion.map(\.id)), ["c_000000000001", "c_000000000003"])
        enLinea.cerrarMensaje()

        // Sin red: se marca el primero (no leído y destacado) y se archiva el otro mensaje del hilo.
        let sinRed = try estado(servidor: Self.sinRed, carpeta: carpeta)
        await sinRed.cargarTodo()
        let cacheado = try XCTUnwrap(sinRed.mensajes.first { $0.id == "c_000000000001" })
        await sinRed.abrir(cacheado)
        XCTAssertEqual(sinRed.conversacion.count, 2)
        sinRed.cerrarMensaje()

        await sinRed.marcar([cacheado.id], leido: false, destacado: true)
        await sinRed.mover(["c_000000000003"], a: "archivar")
        // Marcar después de archivar tampoco puede devolver el archivado a la bandeja.
        await sinRed.marcar(["c_000000000003"], destacado: true)
        XCTAssertEqual(sinRed.pendientes, 3)
        XCTAssertFalse(sinRed.mensajes.contains { $0.id == "c_000000000003" })
        XCTAssertEqual(sinRed.mensajes.first { $0.id == cacheado.id }?.leido, false)
        XCTAssertEqual(sinRed.mensajes.first { $0.id == cacheado.id }?.destacado, true)
        XCTAssertEqual(juguete.estadoDe(cacheado.id)?.destacado, false, "sin red no se ha tocado el servidor")
        XCTAssertEqual(juguete.estadoDe("c_000000000003")?.carpeta, "Recibidos")

        // Se cierra y se vuelve a abrir sin red: la cola sigue, lo archivado no vuelve y la estrella se lee de la copia.
        let sinRedOtraVez = try estado(servidor: Self.sinRed, carpeta: carpeta)
        await sinRedOtraVez.cargarTodo()
        XCTAssertEqual(sinRedOtraVez.pendientes, 3)
        XCTAssertFalse(sinRedOtraVez.mensajes.contains { $0.id == "c_000000000003" })
        XCTAssertEqual(sinRedOtraVez.mensajes.first { $0.id == cacheado.id }?.leido, false)
        XCTAssertEqual(sinRedOtraVez.mensajes.first { $0.id == cacheado.id }?.destacado, true)
        let cacheadoOtraVez = try XCTUnwrap(sinRedOtraVez.mensajes.first { $0.id == cacheado.id })
        await sinRedOtraVez.abrir(cacheadoOtraVez)
        XCTAssertEqual(sinRedOtraVez.abierto?.destacado, true, "la lectura de la copia respeta el destacado pendiente")
        XCTAssertEqual(Set(sinRedOtraVez.conversacion.map(\.id)), ["c_000000000001", "c_000000000003"])
        XCTAssertEqual(Set(sinRedOtraVez.conversacion.map(\.id)).count, sinRedOtraVez.conversacion.count)

        // Vuelve la conexión: la cola sale en orden, la bandeja respeta lo pendiente mientras tanto y no resucita lo archivado.
        let recuperado = try estado(servidor: juguete.base, carpeta: carpeta)
        await recuperado.cargarTodo()
        XCTAssertFalse(recuperado.sinConexion)
        XCTAssertEqual(recuperado.pendientes, 0)
        XCTAssertEqual(recuperado.descartados, 0)
        XCTAssertEqual(recuperado.mensajes.map(\.id).sorted(), ["c_000000000001", "c_000000000002"])
        XCTAssertEqual(recuperado.mensajes.first { $0.id == cacheado.id }?.leido, false)
        XCTAssertEqual(recuperado.mensajes.first { $0.id == cacheado.id }?.destacado, true)
        XCTAssertEqual(juguete.estadoDe(cacheado.id)?.leido, false)
        XCTAssertEqual(juguete.estadoDe(cacheado.id)?.destacado, true)
        XCTAssertEqual(juguete.estadoDe("c_000000000003")?.carpeta, "Archivo")
        XCTAssertEqual(juguete.estadoDe("c_000000000003")?.destacado, true)

        // Y al reabrir sin red después de sincronizar, lo archivado sigue fuera y el hilo sigue siendo legible sin repetidos.
        let despues = try estado(servidor: Self.sinRed, carpeta: carpeta)
        await despues.cargarTodo()
        XCTAssertEqual(despues.pendientes, 0)
        XCTAssertFalse(despues.mensajes.contains { $0.id == "c_000000000003" })
        XCTAssertEqual(despues.mensajes.first { $0.id == cacheado.id }?.destacado, true)
        let deNuevo = try XCTUnwrap(despues.mensajes.first { $0.id == cacheado.id })
        await despues.abrir(deNuevo)
        XCTAssertEqual(despues.abierto?.id, cacheado.id)
        XCTAssertEqual(despues.abierto?.destacado, true)
        XCTAssertEqual(Set(despues.conversacion.map(\.id)), ["c_000000000001", "c_000000000003"])
        XCTAssertEqual(Set(despues.conversacion.map(\.id)).count, despues.conversacion.count)
    }
}
