// SPDX-License-Identifier: AGPL-3.0
// Pruebas de la copia local: el servidor manda, la copia sigue y lo que se escribe sin conexión espera.

import Foundation
import Testing

@testable import AteneaKit

@Suite("Copia local")
struct PruebasCopiaLocal {
    private struct Mensaje: Codable, Equatable {
        var id: String
        var asunto: String
        var leido: Bool
    }

    private func fecha(_ texto: String) -> Date {
        FormatoFecha.leerIso(texto)!
    }

    @Test("Lo que se guarda se lee, y se lee lo más nuevo primero")
    func guardarYLeer() async throws {
        let copia = try CopiaLocal(temporal: "prueba")
        let viejo = Mensaje(id: "c_000000000001", asunto: "Viejo", leido: true)
        let nuevo = Mensaje(id: "c_000000000002", asunto: "Nuevo", leido: false)
        try await copia.guardar(viejo, coleccion: "mensajes", id: viejo.id, fecha: fecha("2026-11-01T10:00:00Z"))
        try await copia.guardar(nuevo, coleccion: "mensajes", id: nuevo.id, fecha: fecha("2026-11-02T10:00:00Z"))

        let todos = try await copia.leerTodos(Mensaje.self, coleccion: "mensajes")
        #expect(todos.map(\.id) == [nuevo.id, viejo.id])
        #expect(try await copia.leer(Mensaje.self, coleccion: "mensajes", id: viejo.id) == viejo)
        #expect(try await copia.cuantos("mensajes") == 2)
    }

    @Test("Si el servidor manda algo más nuevo, manda el servidor")
    func elServidorManda() async throws {
        let copia = try CopiaLocal(temporal: "prueba")
        let antes = Mensaje(id: "c_000000000001", asunto: "Como lo tenía", leido: false)
        let despues = Mensaje(id: "c_000000000001", asunto: "Como lo tiene el servidor", leido: true)
        try await copia.guardar(antes, coleccion: "mensajes", id: antes.id, fecha: fecha("2026-11-01T10:00:00Z"))
        try await copia.guardar(despues, coleccion: "mensajes", id: despues.id, fecha: fecha("2026-11-02T10:00:00Z"))

        #expect(try await copia.leer(Mensaje.self, coleccion: "mensajes", id: antes.id) == despues)
    }

    @Test("Una versión más vieja del servidor no pisa la que ya hay")
    func loViejoNoPisa() async throws {
        let copia = try CopiaLocal(temporal: "prueba")
        let nuevo = Mensaje(id: "c_000000000001", asunto: "Nuevo", leido: true)
        let viejo = Mensaje(id: "c_000000000001", asunto: "Viejo", leido: false)
        try await copia.guardar(nuevo, coleccion: "mensajes", id: nuevo.id, fecha: fecha("2026-11-02T10:00:00Z"))
        try await copia.guardar(viejo, coleccion: "mensajes", id: viejo.id, fecha: fecha("2026-11-01T10:00:00Z"))
        #expect(try await copia.leer(Mensaje.self, coleccion: "mensajes", id: nuevo.id) == nuevo)
    }

    @Test("Un elemento borrado desaparece de la lista pero se puede mirar")
    func borrados() async throws {
        let copia = try CopiaLocal(temporal: "prueba")
        let mensaje = Mensaje(id: "c_000000000001", asunto: "Se va", leido: true)
        try await copia.guardar(mensaje, coleccion: "mensajes", id: mensaje.id, fecha: fecha("2026-11-02T10:00:00Z"))
        try await copia.marcarBorrado("mensajes", ids: [mensaje.id])
        #expect(try await copia.cuantos("mensajes") == 0)
        #expect(try await copia.elementos("mensajes").isEmpty)
        #expect(try await copia.elementos("mensajes", incluirBorrados: true).count == 1)
        #expect(try await copia.elemento("mensajes", id: mensaje.id)?.borrado == true)
    }

    @Test("El estado guarda por dónde va la copia")
    func estado() async throws {
        let copia = try CopiaLocal(temporal: "prueba")
        #expect(try await copia.estado("eventos") == nil)
        try await copia.ponerEstado("eventos", "42")
        #expect(try await copia.estado("eventos") == "42")
        try await copia.ponerEstado("eventos", "43")
        #expect(try await copia.estado("eventos") == "43")
    }

    @Test("Lo escrito sin conexión espera en la cola y se puede quitar")
    func colaDePendientes() async throws {
        let copia = try CopiaLocal(temporal: "prueba")
        let primero = CambioPendiente(
            id: "p1",
            coleccion: "envios",
            accion: "enviar",
            datos: Data(#"{"para":"ana@ejemplo.com"}"#.utf8),
            creado: fecha("2026-11-02T10:00:00Z")
        )
        let segundo = CambioPendiente(
            id: "p2",
            coleccion: "mensajes",
            accion: "marcar",
            datos: Data(#"{"ids":["c_000000000001"],"leido":true}"#.utf8),
            creado: fecha("2026-11-02T11:00:00Z")
        )
        try await copia.encolar(segundo)
        try await copia.encolar(primero)
        #expect(try await copia.cuantosPendientes() == 2)
        let cola = try await copia.pendientes()
        #expect(cola.map(\.id) == ["p1", "p2"])

        try await copia.quitarPendiente("p1")
        #expect(try await copia.cuantosPendientes() == 1)
        #expect(try await copia.pendientes().first?.accion == "marcar")
    }

    @Test("Dos copias no se pisan: cada una va a su archivo")
    func dosCopias() async throws {
        let una = try CopiaLocal(temporal: "una")
        let otra = try CopiaLocal(temporal: "otra")
        let mensaje = Mensaje(id: "c_000000000001", asunto: "Solo en una", leido: false)
        try await una.guardar(mensaje, coleccion: "mensajes", id: mensaje.id, fecha: fecha("2026-11-02T10:00:00Z"))
        #expect(try await una.cuantos("mensajes") == 1)
        #expect(try await otra.cuantos("mensajes") == 0)
    }
}
