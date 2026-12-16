// SPDX-License-Identifier: AGPL-3.0
// Un servidor de juguete en 127.0.0.1 para las pruebas: HTTP/1.1 de lo justo, sin dependencias y sin salir de la máquina.

import Foundation

#if canImport(Darwin)
import Darwin
#endif

/// El servidor de juguete: escucha en una dirección local y contesta lo que le diga quien lo monta.
///
/// Nada de red de verdad: `127.0.0.1`, un puerto al azar y una petición por conexión. Existe para que las pruebas hablen HTTP de
/// verdad (cabeceras, códigos de estado, eventos) sin depender de Node ni de internet.
public final class ServidorJuguete: @unchecked Sendable {
    /// Lo que llega.
    public struct Solicitud: Sendable {
        public var metodo: String
        /// La ruta con la consulta, tal cual: `/api/v1/buscar?q=hola`.
        public var ruta: String
        /// La ruta sin la consulta.
        public var camino: String
        public var consulta: [String: String]
        public var cabeceras: [String: String]
        public var cuerpo: Data

        /// La cabecera, sin distinguir mayúsculas.
        public func cabecera(_ nombre: String) -> String? {
            if let valor = cabeceras[nombre] { return valor }
            let buscado = nombre.lowercased()
            return cabeceras.first { $0.key.lowercased() == buscado }?.value
        }

        /// El cuerpo como texto.
        public var texto: String { String(decoding: cuerpo, as: UTF8.self) }

        /// El cuerpo como objeto JSON, si lo es.
        public var json: [String: Any] {
            (try? JSONSerialization.jsonObject(with: cuerpo)) as? [String: Any] ?? [:]
        }
    }

    /// Lo que se contesta.
    public struct Respuesta: Sendable {
        public var estado: Int
        public var cabeceras: [String: String]
        public var cuerpo: Data
        /// Si es mayor que cero, el cuerpo se manda línea a línea, con esta pausa entre ellas, y sin `Content-Length`: así el
        /// cliente ve los eventos mientras llegan, como en un flujo de verdad (§8), y la conexión sigue abierta hasta el final.
        public var pausaMs: Int

        public init(estado: Int = 200, cabeceras: [String: String] = [:], cuerpo: Data = Data(), pausaMs: Int = 0) {
            self.estado = estado
            self.cabeceras = cabeceras
            self.cuerpo = cuerpo
            self.pausaMs = pausaMs
        }

        /// Un JSON, con el tipo bien puesto.
        public init(estado: Int = 200, json: String) {
            self.init(
                estado: estado,
                cabeceras: ["Content-Type": "application/json; charset=utf-8"],
                cuerpo: Data(json.utf8)
            )
        }

        /// Un JSON hecho con un objeto de Foundation.
        public init(estado: Int = 200, objeto: Any) {
            let datos = (try? JSONSerialization.data(withJSONObject: objeto, options: [.sortedKeys])) ?? Data("{}".utf8)
            self.init(estado: estado, cabeceras: ["Content-Type": "application/json"], cuerpo: datos)
        }

        /// Un JSON de atajo: `Respuesta.json(#"{"ok":true}"#)`.
        public static func json(_ texto: String, estado: Int = 200) -> Respuesta {
            Respuesta(estado: estado, json: texto)
        }

        /// El error del contrato (§5).
        public static func error(_ estado: Int, _ codigo: String, _ mensaje: String) -> Respuesta {
            Respuesta(
                estado: estado,
                json: #"{"error":{"codigo":"\#(codigo)","mensaje":"\#(mensaje)"}}"#
            )
        }

        /// Server-Sent Events, con sus líneas ya montadas. La conexión se cierra al acabar, como un servidor con plazo.
        public static func eventos(_ cuerpo: String) -> Respuesta {
            Respuesta(
                estado: 200,
                cabeceras: ["Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store"],
                cuerpo: Data(cuerpo.utf8)
            )
        }

        /// Server-Sent Events que llegan poco a poco y dejan la conexión abierta hasta el final: así se prueba que el cliente
        /// entrega cada evento según llega y sigue escuchando.
        public static func eventosAbiertos(_ cuerpo: String, pausaMs: Int = 50) -> Respuesta {
            Respuesta(
                estado: 200,
                cabeceras: ["Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store"],
                cuerpo: Data(cuerpo.utf8),
                pausaMs: pausaMs
            )
        }
    }

    public typealias Manejador = @Sendable (Solicitud) throws -> Respuesta

    private let descriptor: Int32
    private let manejador: Manejador
    private let bloqueo = NSLock()
    private var vivo = false

    public let puerto: UInt16

    /// La dirección para el cliente: `http://127.0.0.1:<puerto>`.
    public var base: URL {
        URL(string: "http://127.0.0.1:\(puerto)")!
    }

    /// Monta el servidor y lo deja escuchando. El puerto 0 pide uno libre al sistema.
    public init(puerto pedido: UInt16 = 0, manejador: @escaping Manejador) throws {
        #if canImport(Darwin)
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { throw FalloServidorJuguete(accion: "socket", codigo: errno) }

        var si = 1
        setsockopt(descriptor, SOL_SOCKET, SO_REUSEADDR, &si, socklen_t(MemoryLayout<Int32>.size))

        var direccion = sockaddr_in()
        direccion.sin_family = sa_family_t(AF_INET)
        direccion.sin_port = pedido.bigEndian
        direccion.sin_addr.s_addr = inet_addr("127.0.0.1")

        let atado = withUnsafePointer(to: &direccion) { puntero in
            puntero.withMemoryRebound(to: sockaddr.self, capacity: 1) { general in
                bind(descriptor, general, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard atado == 0 else {
            let codigo = errno
            close(descriptor)
            throw FalloServidorJuguete(accion: "bind", codigo: codigo)
        }
        guard listen(descriptor, 32) == 0 else {
            let codigo = errno
            close(descriptor)
            throw FalloServidorJuguete(accion: "listen", codigo: codigo)
        }

        var real = sockaddr_in()
        var tamano = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &real) { puntero in
            puntero.withMemoryRebound(to: sockaddr.self, capacity: 1) { general in
                getsockname(descriptor, general, &tamano)
            }
        }
        self.puerto = UInt16(bigEndian: real.sin_port)
        self.descriptor = descriptor
        self.manejador = manejador
        #else
        throw FalloServidorJuguete(accion: "sin Darwin", codigo: 0)
        #endif
    }

    deinit {
        parar()
    }

    /// Empieza a atender. Se puede llamar una vez.
    public func arrancar() {
        bloqueo.lock()
        guard !vivo else {
            bloqueo.unlock()
            return
        }
        vivo = true
        bloqueo.unlock()
        let descriptor = descriptor
        let manejador = manejador
        Thread.detachNewThread {
            while true {
                let cliente = accept(descriptor, nil, nil)
                if cliente < 0 { break }
                Thread.detachNewThread {
                    ServidorJuguete.atender(cliente: cliente, manejador: manejador)
                }
            }
        }
    }

    /// Cierra el servidor y deja de atender.
    public func parar() {
        bloqueo.lock()
        let estaba = vivo
        vivo = false
        bloqueo.unlock()
        if estaba {
            shutdown(descriptor, Int32(SHUT_RDWR))
            close(descriptor)
        }
    }

    // MARK: - El HTTP, a mano

    private static func atender(cliente: Int32, manejador: Manejador) {
        defer { close(cliente) }
        var si = 1
        setsockopt(cliente, SOL_SOCKET, SO_NOSIGPIPE, &si, socklen_t(MemoryLayout<Int32>.size))
        var espera = timeval(tv_sec: 10, tv_usec: 0)
        setsockopt(cliente, SOL_SOCKET, SO_RCVTIMEO, &espera, socklen_t(MemoryLayout<timeval>.size))

        guard let (cabecera, resto) = leerCabecera(cliente) else { return }
        let lineas = cabecera.components(separatedBy: "\r\n")
        guard let primera = lineas.first else { return }
        let partes = primera.split(separator: " ").map(String.init)
        guard partes.count >= 2 else { return }
        let metodo = partes[0]
        let destino = partes[1]

        var cabeceras: [String: String] = [:]
        for linea in lineas.dropFirst() {
            guard let corte = linea.firstIndex(of: ":") else { continue }
            let nombre = String(linea[linea.startIndex ..< corte]).trimmingCharacters(in: .whitespaces)
            let valor = String(linea[linea.index(after: corte)...]).trimmingCharacters(in: .whitespaces)
            cabeceras[nombre] = valor
        }

        var cuerpo = resto
        let esperado = Int(cabeceras.first { $0.key.lowercased() == "content-length" }?.value ?? "0") ?? 0
        while cuerpo.count < esperado {
            guard let mas = leer(cliente, maximo: esperado - cuerpo.count), !mas.isEmpty else { break }
            cuerpo.append(mas)
        }

        let componentes = URLComponents(string: "http://127.0.0.1" + destino)
        var consulta: [String: String] = [:]
        for elemento in componentes?.queryItems ?? [] {
            consulta[elemento.name] = elemento.value ?? ""
        }
        let solicitud = Solicitud(
            metodo: metodo,
            ruta: destino,
            camino: componentes?.path ?? destino,
            consulta: consulta,
            cabeceras: cabeceras,
            cuerpo: cuerpo
        )

        let respuesta: Respuesta
        do {
            respuesta = try manejador(solicitud)
        } catch {
            respuesta = .error(500, "fallo_del_juguete", "el juguete no supo contestar")
        }
        escribir(cliente, respuesta)
    }

    private static func leerCabecera(_ cliente: Int32) -> (String, Data)? {
        var acumulado = Data()
        while true {
            guard let trozo = leer(cliente, maximo: 8192), !trozo.isEmpty else { return nil }
            acumulado.append(trozo)
            if let corte = acumulado.range(of: Data("\r\n\r\n".utf8)) {
                let cabecera = String(decoding: acumulado[..<corte.lowerBound], as: UTF8.self)
                return (cabecera, Data(acumulado[corte.upperBound...]))
            }
            if acumulado.count > 256 * 1024 { return nil }
        }
    }

    private static func leer(_ cliente: Int32, maximo: Int) -> Data? {
        var buffer = [UInt8](repeating: 0, count: max(1, min(maximo, 64 * 1024)))
        let leidos = recv(cliente, &buffer, buffer.count, 0)
        if leidos <= 0 { return nil }
        return Data(buffer[0 ..< leidos])
    }

    private static func escribir(_ cliente: Int32, _ respuesta: Respuesta) {
        var cabecera = "HTTP/1.1 \(respuesta.estado) \(textoDelEstado(respuesta.estado))\r\n"
        var cabeceras = respuesta.cabeceras
        // Un flujo abierto no lleva `Content-Length`: el cliente lee hasta que se cierre la conexión.
        if respuesta.pausaMs <= 0 { cabeceras["Content-Length"] = String(respuesta.cuerpo.count) }
        cabeceras["Connection"] = "close"
        if cabeceras["Content-Type"] == nil { cabeceras["Content-Type"] = "application/json; charset=utf-8" }
        for (nombre, valor) in cabeceras.sorted(by: { $0.key < $1.key }) {
            cabecera += "\(nombre): \(valor)\r\n"
        }
        cabecera += "\r\n"
        enviar(cliente, Data(cabecera.utf8))

        if respuesta.pausaMs <= 0 {
            enviar(cliente, respuesta.cuerpo)
            return
        }
        // Línea a línea, con su pausa: lo que hace un servidor de eventos de verdad.
        let texto = String(decoding: respuesta.cuerpo, as: UTF8.self)
        for linea in texto.split(separator: "\n", omittingEmptySubsequences: false) {
            enviar(cliente, Data("\(linea)\n".utf8))
            usleep(useconds_t(respuesta.pausaMs * 1000))
        }
    }

    private static func enviar(_ cliente: Int32, _ datos: Data) {
        datos.withUnsafeBytes { bruto in
            guard let principio = bruto.baseAddress else { return }
            var enviado = 0
            while enviado < bruto.count {
                let cuantos = send(cliente, principio.advanced(by: enviado), bruto.count - enviado, 0)
                if cuantos <= 0 { return }
                enviado += cuantos
            }
        }
    }

    private static func textoDelEstado(_ estado: Int) -> String {
        switch estado {
        case 200: return "OK"
        case 201: return "Created"
        case 202: return "Accepted"
        case 204: return "No Content"
        case 400: return "Bad Request"
        case 401: return "Unauthorized"
        case 403: return "Forbidden"
        case 404: return "Not Found"
        case 409: return "Conflict"
        case 413: return "Payload Too Large"
        case 422: return "Unprocessable Content"
        case 429: return "Too Many Requests"
        case 500: return "Internal Server Error"
        case 503: return "Service Unavailable"
        default: return "Vale"
        }
    }
}

/// Si el servidor de juguete no arranca.
public struct FalloServidorJuguete: Error, CustomStringConvertible, Sendable {
    public let accion: String
    public let codigo: Int32

    public var description: String { "el servidor de juguete no pudo \(accion) (errno \(codigo))" }
}
