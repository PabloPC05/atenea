// SPDX-License-Identifier: AGPL-3.0
// Los avisos de Apple, por la parte de la app: pedir permiso y dar el token a la puerta (§8).
//
// La app NO habla con Apple para mandar avisos: solo se registra y le pasa el token a la puerta, que es la que guarda la clave de
// la instalación y manda el aviso.

import AteneaKit
import Foundation

#if os(iOS)
import UIKit
import UserNotifications
#elseif os(macOS)
import AppKit
import UserNotifications
#endif

/// El aviso de que ha llegado el token de APNs (lo manda el delegado del sistema).
public extension Notification.Name {
    static let llegoTokenDeAvisos = Notification.Name("atenea.avisos.token")
}

/// Lo que la app hace con los avisos del sistema.
public enum AvisosApple {
    /// El token de APNs en hexadecimal, que es lo que se manda a la puerta.
    public static func token(de datos: Data) -> String {
        datos.map { String(format: "%02x", $0) }.joined()
    }

    /// Pide permiso para los avisos. Devuelve si lo ha dado.
    public static func pedirPermiso() async -> Bool {
        let centro = UNUserNotificationCenter.current()
        do {
            return try await centro.requestAuthorization(options: [.alert, .badge, .sound])
        } catch {
            return false
        }
    }

    /// Se da de alta en APNs (el sistema contesta al delegado de la app con el token).
    @MainActor
    public static func registrarse() {
        #if os(iOS)
        UIApplication.shared.registerForRemoteNotifications()
        #elseif os(macOS)
        NSApplication.shared.registerForRemoteNotifications()
        #endif
    }
}

/// Las notificaciones que llegan con la app abierta: se enseñan como un aviso dentro de la app.
public final class DelegadoDeAvisos: NSObject, UNUserNotificationCenterDelegate {
    /// Lo que hay que hacer cuando llega un aviso (recargar la bandeja, por ejemplo).
    public var alLlegar: (@Sendable (String) -> Void)?

    public override init() {
        super.init()
    }

    nonisolated public func userNotificationCenter(
        _ centro: UNUserNotificationCenter,
        willPresent notificacion: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .badge]
    }

    nonisolated public func userNotificationCenter(
        _ centro: UNUserNotificationCenter,
        didReceive respuesta: UNNotificationResponse
    ) async {
        let identificador = respuesta.notification.request.content.userInfo["aviso"] as? String ?? ""
        alLlegar?(identificador)
    }
}
