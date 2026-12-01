// SPDX-License-Identifier: AGPL-3.0
// Pruebas de los eventos (§8): el flujo de Server-Sent Events y la reconexión.

import Foundation
import Testing
import AteneaKitJuguete

@testable import AteneaKit

@Suite("Eventos")
struct PruebasEventos {
    @Test("Un flujo de eventos se parte por su línea en blanco")
    func lecturaDelFlujo() async throws {
        let lineas = [
            ": esto es un comentario y se salta",
            "id: 1",
            "event: correo.nuevo",
            #"data: {"tipo":"correo.nuevo","id":"1","fecha":"2026-12-01T14:05:00Z","datos":{"cuenta":"ana@ejemplo.com"}}"#,
            "",
            "id: 2",
            "event: correo.nuevo",
            #"data: {"tipo":"correo.nuevo","id":"2"}"#,
            ""
        ]
        var recibidos: [Evento] = []
        for try await evento in FlujoEventos.eventos(de: flujo(lineas)) {
            recibidos.append(evento)
        }
        #expect(recibidos.count == 2)
        #expect(recibidos[0].id == "1")
        #expect(recibidos[0].tipo == "correo.nuevo")
        #expect(recibidos[0].fecha != nil)
        #expect(recibidos[0].datos["cuenta"]?.texto == "ana@ejemplo.com")
        #expect(recibidos[1].id == "2")
    }

    @Test("Un evento sin la línea en blanco final no se pierde si el flujo se corta")
    func sinLineaEnBlanco() async throws {
        let lineas = ["id: 9", "event: aviso", #"data: {"tipo":"aviso","id":"9"}"#]
        var recibidos: [Evento] = []
        for try await evento in FlujoEventos.eventos(de: flujo(lineas)) {
            recibidos.append(evento)
        }
        #expect(recibidos.count == 1)
        #expect(recibidos[0].id == "9")
    }

    @Test("Lo que no es un evento del contrato se entrega igual, sin romper el flujo")
    func datosRaros() async throws {
        let lineas = ["id: 3", "event: raro", "data: hola", "", "id: 4", "event: correo.nuevo", #"data: {"tipo":"correo.nuevo","id":"4"}"#, ""]
        var recibidos: [Evento] = []
        for try await evento in FlujoEventos.eventos(de: flujo(lineas)) {
            recibidos.append(evento)
        }
        #expect(recibidos.count == 2)
        #expect(recibidos[0].datos.texto == "hola")
        #expect(recibidos[0].id == "3")
        #expect(recibidos[1].id == "4")
    }

    @Test("Con `Last-Event-ID` la puerta no repite lo que ya se vio")
    func reconexion() async throws {
        let puerta = try PuertaJuguete()
        let cliente = ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: puerta.base, clave: puerta.clave)
        )
        var todos: [Evento] = []
        for try await evento in cliente.eventos() {
            todos.append(evento)
        }
        #expect(todos.map(\.id) == ["1", "2"])

        var desdeElPrimero: [Evento] = []
        for try await evento in cliente.eventos(desde: "1") {
            desdeElPrimero.append(evento)
        }
        #expect(desdeElPrimero.map(\.id) == ["2"])
        #expect(puerta.recibidas.last?.cabecera("Last-Event-ID") == "1")
    }

    @Test("El flujo lleva su cabecera `Accept` y la clave")
    func cabeceras() async throws {
        let falso = TransporteFalso(
            contestar: { _ in Respuesta(estado: 200) },
            lineas: { _ in ["id: 1", "event: x", #"data: {"tipo":"x","id":"1"}"#, ""] }
        )
        let cliente = ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        )
        var cuantos = 0
        for try await _ in cliente.eventos(desde: "7") { cuantos += 1 }
        #expect(cuantos == 1)
        let peticion = try #require(falso.peticiones.first)
        #expect(peticion.ruta == "/api/v1/eventos")
        #expect(peticion.cabeceras["Last-Event-ID"] == "7")
        #expect(peticion.cabeceras["Accept"] == "text/event-stream")
        #expect(peticion.cabeceras["Authorization"] == "Bearer k")
    }

    private func flujo(_ lineas: [String]) -> AsyncThrowingStream<String, any Error> {
        AsyncThrowingStream { continuacion in
            for linea in lineas { continuacion.yield(linea) }
            continuacion.finish()
        }
    }

    @Test("Un flujo que sigue abierto se lee según llega, sin esperar a que se cierre")
    func flujoAbierto() async throws {
        let cuerpo = """
        id: 1
        event: correo_nuevo
        data: {"tipo":"correo_nuevo","id":"1","datos":{"cuantos":1}}

        id: 2
        event: correo_nuevo
        data: {"tipo":"correo_nuevo","id":"2","datos":{"cuantos":2}}

        """
        let servidor = try ServidorJuguete { _ in .eventosAbiertos(cuerpo, pausaMs: 100) }
        servidor.arrancar()
        defer { servidor.parar() }

        let cliente = ClienteAtenea(configuracion: ConfiguracionAtenea(servidor: servidor.base, clave: "k", tiempoLimite: 30))
        let principio = Date()
        var primera: Date?
        var recibidos: [String] = []
        for try await evento in cliente.eventos() {
            if primera == nil { primera = Date() }
            recibidos.append(evento.id)
        }
        let total = Date().timeIntervalSince(principio)
        let llegada = try #require(primera).timeIntervalSince(principio)

        #expect(recibidos == ["1", "2"])
        // El primer evento llega mucho antes de que el servidor acabe: se está leyendo mientras llega.
        #expect(llegada < 0.6)
        #expect(total > 0.7)
    }
}
