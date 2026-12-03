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
        .defaultSize(width: 1180, height: 740)
        .windowToolbarStyle(.unified)
        .commands {
            SidebarCommands()
            ComandosDelCorreo(estado: estado)
        }

        // Cada correo que se redacta, en su ventana: se puede tener uno a medias y seguir leyendo.
        WindowGroup("Redactar", id: VentanaDeRedactar.identificador, for: UUID.self) { $id in
            VentanaDeRedactar(estado: estado, id: id)
        }
        .defaultSize(width: 680, height: 620)
        .windowToolbarStyle(.unifiedCompact)

        // Ajustes, en la ventana de Ajustes del Mac (⌘,).
        Settings {
            NavigationStack {
                VistaAjustes(estado: estado) {
                    estado.pidiendoEmparejar = true
                }
            }
            .frame(width: 540, height: 640)
        }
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
