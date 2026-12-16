// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · el cliente de la puerta (contrato §3, §4.2, §5, §7, §8).

import Foundation

/// Cómo se habla con una instalación de Atenea.
public struct ConfiguracionAtenea: Hashable, Sendable {
    /// La dirección de la puerta: `https://ejemplo.com`.
    public var servidor: URL
    /// La clave del dispositivo, tal cual la dio el emparejamiento. Va en `Authorization: Bearer`.
    public var clave: String?
    /// El nombre de la app, para `User-Agent`.
    public var agente: String
    /// Cuánto se espera a cada petición.
    public var tiempoLimite: TimeInterval

    public init(servidor: URL, clave: String? = nil, agente: String = "AteneaKit", tiempoLimite: TimeInterval = 30) {
        self.servidor = servidor
        self.clave = clave
        self.agente = agente
        self.tiempoLimite = tiempoLimite
    }
}

/// El cliente de la API de la puerta, en `async/await`.
public struct ClienteAtenea: Sendable {
    public let configuracion: ConfiguracionAtenea
    private let transporte: any Transporte

    public init(configuracion: ConfiguracionAtenea, transporte: (any Transporte)? = nil) {
        self.configuracion = configuracion
        self.transporte = transporte ?? TransporteURLSession(
            base: configuracion.servidor,
            tiempoLimite: configuracion.tiempoLimite
        )
    }

    // MARK: - Lo que da la puerta

    /// `GET /salud`, sin clave: sirve para saber si la dirección es la de una instalación de Atenea.
    public func salud() async throws -> Salud {
        let respuesta = try await enviar(Peticion(metodo: "GET", ruta: "/salud", cabeceras: cabeceras(conClave: false)))
        return try decodificar(Salud.self, de: respuesta)
    }

    /// La búsqueda de la puerta con su cursor (§7): se le devuelve tal cual en `despues`.
    public func buscar(
        _ consulta: String,
        limite: Int = 50,
        despues: String? = nil
    ) async throws -> ResultadoBusqueda {
        try await buscar(en: nil, consulta: consulta, limite: limite, despues: despues)
    }

    /// `GET /api/v1/<app>/buscar`: la búsqueda de una app (§7).
    public func buscar(
        en app: String?,
        consulta: String,
        limite: Int = 50,
        despues: String? = nil
    ) async throws -> ResultadoBusqueda {
        var ruta = Ruta.buscar(app: app)
        ruta += Ruta.consulta(["q": consulta, "limite": String(min(max(limite, 1), 200)), "despues": despues])
        let respuesta = try await enviar(Peticion(metodo: "GET", ruta: ruta, cabeceras: cabeceras()))
        return try decodificar(ResultadoBusqueda.self, de: respuesta)
    }

    /// `GET /api/v1/<app>/resolver/<id>`: qué es un ID (§6).
    public func resolver(en app: String, id: String) async throws -> ValorJSON {
        let ruta = "\(Ruta.app(app))/resolver/\(Ruta.segmento(id))"
        let respuesta = try await enviar(Peticion(metodo: "GET", ruta: ruta, cabeceras: cabeceras()))
        return try decodificar(ValorJSON.self, de: respuesta)
    }

    /// `GET /api/v1/<app>/usos/<id>`: qué notas citan ese ID.
    ///
    /// El servidor del correo contesta `{ "id": …, "cita": …, "usos": [ … ] }` y el de archivos, `{ "id": …, "notas": [ … ] }`;
    /// se aceptan las dos formas (y una lista suelta), como el resto del paquete.
    public func usos(en app: String, id: String) async throws -> [String] {
        struct Sobre: Decodable {
            let notas: [String]?
            let usos: [String]?
        }
        let ruta = "\(Ruta.app(app))/usos/\(Ruta.segmento(id))"
        let respuesta = try await enviar(Peticion(metodo: "GET", ruta: ruta, cabeceras: cabeceras()))
        if let lista = try? Holgura.decodificador.decode([String].self, from: respuesta.cuerpo) {
            try comprobar(respuesta)
            return lista
        }
        let sobre = try decodificar(Sobre.self, de: respuesta)
        return sobre.usos ?? sobre.notas ?? []
    }

    /// `GET /api/v1/dispositivos`: los aparatos emparejados (§4.2).
    public func dispositivos() async throws -> [Dispositivo] {
        struct Sobre: Decodable {
            let dispositivos: [Dispositivo]
        }
        let respuesta = try await enviar(
            Peticion(metodo: "GET", ruta: "/api/v1/dispositivos", cabeceras: cabeceras())
        )
        return try decodificar(Sobre.self, de: respuesta).dispositivos
    }

    /// Revocar un dispositivo vale en la petición siguiente (§4.2).
    public func revocar(dispositivo id: String) async throws {
        let respuesta = try await enviar(
            Peticion(
                metodo: "DELETE",
                ruta: "/api/v1/dispositivos/\(Ruta.segmento(id))",
                cabeceras: cabeceras(idempotencia: Idempotencia.nueva())
            )
        )
        try comprobar(respuesta)
    }

    // MARK: - Lo de cada app

    /// Una petición con la ruta entera (`/api/v1/dispositivos/emparejar`), para lo que no cuelga de una app.
    public func pedirAbsoluta<Respuesta: Decodable>(
        _ metodo: String,
        _ ruta: String, 
        cuerpo: (any Encodable)? = nil,
        idempotencia: String? = nil,
        conClave: Bool = true
    ) async throws -> Respuesta {
        let respuesta = try await enviar(
            Peticion(
                metodo: metodo,
                ruta: ruta,
                cabeceras: cabeceras(conClave: conClave, idempotencia: idempotencia, cuerpo: cuerpo),
                cuerpo: try codificar(cuerpo)
            )
        )
        return try decodificar(Respuesta.self, de: respuesta)
    }

    /// Una petición a una app, con el prefijo de la puerta delante (`/api/v1/<app>/…`).
    public func pedir<Respuesta: Decodable>(
        en app: String,
        metodo: String,
        ruta: String,
        consulta: [String: String?] = [:],
        cuerpo: (any Encodable)? = nil,
        idempotencia: String? = nil
    ) async throws -> Respuesta {
        let respuesta = try await enviar(
            Peticion(
                metodo: metodo,
                ruta: Ruta.app(app) + ruta + Ruta.consulta(consulta),
                cabeceras: cabeceras(idempotencia: idempotencia, cuerpo: cuerpo),
                cuerpo: try codificar(cuerpo)
            )
        )
        return try decodificar(Respuesta.self, de: respuesta)
    }

    /// Lo mismo, para lo que no devuelve nada.
    public func pedirSinRespuesta(
        en app: String,
        metodo: String,
        ruta: String,
        consulta: [String: String?] = [:],
        cuerpo: (any Encodable)? = nil,
        idempotencia: String? = nil
    ) async throws {
        let respuesta = try await enviar(
            Peticion(
                metodo: metodo,
                ruta: Ruta.app(app) + ruta + Ruta.consulta(consulta),
                cabeceras: cabeceras(idempotencia: idempotencia, cuerpo: cuerpo),
                cuerpo: try codificar(cuerpo)
            )
        )
        try comprobar(respuesta)
    }

    // MARK: - Eventos (§8)

    /// `GET /api/v1/eventos`: los eventos de todas las apps, en Server-Sent Events, sin perder nada al reconectar.
    public func eventos(desde ultimo: String? = nil) -> AsyncThrowingStream<Evento, any Error> {
        AsyncThrowingStream { continuacion in
            let tarea = Task {
                do {
                    var cabeceras = cabeceras()
                    cabeceras["Accept"] = "text/event-stream"
                    if let ultimo { cabeceras["Last-Event-ID"] = ultimo }
                    let flujo = try await transporte.lineas(
                        Peticion(metodo: "GET", ruta: "/api/v1/eventos", cabeceras: cabeceras)
                    )
                    for try await evento in FlujoEventos.eventos(de: flujo) {
                        continuacion.yield(evento)
                    }
                    continuacion.finish()
                } catch {
                    continuacion.finish(throwing: error)
                }
            }
            continuacion.onTermination = { _ in tarea.cancel() }
        }
    }

    // MARK: - Los bajos

    private func cabeceras(conClave: Bool = true, idempotencia: String? = nil, cuerpo: (any Encodable)? = nil) -> [String: String] {
        var cabeceras: [String: String] = [
            "Accept": "application/json",
            "Accept-Language": "es",
            "User-Agent": configuracion.agente
        ]
        if conClave, let clave = configuracion.clave {
            cabeceras["Authorization"] = "Bearer \(clave)"
        }
        if cuerpo != nil {
            cabeceras["Content-Type"] = "application/json; charset=utf-8"
        }
        // §5: la clave de idempotencia es de las escrituras. En una lectura solo ensucia y estorba a las cachés; si quien llama
        // la pide a propósito, se manda igual.
        if cuerpo != nil || idempotencia != nil {
            cabeceras["Idempotency-Key"] = Idempotencia.elegir(idempotencia)
        }
        return cabeceras
    }

    private func enviar(_ peticion: Peticion) async throws -> Respuesta {
        do {
            return try await transporte.ejecutar(peticion)
        } catch let error as ErrorAtenea {
            throw error
        } catch let error as URLError where error.code == .notConnectedToInternet || error.code == .cannotConnectToHost || error.code == .networkConnectionLost || error.code == .timedOut {
            throw ErrorTransporte.sinConexion(error.localizedDescription)
        }
    }

    private func codificar(_ cuerpo: (any Encodable)?) throws -> Data? {
        guard let cuerpo else { return nil }
        return try JSONEncoder().encode(AnyEncodable(cuerpo))
    }

    private func decodificar<T: Decodable>(_ tipo: T.Type, de respuesta: Respuesta) throws -> T {
        try comprobar(respuesta)
        do {
            return try Holgura.decodificador.decode(T.self, from: respuesta.cuerpo)
        } catch {
            throw ErrorTransporte.respuestaIlegible(String(describing: error))
        }
    }

    private func comprobar(_ respuesta: Respuesta) throws {
        guard (200 ..< 300).contains(respuesta.estado) else {
            throw ErrorAtenea.leer(estado: respuesta.estado, cuerpo: respuesta.cuerpo)
        }
    }
}

/// Envolver un `Encodable` cualquiera para poder pasarlo por parámetro.
struct AnyEncodable: Encodable {
    let valor: any Encodable

    init(_ valor: any Encodable) { self.valor = valor }

    func encode(to encoder: any Encoder) throws {
        try valor.encode(to: encoder)
    }
}

/// Lo que comparten los decodificadores de Atenea: campos de más no rompen nada y las fechas van en ISO 8601.
enum Holgura {
    /// Un decodificador nuevo cada vez: `JSONDecoder` no se puede compartir entre hilos.
    static var decodificador: JSONDecoder {
        let decodificador = JSONDecoder()
        decodificador.dateDecodingStrategy = .custom { decodificador in
            let contenedor = try decodificador.singleValueContainer()
            let texto = try contenedor.decode(String.self)
            guard let fecha = FormatoFecha.leerIso(texto) else {
                throw DecodingError.dataCorruptedError(in: contenedor, debugDescription: "no es una fecha ISO 8601: \(texto)")
            }
            return fecha
        }
        return decodificador
    }
}

/// Las rutas de la API, en un solo sitio.
public enum Ruta {
    /// El prefijo de una app: `/api/v1/correo`.
    public static func app(_ app: String) -> String {
        "/api/v1/\(segmento(app))"
    }

    /// La búsqueda en una app, o en todas: `/api/v1/buscar`.
    public static func buscar(app: String?) -> String {
        guard let app else { return "/api/v1/buscar" }
        return "\(self.app(app))/buscar"
    }

    /// Una consulta con sus parámetros, sin los que van vacíos.
    public static func consulta(_ parametros: [String: String?]) -> String {
        let trozos = parametros
            .compactMap { clave, valor -> String? in
                guard let valor, !valor.isEmpty else { return nil }
                return "\(escapes(clave))=\(escapes(valor))"
            }
            .sorted()
        return trozos.isEmpty ? "" : "?" + trozos.joined(separator: "&")
    }

    /// Lo que se puede meter en una ruta o en una consulta: la barra sigue siendo la barra, que aquí es un separador.
    public static func escapes(_ texto: String) -> String {
        var permitidos = CharacterSet.urlPathAllowed
        permitidos.remove(charactersIn: "?#&=+ ")
        return texto.addingPercentEncoding(withAllowedCharacters: permitidos) ?? texto
    }

    /// Un trozo de ruta: un ID, un nombre de app. La barra también se escapa, para que un ID del servidor no pueda cambiar de
    /// ruta (`c_1/../../dispositivos` tiene que ir dentro del segmento, no partir la ruta en trozos).
    public static func segmento(_ texto: String) -> String {
        var permitidos = CharacterSet.urlPathAllowed
        permitidos.remove(charactersIn: "?#&=+ /%")
        return texto.addingPercentEncoding(withAllowedCharacters: permitidos) ?? texto
    }
}

/// Lee el flujo de Server-Sent Events (§8): `id:`, `event:`, `data:` y una línea en blanco para cerrar cada evento.
public enum FlujoEventos {
    public static func eventos(de lineas: AsyncThrowingStream<String, any Error>) -> AsyncThrowingStream<Evento, any Error> {
        AsyncThrowingStream { continuacion in
            let tarea = Task {
                var identificador: String?
                var tipo: String?
                var datos: [String] = []
                do {
                    for try await linea in lineas {
                        if linea.isEmpty {
                            if let evento = evento(identificador: identificador, tipo: tipo, datos: datos) {
                                continuacion.yield(evento)
                            }
                            identificador = nil
                            tipo = nil
                            datos = []
                            continue
                        }
                        if linea.hasPrefix(":") { continue }
                        let campo: String
                        var valor = ""
                        if let dosPuntos = linea.firstIndex(of: ":") {
                            campo = String(linea[linea.startIndex ..< dosPuntos])
                            let resto = linea[linea.index(after: dosPuntos)...]
                            valor = resto.hasPrefix(" ") ? String(resto.dropFirst()) : String(resto)
                        } else {
                            campo = linea
                        }
                        switch campo {
                        case "id", "event":
                            // Si empieza otro evento sin la línea en blanco de por medio, el de antes ya está entero.
                            if !datos.isEmpty, let evento = evento(identificador: identificador, tipo: tipo, datos: datos) {
                                continuacion.yield(evento)
                                datos = []
                                tipo = nil
                            }
                            if campo == "id" { identificador = valor } else { tipo = valor }
                        case "data": datos.append(valor)
                        default: continue
                        }
                    }
                    // Un flujo que se corta sin la línea en blanco no pierde el último evento.
                    if let evento = evento(identificador: identificador, tipo: tipo, datos: datos) {
                        continuacion.yield(evento)
                    }
                    continuacion.finish()
                } catch {
                    continuacion.finish(throwing: error)
                }
            }
            continuacion.onTermination = { _ in tarea.cancel() }
        }
    }

    private static func evento(identificador: String?, tipo: String?, datos: [String]) -> Evento? {
        let texto = datos.joined(separator: "\n")
        guard !texto.isEmpty else { return nil }
        if let sobre = try? Holgura.decodificador.decode(Evento.self, from: Data(texto.utf8)) {
            var evento = sobre
            // El `id:` del flujo es el del contrato y manda: la puerta compone `<app>:<id>` y quien escucha tiene que devolverlo
            // tal cual en `Last-Event-ID` (§8). El `id` que venga dentro del `data` es el de la app, y no sirve para eso.
            if let identificador, !identificador.isEmpty { evento.id = identificador }
            if evento.tipo.isEmpty { evento.tipo = tipo ?? "" }
            return evento
        }
        // Un `data:` que no es un evento del contrato se entrega igual, sin perder el hilo.
        return Evento(id: identificador ?? "", tipo: tipo ?? "desconocido", datos: .texto(texto))
    }
}
