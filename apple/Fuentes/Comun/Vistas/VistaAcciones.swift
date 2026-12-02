// SPDX-License-Identifier: AGPL-3.0
// Lo que se puede hacer con un archivo o una carpeta, en un solo sitio: el menú contextual, las acciones de VoiceOver, las de
// deslizar, la hoja de información y las hojas de renombrar, mover, copiar y compartir.
//
// La HIG pide que lo del menú contextual esté también en la interfaz principal: está en la hoja de información (`VistaDetalle`), que se
// abre desde el menú y desde la acción de deslizar «Más».

import AteneaKit
import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

/// Una acción que pide una hoja o un diálogo.
public enum AccionPedida: Identifiable, Hashable {
    case renombrar(Elemento)
    case mover(Elemento)
    case copiar(Elemento)
    case compartir(Elemento)
    case detalle(Elemento)
    case tirar(Elemento)

    public var id: String {
        switch self {
        case let .renombrar(e): return "renombrar:\(e.ruta)"
        case let .mover(e): return "mover:\(e.ruta)"
        case let .copiar(e): return "copiar:\(e.ruta)"
        case let .compartir(e): return "compartir:\(e.ruta)"
        case let .detalle(e): return "detalle:\(e.ruta)"
        case let .tirar(e): return "tirar:\(e.ruta)"
        }
    }
}

/// Copia un texto al portapapeles.
@MainActor
public enum Portapapeles {
    public static func copiar(_ texto: String) {
        #if canImport(UIKit)
        UIPasteboard.general.string = texto
        #endif
    }
}

/// El menú de un elemento: lo de uso frecuente arriba, lo que cambia en medio y la papelera la última (y en rojo).
public struct MenuDeAcciones: View {
    @Bindable var estado: EstadoApp
    public var elemento: Elemento
    public var pedir: (AccionPedida) -> Void

    public init(estado: EstadoApp, elemento: Elemento, pedir: @escaping (AccionPedida) -> Void) {
        self.estado = estado
        self.elemento = elemento
        self.pedir = pedir
    }

    public var body: some View {
        Section {
            if !elemento.esCarpeta && estado.puedeCompartir {
                Button { pedir(.compartir(elemento)) } label: { Label("Compartir con enlace", systemImage: "link") }
            }
            if !elemento.esCarpeta {
                Button {
                    Task { if let cita = await estado.cita(de: elemento) { Portapapeles.copiar(cita); estado.avisar("Cita copiada: \(cita)") } }
                } label: { Label("Copiar la cita", systemImage: "quote.bubble") }
                Button {
                    Task { await estado.marcarSinConexion(elemento, !estado.estaMarcado(elemento)) }
                } label: {
                    estado.estaMarcado(elemento)
                        ? Label("Quitar de sin conexión", systemImage: "icloud.slash")
                        : Label("Disponible sin conexión", systemImage: "arrow.down.circle")
                }
            }
            Button {
                Task { await estado.ponerFavorito(elemento, !estado.esFavorito(elemento)) }
            } label: {
                estado.esFavorito(elemento)
                    ? Label("Quitar de favoritos", systemImage: "star.slash")
                    : Label("Añadir a favoritos", systemImage: "star")
            }
        }
        if estado.puedeGestionar {
            Section {
                Button { pedir(.renombrar(elemento)) } label: { Label("Renombrar", systemImage: "pencil") }
                Button { pedir(.mover(elemento)) } label: { Label("Mover…", systemImage: "folder") }
                Button { pedir(.copiar(elemento)) } label: { Label("Copiar en…", systemImage: "plus.square.on.square") }
            }
        }
        Section {
            Button { pedir(.detalle(elemento)) } label: { Label("Información", systemImage: "info.circle") }
            if estado.puedeGestionar {
                Button(role: .destructive) { pedir(.tirar(elemento)) } label: { Label("A la papelera", systemImage: "trash") }
            }
        }
    }
}

public extension View {
    /// El menú contextual, las acciones de VoiceOver y las de deslizar de un elemento.
    func accionesDe(_ elemento: Elemento, estado: EstadoApp, pedir: @escaping (AccionPedida) -> Void) -> some View {
        self
            .contextMenu {
                MenuDeAcciones(estado: estado, elemento: elemento, pedir: pedir)
            }
            .accessibilityAction(named: "Información") { pedir(.detalle(elemento)) }
            .accessibilityAction(named: estado.esFavorito(elemento) ? "Quitar de favoritos" : "Añadir a favoritos") {
                Task { await estado.ponerFavorito(elemento, !estado.esFavorito(elemento)) }
            }
            .modifier(AccionesDeGestion(elemento: elemento, estado: estado, pedir: pedir))
    }

    /// Las hojas y los diálogos que abren las acciones.
    func hojasDeAcciones(estado: EstadoApp, accion: Binding<AccionPedida?>) -> some View {
        modifier(HojasDeAcciones(estado: estado, accion: accion))
    }
}

/// Las acciones de VoiceOver que cambian algo, solo con permiso.
private struct AccionesDeGestion: ViewModifier {
    var elemento: Elemento
    var estado: EstadoApp
    var pedir: (AccionPedida) -> Void

    func body(content: Content) -> some View {
        if estado.puedeGestionar {
            content
                .accessibilityAction(named: "Renombrar") { pedir(.renombrar(elemento)) }
                .accessibilityAction(named: "Mover") { pedir(.mover(elemento)) }
                .accessibilityAction(named: "A la papelera") { pedir(.tirar(elemento)) }
        } else {
            content
        }
    }
}

/// Las acciones de deslizar de una fila: la papelera a la derecha (la última, en rojo) y favorito y más a la izquierda.
public struct DeslizarFila: ViewModifier {
    var elemento: Elemento
    var estado: EstadoApp
    var pedir: (AccionPedida) -> Void

    public func body(content: Content) -> some View {
        content
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                if estado.puedeGestionar {
                    Button(role: .destructive) { pedir(.tirar(elemento)) } label: { Label("Papelera", systemImage: "trash") }
                }
                Button { pedir(.detalle(elemento)) } label: { Label("Más", systemImage: "ellipsis.circle") }
                    .tint(.gray)
            }
            .swipeActions(edge: .leading) {
                Button {
                    Task { await estado.ponerFavorito(elemento, !estado.esFavorito(elemento)) }
                } label: {
                    Label(estado.esFavorito(elemento) ? "Quitar" : "Favorito", systemImage: estado.esFavorito(elemento) ? "star.slash" : "star")
                }
                .tint(.yellow)
            }
    }
}

/// Las hojas: renombrar (un diálogo con el nombre), confirmar la papelera, mover y copiar (elegir carpeta), compartir e información.
private struct HojasDeAcciones: ViewModifier {
    @Bindable var estado: EstadoApp
    @Binding var accion: AccionPedida?
    @State private var nombre = ""
    @State private var renombrando: Elemento?
    @State private var tirando: Elemento?

    func body(content: Content) -> some View {
        content
            .sheet(item: hoja) { pedida in
                switch pedida {
                case let .mover(elemento):
                    VistaElegirCarpeta(estado: estado, titulo: "Mover «\(elemento.titulo)»", boton: "Mover aquí", excluir: elemento.esCarpeta ? elemento.ruta : nil) { destino in
                        Task { await estado.mover(elemento, a: destino) }
                    }
                case let .copiar(elemento):
                    VistaElegirCarpeta(estado: estado, titulo: "Copiar «\(elemento.titulo)»", boton: "Copiar aquí", excluir: nil) { destino in
                        Task { await estado.copiar(elemento, a: destino) }
                    }
                case let .compartir(elemento):
                    VistaCompartirEnlace(estado: estado, elemento: elemento)
                case let .detalle(elemento):
                    VistaDetalle(estado: estado, elemento: elemento) { otra in
                        accion = nil
                        // La hoja se cierra antes de abrir la siguiente.
                        Task { try? await Task.sleep(for: .milliseconds(450)); accion = otra }
                    }
                default:
                    EmptyView()
                }
            }
            .onChange(of: accion) { _, nueva in
                switch nueva {
                case let .renombrar(elemento):
                    nombre = elemento.titulo
                    renombrando = elemento
                    accion = nil
                case let .tirar(elemento):
                    tirando = elemento
                    accion = nil
                default:
                    break
                }
            }
            .alert("Renombrar", isPresented: presente($renombrando), presenting: renombrando) { elemento in
                TextField("Nombre", text: $nombre)
                    .autocorrectionDisabled()
                    .accessibilityLabel("Nombre nuevo")
                Button("Cancelar", role: .cancel) {}
                Button("Renombrar") {
                    Task { await estado.renombrar(elemento, a: nombre) }
                }
            } message: { elemento in
                Text(elemento.esCarpeta ? "El nombre nuevo de la carpeta." : "El nombre nuevo. El ID del documento no cambia, así que las citas siguen valiendo.")
            }
            .confirmationDialog(
                tirando.map { "¿Tirar «\($0.titulo)» a la papelera?" } ?? "",
                isPresented: presente($tirando),
                titleVisibility: .visible,
                presenting: tirando
            ) { elemento in
                Button("A la papelera", role: .destructive) {
                    Task { await estado.tirar(elemento) }
                }
                Button("Cancelar", role: .cancel) {}
            } message: { _ in
                Text("Se guarda 30 días y se puede recuperar desde la papelera.")
            }
    }

    private var hoja: Binding<AccionPedida?> {
        Binding(
            get: {
                switch accion {
                case .mover, .copiar, .compartir, .detalle: return accion
                default: return nil
                }
            },
            set: { accion = $0 }
        )
    }

    private func presente<T>(_ valor: Binding<T?>) -> Binding<Bool> {
        Binding(get: { valor.wrappedValue != nil }, set: { if !$0 { valor.wrappedValue = nil } })
    }
}

/// La información de un archivo o una carpeta y todas sus acciones como botones.
public struct VistaDetalle: View {
    @Bindable var estado: EstadoApp
    public var elemento: Elemento
    public var pedir: (AccionPedida) -> Void

    @Environment(\.dismiss) private var cerrar
    @State private var id: String?

    public init(estado: EstadoApp, elemento: Elemento, pedir: @escaping (AccionPedida) -> Void) {
        self.estado = estado
        self.elemento = elemento
        self.pedir = pedir
    }

    public var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        IconoDeElemento(elemento: elemento, marcado: estado.estaMarcado(elemento), tamano: 44)
                        VStack(alignment: .leading) {
                            Text(elemento.titulo).font(.headline)
                            Text(TipoVisual.descripcion(elemento).capitalized).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    LabeledContent("Dónde", value: RutaArchivos.titulo(elemento.carpeta))
                    if let tamano = elemento.tamano, !elemento.esCarpeta { LabeledContent("Tamaño", value: Tamano.texto(tamano)) }
                    if let fecha = elemento.fecha { LabeledContent("Modificado", value: FechaCorta.larga(fecha)) }
                    if let id = id ?? elemento.idDocumento {
                        LabeledContent("ID", value: id)
                            .textSelection(.enabled)
                    }
                }
                if !elemento.esCarpeta {
                    Section("Usar") {
                        Button {
                            Task { await estado.abrir(elemento); cerrar() }
                        } label: { Label("Abrir", systemImage: "eye") }
                        if estado.puedeCompartir {
                            Button { pedir(.compartir(elemento)) } label: { Label("Compartir con enlace", systemImage: "link") }
                        }
                        Button {
                            Task {
                                if let cita = await estado.cita(de: elemento) {
                                    Portapapeles.copiar(cita)
                                    estado.avisar("Cita copiada: \(cita)")
                                }
                            }
                        } label: { Label("Copiar la cita", systemImage: "quote.bubble") }
                        Toggle(isOn: Binding(
                            get: { estado.estaMarcado(elemento) },
                            set: { marcar in Task { await estado.marcarSinConexion(elemento, marcar) } }
                        )) {
                            Label("Disponible sin conexión", systemImage: "arrow.down.circle")
                        }
                    }
                }
                Section {
                    Toggle(isOn: Binding(
                        get: { estado.esFavorito(elemento) },
                        set: { favorito in Task { await estado.ponerFavorito(elemento, favorito) } }
                    )) {
                        Label("Favorito", systemImage: "star")
                    }
                }
                if estado.puedeGestionar {
                    Section("Organizar") {
                        Button { pedir(.renombrar(elemento)) } label: { Label("Renombrar", systemImage: "pencil") }
                        Button { pedir(.mover(elemento)) } label: { Label("Mover…", systemImage: "folder") }
                        Button { pedir(.copiar(elemento)) } label: { Label("Copiar en…", systemImage: "plus.square.on.square") }
                    }
                    Section {
                        Button(role: .destructive) { pedir(.tirar(elemento)) } label: { Label("A la papelera", systemImage: "trash") }
                    }
                }
            }
            .navigationTitle("Información")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Hecho") { cerrar() }
                }
            }
            .task {
                if !elemento.esCarpeta, elemento.idDocumento == nil { id = try? await estado.idDe(elemento) }
            }
        }
    }
}

/// Elegir una carpeta de destino (mover y copiar): se navega por las carpetas y se confirma con el botón de arriba.
public struct VistaElegirCarpeta: View {
    @Bindable var estado: EstadoApp
    public var titulo: String
    public var boton: String
    /// Una carpeta que no se puede elegir (la que se mueve: no puede ir dentro de sí misma).
    public var excluir: String?
    public var alElegir: (String) -> Void

    @Environment(\.dismiss) private var cerrar
    @State private var camino: [String] = []

    public init(estado: EstadoApp, titulo: String, boton: String, excluir: String?, alElegir: @escaping (String) -> Void) {
        self.estado = estado
        self.titulo = titulo
        self.boton = boton
        self.excluir = excluir
        self.alElegir = alElegir
    }

    public var body: some View {
        NavigationStack(path: $camino) {
            ListaDeCarpetas(estado: estado, carpeta: "", excluir: excluir)
                .navigationDestination(for: String.self) { carpeta in
                    ListaDeCarpetas(estado: estado, carpeta: carpeta, excluir: excluir)
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancelar") { cerrar() }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(boton) {
                            alElegir(camino.last ?? "")
                            cerrar()
                        }
                    }
                    ToolbarItem(placement: .principal) {
                        VStack {
                            Text(titulo).font(.headline).lineLimit(1)
                            Text("A «\(RutaArchivos.titulo(camino.last ?? ""))»").font(.caption).foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
        }
    }
}

/// Las carpetas de una carpeta, para elegir destino.
private struct ListaDeCarpetas: View {
    @Bindable var estado: EstadoApp
    var carpeta: String
    var excluir: String?

    var body: some View {
        let carpetas = estado.contenido(de: carpeta).filter(\.esCarpeta)
        List {
            ForEach(carpetas) { elemento in
                let prohibida = excluir.map { RutaArchivos.estaDentro(elemento.ruta, de: $0) } ?? false
                NavigationLink(value: elemento.ruta) {
                    Label(elemento.titulo, systemImage: "folder.fill")
                }
                .disabled(prohibida)
            }
        }
        .overlay {
            if carpetas.isEmpty && !estado.cargandoCarpetas.contains(carpeta) {
                VistaVacia(simbolo: "folder", titulo: "Sin carpetas", detalle: "Aquí no hay más carpetas. Puedes elegir esta.")
            }
        }
        .navigationTitle(RutaArchivos.titulo(carpeta))
        .navigationBarTitleDisplayMode(.inline)
        .task { await estado.cargar(carpeta: carpeta) }
    }
}
