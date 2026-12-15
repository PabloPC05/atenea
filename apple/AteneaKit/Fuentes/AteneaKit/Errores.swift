// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · errores de la API (contrato §5) e idempotencia.

import Foundation

/// El error tal y como lo manda la API: `{ "error": { "codigo": "texto_corto", "mensaje": "frase en español" } }`.
public struct ErrorAtenea: Error, Hashable, Sendable, CustomStringConvertible, LocalizedError {
    /// El código corto del contrato: `sin_sesion`, `sin_permiso`, `no_encontrado`…
    public let codigo: String
    /// La frase en español, tal cual la manda el servidor.
    public let mensaje: String
    /// El código HTTP con el que vino.
    public let estado: Int

    public init(codigo: String, mensaje: String, estado: Int) {
        self.codigo = codigo
        self.mensaje = mensaje
        self.estado = estado
    }

    public var description: String { "\(codigo) (\(estado)): \(mensaje)" }
    public var errorDescription: String? { mensaje }

    /// Si conviene reintentar: 429 y los 5xx.
    public var convieneReintentar: Bool {
        estado == 408 || estado == 429 || estado >= 500
    }

    /// Si el problema es la clave o la sesión: hay que volver a emparejar.
    public var esDeSesion: Bool {
        estado == 401 || codigo == "sin_sesion" || codigo == "clave_invalida"
    }

    /// Si el dispositivo no tiene ese permiso.
    public var esDePermiso: Bool {
        estado == 403 || codigo == "sin_permiso"
    }

    /// Lee el cuerpo de un error; si no viene en la forma del contrato, se queda con el código HTTP.
    public static func leer(estado: Int, cuerpo: Data) -> ErrorAtenea {
        struct Sobre: Decodable {
            struct Dentro: Decodable {
                let codigo: String?
                let mensaje: String?
            }
            let error: Dentro
        }
        if let sobre = try? JSONDecoder().decode(Sobre.self, from: cuerpo),
           let mensaje = sobre.error.mensaje
        {
            return ErrorAtenea(
                codigo: sobre.error.codigo ?? "http_\(estado)",
                mensaje: mensaje,
                estado: estado
            )
        }
        let texto = String(data: cuerpo, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return ErrorAtenea(
            codigo: "http_\(estado)",
            mensaje: texto.isEmpty ? "el servidor contestó \(estado) sin decir por qué" : texto,
            estado: estado
        )
    }
}

/// Los fallos que no vienen del servidor.
public enum ErrorTransporte: Error, Hashable, Sendable, LocalizedError {
    /// La dirección no vale (o falta).
    case direccionInvalida(String)
    /// El cuerpo no era lo que esperábamos.
    case respuestaIlegible(String)
    /// No hay conexión (para usar la copia local sin decírselo al usuario como si fuera un error del servidor).
    case sinConexion(String)

    public var errorDescription: String? {
        switch self {
        case let .direccionInvalida(texto): return "la dirección no vale: \(texto)"
        case let .respuestaIlegible(texto): return "la respuesta no se entiende: \(texto)"
        case let .sinConexion(texto): return "no hay conexión con la puerta: \(texto)"
        }
    }
}

/// Las claves de idempotencia del §5: la misma clave en 24 h devuelve la misma respuesta sin repetir el efecto.
public enum Idempotencia {
    /// Una clave nueva, en minúsculas y sin guiones de adorno.
    public static func nueva() -> String {
        UUID().uuidString.lowercased()
    }

    /// La clave que hay que mandar: la que da quien llama, o una nueva.
    public static func elegir(_ clave: String?) -> String {
        if let clave, !clave.trimmingCharacters(in: .whitespaces).isEmpty { return clave }
        return nueva()
    }
}
