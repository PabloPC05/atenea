// SPDX-License-Identifier: AGPL-3.0
// La app de Archivos en el Mac: el punto de entrada y la ventana de Ajustes (⌘,).

import AteneaKit
import SwiftUI

@main
struct AppArchivosMac: App {
    @State private var estado = EstadoApp()

    var body: some Scene {
        WindowGroup {
            VistaRaizMac(estado: estado)
                .frame(minWidth: 900, minHeight: 560)
        }
        .defaultSize(width: 1180, height: 740)
        .windowToolbarStyle(.unified)
        .commands {
            SidebarCommands()
        }

        // Los ajustes, en la ventana de Ajustes del Mac: la misma pantalla común y el emparejamiento en una hoja.
        Settings {
            VistaAjustesMac(estado: estado)
        }
    }
}

/// La ventana de Ajustes del Mac: reutiliza `VistaAjustes` y abre `VistaEmparejar` en una hoja.
struct VistaAjustesMac: View {
    @Bindable var estado: EstadoApp
    @State private var emparejando = false

    var body: some View {
        NavigationStack {
            VistaAjustes(estado: estado) { emparejando = true }
        }
        .frame(width: 540, height: 640)
        .sheet(isPresented: $emparejando) {
            VistaEmparejar(estado: estado) { emparejando = false }
                .frame(minWidth: 520, minHeight: 600)
        }
    }
}
