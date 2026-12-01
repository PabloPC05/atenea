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

    /// La cuenta con la que se guarda una instalación: el host y el puerto, para poder tener varias.
    public static func cuenta(de servidor: URL) -> String {
        var texto = servidor.host ?? servidor.absoluteString
        if let puerto = servidor.port, puerto != 443, puerto != 80 {
            texto += ":\(puerto)"
        }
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
        return elementos.compactMap { try? JSONDecoder().decode(CredencialDispositivo.self, from: $0) }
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
