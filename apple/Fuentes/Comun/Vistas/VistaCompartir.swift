// SPDX-License-Identifier: AGPL-3.0
// Compartir con enlace (API §5.3): con caducidad, de un solo uso o de varios, y revocable. Y la lista de todos los enlaces.

import AteneaKit
import SwiftUI

/// Las caducidades que se ofrecen (el servidor acepta de un minuto a 30 días).
public enum Caducidad: Int, CaseIterable, Identifiable, Sendable {
    case unaHora = 3600
    case unDia = 86400
    case sieteDias = 604_800
    case treintaDias = 2_592_000

    public var id: Int { rawValue }

    public var titulo: String {
        switch self {
        case .unaHora: return "1 hora"
        case .unDia: return "1 día"
        case .sieteDias: return "7 días"
        case .treintaDias: return "30 días"
        }
    }
}

/// Crear un enlace para un documento y ver (y revocar) los que ya tiene.
public struct VistaCompartirEnlace: View {
    @Bindable var estado: EstadoApp
    public var elemento: Elemento

    @Environment(\.dismiss) private var cerrar
    @State private var caducidad: Caducidad = .sieteDias
    @State private var unSoloUso = true
    @State private var usos = 5
    @State private var creando = false
    @State private var creado: Enlace?
    @State private var idDocumento: String?

    public init(estado: EstadoApp, elemento: Elemento) {
        self.estado = estado
        self.elemento = elemento
    }

    public var body: some View {
        NavigationStack {
            Form {
                Section {
                    Label(elemento.titulo, systemImage: TipoVisual.simbolo(elemento))
                        .font(.headline)
                }
                if let creado, let texto = creado.url, let url = URL(string: texto) {
                    Section {
                        Text(texto)
                            .font(.callout.monospaced())
                            .textSelection(.enabled)
                            .accessibilityLabel("Enlace creado")
                        Button {
                            Portapapeles.copiar(texto)
                            estado.avisar("Enlace copiado.")
                        } label: { Label("Copiar el enlace", systemImage: "doc.on.doc") }
                        ShareLink(item: url, subject: Text(elemento.titulo)) {
                            Label("Mandar el enlace…", systemImage: "square.and.arrow.up")
                        }
                    } header: {
                        Text("Enlace listo")
                    } footer: {
                        Text("Este enlace solo se enseña ahora: el servidor no lo guarda. \(resumen(creado))")
                    }
                } else {
                    Section {
                        Picker("Caduca en", selection: $caducidad) {
                            ForEach(Caducidad.allCases) { Text($0.titulo).tag($0) }
                        }
                        Toggle("Un solo uso", isOn: $unSoloUso)
                        if !unSoloUso {
                            Stepper("Se puede usar \(usos) veces", value: $usos, in: 2 ... 1000)
                        }
                    } footer: {
                        Text("Quien tenga el enlace podrá descargar el archivo sin cuenta hasta que caduque, se gaste o lo revoques.")
                    }
                    Section {
                        Button {
                            Task { await crear() }
                        } label: {
                            HStack {
                                Label("Crear el enlace", systemImage: "link.badge.plus")
                                if creando { ProgressView().controlSize(.small) }
                            }
                        }
                        .disabled(creando)
                    }
                }

                let suyos = estado.enlaces.filter { $0.documento != nil && $0.documento == (idDocumento ?? elemento.idDocumento) }
                if !suyos.isEmpty {
                    Section("Enlaces de este archivo") {
                        ForEach(suyos) { enlace in
                            FilaDeEnlace(enlace: enlace, mostrarRuta: false)
                                .swipeActions {
                                    if enlace.revocado == nil {
                                        Button("Revocar", role: .destructive) {
                                            Task { await estado.revocar(enlace) }
                                        }
                                    }
                                }
                                .accessibilityAction(named: "Revocar") { Task { await estado.revocar(enlace) } }
                        }
                    }
                }
            }
            .navigationTitle("Compartir")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Hecho") { cerrar() }
                }
            }
            .task {
                idDocumento = try? await estado.idDe(elemento)
                await estado.cargarEnlaces()
            }
        }
    }

    private func crear() async {
        creando = true
        defer { creando = false }
        creado = await estado.compartir(elemento, caduca: caducidad.rawValue, usos: unSoloUso ? 1 : usos)
    }

    private func resumen(_ enlace: Enlace) -> String {
        let usos = enlace.usos == 1 ? "Vale una sola vez" : "Vale \(enlace.usos) veces"
        guard let caduca = enlace.caduca else { return usos + "." }
        return "\(usos) y caduca el \(FechaCorta.larga(caduca))."
    }
}

/// Una fila de un enlace: a qué apunta, su estado y cuándo caduca.
public struct FilaDeEnlace: View {
    public var enlace: Enlace
    public var mostrarRuta: Bool

    public init(enlace: Enlace, mostrarRuta: Bool = true) {
        self.enlace = enlace
        self.mostrarRuta = mostrarRuta
    }

    public var body: some View {
        HStack(spacing: 12) {
            Image(systemName: enlace.tipo == "subida" ? "tray.and.arrow.down" : "link")
                .foregroundStyle(enlace.vivo && enlace.revocado == nil ? Color.accentColor : Color.secondary)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                if mostrarRuta {
                    Text(RutaArchivos.nombre(enlace.ruta ?? enlace.id))
                        .lineLimit(1)
                }
                Text(detalle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Text(enlace.estadoLegible)
                .font(.caption.weight(.medium))
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background((enlace.vivo && enlace.revocado == nil ? Color.green : Color.gray).opacity(0.15), in: Capsule())
        }
        .accessibilityElement(children: .combine)
    }

    private var detalle: String {
        var partes: [String] = []
        partes.append(enlace.usos == 1 ? "Un solo uso" : "\(enlace.usosHechos) de \(enlace.usos) usos")
        if let caduca = enlace.caduca { partes.append("caduca \(FechaCorta.texto(caduca))") }
        return partes.joined(separator: " · ")
    }
}

/// Todos los enlaces que ha creado este aparato, para revocarlos.
public struct VistaEnlaces: View {
    @Bindable var estado: EstadoApp

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        List {
            ForEach(estado.enlaces) { enlace in
                FilaDeEnlace(enlace: enlace)
                    .swipeActions {
                        if enlace.revocado == nil {
                            Button("Revocar", role: .destructive) { Task { await estado.revocar(enlace) } }
                        }
                    }
                    .contextMenu {
                        if enlace.revocado == nil {
                            Button(role: .destructive) { Task { await estado.revocar(enlace) } } label: {
                                Label("Revocar", systemImage: "link.badge.minus")
                            }
                        }
                    }
                    .accessibilityAction(named: "Revocar") { Task { await estado.revocar(enlace) } }
            }
        }
        .overlay {
            if estado.enlaces.isEmpty {
                VistaVacia(
                    simbolo: "link",
                    titulo: estado.puedeCompartir ? "Sin enlaces" : "Sin permiso para compartir",
                    detalle: estado.puedeCompartir
                        ? "Los enlaces que crees para compartir archivos salen aquí, con su caducidad y sus usos."
                        : "Este iPhone puede ver tus archivos, pero no compartirlos: el dueño eligió sus permisos al emparejarlo."
                )
            }
        }
        .navigationTitle("Enlaces")
        .refreshable { await estado.cargarEnlaces() }
        .task { await estado.cargarEnlaces() }
    }
}
