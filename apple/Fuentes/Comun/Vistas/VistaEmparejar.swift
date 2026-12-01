// SPDX-License-Identifier: AGPL-3.0
// Emparejar el aparato con la puerta: el QR o el código de 8 caracteres (contrato §4.2).

import AteneaKit
import SwiftUI

#if os(iOS)
import UIKit
#endif

/// La primera pantalla de la app: dar el aparato de alta en la instalación.
public struct VistaEmparejar: View {
    @Bindable var estado: EstadoApp
    /// Se llama cuando ya está emparejado.
    public var alTerminar: () -> Void

    @State private var servidor = ""
    @State private var codigo = ""
    @State private var nombre = Aparato.nombreSugerido
    @State private var escaneando = false

    public init(estado: EstadoApp, alTerminar: @escaping () -> Void) {
        self.estado = estado
        self.alTerminar = alTerminar
    }

    public var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Atenea corre en tu propio servidor. Para usar el correo en este aparato, abre la web de tu instalación y pide «añadir dispositivo»: te dará un código de 8 caracteres (o un QR).")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }

                Section("La instalación") {
                    TextField("https://ejemplo.com", text: $servidor)
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        #endif
                }

                Section("El código") {
                    TextField("ABCD-2345", text: $codigo)
                        #if os(iOS)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        #endif
                        .font(.title3.monospaced())
                    #if os(iOS)
                    Button {
                        escaneando = true
                    } label: {
                        Label("Escanear el QR", systemImage: "qrcode.viewfinder")
                    }
                    #endif
                    Text("El código vale una sola vez y caduca a los cinco minutos.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section("Este aparato") {
                    TextField("Nombre", text: $nombre)
                }

                Section {
                    Button {
                        Task { await emparejar() }
                    } label: {
                        HStack {
                            Label("Emparejar", systemImage: "link.badge.plus")
                            if estado.cargando { ProgressView().controlSize(.small) }
                        }
                    }
                    .disabled(estado.cargando || codigo.isEmpty)
                }

                if let aviso = estado.aviso {
                    Section {
                        Text(aviso.texto)
                            .font(.callout)
                            .foregroundStyle(aviso.esError ? .red : .secondary)
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Emparejar")
            #if os(iOS)
            .sheet(isPresented: $escaneando) {
                LectorQR { texto in
                    escaneando = false
                    codigo = texto
                    if servidor.isEmpty, let invitacion = Invitacion(texto: texto), let suyo = invitacion.servidor {
                        servidor = suyo.absoluteString
                    }
                }
                .ignoresSafeArea()
            }
            #endif
        }
    }

    private func emparejar() async {
        let direccion = servidor.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = URL(string: direccion)
        let invitacion: String
        if let url, let codigoPuro = CodigoEmparejamiento(codigo) {
            // Sin el servidor escrito, el texto se compone como lo daría el QR.
            invitacion = "\(url.absoluteString)/emparejar?codigo=\(codigoPuro.valor)"
        } else {
            invitacion = codigo
        }
        let bien = await estado.emparejar(invitacion, nombre: nombre, servidor: url)
        if bien { alTerminar() }
    }
}

/// El nombre que se le da al aparato al emparejarlo.
public enum Aparato {
    @MainActor public static var nombreSugerido: String {
        #if os(iOS)
        UIDevice.current.name
        #elseif os(macOS)
        Host.current().localizedName ?? "Mac"
        #else
        "Aparato"
        #endif
    }
}
