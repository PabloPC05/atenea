// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · identificadores y citas del contrato (§6).

import Foundation

/// Base32 de Crockford en minúscula: el alfabeto de los IDs de Atenea.
///
/// No lleva `i`, `l`, `o` ni `u`, para que nadie confunda una letra con un número al leerlos o dictarlos. Los IDs del contrato
/// (`f_7k2m9xqa`, `c_3hq8z0v2k1ma`) encajan en él, y los códigos de emparejamiento usan el mismo alfabeto en mayúscula (§4.2).
public enum Base32 {
    /// El alfabeto, en minúscula.
    public static let alfabeto = Array("0123456789abcdefghjkmnpqrstvwxyz")

    /// El alfabeto del código de emparejamiento (§4.2), en mayúscula porque es como se dicta y se lee.
    ///
    /// Son los mismos 32 símbolos que el de los IDs: sin `I`, `L`, `O` ni `U`. La puerta reparte el código sacando un byte por
    /// carácter y `& 31`, que con 32 símbolos no tiene sesgo; con un alfabeto de 31, uno de cada cuatro códigos llevaba una letra
    /// que no está aquí.
    public static let alfabetoParaDictar = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

    /// Lo que la gente escribe cuando se equivoca: `O` por `0`, `I` o `L` por `1`, y separadores de más (§4.2).
    public static func normalizar(_ texto: String) -> String {
        var salida = ""
        for caracter in texto.lowercased() {
            switch caracter {
            case " ", "-", "_", "\t", "\n", "\u{00A0}":
                continue
            case "o":
                salida.append("0")
            case "i", "l":
                salida.append("1")
            default:
                salida.append(caracter)
            }
        }
        return salida
    }

    /// Si todo el texto (ya normalizado) está en el alfabeto.
    public static func esValido(_ texto: String) -> Bool {
        !texto.isEmpty && texto.allSatisfy { alfabeto.contains($0) }
    }

    /// El texto en la forma canónica, o `nil` si no se puede.
    public static func canonico(_ texto: String, longitud: Int) -> String? {
        let limpio = normalizar(texto)
        guard limpio.count == longitud, esValido(limpio) else { return nil }
        return limpio
    }

    /// Caracteres al azar del alfabeto (para ejemplos y pruebas).
    public static func alAzar(longitud: Int) -> String {
        String((0 ..< longitud).map { _ in alfabeto[Int.random(in: 0 ..< alfabeto.count)] })
    }
}

/// Un identificador del contrato: su forma canónica y su tipo.
public protocol IdentificadorAtenea: Hashable, Sendable, Codable, CustomStringConvertible {
    /// El prefijo que lleva delante: `f_`, `c_`…
    static var prefijo: String { get }
    /// Cuántos caracteres van después del prefijo.
    static var longitud: Int { get }
    /// Lo que va después del prefijo, en minúscula y en el alfabeto.
    var valor: String { get }

    /// Con un valor ya normalizado (lo usan `init?(_:)` y el decodificador).
    init(valorCanonico: String)
}

extension IdentificadorAtenea {
    public var description: String { "\(Self.prefijo)\(valor)" }

    public init?(_ texto: String) {
        let limpio = texto.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard limpio.hasPrefix(Self.prefijo) else { return nil }
        guard let valor = Base32.canonico(String(limpio.dropFirst(Self.prefijo.count)), longitud: Self.longitud) else {
            return nil
        }
        self.init(valorCanonico: valor)
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.singleValueContainer()
        let texto = try contenedor.decode(String.self)
        guard let identificador = Self(texto) else {
            throw DecodingError.dataCorruptedError(
                in: contenedor,
                debugDescription: "no es un identificador \(Self.prefijo) del contrato: «\(texto)»"
            )
        }
        self = identificador
    }

    public func encode(to encoder: any Encoder) throws {
        var contenedor = encoder.singleValueContainer()
        try contenedor.encode(description)
    }
}

/// El ID de un documento (`f_` + 8), fijo aunque el archivo se mueva o se renombre.
public struct IdentificadorDocumento: IdentificadorAtenea {
    public static let prefijo = "f_"
    public static let longitud = 8
    public let valor: String

    public init(valorCanonico: String) { self.valor = valorCanonico }
}

/// El ID de un correo (`c_` + 12), derivado del `Message-ID` y fijo aunque cambie de carpeta.
public struct IdentificadorCorreo: IdentificadorAtenea {
    public static let prefijo = "c_"
    public static let longitud = 12
    public let valor: String

    public init(valorCanonico: String) { self.valor = valorCanonico }
}

/// Una nota de la memoria: su ruta, sin prefijo.
public struct IdentificadorNota: Hashable, Sendable, Codable, CustomStringConvertible {
    public let ruta: String

    public init?(_ texto: String) {
        let limpia = texto.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !limpia.isEmpty, !limpia.hasSuffix("/") else { return nil }
        self.ruta = limpia
    }

    public var nombre: String { (ruta as NSString).lastPathComponent }
    public var description: String { ruta }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.singleValueContainer()
        let texto = try contenedor.decode(String.self)
        guard let nota = IdentificadorNota(texto) else {
            throw DecodingError.dataCorruptedError(in: contenedor, debugDescription: "no es una nota: «\(texto)»")
        }
        self = nota
    }

    public func encode(to encoder: any Encoder) throws {
        var contenedor = encoder.singleValueContainer()
        try contenedor.encode(ruta)
    }
}

/// Lo que se cita en la memoria: un documento, un correo o una nota (contrato §6).
public enum Referencia: Hashable, Sendable, Codable {
    case documento(IdentificadorDocumento, ruta: String)
    case correo(IdentificadorCorreo, fecha: Date, asunto: String)
    case nota(IdentificadorNota)

    /// La cita tal cual, para pegarla en una nota: `[doc: f_7k2m9xqa · Carpeta/archivo.pdf]`.
    public var cita: String {
        switch self {
        case let .documento(id, ruta):
            return "[doc: \(id) · \(ruta)]"
        case let .correo(id, fecha, asunto):
            return "[correo: \(id) · \(FormatoFecha.dia(fecha)) · «\(asunto)»]"
        case let .nota(nota):
            return "[[\(nota.ruta)]]"
        }
    }

    /// Lee una cita escrita a mano. Devuelve `nil` si no es una de las tres formas del contrato.
    public init?(cita: String) {
        let texto = cita.trimmingCharacters(in: .whitespacesAndNewlines)
        if texto.hasPrefix("[["), texto.hasSuffix("]]"), texto.count > 4 {
            guard let nota = IdentificadorNota(String(texto.dropFirst(2).dropLast(2))) else { return nil }
            self = .nota(nota)
            return
        }
        if texto.hasPrefix("[doc: "), texto.hasSuffix("]") {
            let dentro = String(texto.dropFirst(6).dropLast(1))
            let partes = dentro.split(separator: " · ", maxSplits: 1).map(String.init)
            guard partes.count == 2, let id = IdentificadorDocumento(partes[0]), !partes[1].isEmpty else { return nil }
            self = .documento(id, ruta: partes[1])
            return
        }
        if texto.hasPrefix("[correo: "), texto.hasSuffix("]") {
            let dentro = String(texto.dropFirst(9).dropLast(1))
            // El asunto puede llevar « · » dentro: solo se parten los dos primeros.
            let partes = dentro.split(separator: " · ", maxSplits: 2).map(String.init)
            guard partes.count == 3, let id = IdentificadorCorreo(partes[0]),
                  let fecha = FormatoFecha.leerDia(partes[1]),
                  partes[2].hasPrefix("«"), partes[2].hasSuffix("»")
            else { return nil }
            self = .correo(id, fecha: fecha, asunto: String(partes[2].dropFirst().dropLast()))
            return
        }
        return nil
    }
}

/// Las fechas van en ISO 8601 con zona (contrato §5); las citas, en días.
///
/// `DateFormatter` no es `Sendable`, así que las cajas van con un cerrojo: es lo único que se comparte entre hilos.
public enum FormatoFecha {
    /// `2026-12-01T14:05:00Z`.
    public static func iso(_ fecha: Date) -> String {
        Cajas.iso.escribir(fecha)
    }

    /// `2026-11-26`, el día de una cita.
    public static func dia(_ fecha: Date) -> String {
        Cajas.dia.escribir(fecha)
    }

    /// Lee una fecha ISO 8601, con o sin fracciones de segundo, y con `Z` o con desplazamiento.
    public static func leerIso(_ texto: String) -> Date? {
        Cajas.iso.leer(texto)
    }

    /// Lee un día `aaaa-mm-dd`.
    public static func leerDia(_ texto: String) -> Date? {
        Cajas.dia.leer(texto)
    }

    private enum Cajas {
        static let iso = CajaFecha(conFracciones: true)
        static let dia = CajaFecha(formatoFijo: "yyyy-MM-dd")
    }

    private final class CajaFecha: @unchecked Sendable {
        private let bloqueo = NSLock()
        private let primero: ISO8601DateFormatter
        private let segundo: ISO8601DateFormatter?
        private let fijo: DateFormatter?
        private let fijoLectura: DateFormatter?

        init(conFracciones: Bool) {
            primero = ISO8601DateFormatter()
            primero.formatOptions = [.withInternetDateTime]
            segundo = conFracciones ? ISO8601DateFormatter() : nil
            segundo?.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            fijo = nil
            fijoLectura = nil
        }

        init(formatoFijo: String) {
            primero = ISO8601DateFormatter()
            segundo = nil
            let formateador = DateFormatter()
            formateador.locale = Locale(identifier: "en_US_POSIX")
            formateador.timeZone = TimeZone(identifier: "UTC")
            formateador.dateFormat = formatoFijo
            fijo = formateador
            fijoLectura = formateador
        }

        func escribir(_ fecha: Date) -> String {
            bloqueo.lock()
            defer { bloqueo.unlock() }
            if let fijo { return fijo.string(from: fecha) }
            return primero.string(from: fecha)
        }

        func leer(_ texto: String) -> Date? {
            bloqueo.lock()
            defer { bloqueo.unlock() }
            if let fijoLectura { return fijoLectura.date(from: texto) }
            if let fecha = primero.date(from: texto) { return fecha }
            return segundo?.date(from: texto)
        }
    }
}
