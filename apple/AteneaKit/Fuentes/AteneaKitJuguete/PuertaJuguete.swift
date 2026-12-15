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
        if camino == "/salud" {
            // La forma de la puerta de verdad: `estado`, no `ok` (y las apps que hay detrás).
            return .json(#"{"estado":"ok","hora":"2026-12-01T14:05:00Z","version":"juguete-1","apps":["correo"]}"#)
        }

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
            // La forma del servidor de correo: `usos`, con su `cita`.
            return .json(#"{"id":"c_3hq8z0v2k1ma","cita":"[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Hola»]","usos":["Diario/2026-11-26.md"]}"#)
        }
        if camino == "/api/v1/archivos/usos/f_7k2m9xqa" {
            // La forma del servidor de archivos: `notas`.
            return .json(#"{"id":"f_7k2m9xqa","notas":["Carpeta/nota.md"]}"#)
        }
        return .error(404, "no_encontrado", "el juguete no tiene «\(camino)»")
    }

    private func emparejar(_ solicitud: ServidorJuguete.Solicitud) -> ServidorJuguete.Respuesta {
        let cuerpo = solicitud.json
        let recibido = (cuerpo["codigo"] as? String)?.uppercased() ?? ""
        guard recibido == codigo else {
            return .error(401, "codigo_invalido", "ese código no vale: pide otro en la web de la puerta")
        }
        let repetido = bloqueo.withLock { () -> Bool in
            if usados.contains(recibido) { return true }
            usados.insert(recibido)
            return false
        }
        if repetido {
            return .error(401, "codigo_usado", "ese código ya se usó una vez: pide otro en la web de la puerta")
        }
        guard let nombre = cuerpo["nombre"] as? String, !nombre.isEmpty else {
            return .error(400, "peticion_invalida", "Falta el nombre del dispositivo o del agente.")
        }
        // La forma de la puerta de verdad al emparejar (§4.2): `{ id, tipo, nombre, sujeto, permisos, clave, creado }`, y 201.
        return ServidorJuguete.Respuesta(
            estado: 201,
            json: #"""
            {"id":"\#(identificadorDispositivo)","tipo":"dispositivo","nombre":"\#(nombre)","sujeto":"dispositivo:\#(identificadorDispositivo)","permisos":"\#(permisos)","clave":"\#(clave)","creado":"2026-12-01T14:05:00Z"}
            """#
        )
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
        // §8: la puerta compone el id de cada evento como `<app>:<id>` y reparte a cada app el suyo; quien escucha le devuelve
        // ese mismo texto en `Last-Event-ID`.
        let ultimo = solicitud.cabecera("Last-Event-ID") ?? ""
        let desde = Int(ultimo.split(separator: ":").last ?? "") ?? 0
        var cuerpo = ""
        for evento in eventos where evento.id > desde {
            cuerpo += "id: \(Self.app):\(evento.id)\n"
            cuerpo += "event: \(evento.tipo)\n"
            cuerpo += "data: {\"tipo\":\"\(evento.tipo)\",\"id\":\"\(evento.id)\",\"fecha\":\"2026-12-01T14:0\(evento.id):00Z\",\"datos\":\(evento.datos)}\n\n"
        }
        return .eventos(cuerpo)
    }

    /// El prefijo de la app en los eventos de la puerta (§8).
    public static let app = "correo"
}

/// Una caja para que el cierre del servidor encuentre la puerta cuando ya está montada.
private final class CajaDePuerta: @unchecked Sendable {
    var puerta: PuertaJuguete?
}
