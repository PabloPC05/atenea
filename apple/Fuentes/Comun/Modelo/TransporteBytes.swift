// SPDX-License-Identifier: AGPL-3.0
// Los bytes de los archivos: subir un trozo con su progreso y bajar un documento a un archivo.
//
// `AteneaKit` habla JSON (su `ClienteAtenea` codifica el cuerpo y espera JSON de vuelta) y su `Transporte` no da progreso. Archivos
// necesita mandar bytes tal cual (`PUT /subidas/<id>/trozos`) y bajarlos a disco (`GET /descargar`), así que esto vive en la app.
// Lo que comparte con AteneaKit: la clave en `Authorization: Bearer`, la `Idempotency-Key` de las escrituras, los errores del
// contrato (`ErrorAtenea.leer`) y el «sin conexión» (`ErrorTransporte.sinConexion`).

import AteneaKit
import Foundation

/// Lo que mueve bytes. Se cambia por otro en las pruebas, si hace falta; el de verdad es `URLSession`.
public protocol TransporteBytes: Sendable {
    /// Manda `datos` con el método y la ruta dados (relativa a la puerta) y devuelve la respuesta. Llama a `progreso` con los bytes
    /// mandados de ese cuerpo según salen.
    func subir(
        metodo: String,
        ruta: String,
        cabeceras: [String: String],
        datos: Data,
        progreso: (@Sendable (Int64) -> Void)?
    ) async throws -> Respuesta

    /// Baja lo que haya en la ruta a un archivo temporal y devuelve dónde quedó (quien llama lo mueve a su sitio).
    func bajar(ruta: String, cabeceras: [String: String]) async throws -> URL
}

/// El de verdad: `URLSession`, con un delegado por tarea para el progreso.
public final class TransporteBytesURLSession: TransporteBytes, @unchecked Sendable {
    private let base: URL
    private let sesion: URLSession
    private let tiempoLimite: TimeInterval

    public init(base: URL, sesion: URLSession = .shared, tiempoLimite: TimeInterval = 120) {
        self.base = base
        self.sesion = sesion
        self.tiempoLimite = tiempoLimite
    }

    public func subir(
        metodo: String,
        ruta: String,
        cabeceras: [String: String],
        datos: Data,
        progreso: (@Sendable (Int64) -> Void)?
    ) async throws -> Respuesta {
        var solicitud = try pedir(ruta: ruta, cabeceras: cabeceras)
        solicitud.httpMethod = metodo
        let delegado = DelegadoDeProgreso(progreso: progreso)
        do {
            let (cuerpo, respuesta) = try await sesion.upload(for: solicitud, from: datos, delegate: delegado)
            return try Self.respuesta(cuerpo, respuesta)
        } catch let error as URLError {
            throw Self.traducir(error)
        }
    }

    public func bajar(ruta: String, cabeceras: [String: String]) async throws -> URL {
        var solicitud = try pedir(ruta: ruta, cabeceras: cabeceras)
        solicitud.httpMethod = "GET"
        do {
            let (temporal, respuesta) = try await sesion.download(for: solicitud)
            guard let http = respuesta as? HTTPURLResponse else {
                throw ErrorTransporte.respuestaIlegible("no es una respuesta HTTP")
            }
            guard (200 ..< 300).contains(http.statusCode) else {
                let cuerpo = (try? Data(contentsOf: temporal)) ?? Data()
                try? FileManager.default.removeItem(at: temporal)
                throw ErrorAtenea.leer(estado: http.statusCode, cuerpo: cuerpo.prefix(64 * 1024))
            }
            // El temporal de `URLSession` se borra al volver: se aparta a uno propio.
            let propio = FileManager.default.temporaryDirectory.appendingPathComponent("atenea-bajada-\(UUID().uuidString)")
            try FileManager.default.moveItem(at: temporal, to: propio)
            return propio
        } catch let error as URLError {
            throw Self.traducir(error)
        }
    }

    private func pedir(ruta: String, cabeceras: [String: String]) throws -> URLRequest {
        guard let url = URL(string: ruta, relativeTo: base)?.absoluteURL else {
            throw ErrorTransporte.direccionInvalida(ruta)
        }
        var solicitud = URLRequest(url: url)
        solicitud.timeoutInterval = tiempoLimite
        for (clave, valor) in cabeceras { solicitud.setValue(valor, forHTTPHeaderField: clave) }
        return solicitud
    }

    static func respuesta(_ cuerpo: Data, _ respuesta: URLResponse) throws -> Respuesta {
        guard let http = respuesta as? HTTPURLResponse else {
            throw ErrorTransporte.respuestaIlegible("no es una respuesta HTTP")
        }
        var cabeceras: [String: String] = [:]
        for (clave, valor) in http.allHeaderFields { cabeceras[String(describing: clave)] = String(describing: valor) }
        return Respuesta(estado: http.statusCode, cabeceras: cabeceras, cuerpo: cuerpo)
    }

    /// Lo que es no llegar a la puerta se dice como en AteneaKit (`sinConexion`), y algo más que AteneaKit no cuenta: no encontrar el
    /// nombre, una conexión segura que no se puede abrir… Todo eso es «no hay red», no un rechazo del servidor.
    static func traducir(_ error: URLError) -> any Error {
        switch error.code {
        case .notConnectedToInternet, .cannotConnectToHost, .networkConnectionLost, .timedOut, .cannotFindHost,
             .dnsLookupFailed, .internationalRoamingOff, .dataNotAllowed, .secureConnectionFailed, .resourceUnavailable:
            return ErrorTransporte.sinConexion(error.localizedDescription)
        case .cancelled:
            return CancellationError()
        default:
            return error
        }
    }
}

/// El delegado de una tarea: cuenta los bytes que salen.
private final class DelegadoDeProgreso: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let progreso: (@Sendable (Int64) -> Void)?

    init(progreso: (@Sendable (Int64) -> Void)?) {
        self.progreso = progreso
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didSendBodyData bytesSent: Int64,
        totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        progreso?(totalBytesSent)
    }
}
