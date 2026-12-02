// SPDX-License-Identifier: AGPL-3.0
// Emparejar el aparato con la puerta: el QR o el código de 8 caracteres y la dirección de la instalación (contrato §4.2).

import AteneaKit
import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

/// La primera pantalla de la app: dar el aparato de alta en la instalación.
public struct VistaEmparejar: View {
    @Bindable var estado: EstadoApp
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
                    Text("Atenea corre en tu propio servidor. Para ver tus archivos en este iPhone, abre la web de tu instalación y pide «añadir dispositivo»: te dará un código de 8 caracteres y un QR.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }

                Section("La instalación") {
                    TextField("https://ejemplo.com", text: $servidor)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("Dirección de la instalación")
                }

                Section("El código") {
                    TextField("ABCD-2345", text: $codigo)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.title3.monospaced())
                        .accessibilityLabel("Código de emparejamiento")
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

                Section("Este iPhone") {
                    TextField("Nombre", text: $nombre)
                        .accessibilityLabel("Nombre de este aparato")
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
                            .foregroundStyle(aviso.esError ? Color.red : Color.secondary)
                    }
                }
            }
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
                .accessibilityLabel("Cámara para leer el QR")
            }
            #endif
        }
    }

    private func emparejar() async {
        let direccion = servidor.trimmingCharacters(in: .whitespacesAndNewlines)
        // El QR de la puerta lleva el código y nada más (§4.2): la dirección es la de la pantalla.
        if await estado.emparejar(codigo, nombre: nombre, servidor: URL(string: direccion)) { alTerminar() }
    }
}

/// El nombre que se le da al aparato al emparejarlo.
public enum Aparato {
    @MainActor public static var nombreSugerido: String {
        #if canImport(UIKit)
        UIDevice.current.name
        #else
        "Aparato"
        #endif
    }
}
