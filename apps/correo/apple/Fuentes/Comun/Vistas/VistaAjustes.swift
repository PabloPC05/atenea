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

    @State private var confirmandoDesemparejar = false

    public var body: some View {
        Form {
            Section {
                if let credencial = estado.credencial {
                    HStack(spacing: 14) {
                        Image(systemName: Self.simboloDelAparato)
                            .font(.title)
                            .foregroundStyle(.white)
                            .frame(width: 52, height: 52)
                            .background(Color.accentColor.gradient, in: Circle())
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(credencial.nombre)
                                .font(.headline)
                            Text(credencial.servidor.host() ?? credencial.servidor.absoluteString)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(.vertical, 4)
                    LabeledContent("Instalación", value: credencial.servidor.absoluteString)
                    LabeledContent("Puede", value: Self.permisosEnCristiano(credencial.permisos.cadena))
                    LabeledContent("Emparejado", value: FechaCorta.larga(credencial.emparejado))
                } else {
                    Label("Este aparato no está emparejado todavía.", systemImage: "link.badge.plus")
                        .foregroundStyle(.secondary)
                }
                if estado.necesitaEmparejar {
                    Label("La instalación ya no reconoce este aparato: empareja otra vez con un código nuevo.",
                          systemImage: "exclamationmark.triangle.fill")
                        .font(.callout)
                        .foregroundStyle(.orange)
                }
                Button(estado.emparejado ? "Emparejar con otra instalación" : "Emparejar este aparato") {
                    alEmparejar()
                }
            } header: {
                Text("Este aparato")
            }

            Section("Conexión") {
                LabeledContent {
                    if let ultima = estado.ultimaActualizacion {
                        Text(FechaCorta.texto(ultima))
                            .monospacedDigit()
                    }
                } label: {
                    Label {
                        Text(estado.sinConexion ? "Sin conexión" : "Al día")
                    } icon: {
                        Image(systemName: estado.sinConexion ? "wifi.slash" : "checkmark.circle.fill")
                            .foregroundStyle(estado.sinConexion ? Color.orange : Color.green)
                    }
                }
                if estado.pendientes > 0 {
                    LabeledContent("Por mandar", value: estado.pendientes == 1 ? "1 cambio" : "\(estado.pendientes) cambios")
                }
                if estado.descartados > 0 {
                    LabeledContent("Apartados", value: "\(estado.descartados) que el servidor no acepta")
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
                        if probando {
                            Spacer()
                            ProgressView().controlSize(.small)
                        }
                    }
                }
                .disabled(probando || !estado.emparejado)
                if let resultado {
                    Text(resultado)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            }

            Section {
                if let ultima = estado.ultimaActualizacion {
                    LabeledContent("Última copia", value: FechaCorta.larga(ultima))
                }
            } header: {
                Text("Copia en este aparato")
            } footer: {
                Text("Lo que llega se guarda aquí para poder leerlo sin conexión. Si hay diferencias, manda lo que diga tu servidor.")
            }

            Section {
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
                    Label("Activar los avisos", systemImage: "bell.badge")
                }
            } header: {
                Text("Avisos")
            } footer: {
                Text("Los avisos los manda tu servidor de Atenea a través de Apple. Esta app solo se registra.")
            }

            if estado.emparejado {
                Section {
                    Button("Desemparejar este aparato", role: .destructive) {
                        confirmandoDesemparejar = true
                    }
                    .foregroundStyle(.red)
                } footer: {
                    Text("Atenea es software libre (AGPL-3.0). Esta app no habla con ningún servicio de correo: todo pasa por tu instalación.")
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Ajustes")
        .confirmationDialog(
            "¿Desemparejar este aparato?",
            isPresented: $confirmandoDesemparejar,
            titleVisibility: .visible
        ) {
            Button("Desemparejar", role: .destructive) {
                estado.desemparejar()
            }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("Se borra su clave de este aparato. Para volver a usarlo hará falta un código nuevo de tu instalación.")
        }
    }

    /// «leer,enviar,gestionar» → «Leer, enviar y gestionar».
    static func permisosEnCristiano(_ cadena: String) -> String {
        let partes = cadena.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard !partes.isEmpty else { return "Nada" }
        let frase = partes.count == 1 ? partes[0] : partes.dropLast().joined(separator: ", ") + " y " + partes.last!
        return frase.prefix(1).uppercased() + frase.dropFirst()
    }

    #if os(macOS)
    static let simboloDelAparato = "laptopcomputer"
    #else
    static let simboloDelAparato = "iphone"
    #endif

    private func probar() async {
        guard let cliente = estado.cliente?.cliente else { return }
        probando = true
        defer { probando = false }
        do {
            let salud = try await cliente.salud()
            resultado = salud.ok
                ? "Tu servidor contesta y está bien\(salud.version.map { " (versión \($0))" } ?? "")."
                : "Tu servidor contesta, pero dice que algo no va bien."
        } catch let error as ErrorAtenea {
            resultado = "Tu servidor dice: \(error.mensaje)"
        } catch {
            resultado = "No he podido llegar a tu servidor."
        }
    }
}
