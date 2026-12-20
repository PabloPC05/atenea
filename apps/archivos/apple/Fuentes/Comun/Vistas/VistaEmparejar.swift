// SPDX-License-Identifier: AGPL-3.0
// Emparejar el aparato con la puerta: el QR o el código de 8 caracteres y la dirección de la instalación (contrato §4.2).

import AteneaKit
import Foundation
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
                    VStack(spacing: 14) {
                        Image(systemName: "folder.fill")
                            .font(.system(size: 40))
                            .foregroundStyle(.white)
                            .frame(width: 76, height: 76)
                            .background(Color.accentColor.gradient, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                            .accessibilityHidden(true)
                        Text("Tus archivos, en este \(Aparato.nombreDelSitio)")
                            .font(.title2.weight(.bold))
                            .multilineTextAlignment(.center)
                        Text(Aparato.textoDeEmparejar)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
                }
                .listRowBackground(Color.clear)

                Section {
                    TextField("https://ejemplo.com", text: $servidor)
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                        .accessibilityLabel("Dirección de la instalación")
                } header: {
                    Text("Dirección de la instalación")
                }

                Section {
                    TextField("ABCD-2345", text: $codigo)
                        #if os(iOS)
                        .textInputAutocapitalization(.characters)
                        #endif
                        .autocorrectionDisabled()
                        .font(.title3.monospaced())
                        .submitLabel(.go)
                        .onSubmit { if !codigo.isEmpty { Task { await emparejar() } } }
                        .accessibilityLabel("Código de emparejamiento")
                    #if os(iOS)
                    Button {
                        escaneando = true
                    } label: {
                        Label("Escanear el QR", systemImage: "qrcode.viewfinder")
                    }
                    #endif
                } header: {
                    Text("Código")
                } footer: {
                    if let aviso = estado.aviso, aviso.esError {
                        Label(aviso.texto, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.red)
                    } else {
                        Text("Vale una sola vez y caduca a los cinco minutos.")
                    }
                }

                Section("Nombre de este \(Aparato.nombreDelSitio)") {
                    TextField("Nombre", text: $nombre)
                        .accessibilityLabel("Nombre de este aparato")
                }

            }
            // El único botón destacado de la pantalla, abajo y siempre a la vista (sube con el teclado; lo de debajo se difumina).
            .safeAreaBar(edge: .bottom) {
                Button {
                    Task { await emparejar() }
                } label: {
                    HStack(spacing: 8) {
                        if estado.cargando { ProgressView().tint(.white) }
                        Text("Emparejar")
                    }
                    .frame(maxWidth: .infinity, minHeight: 30)
                }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
                .disabled(estado.cargando || codigo.isEmpty)
                .accessibilityLabel("Emparejar")
                .padding(.horizontal, 20)
                .padding(.vertical, 8)
            }
            .navigationTitle("Emparejar")
            .tituloCompacto()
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

/// El nombre que se le da al aparato al emparejarlo y cómo se llama en los textos.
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

    /// Cómo se llama esta clase de aparato en los textos de las pantallas compartidas.
    public static var nombreDelSitio: String {
        #if os(iOS)
        "iPhone"
        #elseif os(macOS)
        "Mac"
        #else
        "aparato"
        #endif
    }

    /// Cómo se pide el código según lo que se puede hacer en cada aparato (en el Mac no hay cámara para el QR).
    public static var textoDeEmparejar: String {
        #if os(iOS)
        "Atenea corre en tu propio servidor. Abre su web, pide «añadir dispositivo» y escribe aquí la dirección y el código que te dé (o escanea su QR)."
        #else
        "Atenea corre en tu propio servidor. Abre su web, pide «añadir dispositivo» y escribe aquí la dirección y el código de 8 caracteres que te dé."
        #endif
    }
}
