// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · modelos comunes del contrato (§4, §5, §7, §8).

import Foundation

/// Un valor JSON cualquiera, para lo que cada app mete en `datos`.
public enum ValorJSON: Hashable, Sendable, Codable {
    case nulo
    case booleano(Bool)
    case numero(Double)
    case texto(String)
    case lista([ValorJSON])
    case objeto([String: ValorJSON])

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.singleValueContainer()
        if contenedor.decodeNil() {
            self = .nulo
        } else if let valor = try? contenedor.decode(Bool.self) {
            self = .booleano(valor)
        } else if let valor = try? contenedor.decode(Double.self) {
            self = .numero(valor)
        } else if let valor = try? contenedor.decode(String.self) {
            self = .texto(valor)
        } else if let valor = try? contenedor.decode([ValorJSON].self) {
            self = .lista(valor)
        } else if let valor = try? contenedor.decode([String: ValorJSON].self) {
            self = .objeto(valor)
        } else {
            throw DecodingError.dataCorruptedError(in: contenedor, debugDescription: "JSON que no sé leer")
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var contenedor = encoder.singleValueContainer()
        switch self {
        case .nulo: try contenedor.encodeNil()
        case let .booleano(valor): try contenedor.encode(valor)
        case let .numero(valor): try contenedor.encode(valor)
        case let .texto(valor): try contenedor.encode(valor)
        case let .lista(valor): try contenedor.encode(valor)
        case let .objeto(valor): try contenedor.encode(valor)
        }
    }

    public var texto: String? {
        if case let .texto(valor) = self { return valor }
        return nil
    }

    public var entero: Int? {
        if case let .numero(valor) = self { return Int(valor) }
        return nil
    }

    public var lista: [ValorJSON]? {
        if case let .lista(valor) = self { return valor }
        return nil
    }

    public var objeto: [String: ValorJSON]? {
        if case let .objeto(valor) = self { return valor }
        return nil
    }

    /// El campo de un objeto, o `nil`.
    public subscript(campo: String) -> ValorJSON? {
        objeto?[campo]
    }
}

/// Los permisos del contrato (§4.4): `gestionar` incluye `enviar`, y `enviar` incluye `leer`.
public struct Permisos: OptionSet, Hashable, Sendable, Codable {
    public let rawValue: Int

    public init(rawValue: Int) { self.rawValue = rawValue }

    public static let leer = Permisos(rawValue: 1 << 0)
    public static let enviar = Permisos(rawValue: 1 << 1)
    public static let gestionar = Permisos(rawValue: 1 << 2)

    /// Lo que llega en `X-Atenea-Permisos` o en el alta del dispositivo.
    public init(cadena: String) {
        var valor = Permisos()
        for trozo in cadena.split(whereSeparator: { $0 == "," || $0 == " " }) {
            switch trozo.lowercased() {
            case "leer": valor.insert(.leer)
            case "enviar": valor.insert(.enviar)
            case "gestionar": valor.insert(.gestionar)
            default: continue
            }
        }
        self = valor.normalizado
    }

    /// Con `gestionar` o `enviar` se dan por hechos los de debajo.
    public var normalizado: Permisos {
        var valor = self
        if valor.contains(.gestionar) { valor.formUnion([.enviar, .leer]) }
        if valor.contains(.enviar) { valor.insert(.leer) }
        return valor
    }

    /// `leer,enviar,gestionar`, en el orden del contrato.
    public var cadena: String {
        let normal = normalizado
        return [Permisos.leer, .enviar, .gestionar]
            .filter { normal.contains($0) }
            .map { $0 == .leer ? "leer" : $0 == .enviar ? "enviar" : "gestionar" }
            .joined(separator: ",")
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.singleValueContainer()
        if let texto = try? contenedor.decode(String.self) {
            self.init(cadena: texto)
        } else {
            let lista = try contenedor.decode([String].self)
            self.init(cadena: lista.joined(separator: ","))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var contenedor = encoder.singleValueContainer()
        try contenedor.encode(cadena.split(separator: ",").map(String.init))
    }
}

/// Quién llama, como lo dice la puerta en `X-Atenea-Sujeto` (§4.4).
public enum Sujeto: Hashable, Sendable, Codable {
    case sesion(String)
    case dispositivo(String)
    case agente(String)
    case anonimo

    public init(cadena: String) {
        let partes = cadena.split(separator: ":", maxSplits: 1).map(String.init)
        switch partes.first {
        case "sesion": self = .sesion(partes.count > 1 ? partes[1] : "")
        case "dispositivo": self = .dispositivo(partes.count > 1 ? partes[1] : "")
        case "agente": self = .agente(partes.count > 1 ? partes[1] : "")
        default: self = .anonimo
        }
    }

    public var cadena: String {
        switch self {
        case let .sesion(id): return "sesion:\(id)"
        case let .dispositivo(id): return "dispositivo:\(id)"
        case let .agente(id): return "agente:\(id)"
        case .anonimo: return "anonimo"
        }
    }
}

/// Un resultado de búsqueda (§7), como lo devuelve cada app y la puerta.
///
/// La puerta junta los de todas las apps y añade `app` a cada uno; las que no contestaron a tiempo van en `caidas`. Las dos cosas
/// son opcionales: la búsqueda de una sola app no las manda.
public struct ResultadoBusqueda: Hashable, Sendable, Codable {
    public struct Elemento: Hashable, Sendable, Codable, Identifiable {
        public var id: String
        public var tipo: String
        public var titulo: String
        public var resumen: String
        public var fecha: Date?
        public var rutaWeb: String?
        /// La app de la que viene; solo la pone la puerta al juntarlas.
        public var app: String?

        public init(
            id: String,
            tipo: String,
            titulo: String,
            resumen: String = "",
            fecha: Date? = nil,
            rutaWeb: String? = nil,
            app: String? = nil
        ) {
            self.id = id
            self.tipo = tipo
            self.titulo = titulo
            self.resumen = resumen
            self.fecha = fecha
            self.rutaWeb = rutaWeb
            self.app = app
        }

        enum CodingKeys: String, CodingKey {
            case id, tipo, titulo, resumen, fecha, app
            case rutaWeb = "ruta_web"
        }

        public init(from decoder: any Decoder) throws {
            let contenedor = try decoder.container(keyedBy: CodingKeys.self)
            id = try contenedor.decode(String.self, forKey: .id)
            tipo = try contenedor.decode(String.self, forKey: .tipo)
            titulo = try contenedor.decode(String.self, forKey: .titulo)
            resumen = try contenedor.decodeIfPresent(String.self, forKey: .resumen) ?? ""
            rutaWeb = try contenedor.decodeIfPresent(String.self, forKey: .rutaWeb)
            app = try contenedor.decodeIfPresent(String.self, forKey: .app)
            if let texto = try contenedor.decodeIfPresent(String.self, forKey: .fecha) {
                fecha = FormatoFecha.leerIso(texto)
            }
        }
    }

    /// Una app que no pudo aportar todo lo suyo a la búsqueda de la puerta.
    ///
    /// Es la forma que dio la puerta antes de la v0.4, cuando contaba el motivo y el detalle; la v0.4 solo pide el nombre de la app
    /// en `caidas`. Se sigue leyendo para no romper con una puerta de antes, y sus nombres se suman a `caidas`.
    public struct Parcial: Hashable, Sendable, Codable {
        public var app: String
        public var motivo: String
        public var detalle: String

        public init(app: String, motivo: String, detalle: String) {
            self.app = app
            self.motivo = motivo
            self.detalle = detalle
        }
    }

    public var total: Int
    public var resultados: [Elemento]
    /// El cursor de la página siguiente, si hay más (§5). Es **siempre una cadena**: si la puerta junta varias apps, las suyas
    /// viajan dentro de una sola cadena opaca, que se devuelve tal cual en `despues`.
    public var siguiente: String?
    /// Las apps que no contestaron a tiempo o contestaron mal; solo lo pone la puerta (§7).
    public var caidas: [String]
    /// El detalle de esas apps tal y como lo daba la puerta antes de la v0.4 (ver `Parcial`).
    public var parciales: [Parcial]

    public init(
        total: Int,
        resultados: [Elemento],
        siguiente: String? = nil,
        caidas: [String] = [],
        parciales: [Parcial] = []
    ) {
        self.total = total
        self.resultados = resultados
        self.siguiente = siguiente
        self.caidas = caidas
        self.parciales = parciales
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        resultados = try contenedor.decodeIfPresent([Elemento].self, forKey: .resultados) ?? []
        total = try contenedor.decodeIfPresent(Int.self, forKey: .total) ?? resultados.count
        siguiente = Self.cursor(de: contenedor)
        parciales = try contenedor.decodeIfPresent([Parcial].self, forKey: .parciales) ?? []
        // §7: los nombres a secas. Si la puerta de antes solo mandaba el detalle, de ahí salen los mismos nombres.
        caidas = try contenedor.decodeIfPresent([String].self, forKey: .caidas) ?? parciales.map(\.app)
    }

    /// El cursor, con las dos formas que se han visto: la cadena del contrato y el objeto por app de la puerta de antes.
    ///
    /// Cuando llega un objeto (`{ "correo": "cursor" }`), se guarda como una sola cadena opaca (§5), ordenada, para poder
    /// devolverla tal cual en `despues` en vez de romper la búsqueda entera.
    private static func cursor(de contenedor: KeyedDecodingContainer<CodingKeys>) -> String? {
        if let texto = try? contenedor.decodeIfPresent(String.self, forKey: .siguiente) {
            return texto.isEmpty ? nil : texto
        }
        guard let porApp = try? contenedor.decodeIfPresent([String: String].self, forKey: .siguiente),
              !porApp.isEmpty
        else { return nil }
        let codificador = JSONEncoder()
        codificador.outputFormatting = [.sortedKeys]
        guard let datos = try? codificador.encode(porApp) else { return nil }
        return String(data: datos, encoding: .utf8)
    }

    enum CodingKeys: String, CodingKey {
        case total, resultados, siguiente, caidas, parciales
    }
}

/// Un evento de `GET /api/v1/eventos` (§8).
///
/// `id` es el del contrato: el de la app cuando se escucha a la app, y el que compone la puerta (`<app>:<id>`, `correo:12`) cuando
/// se escucha a la puerta. Es el que vuelve en `Last-Event-ID`, tal cual se recibió.
public struct Evento: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var tipo: String
    public var fecha: Date?
    public var datos: ValorJSON

    public init(id: String, tipo: String, fecha: Date? = nil, datos: ValorJSON = .objeto([:])) {
        self.id = id
        self.tipo = tipo
        self.fecha = fecha
        self.datos = datos
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        tipo = try contenedor.decode(String.self, forKey: .tipo)
        datos = try contenedor.decodeIfPresent(ValorJSON.self, forKey: .datos) ?? .objeto([:])
        if let numero = try? contenedor.decode(Int.self, forKey: .id) {
            id = String(numero)
        } else {
            id = try contenedor.decodeIfPresent(String.self, forKey: .id) ?? ""
        }
        if let texto = try contenedor.decodeIfPresent(String.self, forKey: .fecha) {
            fecha = FormatoFecha.leerIso(texto)
        }
    }

    enum CodingKeys: String, CodingKey {
        case id, tipo, fecha, datos
    }
}

/// Lo que cuenta `GET /salud`.
///
/// La puerta contesta `{ "estado": "ok", "hora": …, "version": …, "apps": [ … ] }`; otros servidores de la suite contestan con
/// `ok: true`. Se aceptan las dos formas, que es lo que hace que `salud()` sirva para saber si la dirección es de una instalación de
/// Atenea sin depender de quién esté detrás.
public struct Salud: Hashable, Sendable, Codable {
    /// Si el servidor dice que está bien.
    public var ok: Bool
    public var version: String?
    public var sujeto: String?
    /// El estado tal cual lo dijo el servidor (`ok`, …), si lo dijo.
    public var estado: String?
    /// Las apps que la puerta reparte.
    public var apps: [String]

    public init(
        ok: Bool,
        version: String? = nil,
        sujeto: String? = nil,
        estado: String? = nil,
        apps: [String] = []
    ) {
        self.ok = ok
        self.version = version
        self.sujeto = sujeto
        self.estado = estado
        self.apps = apps
    }

    enum CodingKeys: String, CodingKey {
        case ok, estado, version, sujeto, apps
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        estado = try contenedor.decodeIfPresent(String.self, forKey: .estado)
        ok = try contenedor.decodeIfPresent(Bool.self, forKey: .ok) ?? (estado?.lowercased() == "ok")
        version = try contenedor.decodeIfPresent(String.self, forKey: .version)
        sujeto = try contenedor.decodeIfPresent(String.self, forKey: .sujeto)
        apps = try contenedor.decodeIfPresent([String].self, forKey: .apps) ?? []
    }
}

/// Un dispositivo emparejado, como lo da la puerta (§4.2).
public struct Dispositivo: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var nombre: String
    public var tipo: String
    public var permisos: Permisos
    public var creado: Date?
    /// La última vez que se le vio usar su clave.
    public var ultimaVez: Date?
    /// Cuándo se revocó, si se revocó.
    public var revocado: Date?

    public init(
        id: String,
        nombre: String,
        tipo: String,
        permisos: Permisos,
        creado: Date? = nil,
        ultimaVez: Date? = nil,
        revocado: Date? = nil
    ) {
        self.id = id
        self.nombre = nombre
        self.tipo = tipo
        self.permisos = permisos
        self.creado = creado
        self.ultimaVez = ultimaVez
        self.revocado = revocado
    }

    enum CodingKeys: String, CodingKey {
        case id, nombre, tipo, permisos, creado, revocado
        case ultimaVez = "ultimoUso"
    }
}
