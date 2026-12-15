// SPDX-License-Identifier: AGPL-3.0
// Compartir con enlace (API §5.3): con caducidad, de un solo uso o de varios, y revocable. Y «Compartidos»: todos los enlaces.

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

/// La hoja de compartir: crear un enlace para un documento y ver (y revocar) los que ya tiene.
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
                    HStack(spacing: 12) {
                        IconoDeElemento(elemento: elemento, tamano: 34)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(elemento.titulo)
                                .font(.headline)
                                .lineLimit(2)
                            Text("Cualquiera con el enlace podrá descargarlo, sin cuenta.")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))

                if let creado, let texto = creado.url, let url = URL(string: texto) {
                    Section {
                        Text(texto)
                            .font(.callout.monospaced())
                            .textSelection(.enabled)
                            .accessibilityLabel("Enlace creado")
                        HStack(spacing: 12) {
                            Button {
                                Portapapeles.copiar(texto)
                                estado.avisar("Enlace copiado.")
                            } label: {
                                Label("Copiar", systemImage: "doc.on.doc").frame(maxWidth: .infinity)
                            }
                            .accessibilityLabel("Copiar el enlace")
                            ShareLink(item: url, subject: Text(elemento.titulo)) {
                                Label("Mandar…", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                            }
                            .accessibilityLabel("Mandar el enlace…")
                        }
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .controlSize(.large)
                    } header: {
                        Label("Enlace listo", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(.green)
                    } footer: {
                        Text("Este enlace solo se enseña ahora: el servidor no lo guarda. \(resumen(creado))")
                    }
                } else {
                    Section {
                        Picker("Caduca en", selection: $caducidad) {
                            ForEach(Caducidad.allCases) { Text($0.titulo).tag($0) }
                        }
                        Toggle("Un solo uso", isOn: $unSoloUso.animation())
                        if !unSoloUso {
                            Stepper("Se puede usar \(usos) veces", value: $usos, in: 2 ... 1000)
                        }
                    } header: {
                        Text("El enlace")
                    } footer: {
                        Text("Vale hasta que caduque, se gaste o lo revoques.")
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
            .safeAreaBar(edge: .bottom) {
                if creado == nil {
                    Button {
                        Task { await crear() }
                    } label: {
                        HStack(spacing: 8) {
                            if creando { ProgressView().tint(.white) }
                            Text(creando ? "Creando el enlace…" : "Crear el enlace")
                        }
                        .frame(maxWidth: .infinity, minHeight: 32)
                    }
                    .buttonStyle(.glassProminent)
                    .controlSize(.large)
                    .disabled(creando)
                    .padding(.horizontal, 20)
                    .padding(.bottom, 8)
                }
            }
            .navigationTitle("Compartir")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if creado == nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancelar") { cerrar() }
                    }
                } else {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Hecho") { cerrar() }
                    }
                }
            }
            .task {
                idDocumento = try? await estado.idDe(elemento)
                await estado.cargarEnlaces()
            }
        }
        .presentationDragIndicator(.visible)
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

/// Una fila de un enlace: a qué apunta (con el icono de su tipo), cuándo caduca y cuántas veces se ha usado, y su estado (con
/// símbolo y texto, no solo color).
public struct FilaDeEnlace: View {
    public var enlace: Enlace
    public var mostrarRuta: Bool

    public init(enlace: Enlace, mostrarRuta: Bool = true) {
        self.enlace = enlace
        self.mostrarRuta = mostrarRuta
    }

    private var activo: Bool { enlace.vivo && enlace.revocado == nil }

    public var body: some View {
        HStack(spacing: 14) {
            if mostrarRuta {
                let ruta = enlace.ruta ?? enlace.id
                IconoDeElemento(elemento: Elemento(tipo: enlace.tipo == "subida" ? "carpeta" : "archivo", titulo: RutaArchivos.nombre(ruta), ruta: ruta),
                                tamano: 30)
            }
            VStack(alignment: .leading, spacing: 3) {
                if mostrarRuta {
                    Text(RutaArchivos.nombre(enlace.ruta ?? enlace.id))
                        .lineLimit(2)
                        .truncationMode(.middle)
                }
                // El estado con su símbolo y su palabra (no solo el color), y luego los usos y la caducidad.
                (Text(Image(systemName: activo ? "link" : "link.badge.minus")) + Text(" \(enlace.estadoLegible)"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(activo ? Color.green : Color.secondary)
                    + Text(" · \(detalle)")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    private var detalle: String {
        var partes: [String] = []
        if enlace.tipo == "subida" { partes.append("Para subir") }
        partes.append(enlace.usos == 1 ? "Un solo uso" : "\(enlace.usosHechos) de \(enlace.usos) usos")
        if let caduca = enlace.caduca { partes.append("caduca \(FechaCorta.texto(caduca))") }
        return partes.joined(separator: " · ")
    }
}

/// «Compartidos»: los enlaces que ha creado este aparato, para ver cómo van y revocarlos.
public struct VistaEnlaces: View {
    @Bindable var estado: EstadoApp

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        List {
            ForEach(estado.enlaces) { enlace in
                HStack(spacing: 0) {
                    FilaDeEnlace(enlace: enlace)
                    if enlace.revocado == nil {
                        Menu {
                            Button(role: .destructive) { Task { await estado.revocar(enlace) } } label: {
                                Label("Revocar", systemImage: "link.badge.minus")
                            }
                        } label: {
                            Image(systemName: "ellipsis")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Más acciones del enlace")
                    } else {
                        Color.clear.frame(width: 44, height: 44)
                    }
                }
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 6))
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
        .listStyle(.plain)
        .overlay {
            if estado.enlaces.isEmpty {
                VistaVacia(
                    simbolo: "person.2",
                    titulo: estado.puedeCompartir ? "Nada compartido" : "Sin permiso para compartir",
                    detalle: estado.puedeCompartir
                        ? "Toca «⋯» en un archivo y elige «Compartir»: los enlaces salen aquí, con su caducidad y sus usos."
                        : "Este iPhone puede ver tus archivos, pero no compartirlos: el dueño eligió sus permisos al emparejarlo."
                )
            }
        }
        .navigationTitle("Compartidos")
        .modifier(BuscadorDeArchivos(estado: estado, carpeta: "", siempreVisible: true))
        .refreshable { await estado.cargarEnlaces() }
        .task { await estado.cargarEnlaces() }
    }
}
