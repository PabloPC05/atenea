// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · el transporte HTTP, aparte del cliente para poder probarlo sin red.

import Foundation

/// Una petición a la puerta, con la ruta relativa a la instalación (`/api/v1/buscar?q=…`).
public struct Peticion: Hashable, Sendable {
    public var metodo: String
    public var ruta: String
    public var cabeceras: [String: String]
    public var cuerpo: Data?

    public init(metodo: String, ruta: String, cabeceras: [String: String] = [:], cuerpo: Data? = nil) {
        self.metodo = metodo
        self.ruta = ruta
        self.cabeceras = cabeceras
        self.cuerpo = cuerpo
    }
}

/// Lo que contesta la puerta.
public struct Respuesta: Sendable {
    public var estado: Int
    public var cabeceras: [String: String]
    public var cuerpo: Data

    public init(estado: Int, cabeceras: [String: String] = [:], cuerpo: Data = Data()) {
        self.estado = estado
        self.cabeceras = cabeceras
        self.cuerpo = cuerpo
    }

    /// Una cabecera, sin distinguir mayúsculas.
    public func cabecera(_ nombre: String) -> String? {
        if let valor = cabeceras[nombre] { return valor }
        let buscado = nombre.lowercased()
        return cabeceras.first { $0.key.lowercased() == buscado }?.value
    }
}

/// Quien lleva las peticiones y las respuestas. Se cambia por una falsa en las pruebas.
public protocol Transporte: Sendable {
    func ejecutar(_ peticion: Peticion) async throws -> Respuesta
    /// Las líneas de una respuesta que se queda abierta (los eventos, §8).
    func lineas(_ peticion: Peticion) async throws -> AsyncThrowingStream<String, any Error>
}

/// El transporte de verdad: `URLSession`.
public final class TransporteURLSession: Transporte, @unchecked Sendable {
    private let sesion: URLSession
    private let base: URL
    /// Cuánto se espera a cada petición: lo dice `ConfiguracionAtenea.tiempoLimite`, no el transporte por su cuenta.
    private let tiempoLimite: TimeInterval

    public init(base: URL, sesion: URLSession = .shared, tiempoLimite: TimeInterval = 30) {
        self.base = base
        self.sesion = sesion
        self.tiempoLimite = tiempoLimite
    }

    public func ejecutar(_ peticion: Peticion) async throws -> Respuesta {
        let (datos, respuesta) = try await sesion.data(for: pedir(peticion))
        guard let http = respuesta as? HTTPURLResponse else {
            throw ErrorTransporte.respuestaIlegible("no es una respuesta HTTP")
        }
        var cabeceras: [String: String] = [:]
        for (clave, valor) in http.allHeaderFields {
            cabeceras[String(describing: clave)] = String(describing: valor)
        }
        return Respuesta(estado: http.statusCode, cabeceras: cabeceras, cuerpo: datos)
    }

    public func lineas(_ peticion: Peticion) async throws -> AsyncThrowingStream<String, any Error> {
        let (flujo, respuesta) = try await sesion.bytes(for: pedir(peticion))
        guard let http = respuesta as? HTTPURLResponse else {
            throw ErrorTransporte.respuestaIlegible("no es una respuesta HTTP")
        }
        guard (200 ..< 300).contains(http.statusCode) else {
            var cuerpo = Data()
            for try await byte in flujo {
                cuerpo.append(byte)
                if cuerpo.count > 64 * 1024 { break }
            }
            throw ErrorAtenea.leer(estado: http.statusCode, cuerpo: cuerpo)
        }
        return AsyncThrowingStream { continuacion in
            let tarea = Task {
                do {
                    // Las líneas se parten aquí y no con `flujo.lines`: las vacías son las que cierran cada evento y hay que
                    // entregarlas (§8).
                    var pendiente = Data()
                    for try await byte in flujo {
                        if byte == 0x0A {
                            var linea = String(decoding: pendiente, as: UTF8.self)
                            if linea.hasSuffix("\r") { linea.removeLast() }
                            continuacion.yield(linea)
                            pendiente.removeAll(keepingCapacity: true)
                        } else {
                            pendiente.append(byte)
                        }
                    }
                    if !pendiente.isEmpty {
                        var linea = String(decoding: pendiente, as: UTF8.self)
                        if linea.hasSuffix("\r") { linea.removeLast() }
                        continuacion.yield(linea)
                    }
                    continuacion.finish()
                } catch {
                    continuacion.finish(throwing: error)
                }
            }
            continuacion.onTermination = { _ in tarea.cancel() }
        }
    }

    private func pedir(_ peticion: Peticion) throws -> URLRequest {
        guard let url = URL(string: peticion.ruta, relativeTo: base)?.absoluteURL else {
            throw ErrorTransporte.direccionInvalida(peticion.ruta)
        }
        var solicitud = URLRequest(url: url)
        solicitud.httpMethod = peticion.metodo
        solicitud.timeoutInterval = tiempoLimite
        for (clave, valor) in peticion.cabeceras {
            solicitud.setValue(valor, forHTTPHeaderField: clave)
        }
        if let cuerpo = peticion.cuerpo {
            solicitud.httpBody = cuerpo
        }
        return solicitud
    }
}

/// Un transporte de mentira, para las pruebas que no necesitan sockets: contesta lo que le digan y apunta lo que le piden.
public final class TransporteFalso: Transporte, @unchecked Sendable {
    /// Lo que se contesta a cada petición, en orden.
    public typealias Contestador = @Sendable (Peticion) throws -> Respuesta

    private let bloqueo = NSLock()
    private var contestador: Contestador
    private var _peticiones: [Peticion] = []
    private var lineasDeRespuesta: @Sendable (Peticion) throws -> [String]

    public init(
        contestar: @escaping Contestador,
        lineas: @escaping @Sendable (Peticion) throws -> [String] = { _ in [] }
    ) {
        contestador = contestar
        lineasDeRespuesta = lineas
    }

    /// Cambia lo que se contesta (para simular que la red se cae a mitad).
    public func contestarCon(_ nuevo: @escaping Contestador) {
        bloqueo.withLock { contestador = nuevo }
    }

    /// Las peticiones que le han hecho, en orden.
    public var peticiones: [Peticion] {
        bloqueo.withLock { _peticiones }
    }

    public func ejecutar(_ peticion: Peticion) async throws -> Respuesta {
        let actual = bloqueo.withLock {
            _peticiones.append(peticion)
            return contestador
        }
        return try actual(peticion)
    }

    public func lineas(_ peticion: Peticion) async throws -> AsyncThrowingStream<String, any Error> {
        let fuente = bloqueo.withLock {
            _peticiones.append(peticion)
            return lineasDeRespuesta
        }
        let lineas = try fuente(peticion)
        return AsyncThrowingStream { continuacion in
            for linea in lineas {
                continuacion.yield(linea)
            }
            continuacion.finish()
        }
    }
}
