// SPDX-License-Identifier: AGPL-3.0
// Pruebas del vaivén con el servidor: bajar por páginas y subir lo escrito sin conexión.

import Foundation
import Testing

@testable import AteneaKit

@Suite("Sincronizador")
struct PruebasSincronizador {
    private func elemento(_ id: String, _ fecha: String, _ texto: String) -> ElementoLocal {
        ElementoLocal(
            coleccion: "mensajes",
            id: id,
            fecha: FormatoFecha.leerIso(fecha)!,
            datos: Data(#"{"id":"\#(id)","asunto":"\#(texto)"}"#.utf8)
        )
    }

    @Test("Bajar recorre las páginas, las guarda y apunta el cursor")
    func bajarPorPaginas() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        let cajas = CajaDePaginas(
            inicial: PaginaLocal(
                elementos: [
                    elemento("c_000000000001", "2026-11-01T10:00:00Z", "Uno"),
                    elemento("c_000000000002", "2026-11-02T10:00:00Z", "Dos")
                ],
                siguiente: "p2"
            ),
            porCursor: ["p2": PaginaLocal(elementos: [elemento("c_000000000003", "2026-11-03T10:00:00Z", "Tres")])]
        )

        let resumen = try await sincronizador.bajar(coleccion: "mensajes") { cursor in
            cajas.siguiente(cursor)
        }
        #expect(resumen.paginas == 2)
        #expect(resumen.escritos == 3)
        #expect(resumen.cursor == "p2")
        #expect(try await copia.cuantos("mensajes") == 3)
        #expect(try await copia.estado("cursor:mensajes") == "p2")
        #expect(cajas.pedidos == [nil, "p2"])
    }

    @Test("La segunda pasada empieza por donde se quedó")
    func reanudar() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        let cajas = CajaDePaginas(
            inicial: PaginaLocal(elementos: [elemento("c_000000000001", "2026-11-01T10:00:00Z", "Uno")], siguiente: "p2")
        )
        _ = try await sincronizador.bajar(coleccion: "mensajes") { cajas.siguiente($0) }
        cajas.reiniciar(
            inicial: PaginaLocal(elementos: []),
            porCursor: ["p2": PaginaLocal(elementos: [elemento("c_000000000002", "2026-11-02T10:00:00Z", "Dos")])]
        )
        _ = try await sincronizador.bajar(coleccion: "mensajes") { cajas.siguiente($0) }
        #expect(cajas.pedidos.last == "p2")
        #expect(try await copia.cuantos("mensajes") == 2)
    }

    @Test("Un servidor que repite el cursor no nos deja dando vueltas")
    func cursorQueSeRepite() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        let cajas = CajaDePaginas(
            inicial: PaginaLocal(elementos: [elemento("c_000000000001", "2026-11-01T10:00:00Z", "Uno")], siguiente: "p2"),
            porCursor: ["p2": PaginaLocal(elementos: [elemento("c_000000000002", "2026-11-02T10:00:00Z", "Dos")], siguiente: "p2")]
        )
        let resumen = try await sincronizador.bajar(coleccion: "mensajes") { cajas.siguiente($0) }
        #expect(resumen.paginas == 2)
        #expect(cajas.pedidos.count == 2)
    }

    @Test("Subir manda lo pendiente en orden y lo quita de la cola")
    func subir() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        try await copia.encolar(
            CambioPendiente(id: "p1", coleccion: "envios", accion: "enviar", datos: Data(), creado: Date(timeIntervalSince1970: 1))
        )
        try await copia.encolar(
            CambioPendiente(id: "p2", coleccion: "mensajes", accion: "marcar", datos: Data(), creado: Date(timeIntervalSince1970: 2))
        )
        let enviados = CajaDeIds()
        let resumen = try await sincronizador.subir { cambio in
            enviados.apunta(cambio.id)
        }
        #expect(resumen.enviados == 2)
        #expect(resumen.fallidos == 0)
        #expect(enviados.ids == ["p1", "p2"])
        #expect(try await copia.cuantosPendientes() == 0)
    }

    @Test("Si el servidor rechaza uno, se queda en la cola y los demás siguen")
    func rechazo() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        try await copia.encolar(
            CambioPendiente(id: "p1", coleccion: "envios", accion: "enviar", datos: Data(), creado: Date(timeIntervalSince1970: 1))
        )
        try await copia.encolar(
            CambioPendiente(id: "p2", coleccion: "mensajes", accion: "marcar", datos: Data(), creado: Date(timeIntervalSince1970: 2))
        )
        let resumen = try await sincronizador.subir { cambio in
            if cambio.id == "p1" {
                throw ErrorAtenea(codigo: "no_encontrado", mensaje: "ese correo ya no está", estado: 404)
            }
        }
        #expect(resumen.enviados == 1)
        #expect(resumen.fallidos == 1)
        #expect(try await copia.cuantosPendientes() == 1)
        #expect(try await copia.pendientes().first?.id == "p1")
    }

    @Test("Un corte de red para la pasada: lo de detrás espera")
    func corteDeRed() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        for indice in 1 ... 3 {
            try await copia.encolar(
                CambioPendiente(
                    id: "p\(indice)",
                    coleccion: "envios",
                    accion: "enviar",
                    datos: Data(),
                    creado: Date(timeIntervalSince1970: TimeInterval(indice))
                )
            )
        }
        let resumen = try await sincronizador.subir { cambio in
            if cambio.id == "p2" { throw ErrorTransporte.sinConexion("se fue la luz") }
        }
        #expect(resumen.enviados == 1)
        #expect(resumen.fallidos == 1)
        #expect(try await copia.cuantosPendientes() == 2)
    }
}

/// Una fuente de páginas que se acuerda de lo que le han pedido: la primera y las de cada cursor.
private final class CajaDePaginas: @unchecked Sendable {
    private let bloqueo = NSLock()
    private var inicial: PaginaLocal
    private var porCursor: [String: PaginaLocal]
    private var vistos: [String?] = []

    init(inicial: PaginaLocal, porCursor: [String: PaginaLocal] = [:]) {
        self.inicial = inicial
        self.porCursor = porCursor
    }

    func reiniciar(inicial: PaginaLocal, porCursor: [String: PaginaLocal] = [:]) {
        bloqueo.withLock {
            self.inicial = inicial
            self.porCursor = porCursor
        }
    }

    var pedidos: [String?] {
        bloqueo.withLock { vistos }
    }

    func siguiente(_ cursor: String?) -> PaginaLocal {
        bloqueo.withLock {
            vistos.append(cursor)
            guard let cursor else { return inicial }
            return porCursor[cursor] ?? PaginaLocal(elementos: [])
        }
    }
}

/// Apunta los IDs que se han mandado.
private final class CajaDeIds: @unchecked Sendable {
    private let bloqueo = NSLock()
    private var lista: [String] = []

    func apunta(_ id: String) {
        bloqueo.withLock { lista.append(id) }
    }

    var ids: [String] {
        bloqueo.withLock { lista }
    }

    @Test("Lo que el servidor rechaza siempre se aparta en vez de reintentarse para siempre")
    func intentos() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        try await copia.encolar(
            CambioPendiente(id: "p1", coleccion: "mensajes", accion: "mover", datos: Data("{}".utf8))
        )
        let intentos = CajaDeNumeros()
        for _ in 0 ..< CopiaLocal.intentosMaximos {
            let resumen = try await sincronizador.subir { _ in
                intentos.suma()
                throw ErrorAtenea(codigo: "sin_permiso", mensaje: "esta clave no puede", estado: 403)
            }
            #expect(resumen.fallidos == 1)
            #expect(resumen.enviados == 0)
        }
        #expect(intentos.valor == CopiaLocal.intentosMaximos)
        #expect(try await copia.cuantosPendientes() == 0)
        #expect(try await copia.cuantosDescartados() == 1)

        // Una pasada más ya no lo intenta: está apartado, a la vista pero sin dar vueltas.
        let otra = try await sincronizador.subir { _ in intentos.suma() }
        #expect(otra.fallidos == 0)
        #expect(intentos.valor == CopiaLocal.intentosMaximos)
    }

    @Test("Un fallo de red corta la pasada y no gasta intentos de los demás")
    func falloDeRed() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        try await copia.encolar(CambioPendiente(id: "p1", coleccion: "mensajes", accion: "mover", datos: Data("{}".utf8)))
        try await copia.encolar(CambioPendiente(id: "p2", coleccion: "mensajes", accion: "mover", datos: Data("{}".utf8)))
        let visitados = CajaDeIds()
        let resumen = try await sincronizador.subir { cambio in
            visitados.apunta(cambio.id)
            throw ErrorTransporte.sinConexion("sin red")
        }
        #expect(resumen.fallidos == 1)
        #expect(visitados.ids == ["p1"])
        #expect(try await copia.cuantosPendientes() == 2)
    }

    @Test("Muchas pasadas sin red no apartan el cambio: sigue esperando y sale cuando vuelve")
    func sinRedNoSeGastanIntentos() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        try await copia.encolar(CambioPendiente(id: "p1", coleccion: "mensajes", accion: "mover", datos: Data("{}".utf8)))

        // Sin conexión con la puerta, y luego la puerta viva pero la app caída (502) o con prisa (429): nada de eso es un rechazo.
        let pasajeros: [any Error] = Array(repeating: ErrorTransporte.sinConexion("sin red"), count: CopiaLocal.intentosMaximos + 3)
            + [ErrorAtenea(codigo: "app_caida", mensaje: "no contesta", estado: 502),
               ErrorAtenea(codigo: "demasiadas", mensaje: "espera", estado: 429)]
        for error in pasajeros {
            try await sincronizador.subir { _ in throw error }
        }
        #expect(try await copia.cuantosPendientes() == 1)
        #expect(try await copia.cuantosDescartados() == 0)
        let esperando = try #require(try await copia.pendientes().first)
        #expect(esperando.intentos == 0)
        #expect(esperando.ultimoError?.contains("429") == true, "se apunta qué pasó, aunque no gaste intento")

        let resumen = try await sincronizador.subir { _ in }
        #expect(resumen.enviados == 1)
        #expect(try await copia.cuantosPendientes() == 0)
    }

    @Test("Un rechazo del servidor sí gasta intentos, y una respuesta que no se entiende también")
    func losRechazosSiCuentan() async throws {
        let copia = try CopiaLocal(temporal: "sincro")
        let sincronizador = Sincronizador(copia: copia)
        try await copia.encolar(CambioPendiente(id: "p1", coleccion: "mensajes", accion: "mover", datos: Data("{}".utf8)))
        try await sincronizador.subir { _ in throw ErrorTransporte.respuestaIlegible("no es JSON") }
        for _ in 2 ... CopiaLocal.intentosMaximos {
            try await sincronizador.subir { _ in throw ErrorAtenea(codigo: "no_esta", mensaje: "ese ID no existe", estado: 404) }
        }
        #expect(try await copia.cuantosPendientes() == 0)
        #expect(try await copia.cuantosDescartados() == 1)
    }
}

/// Cuenta cuántas veces se ha intentado.
private final class CajaDeNumeros: @unchecked Sendable {
    private let bloqueo = NSLock()
    private var cuenta = 0

    func suma() {
        bloqueo.withLock { cuenta += 1 }
    }

    var valor: Int {
        bloqueo.withLock { cuenta }
    }
}
