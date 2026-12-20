// SPDX-License-Identifier: AGPL-3.0
// La barra lateral del Mac: las secciones de Archivos (Mi unidad, Recientes, Destacados, Compartidos y Papelera) y, abajo, la
// cuenta de la instalación, que abre los ajustes y el emparejamiento.

import AteneaKit
import SwiftUI

/// La barra lateral de la ventana.
public struct VistaLateralMac: View {
    @Bindable var estado: EstadoApp
    @Bindable var navegador: NavegadorMac
    public var alAbrirAjustes: () -> Void

    public init(estado: EstadoApp, navegador: NavegadorMac, alAbrirAjustes: @escaping () -> Void) {
        self.estado = estado
        self.navegador = navegador
        self.alAbrirAjustes = alAbrirAjustes
    }

    private var seleccion: Binding<SeccionMac?> {
        Binding(
            get: { navegador.seccion },
            set: { nueva in
                if let nueva, nueva != navegador.seccion { navegador.mostrar(nueva) }
            }
        )
    }

    public var body: some View {
        List(selection: seleccion) {
            Section("Archivos") {
                ForEach([SeccionMac.miUnidad, .recientes, .destacados]) { seccion in
                    Label(seccion.titulo, systemImage: seccion.simbolo)
                        .tag(seccion)
                }
            }
            Section("Compartir") {
                ForEach([SeccionMac.compartidos, .papelera]) { seccion in
                    Label(seccion.titulo, systemImage: seccion.simbolo)
                        .tag(seccion)
                }
            }
        }
        .listStyle(.sidebar)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            cuenta
        }
    }

    private var cuenta: some View {
        VStack(spacing: 0) {
            Divider()
            Button(action: alAbrirAjustes) {
                HStack(spacing: 10) {
                    AvatarDeCuenta(texto: estado.credencial?.servidor.host() ?? "?", tamano: 30)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(estado.credencial?.servidor.host() ?? "Sin emparejar")
                            .font(.subheadline.weight(.medium))
                            .lineLimit(1)
                        Text(estado.credencial == nil ? "Empareja este Mac" : (estado.sinConexion ? "Sin conexión" : "Al día"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "gearshape")
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .help("Cuenta y ajustes")
            .accessibilityLabel("Cuenta y ajustes")
        }
    }
}
