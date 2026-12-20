// SPDX-License-Identifier: AGPL-3.0
// Ajustes: qué instalación, qué permisos, cómo va la cola y la copia del aparato.

import AteneaKit
import SwiftUI

/// La pantalla de ajustes.
public struct VistaAjustes: View {
    @Bindable var estado: EstadoApp
    public var alEmparejar: () -> Void

    @State private var probando = false
    @State private var resultado: String?
    @State private var apartados: [CambioPendiente] = []

    public init(estado: EstadoApp, alEmparejar: @escaping () -> Void) {
        self.estado = estado
        self.alEmparejar = alEmparejar
    }

    public var body: some View {
        Form {
            Section {
                VStack(spacing: 10) {
                    AvatarDeCuenta(texto: estado.credencial?.servidor.host() ?? "?", tamano: 72)
                    VStack(spacing: 2) {
                        Text(estado.credencial?.servidor.host() ?? "Sin emparejar")
                            .font(.title2.weight(.semibold))
                            .multilineTextAlignment(.center)
                        if let credencial = estado.credencial {
                            Text(credencial.nombre)
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
                .accessibilityElement(children: .combine)
            }
            .listRowBackground(Color.clear)

            Section("Instalación") {
                if let credencial = estado.credencial {
                    LabeledContent("Servidor", value: credencial.servidor.absoluteString)
                    LabeledContent("Aparato", value: credencial.nombre)
                    LabeledContent("Permisos", value: textoDePermisos(credencial.permisos))
                    LabeledContent("Emparejado", value: FechaCorta.larga(credencial.emparejado))
                } else {
                    Text("Este \(Aparato.nombreDelSitio) no está emparejado todavía.")
                        .foregroundStyle(.secondary)
                }
                if estado.necesitaEmparejar {
                    Label("La instalación ya no reconoce este \(Aparato.nombreDelSitio): empareja otra vez con un código nuevo.", systemImage: "exclamationmark.triangle.fill")
                        .font(.callout)
                        .foregroundStyle(.orange)
                }
                Button(estado.emparejado ? "Emparejar otra instalación" : "Emparejar este \(Aparato.nombreDelSitio)") {
                    alEmparejar()
                }
            }

            Section {
                HStack {
                    Label(estado.sinConexion ? "Sin conexión" : "Al día", systemImage: estado.sinConexion ? "wifi.slash" : "checkmark.circle")
                    Spacer()
                    if let ultima = estado.ultimaActualizacion {
                        Text(FechaCorta.texto(ultima))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                LabeledContent("Por mandar", value: estado.pendientes == 1 ? "1 cambio" : "\(estado.pendientes) cambios")
                Button {
                    Task { await estado.sincronizarPendientes() }
                } label: {
                    Label("Mandar lo pendiente", systemImage: "arrow.up.circle")
                }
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
            } header: {
                Text("La conexión")
            } footer: {
                Text("Lo que haces sin conexión (subir, crear carpetas, mover, renombrar, tirar a la papelera) espera aquí y se manda solo al volver, una sola vez.")
            }

            if !apartados.isEmpty {
                Section {
                    ForEach(apartados) { cambio in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(cambio.accion.capitalized)
                            Text(cambio.ultimoError ?? "")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .swipeActions {
                            Button("Olvidar", role: .destructive) {
                                Task {
                                    await estado.olvidarDescartado(cambio)
                                    apartados = await estado.descartadosEnLaCola()
                                }
                            }
                        }
                    }
                } header: {
                    Text("Apartados")
                } footer: {
                    Text("El servidor no ha aceptado estos cambios después de varios intentos. Desliza para olvidarlos.")
                }
            }

            Section {
                Text("Lo que marcas «Disponible sin conexión» se guarda en este \(Aparato.nombreDelSitio) y se abre sin red. El servidor manda: si un archivo cambia allí, se vuelve a bajar.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                LabeledContent("Guardados sin conexión", value: "\(estado.marcados.count)")
            } header: {
                Text("La copia en este \(Aparato.nombreDelSitio)")
            }

            if estado.emparejado {
                Section {
                    Button("Desemparejar este \(Aparato.nombreDelSitio)", role: .destructive) {
                        estado.desemparejar()
                    }
                } footer: {
                    Text("Atenea es software libre (AGPL-3.0). Esta app solo habla con tu instalación.")
                }
            }
        }
        .navigationTitle("Ajustes")
        .task { apartados = await estado.descartadosEnLaCola() }
    }

    private func textoDePermisos(_ permisos: Permisos) -> String {
        var partes: [String] = []
        if permisos.contains(.leer) { partes.append("ver") }
        if permisos.contains(.enviar) { partes.append("compartir") }
        if permisos.contains(.gestionar) { partes.append("cambiar") }
        return partes.isEmpty ? "ninguno" : partes.joined(separator: ", ")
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
