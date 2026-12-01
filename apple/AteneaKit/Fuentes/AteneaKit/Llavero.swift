// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · la clave del dispositivo, en el Llavero del aparato (contrato §4.2).

import Foundation

#if canImport(Security)
import Security
#endif

/// Dónde se guarda la clave del dispositivo. En las pruebas se cambia por la de memoria.
public protocol AlmacenCredenciales: Sendable {
    func guardar(_ credencial: CredencialDispositivo) throws
    func leer(servidor: URL) throws -> CredencialDispositivo?
    func todas() throws -> [CredencialDispositivo]
    func borrar(servidor: URL) throws
}

/// El Llavero de verdad: un elemento genérico por instalación, con la clave dentro.
///
/// En iOS se guarda con `kSecAttrAccessibleAfterFirstUnlock`, para que la app pueda sincronizar con el móvil bloqueado; en macOS,
/// en el llavero de inicio de sesión. Nada de la clave sale de aquí ni se escribe en un archivo.
public struct Llavero: AlmacenCredenciales {
    /// El servicio con el que se apuntan los elementos.
    public static let servicio = "org.atenea.dispositivo"

    public init() {}

    /// La cuenta con la que se guarda una instalación: el esquema, el host, el puerto y la ruta, para poder tener varias.
    ///
    /// El esquema entra a propósito: `https://ejemplo.com` y `http://ejemplo.com` son instalaciones distintas, y sin él emparejar
    /// por texto claro pisaría la credencial buena sin avisar.
    public static func cuenta(de servidor: URL) -> String {
        var texto = "\(servidor.scheme ?? "https")://\(servidor.host ?? servidor.absoluteString)"
        if let puerto = servidor.port,
           !((servidor.scheme ?? "https") == "https" && puerto == 443),
           !((servidor.scheme ?? "https") == "http" && puerto == 80)
        {
            texto += ":\(puerto)"
        }
        let ruta = servidor.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if !ruta.isEmpty { texto += "/\(ruta)" }
        return texto.lowercased()
    }

    public func guardar(_ credencial: CredencialDispositivo) throws {
        let datos = try JSONEncoder().encode(credencial)
        let cuenta = Self.cuenta(de: credencial.servidor)
        var consulta: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.servicio,
            kSecAttrAccount as String: cuenta
        ]
        let atributos: [String: Any] = [
            kSecValueData as String: datos,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
            kSecAttrLabel as String: "Atenea · \(credencial.nombre)"
        ]
        let estado = SecItemUpdate(consulta as CFDictionary, atributos as CFDictionary)
        if estado == errSecItemNotFound {
            consulta.merge(atributos) { _, nuevo in nuevo }
            let alta = SecItemAdd(consulta as CFDictionary, nil)
            guard alta == errSecSuccess else { throw ErrorLlavero(estado: alta) }
        } else if estado != errSecSuccess {
            throw ErrorLlavero(estado: estado)
        }
    }

    public func leer(servidor: URL) throws -> CredencialDispositivo? {
        let consulta: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.servicio,
            kSecAttrAccount as String: Self.cuenta(de: servidor),
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var salida: CFTypeRef?
        let estado = SecItemCopyMatching(consulta as CFDictionary, &salida)
        if estado == errSecItemNotFound { return nil }
        guard estado == errSecSuccess, let datos = salida as? Data else { throw ErrorLlavero(estado: estado) }
        return try JSONDecoder().decode(CredencialDispositivo.self, from: datos)
    }

    public func todas() throws -> [CredencialDispositivo] {
        let consulta: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.servicio,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll
        ]
        var salida: CFTypeRef?
        let estado = SecItemCopyMatching(consulta as CFDictionary, &salida)
        if estado == errSecItemNotFound { return [] }
        guard estado == errSecSuccess, let elementos = salida as? [Data] else { throw ErrorLlavero(estado: estado) }
        return try Self.decodificar(elementos)
    }

    /// Lo que hay guardado, decodificado. Si un elemento no se entiende, se dice: una credencial que desaparece en silencio deja la
    /// app sin saber por qué ya no puede hablar con la instalación.
    static func decodificar(_ elementos: [Data]) throws -> [CredencialDispositivo] {
        try elementos.enumerated().map { indice, datos in
            do {
                return try JSONDecoder().decode(CredencialDispositivo.self, from: datos)
            } catch {
                throw ErrorCredencialIlegible(indice: indice, detalle: String(describing: error))
            }
        }
    }

    public func borrar(servidor: URL) throws {
        let consulta: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.servicio,
            kSecAttrAccount as String: Self.cuenta(de: servidor)
        ]
        let estado = SecItemDelete(consulta as CFDictionary)
        guard estado == errSecSuccess || estado == errSecItemNotFound else { throw ErrorLlavero(estado: estado) }
    }
}

/// Lo que ha dicho el Llavero.
public struct ErrorLlavero: Error, Hashable, Sendable, LocalizedError {
    public let estado: Int32

    public init(estado: Int32) { self.estado = estado }

    public var errorDescription: String? {
        "no he podido con el Llavero (código \(estado))"
    }
}

/// Una credencial guardada que no se puede leer (un formato viejo, un elemento tocado a mano…). Se dice en vez de esconderla.
public struct ErrorCredencialIlegible: Error, Hashable, Sendable, LocalizedError {
    public let indice: Int
    public let detalle: String

    public init(indice: Int, detalle: String) {
        self.indice = indice
        self.detalle = detalle
    }

    public var errorDescription: String? {
        "hay una credencial guardada que no se entiende (la \(indice + 1)ª): \(detalle)"
    }
}

/// El Llavero de las pruebas: igual, pero en memoria y sin tocar el del sistema.
public final class LlaveroEnMemoria: AlmacenCredenciales, @unchecked Sendable {
    private let bloqueo = NSLock()
    private var elementos: [String: CredencialDispositivo]

    public init(_ iniciales: [CredencialDispositivo] = []) {
        elementos = Dictionary(uniqueKeysWithValues: iniciales.map { (Llavero.cuenta(de: $0.servidor), $0) })
    }

    public func guardar(_ credencial: CredencialDispositivo) throws {
        bloqueo.lock()
        elementos[Llavero.cuenta(de: credencial.servidor)] = credencial
        bloqueo.unlock()
    }

    public func leer(servidor: URL) throws -> CredencialDispositivo? {
        bloqueo.lock()
        defer { bloqueo.unlock() }
        return elementos[Llavero.cuenta(de: servidor)]
    }

    public func todas() throws -> [CredencialDispositivo] {
        bloqueo.lock()
        defer { bloqueo.unlock() }
        return Array(elementos.values)
    }

    public func borrar(servidor: URL) throws {
        bloqueo.lock()
        elementos[Llavero.cuenta(de: servidor)] = nil
        bloqueo.unlock()
    }
}
