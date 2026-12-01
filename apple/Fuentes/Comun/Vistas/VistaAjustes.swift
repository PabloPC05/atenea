// SPDX-License-Identifier: AGPL-3.0
// Ajustes: qué instalación, qué permisos, cómo va la copia y qué se le puede pedir.

import AteneaKit
import SwiftUI

/// La pantalla de ajustes: la instalación, el aparato, los permisos y la copia local.
public struct VistaAjustes: View {
    @Bindable var estado: EstadoApp
    /// Abre el emparejamiento (la primera vez, o para cambiar de instalación).
    public var alEmparejar: () -> Void

    @State private var probando = false
    @State private var resultado: String?

    public init(estado: EstadoApp, alEmparejar: @escaping () -> Void) {
        self.estado = estado
        self.alEmparejar = alEmparejar
    }

    public var body: some View {
        Form {
            Section("Instalación") {
                if let credencial = estado.credencial {
                    LabeledContent("Servidor", value: credencial.servidor.absoluteString)
                    LabeledContent("Aparato", value: credencial.nombre)
                    LabeledContent("Permisos", value: credencial.permisos.cadena)
                    LabeledContent("Emparejado", value: FechaCorta.larga(credencial.emparejado))
                } else {
                    Text("Este aparato no está emparejado todavía.")
                        .foregroundStyle(.secondary)
                }
                Button(estado.emparejado ? "Emparejar otra instalación" : "Emparejar este aparato") {
                    alEmparejar()
                }
                if estado.necesitaEmparejar {
                    Text("La instalación ya no reconoce este aparato: empareja otra vez con un código nuevo.")
                        .font(.callout)
                        .foregroundStyle(.orange)
                }
                if estado.emparejado {
                    Button("Desemparejar", role: .destructive) {
                        estado.desemparejar()
                    }
                }
            }

            Section("La conexión") {
                HStack {
                    Label(
                        estado.sinConexion ? "Sin conexión" : "Al día",
                        systemImage: estado.sinConexion ? "wifi.slash" : "checkmark.circle"
                    )
                    Spacer()
                    if let ultima = estado.ultimaActualizacion {
                        Text(FechaCorta.texto(ultima))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                if estado.pendientes > 0 {
                    LabeledContent("Por mandar", value: "\(estado.pendientes) cambios")
                }
                if estado.descartados > 0 {
                    LabeledContent("Apartados", value: "\(estado.descartados) cambios que el servidor no acepta")
                }
                Button {
                    Task { await estado.sincronizarPendientes() }
                } label: {
                    Label("Mandar lo pendiente", systemImage: "arrow.up.circle")
                }
                // Solo se apaga si no hay nada que mandar: que la app se crea sin conexión no puede dejar el botón sin salida.
                .disabled(estado.pendientes == 0)
                Button {
                    Task { await probar() }
                } label: {
                    HStack {
                        Label("Probar la conexión", systemImage: "antenna.radiowaves.left.and.right")
                        if probando { ProgressView().controlSize(.small) }
                    }
                }
                .disabled(probando || !estado.emparejado)
                if let resultado {
                    Text(resultado)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            }

            Section("La copia en este aparato") {
                Text("Lo que llega se guarda aquí, para poder leerlo sin conexión. El servidor manda: si hay diferencias, se queda con lo que diga el servidor.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                if let ultima = estado.ultimaActualizacion {
                    LabeledContent("Última copia", value: FechaCorta.larga(ultima))
                }
            }

            Section("Avisos") {
                Text("Los avisos los manda tu servidor de Atenea a través de Apple. Esta app solo se registra.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Button {
                    Task {
                        let permiso = await AvisosApple.pedirPermiso()
                        if permiso {
                            await MainActor.run { AvisosApple.registrarse() }
                            estado.avisar("Avisos activados.")
                        } else {
                            estado.avisar("No has dado permiso para los avisos.", esError: true)
                        }
                    }
                } label: {
                    Label("Activar los avisos", systemImage: "bell")
                }
            }

            Section {
                Text("Atenea es software libre (AGPL-3.0). Esta app no habla con ningún servicio de correo: todo pasa por tu instalación.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Ajustes")
    }

    private func probar() async {
        guard let cliente = estado.cliente?.cliente else { return }
        probando = true
        defer { probando = false }
        do {
            let salud = try await cliente.salud()
            resultado = salud.ok ? "La puerta contesta (versión \(salud.version ?? "sin decir"))." : "La puerta contesta, pero dice que no está bien."
        } catch let error as ErrorAtenea {
            resultado = "La puerta dice: \(error.mensaje)"
        } catch {
            resultado = "No he podido llegar a la puerta."
        }
    }
}
