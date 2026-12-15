// SPDX-License-Identifier: AGPL-3.0
// Escribir un correo: nuevo, respuesta o reenvío. De, Para con fichas, Cc/Cco, asunto y el texto; debajo, el original plegado y
// los adjuntos que se reenvían. En el iPhone es una hoja; en el Mac, una ventana aparte.

import AteneaKit
import SwiftUI

/// La redacción. No manda nada por su cuenta: se lo pide al estado de la app.
public struct VistaRedactar: View {
    @Bindable var estado: EstadoApp
    @Bindable var borrador: Borrador
    public var alCerrar: () -> Void

    @State private var enviando = false
    @State private var error: String?
    @State private var originalVisible = false
    @FocusState private var foco: Campo?

    enum Campo: Hashable { case para, cc, cco, asunto, texto }

    public init(estado: EstadoApp, borrador: Borrador, alCerrar: @escaping () -> Void) {
        self.estado = estado
        self.borrador = borrador
        self.alCerrar = alCerrar
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if !estado.cuentas.isEmpty {
                        filaDeRemitente
                        Divider()
                    }
                    CampoDeDirecciones(etiqueta: "Para", texto: $borrador.para, foco: $foco, campo: .para) {
                        if !borrador.mostrarCco {
                            Button {
                                withAnimation(.snappy(duration: 0.2)) { borrador.mostrarCco = true }
                                foco = .cc
                            } label: {
                                Text("Cc/Cco")
                                    .font(.subheadline)
                                    .frame(minHeight: 32)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless)
                            .help("Añadir copia o copia oculta")
                        }
                    }
                    Divider()
                    if borrador.mostrarCco {
                        CampoDeDirecciones(etiqueta: "Cc", texto: $borrador.cc, foco: $foco, campo: .cc) { EmptyView() }
                        Divider()
                        CampoDeDirecciones(etiqueta: "Cco", texto: $borrador.cco, foco: $foco, campo: .cco) { EmptyView() }
                        Divider()
                    }
                    TextField("Asunto", text: $borrador.asunto, axis: .vertical)
                        .accessibilityIdentifier("campo-asunto")
                        .textFieldStyle(.plain)
                        .font(.body.weight(.medium))
                        .focused($foco, equals: .asunto)
                        .padding(.vertical, 12)
                        .padding(.horizontal, 16)
                    Divider()
                    cuerpo
                }
                .frame(maxWidth: 760, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(titulo)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { barra }
        }
        #if os(macOS)
        .frame(minWidth: 560, minHeight: 480)
        #endif
        .onAppear {
            foco = borrador.para.isEmpty ? .para : .texto
        }
    }

    // MARK: - Las partes

    private var filaDeRemitente: some View {
        Fila(espacio: 8) {
            Text("De")
                .foregroundStyle(.secondary)
                .frame(minWidth: 36, alignment: .leading)
            Picker("De", selection: $borrador.cuenta) {
                ForEach(estado.cuentas) { cuenta in
                    Text(cuenta.correo).tag(cuenta.correo)
                }
            }
            .labelsHidden()
            .pickerStyle(.menu)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
        .frame(minHeight: 44)
    }

    private var cuerpo: some View {
        VStack(alignment: .leading, spacing: 12) {
            ZStack(alignment: .topLeading) {
                if borrador.texto.isEmpty {
                    Text("Escribe tu mensaje")
                        .foregroundStyle(.tertiary)
                        .padding(.top, 8)
                        .padding(.leading, 5)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
                TextEditor(text: $borrador.texto)
                    .font(.body)
                    .scrollContentBackground(.hidden)
                    .scrollDisabled(true)
                    .focused($foco, equals: .texto)
                    .frame(minHeight: 200)
                    .accessibilityLabel("Mensaje")
                    .accessibilityIdentifier("campo-mensaje")
            }

            if !borrador.adjuntosDelOriginal.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Se reenvían \(borrador.adjuntosDelOriginal.count == 1 ? "1 adjunto" : "\(borrador.adjuntosDelOriginal.count) adjuntos") del original")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    EnFilas(espacio: 6) {
                        ForEach(borrador.adjuntosDelOriginal) { adjunto in
                            FichaDeAdjunto(adjunto: adjunto, conTamano: true) {
                                borrador.adjuntosDelOriginal.removeAll { $0.indice == adjunto.indice }
                            }
                        }
                    }
                }
            }

            if !borrador.citado.isEmpty {
                Button {
                    withAnimation(.snappy(duration: 0.2)) { originalVisible.toggle() }
                } label: {
                    Label(
                        originalVisible ? "Ocultar el mensaje original" : "Mostrar el mensaje original",
                        systemImage: "ellipsis"
                    )
                    .font(.footnote.weight(.medium))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(.quaternary.opacity(0.7), in: Capsule())
                    .frame(minHeight: 32)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
                if originalVisible {
                    Text(borrador.citado)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, 10)
                        .overlay(alignment: .leading) { Rectangle().fill(.separator).frame(width: 2) }
                }
            }

            if let error {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.callout)
                    .foregroundStyle(.red)
            }
            if !estado.puedeMandar(borrador.envio), let dudoso = estado.envioDudoso {
                VStack(alignment: .leading, spacing: 8) {
                    Label(
                        "Este mensaje pudo salir y el servidor no lo confirma. Míralo en Enviados antes de mandarlo otra vez\(dudoso.aviso.map { ": \($0)" } ?? ".")",
                        systemImage: "exclamationmark.triangle.fill"
                    )
                    .font(.callout)
                    .foregroundStyle(.orange)
                    // El aviso no deja mandar el mismo borrador a ciegas, pero no puede dejar sin salida: quien lo mira en
                    // Enviados y ve que no salió lo desbloquea desde aquí.
                    Button("Ya lo he mirado: volver a mandarlo") {
                        estado.olvidarEnvioDudoso()
                    }
                    .font(.callout)
                    .buttonStyle(.bordered)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    @ToolbarContentBuilder
    private var barra: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button(action: alCerrar) {
                Label("Cancelar", systemImage: "xmark")
            }
            .keyboardShortcut(.cancelAction)
            .help("Cerrar sin enviar")
        }
        ToolbarItem(placement: .secondaryAction) {
            Button {
                Task {
                    if await estado.guardarBorrador(borrador.envio) { alCerrar() }
                }
            } label: {
                Label("Guardar borrador", systemImage: "tray.and.arrow.down")
            }
            .disabled(!borrador.estaListo)
        }
        ToolbarItem(placement: .confirmationAction) {
            Button {
                Task { await mandar() }
            } label: {
                if enviando {
                    ProgressView().controlSize(.small)
                } else {
                    Label("Enviar", systemImage: "paperplane.fill")
                }
            }
            .buttonStyle(.glassProminent)
            .disabled(enviando || !borrador.estaListo || !estado.puedeEnviar || !estado.puedeMandar(borrador.envio))
            .keyboardShortcut(.return, modifiers: [.command])
            .help("Enviar (⌘↩)")
            .accessibilityIdentifier("boton-enviar")
        }
    }

    private var titulo: String {
        switch borrador.modo {
        case .reenviar?: return "Reenviar"
        case .responder?: return borrador.aTodos ? "Responder a todos" : "Responder"
        case nil: return "Mensaje nuevo"
        }
    }

    private func mandar() async {
        error = nil
        guard estado.puedeEnviar else {
            error = "Este aparato no tiene permiso para enviar."
            return
        }
        guard borrador.estaListo else {
            error = "Hace falta una cuenta, a quién mandarlo y un asunto."
            return
        }
        enviando = true
        defer { enviando = false }
        if await estado.enviar(borrador.envio) != nil {
            alCerrar()
        }
    }
}

/// Un campo de direcciones con fichas: lo ya escrito se ve como fichas (con su nombre, y se quitan con la ×) y se sigue
/// escribiendo al final. Una coma, un punto y coma o Intro cierran la dirección. El texto del borrador es siempre el de todas,
/// así que lo que está a medio escribir también cuenta al enviar.
struct CampoDeDirecciones<Extra: View>: View {
    var etiqueta: String
    @Binding var texto: String
    var foco: FocusState<VistaRedactar.Campo?>.Binding
    var campo: VistaRedactar.Campo
    @ViewBuilder var extra: () -> Extra

    @State private var fichas: [Direccion] = []
    @State private var escribiendo = ""
    @State private var listo = false

    var body: some View {
        Fila(espacio: 8) {
            Text(etiqueta)
                .foregroundStyle(.secondary)
                .frame(minWidth: 36, alignment: .leading)
            EnFilas(espacio: 6) {
                ForEach(fichas, id: \.self) { direccion in
                    FichaDeDireccion(direccion: direccion) {
                        fichas.removeAll { $0 == direccion }
                        volcar()
                    }
                }
                TextField(fichas.isEmpty ? "Nombre o dirección" : "", text: $escribiendo)
                    .textFieldStyle(.plain)
                    .focused(foco, equals: campo)
                    #if os(iOS)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textContentType(.emailAddress)
                    #endif
                    .frame(minWidth: 90)
                    .onSubmit { cerrarLoEscrito() }
                    .accessibilityLabel(etiqueta)
                    .accessibilityIdentifier("campo-\(etiqueta.lowercased())")
            }
            extra()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(minHeight: 44)
        .onAppear(perform: leer)
        .onChange(of: escribiendo) { _, nuevo in
            if nuevo.contains(",") || nuevo.contains(";") {
                cerrarLoEscrito()
            } else {
                volcar()
            }
        }
        .onChange(of: texto) { _, nuevo in
            // Si alguien cambia el borrador desde fuera, las fichas lo siguen.
            if nuevo != linea { leer() }
        }
    }

    private var linea: String {
        (fichas.map(\.linea) + [escribiendo.trimmingCharacters(in: .whitespaces)])
            .filter { !$0.isEmpty }
            .joined(separator: ", ")
    }

    private func leer() {
        fichas = Direcciones.fichas(texto)
        escribiendo = ""
        listo = true
    }

    private func cerrarLoEscrito() {
        let nuevas = Direcciones.fichas(escribiendo)
        if !nuevas.isEmpty {
            fichas.append(contentsOf: nuevas.filter { !fichas.contains($0) })
            escribiendo = ""
        } else {
            escribiendo = escribiendo.replacingOccurrences(of: ",", with: "").replacingOccurrences(of: ";", with: "")
        }
        volcar()
    }

    private func volcar() {
        guard listo else { return }
        texto = linea
    }
}

/// Una dirección como ficha: el nombre (o la dirección), con la dirección en la ayuda y una × para quitarla.
struct FichaDeDireccion: View {
    var direccion: Direccion
    var alQuitar: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Avatar(nombre: direccion.nombre, direccion: direccion.direccion, tamano: 20)
            Text(direccion.paraVer)
                .font(.subheadline)
                .lineLimit(1)
            Button(action: alQuitar) {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.secondary)
                    .frame(width: 20, height: 20)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Quitar \(direccion.paraVer)")
        }
        .padding(.leading, 2)
        .padding(.trailing, 4)
        .padding(.vertical, 2)
        .background(Color.accentColor.opacity(0.12), in: Capsule())
        .help(direccion.direccion)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(direccion.nombre.isEmpty ? direccion.direccion : "\(direccion.nombre), \(direccion.direccion)")
    }
}

/// Una fila de la redacción: etiqueta y campo en línea o, con la letra de accesibilidad, la etiqueta encima (si no, el campo no
/// cabe y la fila se sale de la pantalla).
struct Fila<Contenido: View>: View {
    var espacio: CGFloat
    @ViewBuilder var contenido: () -> Contenido
    @Environment(\.dynamicTypeSize) private var tamanoDeLetra

    var body: some View {
        let disposicion = tamanoDeLetra.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: espacio))
        disposicion {
            contenido()
        }
    }
}
