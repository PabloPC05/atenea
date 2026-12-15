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
    /// El error de emparejar, pegado al código y quieto hasta que se cambie (el aviso de abajo se va solo y lo tapa el teclado).
    @State private var error: String?
    @FocusState private var campo: CampoDeEmparejar?

    enum CampoDeEmparejar: Hashable { case servidor, codigo, nombre }

    public init(estado: EstadoApp, alTerminar: @escaping () -> Void) {
        self.estado = estado
        self.alTerminar = alTerminar
    }

    public var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(spacing: 12) {
                        Image(systemName: "envelope.badge.shield.half.filled")
                            .font(.system(size: 52, weight: .regular))
                            .foregroundStyle(Color.accentColor)
                            .symbolRenderingMode(.hierarchical)
                            .accessibilityHidden(true)
                        Text("Conecta tu correo")
                            .font(.title2.weight(.semibold))
                            .multilineTextAlignment(.center)
                        Text("Atenea corre en tu propio servidor. En la web de tu instalación, pide «Añadir dispositivo»: te dará un código de 8 caracteres y su QR.")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .listRowBackground(Color.clear)
                }

                Section {
                    TextField("https://ejemplo.com", text: $servidor)
                        .focused($campo, equals: .servidor)
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .textContentType(.URL)
                        #endif
                        .accessibilityLabel("Dirección de la instalación")
                } header: {
                    Text("Tu instalación")
                }

                Section {
                    TextField("ABCD-2345", text: $codigo)
                        .focused($campo, equals: .codigo)
                        #if os(iOS)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .textContentType(.oneTimeCode)
                        #endif
                        // El ejemplo, en la letra de siempre: en monoespaciada grande parecía un código ya escrito.
                        .font(codigo.isEmpty ? .body : .title3.monospaced())
                        .accessibilityLabel("Código de emparejamiento")
                        .onChange(of: codigo) { _, _ in error = nil }
                    #if os(iOS)
                    Button {
                        escaneando = true
                    } label: {
                        Label("Escanear el QR", systemImage: "qrcode.viewfinder")
                    }
                    #endif
                } header: {
                    Text("El código")
                } footer: {
                    if let error {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.red)
                            .accessibilityLabel("Error: \(error)")
                    } else {
                        Text("Vale una sola vez y caduca a los cinco minutos.")
                    }
                }

                Section("Nombre de este aparato") {
                    TextField("Nombre", text: $nombre)
                        .focused($campo, equals: .nombre)
                        .accessibilityLabel("Nombre de este aparato")
                }

                Section {
                    Button {
                        Task { await emparejar() }
                    } label: {
                        HStack(spacing: 8) {
                            if estado.cargando { ProgressView().controlSize(.small) }
                            Text(estado.cargando ? "Emparejando…" : "Emparejar")
                                .font(.body.weight(.semibold))
                        }
                        .frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.glassProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)
                    .disabled(estado.cargando || codigo.isEmpty)
                    .keyboardShortcut(.defaultAction)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Emparejar")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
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
        campo = nil
        error = nil
        let direccion = servidor.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = URL(string: direccion)
        // El QR de la puerta lleva el código y nada más (§4.2): lo que se lee del escáner o se escribe vale tal cual, y la
        // dirección es la de la pantalla. Si lo pegado fuera un QR de una puerta de antes (`atenea://…`), `Invitacion` saca de
        // ahí el código y su servidor.
        let bien = await estado.emparejar(codigo, nombre: nombre, servidor: url)
        if bien {
            alTerminar()
        } else if let aviso = estado.aviso, aviso.esError {
            error = aviso.texto
            estado.cerrarAviso()
        }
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
