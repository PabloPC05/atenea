// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · la copia local sigue al servidor y le manda lo que se escribió sin conexión (§10).

import Foundation

/// Una página de la copia local: lo que el servidor da de una vez y por dónde seguir.
public struct PaginaLocal: Hashable, Sendable {
    public var elementos: [ElementoLocal]
    /// El cursor de la página siguiente, si hay más.
    public var siguiente: String?

    public init(elementos: [ElementoLocal], siguiente: String? = nil) {
        self.elementos = elementos
        self.siguiente = siguiente
    }
}

/// Lo que ha pasado en una pasada.
public struct ResumenSincronizacion: Hashable, Sendable {
    /// Cuántos elementos se han escrito en la copia.
    public var escritos = 0
    /// Cuántas páginas se han pedido.
    public var paginas = 0
    /// Por dónde va: el cursor que hay que pasar la próxima vez.
    public var cursor: String?
    /// Los cambios sin conexión que se han podido mandar.
    public var enviados = 0
    /// Los que han fallado y siguen en la cola.
    public var fallidos = 0

    public init() {}
}

/// Lleva el vaivén con el servidor: baja lo que hay y sube lo que se escribió sin conexión.
///
/// La regla del contrato manda el diseño: **el servidor manda** si hay diferencias, así que bajar siempre gana sobre lo guardado
/// (lo resuelve la copia, que solo acepta lo que no es más viejo). Lo de escribir sin conexión no se pierde: espera en la cola
/// hasta que se puede mandar, y si el servidor dice que no, se queda para poder mirarlo.
public struct Sincronizador: Sendable {
    public let copia: CopiaLocal
    /// Cuántas páginas se piden como mucho en una pasada, para no quedarse dando vueltas.
    public var maximoDePaginas: Int

    public init(copia: CopiaLocal, maximoDePaginas: Int = 20) {
        self.copia = copia
        self.maximoDePaginas = maximoDePaginas
    }

    /// Baja una colección entera (o lo que falte), página a página, y apunta por dónde va.
    @discardableResult
    public func bajar(
        coleccion: String,
        desde: String? = nil,
        traer: @Sendable (String?) async throws -> PaginaLocal
    ) async throws -> ResumenSincronizacion {
        var resumen = ResumenSincronizacion()
        var cursor: String?
        if let desde {
            cursor = desde
        } else {
            cursor = try await copia.estado("cursor:\(coleccion)")
        }
        var vueltas = 0
        var vistos: Set<String> = []
        while vueltas < maximoDePaginas {
            vueltas += 1
            let pagina = try await traer(cursor)
            resumen.paginas += 1
            resumen.escritos += try await copia.aplicar(pagina.elementos)
            let siguiente = pagina.siguiente
            if let siguiente {
                // Un servidor que repite el mismo cursor no puede dejarnos dando vueltas.
                guard vistos.insert(siguiente).inserted else { break }
            }
            resumen.cursor = siguiente ?? cursor
            if let siguiente {
                cursor = siguiente
            } else {
                break
            }
            if pagina.elementos.isEmpty { break }
        }
        if let cursor = resumen.cursor {
            try await copia.ponerEstado("cursor:\(coleccion)", cursor)
        }
        return resumen
    }

    /// Manda lo que se escribió sin conexión, en orden. Lo que el servidor rechaza se queda en la cola, con su intento apuntado; al
    /// llegar a `CopiaLocal.intentosMaximos` se aparta y deja de reintentarse (se puede ver en `pendientesDescartados()`). Un corte de
    /// red o un 5xx no gastan intentos: el cambio espera lo que haga falta.
    @discardableResult
    public func subir(
        enviar: @Sendable (CambioPendiente) async throws -> Void
    ) async throws -> ResumenSincronizacion {
        var resumen = ResumenSincronizacion()
        for cambio in try await copia.pendientes() {
            do {
                try await enviar(cambio)
                try await copia.quitarPendiente(cambio.id)
                resumen.enviados += 1
            } catch {
                resumen.fallidos += 1
                // Un fallo pasajero (sin red, un 5xx, un 429) corta la pasada, porque lo de detrás tampoco va a salir, y **no gasta
                // intentos**: no dice nada del cambio. Solo un rechazo del servidor (o una respuesta que no se entiende) cuenta.
                if Self.esPasajero(error) {
                    try await copia.apuntarFalloPasajero(cambio.id, error: Self.textoDe(error))
                    break
                }
                try await copia.apuntarIntentoFallido(cambio.id, error: Self.textoDe(error))
            }
        }
        return resumen
    }

    /// Si el fallo es de los que se arreglan solos esperando: sin conexión con la puerta, o un error que el contrato manda reintentar.
    static func esPasajero(_ error: any Error) -> Bool {
        if case .sinConexion = error as? ErrorTransporte { return true }
        if let error = error as? ErrorAtenea { return error.convieneReintentar }
        return false
    }

    /// Lo que se apunta del fallo, para poder mirarlo después.
    static func textoDe(_ error: any Error) -> String {
        if let error = error as? ErrorAtenea { return "\(error.codigo) (\(error.estado)): \(error.mensaje)" }
        return error.localizedDescription
    }
}
