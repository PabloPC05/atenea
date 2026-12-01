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
public struct ResultadoBusqueda: Hashable, Sendable, Codable {
    public struct Elemento: Hashable, Sendable, Codable, Identifiable {
        public var id: String
        public var tipo: String
        public var titulo: String
        public var resumen: String
        public var fecha: Date?
        public var rutaWeb: String?

        public init(
            id: String,
            tipo: String,
            titulo: String,
            resumen: String = "",
            fecha: Date? = nil,
            rutaWeb: String? = nil
        ) {
            self.id = id
            self.tipo = tipo
            self.titulo = titulo
            self.resumen = resumen
            self.fecha = fecha
            self.rutaWeb = rutaWeb
        }

        enum CodingKeys: String, CodingKey {
            case id, tipo, titulo, resumen, fecha
            case rutaWeb = "ruta_web"
        }

        public init(from decoder: any Decoder) throws {
            let contenedor = try decoder.container(keyedBy: CodingKeys.self)
            id = try contenedor.decode(String.self, forKey: .id)
            tipo = try contenedor.decode(String.self, forKey: .tipo)
            titulo = try contenedor.decode(String.self, forKey: .titulo)
            resumen = try contenedor.decodeIfPresent(String.self, forKey: .resumen) ?? ""
            rutaWeb = try contenedor.decodeIfPresent(String.self, forKey: .rutaWeb)
            if let texto = try contenedor.decodeIfPresent(String.self, forKey: .fecha) {
                fecha = FormatoFecha.leerIso(texto)
            }
        }
    }

    public var total: Int
    public var resultados: [Elemento]
    /// El cursor de la página siguiente, si la app la da (§5).
    public var siguiente: String?

    public init(total: Int, resultados: [Elemento], siguiente: String? = nil) {
        self.total = total
        self.resultados = resultados
        self.siguiente = siguiente
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        resultados = try contenedor.decodeIfPresent([Elemento].self, forKey: .resultados) ?? []
        total = try contenedor.decodeIfPresent(Int.self, forKey: .total) ?? resultados.count
        siguiente = try contenedor.decodeIfPresent(String.self, forKey: .siguiente)
    }

    enum CodingKeys: String, CodingKey {
        case total, resultados, siguiente
    }
}

/// Un evento de `GET /api/v1/eventos` (§8).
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
public struct Salud: Hashable, Sendable, Codable {
    public var ok: Bool
    public var version: String?
    public var sujeto: String?

    public init(ok: Bool, version: String? = nil, sujeto: String? = nil) {
        self.ok = ok
        self.version = version
        self.sujeto = sujeto
    }
}

/// Un dispositivo emparejado, como lo da la puerta (§4.2).
public struct Dispositivo: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var nombre: String
    public var tipo: String
    public var permisos: Permisos
    public var creado: Date?
    public var ultimaVez: Date?

    public init(
        id: String,
        nombre: String,
        tipo: String,
        permisos: Permisos,
        creado: Date? = nil,
        ultimaVez: Date? = nil
    ) {
        self.id = id
        self.nombre = nombre
        self.tipo = tipo
        self.permisos = permisos
        self.creado = creado
        self.ultimaVez = ultimaVez
    }
}
