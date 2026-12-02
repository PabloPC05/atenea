// SPDX-License-Identifier: AGPL-3.0
// La app de Archivos en el iPhone: el punto de entrada.

import AteneaKit
import SwiftUI

@main
struct AppArchivosIOS: App {
    @State private var estado = EstadoApp(buzon: BuzonCompartido.delGrupo())

    var body: some Scene {
        WindowGroup {
            VistaRaizIOS(estado: estado)
        }
    }
}
