// SPDX-License-Identifier: AGPL-3.0
// Escribir un correo: nuevo, respuesta o reenvío, con la cuenta que se elija.

import AteneaKit
import SwiftUI

/// La hoja de redactar. No manda nada por su cuenta: se lo pide al estado de la app.
public struct VistaRedactar: View {
    @Bindable var estado: EstadoApp
    @Bindable var borrador: Borrador
    public var alCerrar: () -> Void

    @State private var enviando = false
    @State private var error: String?

    public init(estado: EstadoApp, borrador: Borrador, alCerrar: @escaping () -> Void) {
        self.estado = estado
        self.borrador = borrador
        self.alCerrar = alCerrar
    }

    public var body: some View {
        NavigationStack {
            Form {
                if !estado.cuentas.isEmpty {
                    Picker("Desde", selection: $borrador.cuenta) {
                        ForEach(estado.cuentas) { cuenta in
                            Text(cuenta.correo).tag(cuenta.correo)
                        }
                    }
                }
                TextField("Para", text: $borrador.para)
                    .textContentType(.emailAddress)
                if borrador.mostrarCco {
                    TextField("CC", text: $borrador.cc)
                    TextField("CCO", text: $borrador.cco)
                } else {
                    Button("Añadir CC o CCO") {
                        borrador.mostrarCco = true
                    }
                    .font(.callout)
                }
                TextField("Asunto", text: $borrador.asunto)
                Section("Mensaje") {
                    TextEditor(text: $borrador.texto)
                        .frame(minHeight: 220)
                        .font(.body)
                    if !borrador.citado.isEmpty {
                        Text(borrador.citado)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(4)
                    }
                }
                if let error {
                    Text(error)
                        .font(.callout)
                        .foregroundStyle(.red)
                }
                if !estado.puedeMandar(borrador.envio), let dudoso = estado.envioDudoso {
                    Text("Este mensaje pudo salir y el servidor no lo confirma. Míralo en Enviados antes de mandarlo otra vez\(dudoso.aviso.map { ": \($0)" } ?? ".")")
                        .font(.callout)
                        .foregroundStyle(.orange)
                    // El aviso no deja mandar el mismo borrador a ciegas, pero no puede dejar sin salida: quien lo mira en
                    // Enviados y ve que no salió lo desbloquea desde aquí.
                    Button("Ya lo he mirado: volver a mandarlo") {
                        estado.olvidarEnvioDudoso()
                    }
                    .font(.callout)
                }
            }
            .formStyle(.grouped)
            .navigationTitle(titulo)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar", action: alCerrar)
                        .keyboardShortcut(.cancelAction)
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await mandar() }
                    } label: {
                        if enviando {
                            ProgressView().controlSize(.small)
                        } else {
                            Label("Enviar", systemImage: "paperplane.fill")
                        }
                    }
                    .disabled(enviando || !borrador.estaListo || !estado.puedeEnviar || !estado.puedeMandar(borrador.envio))
                    .keyboardShortcut(.return, modifiers: [.command])
                }
                ToolbarItem {
                    Button {
                        Task {
                            if await estado.guardarBorrador(borrador.envio) { alCerrar() }
                        }
                    } label: {
                        Label("Guardar borrador", systemImage: "tray.and.arrow.down")
                    }
                    .disabled(!borrador.estaListo)
                }
            }
        }
        .frame(minWidth: 520, minHeight: 460)
    }

    private var titulo: String {
        if borrador.enRespuestaA == nil { return "Nuevo correo" }
        return borrador.asunto.lowercased().hasPrefix("rv:") ? "Reenviar" : "Responder"
    }

    private func mandar() async {
        error = nil
        guard estado.puedeEnviar else {
            error = "Este aparato no tiene permiso para enviar."
            return
        }
        guard borrador.estaListo else {
            error = "Hace falta una cuenta y a quién mandarlo."
            return
        }
        enviando = true
        defer { enviando = false }
        if let resultado = await estado.enviar(borrador.envio) {
            _ = resultado
            alCerrar()
        }
    }
}
