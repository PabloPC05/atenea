// SPDX-License-Identifier: AGPL-3.0
// La banda de abajo: lo que la app tiene que decir en cualquier pantalla (la tarjeta de subidas con su progreso, un aviso, que no hay
// conexión), en cristal y encima de la barra de pestañas.

import AteneaKit
import SwiftUI

/// La banda que va en la **raíz** de la app: se ve igual con una carpeta abierta, en los recientes o en la papelera.
public struct BandaDeEstado: View {
    @Bindable var estado: EstadoApp
    @Environment(\.accessibilityReduceMotion) private var reducir

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    /// Si hay algo que enseñar (lo usan las pruebas).
    public var hayAlgoQueDecir: Bool {
        !estado.subidas.isEmpty || estado.aviso != nil || estado.sinConexion
    }

    public var body: some View {
        VStack(spacing: 8) {
            if !estado.subidas.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text(tituloDeSubidas)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.isHeader)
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
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .glassEffect(.regular, in: .rect(cornerRadius: 22))
                .padding(.horizontal, 12)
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
        .padding(.bottom, 4)
        .animation(reducir ? nil : .spring(duration: 0.25), value: estado.aviso?.id)
        .animation(reducir ? nil : .spring(duration: 0.25), value: estado.subidas.map(\.id))
    }

    private var tituloDeSubidas: String {
        let enCurso = estado.subidas.filter { $0.fase != .hecha }.count
        if enCurso == 0 { return estado.subidas.count == 1 ? "1 subida terminada" : "\(estado.subidas.count) subidas terminadas" }
        return enCurso == 1 ? "Subiendo 1 archivo" : "Subiendo \(enCurso) archivos"
    }
}
