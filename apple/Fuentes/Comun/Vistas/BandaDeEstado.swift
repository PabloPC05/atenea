// SPDX-License-Identifier: AGPL-3.0
// La banda de abajo: lo que la app tiene que decir en cualquier pantalla (las subidas con su progreso, un aviso, que no hay conexión).

import AteneaKit
import SwiftUI

/// La banda que va en la **raíz** de la app: se ve igual con una carpeta abierta, en los recientes o en la papelera.
public struct BandaDeEstado: View {
    @Bindable var estado: EstadoApp

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    /// Si hay algo que enseñar (lo usan las pruebas).
    public var hayAlgoQueDecir: Bool {
        !estado.subidas.isEmpty || estado.aviso != nil || estado.sinConexion
    }

    public var body: some View {
        VStack(spacing: 6) {
            if !estado.subidas.isEmpty {
                VStack(spacing: 8) {
                    ForEach(estado.subidas.prefix(3)) { subida in
                        FilaDeSubida(subida: subida) {
                            Task { await estado.cancelarSubida(subida.id) }
                        }
                    }
                    if estado.subidas.count > 3 {
                        Text("y \(estado.subidas.count - 3) más en la cola")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                .padding(.horizontal, 8)
            }
            if let aviso = estado.aviso {
                BandaDeAviso(texto: aviso.texto, esError: aviso.esError) {
                    estado.cerrarAviso()
                }
            }
            if estado.sinConexion {
                BandaSinConexion(ultima: estado.ultimaActualizacion, pendientes: estado.pendientes)
            }
        }
        .animation(.default, value: estado.aviso?.id)
        .animation(.default, value: estado.subidas.map(\.id))
    }
}
