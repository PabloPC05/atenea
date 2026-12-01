// SPDX-License-Identifier: AGPL-3.0
// La puerta de juguete: lo que el contrato pide de la puerta, en pequeño, para probar el cliente.

import Foundation

#if canImport(Darwin)
import Darwin
#endif

/// Una puerta de mentira que cumple lo que AteneaKit usa del contrato: `/salud`, emparejar (§4.2), búsqueda (§7), eventos (§8) y
/// el paso a las apps con su prefijo (§3). Vive en un `ServidorJuguete` y no sabe nada de correo ni de archivos.
public final class PuertaJuguete: @unchecked Sendable {
    /// El código que la puerta daría en la web (uno solo, de cinco minutos).
    public let codigo: String
    /// La clave que dará al emparejar, con sus permisos.
    public let clave: String
    public let permisos: String

    /// Una petición vista por la puerta, tal cual llegó.
    public struct Recibida: Sendable {
        public var metodo: String
        public var ruta: String
        public var cabeceras: [String: String]
        public var cuerpo: Data

        /// La cabecera, sin distinguir mayúsculas.
        public func cabecera(_ nombre: String) -> String? {
            if let valor = cabeceras[nombre] { return valor }
            let buscado = nombre.lowercased()
            return cabeceras.first { $0.key.lowercased() == buscado }?.value
        }

        public var autorizacion: String? { cabecera("Authorization") }
    }

    private let bloqueo = NSLock()
    private var usados: Set<String> = []
    private var peticiones: [Recibida] = []
    private var eventos: [(id: Int, tipo: String, datos: String)] = []
    private let servidor: ServidorJuguete

    public var base: URL { servidor.base }
    public let identificadorDispositivo: String

    public init(
        codigo: String = "ABCD2345",
        clave: String = "clave-de-juguete-0123456789",
        permisos: String = "leer,enviar,gestionar",
        identificadorDispositivo: String = "d_1",
        eventos: [(id: Int, tipo: String, datos: String)] = [
            (1, "correo.nuevo", #"{"cuenta":"ana@ejemplo.com"}"#),
            (2, "correo.nuevo", #"{"cuenta":"leo@ejemplo.com"}"#)
        ]
    ) throws {
        self.codigo = codigo
        self.clave = clave
        self.permisos = permisos
        self.identificadorDispositivo = identificadorDispositivo
        self.eventos = eventos

        // El manejador se monta después: el servidor necesita el cierre y el cierre necesita el servidor.
        let caja = CajaDePuerta()
        servidor = try ServidorJuguete { solicitud in
            guard let puerta = caja.puerta else { return .error(500, "sin_puerta", "la puerta de juguete no está") }
            return puerta.contestar(solicitud)
        }
        caja.puerta = self
        servidor.arrancar()
    }

    deinit {
        servidor.parar()
    }

    /// Las peticiones que ha recibido, para comprobar cabeceras y rutas.
    public var recibidas: [Recibida] {
        bloqueo.withLock { peticiones }
    }

    /// Marca un código como usado (para probar que no vale dos veces).
    public func olvidarCodigo() {
        bloqueo.withLock { usados.removeAll() }
    }

    private func contestar(_ solicitud: ServidorJuguete.Solicitud) -> ServidorJuguete.Respuesta {
        bloqueo.withLock {
            peticiones.append(
                Recibida(
                    metodo: solicitud.metodo,
                    ruta: solicitud.ruta,
                    cabeceras: solicitud.cabeceras,
                    cuerpo: solicitud.cuerpo
                )
            )
        }

        let camino = solicitud.camino
        if camino == "/salud" { return .json(#"{"ok":true,"version":"juguete-1","sujeto":"anonimo"}"#) }

        if camino == "/api/v1/dispositivos/emparejar", solicitud.metodo == "POST" {
            return emparejar(solicitud)
        }

        // De aquí para abajo, la puerta pide clave.
        guard solicitud.cabecera("Authorization") == "Bearer \(clave)" else {
            return .error(401, "sin_sesion", "hace falta la clave del dispositivo")
        }

        if camino == "/api/v1/buscar" || camino == "/api/v1/correo/buscar" {
            return buscar(solicitud)
        }
        if camino == "/api/v1/eventos" {
            return flujoDeEventos(solicitud)
        }
        if camino == "/api/v1/dispositivos", solicitud.metodo == "GET" {
            return .json(#"{"dispositivos":[{"id":"\#(identificadorDispositivo)","nombre":"iPhone","tipo":"dispositivo","permisos":["\#(permisos.replacingOccurrences(of: ",", with: "\",\""))"]}]}"#)
        }
        if camino == "/api/v1/correo/resolver/c_3hq8z0v2k1ma" {
            return .json(#"{"id":"c_3hq8z0v2k1ma","tipo":"correo","asunto":"Hola"}"#)
        }
        if camino == "/api/v1/correo/usos/c_3hq8z0v2k1ma" {
            return .json(#"{"id":"c_3hq8z0v2k1ma","notas":["Diario/2026-11-26.md"]}"#)
        }
        return .error(404, "no_encontrado", "el juguete no tiene «\(camino)»")
    }

    private func emparejar(_ solicitud: ServidorJuguete.Solicitud) -> ServidorJuguete.Respuesta {
        let cuerpo = solicitud.json
        let recibido = (cuerpo["codigo"] as? String)?.uppercased() ?? ""
        guard recibido == codigo else {
            return .error(400, "codigo_invalido", "ese código no vale o ha caducado")
        }
        let repetido = bloqueo.withLock { () -> Bool in
            if usados.contains(recibido) { return true }
            usados.insert(recibido)
            return false
        }
        if repetido {
            return .error(400, "codigo_usado", "ese código ya se usó para otro aparato")
        }
        guard let nombre = cuerpo["nombre"] as? String, !nombre.isEmpty else {
            return .error(422, "falta_nombre", "hace falta el nombre del aparato")
        }
        return .json(#"""
        {"dispositivo_id":"\#(identificadorDispositivo)","clave":"\#(clave)","permisos":["\#(permisos.replacingOccurrences(of: ",", with: "\",\""))"]}
        """#)
    }

    private func buscar(_ solicitud: ServidorJuguete.Solicitud) -> ServidorJuguete.Respuesta {
        let q = solicitud.consulta["q"] ?? ""
        guard !q.isEmpty else {
            return .error(400, "falta_consulta", "hace falta «q» para buscar")
        }
        if let despues = solicitud.consulta["despues"], despues == "2" {
            return .json(#"""
            {"total":3,"resultados":[{"id":"c_000000000003","tipo":"correo","titulo":"Tercero","resumen":"","fecha":"2026-12-03T10:00:00Z"}]}
            """#)
        }
        let limite = Int(solicitud.consulta["limite"] ?? "50") ?? 50
        let cuantos = min(limite, 2)
        var resultados: [String] = []
        for indice in 1 ... cuantos {
            resultados.append(
                #"{"id":"c_00000000000\#(indice)","tipo":"correo","titulo":"Resultado \#(indice) para \#(q)","resumen":"resumen \#(indice)","fecha":"2026-12-0\#(indice)T10:00:00Z","ruta_web":"/correo/\#(indice)"}"#
            )
        }
        let siguiente = cuantos >= 2 ? #","siguiente":"2""# : ""
        return .json(#"{"total":3,"resultados":[\#(resultados.joined(separator: ","))]\#(siguiente)}"#)
    }

    private func flujoDeEventos(_ solicitud: ServidorJuguete.Solicitud) -> ServidorJuguete.Respuesta {
        let desde = Int(solicitud.cabecera("Last-Event-ID") ?? "") ?? 0
        var cuerpo = ""
        for evento in eventos where evento.id > desde {
            cuerpo += "id: \(evento.id)\n"
            cuerpo += "event: \(evento.tipo)\n"
            cuerpo += "data: {\"tipo\":\"\(evento.tipo)\",\"id\":\"\(evento.id)\",\"fecha\":\"2026-12-01T14:0\(evento.id):00Z\",\"datos\":\(evento.datos)}\n\n"
        }
        return .eventos(cuerpo)
    }
}

/// Una caja para que el cierre del servidor encuentre la puerta cuando ya está montada.
private final class CajaDePuerta: @unchecked Sendable {
    var puerta: PuertaJuguete?
}
