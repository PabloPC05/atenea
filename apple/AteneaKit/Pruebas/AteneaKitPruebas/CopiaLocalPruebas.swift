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

    private struct ConFecha: Codable, Equatable {
        var id: String
        var fecha: Date
        var asunto: String
    }

    @Test("Las fechas se guardan en ISO 8601 y vuelven enteras (no en 1970)")
    func lasFechasVuelven() async throws {
        let copia = try CopiaLocal(temporal: "fechas")
        let cuando = fecha("2026-11-26T09:30:00Z")
        let guardado = ConFecha(id: "c_000000000001", fecha: cuando, asunto: "Presupuesto")
        try await copia.guardar(guardado, coleccion: "mensajes", id: guardado.id, fecha: cuando)

        // Lo guardado es texto ISO 8601, que es lo que esperan los modelos de las apps.
        let bruto = try #require(try await copia.elemento("mensajes", id: guardado.id))
        #expect(String(decoding: bruto.datos, as: UTF8.self).contains("2026-11-26T09:30:00Z"))

        #expect(try await copia.leer(ConFecha.self, coleccion: "mensajes", id: guardado.id) == guardado)
        #expect(try await copia.leerTodos(ConFecha.self, coleccion: "mensajes") == [guardado])
        #expect(try await copia.leer(ConFecha.self, coleccion: "mensajes", id: guardado.id)?.fecha != Date(timeIntervalSince1970: 0))
    }

    @Test("Una copia de antes (con la fecha en número) se sigue leyendo")
    func copiasViejas() async throws {
        let copia = try CopiaLocal(temporal: "vieja")
        let cuando = fecha("2026-11-26T09:30:00Z")
        // Lo que escribía la versión anterior: `timeIntervalSinceReferenceDate` como número.
        let antiguo = Data(#"{"id":"c_000000000001","fecha":\#(cuando.timeIntervalSinceReferenceDate),"asunto":"Viejo"}"#.utf8)
        try await copia.aplicar([ElementoLocal(coleccion: "mensajes", id: "c_000000000001", fecha: cuando, datos: antiguo)])
        let leido = try #require(try await copia.leer(ConFecha.self, coleccion: "mensajes", id: "c_000000000001"))
        #expect(abs(leido.fecha.timeIntervalSince(cuando)) < 0.001)
    }

    @Test("Una fila que no se entiende se dice, no se esconde")
    func filaIlegible() async throws {
        let copia = try CopiaLocal(temporal: "ilegible")
        let buena = Mensaje(id: "c_000000000001", asunto: "Buena", leido: false)
        try await copia.guardar(buena, coleccion: "mensajes", id: buena.id, fecha: fecha("2026-11-02T10:00:00Z"))
        // Una fila tocada a mano (o de un formato que ya no se entiende).
        try await copia.aplicar([
            ElementoLocal(
                coleccion: "mensajes",
                id: "c_000000000002",
                fecha: fecha("2026-11-01T10:00:00Z"),
                datos: Data("no es un mensaje".utf8)
            )
        ])

        do {
            _ = try await copia.leerTodos(Mensaje.self, coleccion: "mensajes")
            Issue.record("la fila que no se entiende no podía desaparecer en silencio")
        } catch let error as ErrorCopiaLocal {
            guard case let .ilegible(coleccion, indice, detalle) = error else {
                Issue.record("no es el error que toca: \(error)")
                return
            }
            #expect(coleccion == "mensajes")
            #expect(indice == 1)
            #expect(detalle.contains("c_000000000002"), "tiene que decir qué fila: \(detalle)")
            #expect(error.errorDescription?.contains("c_000000000002") == true)
        }
    }

    @Test("Aplicar cuenta lo que escribe, no lo que le llega")
    func aplicarCuentaDeVerdad() async throws {
        let copia = try CopiaLocal(temporal: "cuenta")
        let nuevo = Mensaje(id: "c_000000000001", asunto: "Nuevo", leido: true)
        let viejo = Mensaje(id: "c_000000000001", asunto: "Viejo", leido: false)
        let elementoNuevo = ElementoLocal(
            coleccion: "mensajes",
            id: nuevo.id,
            fecha: fecha("2026-11-02T10:00:00Z"),
            datos: try JSONEncoder().encode(nuevo)
        )
        let elementoViejo = ElementoLocal(
            coleccion: "mensajes",
            id: viejo.id,
            fecha: fecha("2026-11-01T10:00:00Z"),
            datos: try JSONEncoder().encode(viejo)
        )
        #expect(try await copia.aplicar([elementoNuevo]) == 1)
        // Lo mismo otra vez se escribe (la misma fecha pasa el `>=`): se cuenta lo que SQLite cambia de verdad.
        #expect(try await copia.aplicar([elementoNuevo]) == 1)
        // Y lo más viejo tampoco pisa: cero escrituras y la fila intacta.
        #expect(try await copia.aplicar([elementoViejo]) == 0)
        #expect(try await copia.leer(Mensaje.self, coleccion: "mensajes", id: nuevo.id) == nuevo)
    }

    @Test("Un cambio que el servidor rechaza siempre se aparta tras unos intentos")
    func intentosYDescartes() async throws {
        let copia = try CopiaLocal(temporal: "intentos")
        try await copia.encolar(
            CambioPendiente(id: "p1", coleccion: "mensajes", accion: "mover", datos: Data("{}".utf8))
        )
        #expect(try await copia.cuantosPendientes() == 1)
        #expect(try await copia.cuantosDescartados() == 0)

        for intento in 1 ... CopiaLocal.intentosMaximos {
            let lleva = try await copia.apuntarIntentoFallido("p1", error: "400 (400): eso no se puede")
            #expect(lleva == intento)
        }
        #expect(try await copia.pendientes().isEmpty)
        #expect(try await copia.cuantosPendientes() == 0)
        #expect(try await copia.cuantosDescartados() == 1)
        let apartado = try #require(try await copia.pendientesDescartados().first)
        #expect(apartado.ultimoError == "400 (400): eso no se puede")
        #expect(apartado.intentos == CopiaLocal.intentosMaximos)
    }
}
