// SPDX-License-Identifier: AGPL-3.0
// La app de Correo en el Mac: el punto de entrada.

import AteneaKit
import SwiftUI

#if os(macOS)
import AppKit
#endif

@main
struct AppCorreoMac: App {
    @State private var estado = EstadoApp()
    @NSApplicationDelegateAdaptor(DelegadoMac.self) private var delegado

    var body: some Scene {
        WindowGroup {
            VistaRaizMac(estado: estado)
                .frame(minWidth: 900, minHeight: 560)
                .onReceive(NotificationCenter.default.publisher(for: .llegoTokenDeAvisos)) { nota in
                    guard let token = nota.object as? String else { return }
                    Task { _ = await estado.registrarAvisos(token: token) }
                }
        }
        .defaultSize(width: 1120, height: 700)
        .windowToolbarStyle(.unified)
    }
}

/// Lo del sistema en el Mac: el token de los avisos.
final class DelegadoMac: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notificacion: Notification) {
        NSApp.setActivationPolicy(.regular)
    }

    func application(
        _ aplicacion: NSApplication,
        didRegisterForRemoteNotificationsWithDeviceToken token: Data
    ) {
        NotificationCenter.default.post(name: .llegoTokenDeAvisos, object: AvisosApple.token(de: token))
    }

    func application(
        _ aplicacion: NSApplication,
        didFailToRegisterForRemoteNotificationsWithError error: any Error
    ) {
        #if DEBUG
        print("Atenea · sin token de avisos: \(error.localizedDescription)")
        #endif
    }
}
