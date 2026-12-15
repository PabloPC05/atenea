// SPDX-License-Identifier: AGPL-3.0
// La app de Correo en el iPhone: el punto de entrada y lo que tiene que ver con el sistema.

import AteneaKit
import SwiftUI
import UserNotifications

#if os(iOS)
import UIKit
#endif

@main
struct AppCorreoIOS: App {
    @State private var estado = EstadoApp()
    @UIApplicationDelegateAdaptor(DelegadoIOS.self) private var delegado

    var body: some Scene {
        WindowGroup {
            VistaRaizIOS(estado: estado)
                .onReceive(NotificationCenter.default.publisher(for: .llegoTokenDeAvisos)) { nota in
                    guard let token = nota.object as? String else { return }
                    Task { _ = await estado.registrarAvisos(token: token) }
                }
        }
    }
}

/// Lo del sistema: el token de los avisos y cómo se enseñan con la app abierta.
final class DelegadoIOS: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ aplicacion: UIApplication,
        didFinishLaunchingWithOptions opciones: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ aplicacion: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        NotificationCenter.default.post(name: .llegoTokenDeAvisos, object: AvisosApple.token(de: token))
    }

    func application(_ aplicacion: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        // Sin firma ni permisos, el simulador no da token: no es un fallo de la app.
        #if DEBUG
        print("Atenea · sin token de avisos: \(error.localizedDescription)")
        #endif
    }

    nonisolated func userNotificationCenter(
        _ centro: UNUserNotificationCenter,
        willPresent notificacion: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .badge]
    }
}
