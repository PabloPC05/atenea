// SPDX-License-Identifier: AGPL-3.0
// La copia del correo en el aparato: la bandeja y los mensajes que ya se han abierto, para poder leer sin conexión.

import AteneaKit
import Foundation

/// Lo que el correo guarda en la copia local (la de AteneaKit): la bandeja, las cuentas y los mensajes abiertos.
public struct CopiaCorreo: Sendable {
    /// Las colecciones, en un solo sitio para no equivocarse con los nombres.
    public enum Coleccion {
        public static let mensajes = "correo.mensajes"
        public static let completos = "correo.completos"
        public static let cuentas = "correo.cuentas"
    }

    public let copia: CopiaLocal

    public init(copia: CopiaLocal) {
        self.copia = copia
    }

    /// Abre la copia del correo en una carpeta (la que da la app: `Application Support`).
    public static func abrir(en carpeta: URL) throws -> CopiaCorreo {
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        return CopiaCorreo(copia: try CopiaLocal(ruta: carpeta.appendingPathComponent("correo.sqlite").path))
    }

    /// Lo mismo, pero sin que la app se caiga si no se puede escribir en la carpeta: se usa una temporal.
    public static func abrirOtraVez(en carpeta: URL) -> CopiaCorreo {
        if let copia = try? abrir(en: carpeta).copia {
            return CopiaCorreo(copia: copia)
        }
        let temporal = (try? CopiaLocal(temporal: "correo")) ?? (try! CopiaLocal(temporal: "correo"))
        return CopiaCorreo(copia: temporal)
    }

    /// Guarda la bandeja tal como la dio el servidor.
    public func guardarBandeja(_ mensajes: [MensajeResumen]) async throws {
        for mensaje in mensajes {
            try await copia.guardar(
                mensaje,
                coleccion: Coleccion.mensajes,
                id: mensaje.id,
                fecha: mensaje.fecha
            )
        }
        try await copia.ponerEstado("correo.bandeja", FormatoFecha.iso(Date()))
    }

    /// La bandeja guardada, del más nuevo al más viejo.
    public func bandeja(limite: Int = 200) async throws -> [MensajeResumen] {
        try await copia.leerTodos(MensajeResumen.self, coleccion: Coleccion.mensajes, limite: limite)
    }

    /// Guarda un mensaje abierto, con su cuerpo, para poder leerlo otra vez sin conexión.
    public func guardarCompleto(_ mensaje: MensajeCompleto) async throws {
        try await copia.guardar(
            mensaje,
            coleccion: Coleccion.completos,
            id: mensaje.id,
            fecha: mensaje.fecha
        )
        // El abierto ya está leído: la bandeja guardada se apunta igual.
        if let resumen = try await copia.leer(MensajeResumen.self, coleccion: Coleccion.mensajes, id: mensaje.id) {
            var leido = resumen
            leido.leido = true
            try await copia.guardar(leido, coleccion: Coleccion.mensajes, id: leido.id, fecha: leido.fecha)
        }
    }

    /// Un mensaje abierto de antes.
    public func completo(_ id: String) async throws -> MensajeCompleto? {
        try await copia.leer(MensajeCompleto.self, coleccion: Coleccion.completos, id: id)
    }

    /// Quita de la copia los que se han archivado o borrado: al reabrir la app no vuelven a Recibidos.
    public func quitarDeLaBandeja(_ ids: [String]) async throws {
        try await copia.marcarBorrado(Coleccion.mensajes, ids: ids)
    }

    /// Apunta un leído o un destacado hecho sin conexión, para que la copia diga lo mismo que la pantalla.
    public func marcarEnLaBandeja(_ ids: [String], leido: Bool?, destacado: Bool?) async throws {
        for id in ids {
            guard var mensaje = try await copia.leer(MensajeResumen.self, coleccion: Coleccion.mensajes, id: id) else { continue }
            if let leido { mensaje.leido = leido }
            if let destacado { mensaje.destacado = destacado }
            try await copia.guardar(mensaje, coleccion: Coleccion.mensajes, id: id, fecha: mensaje.fecha)
        }
    }

    /// Las cuentas, para poder enseñar la bandeja sin conexión con sus colores.
    public func guardarCuentas(_ cuentas: [Cuenta]) async throws {
        for cuenta in cuentas {
            try await copia.guardar(
                cuenta,
                coleccion: Coleccion.cuentas,
                id: cuenta.id,
                fecha: Date(timeIntervalSince1970: 0)
            )
        }
    }

    public func cuentas() async throws -> [Cuenta] {
        try await copia.leerTodos(Cuenta.self, coleccion: Coleccion.cuentas)
    }

    /// Cuándo se guardó la bandeja por última vez.
    public func ultimaVez() async throws -> Date? {
        try await copia.estado("correo.bandeja").flatMap(FormatoFecha.leerIso)
    }
}
