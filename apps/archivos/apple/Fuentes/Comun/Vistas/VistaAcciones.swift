// SPDX-License-Identifier: AGPL-3.0
// Lo que se puede hacer con un archivo o una carpeta, en un solo sitio: el menú contextual, las acciones de VoiceOver, las de
// deslizar, la hoja del «⋯» (acciones e información) y las hojas de renombrar, mover, copiar y compartir.
//
// La HIG pide que lo del menú contextual esté también en la interfaz principal: está en la hoja del «⋯» (`VistaDetalle`), que se
// abre con el botón de cada fila o tarjeta, desde el menú y deslizando «Más».

import AteneaKit
import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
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
        #elseif canImport(AppKit)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(texto, forType: .string)
        #endif
    }
}

/// Copia la cita de un archivo y lo dice.
@MainActor
func copiarCita(_ elemento: Elemento, estado: EstadoApp) async {
    if let cita = await estado.cita(de: elemento) {
        Portapapeles.copiar(cita)
        estado.avisar("Cita copiada: \(cita)")
    }
}

/// El menú de un elemento: lo de uso frecuente arriba, lo que cambia en medio y la papelera la última (y en rojo).
public struct MenuDeAcciones: View {
    @Bindable var estado: EstadoApp
    public var elemento: Elemento
    public var seleccionar: (() -> Void)?
    public var pedir: (AccionPedida) -> Void

    public init(estado: EstadoApp, elemento: Elemento, seleccionar: (() -> Void)? = nil, pedir: @escaping (AccionPedida) -> Void) {
        self.estado = estado
        self.elemento = elemento
        self.seleccionar = seleccionar
        self.pedir = pedir
    }

    public var body: some View {
        Section {
            if !elemento.esCarpeta && estado.puedeCompartir {
                Button { pedir(.compartir(elemento)) } label: { Label("Compartir con enlace", systemImage: "link") }
            }
            if !elemento.esCarpeta {
                Button {
                    Task { await copiarCita(elemento, estado: estado) }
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
                    ? Label("Quitar de destacados", systemImage: "star.slash")
                    : Label("Destacar", systemImage: "star")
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
            if let seleccionar {
                Button(action: seleccionar) { Label("Seleccionar", systemImage: "checkmark.circle") }
            }
            Button { pedir(.detalle(elemento)) } label: { Label("Información", systemImage: "info.circle") }
            if estado.puedeGestionar {
                Button(role: .destructive) { pedir(.tirar(elemento)) } label: { Label("A la papelera", systemImage: "trash") }
            }
        }
    }
}

public extension View {
    /// El menú contextual, las acciones de VoiceOver y las de deslizar de un elemento.
    func accionesDe(
        _ elemento: Elemento, estado: EstadoApp, seleccionar: (() -> Void)? = nil, pedir: @escaping (AccionPedida) -> Void
    ) -> some View {
        self
            .contextMenu {
                MenuDeAcciones(estado: estado, elemento: elemento, seleccionar: seleccionar, pedir: pedir)
            }
            .accessibilityAction(named: "Más acciones") { pedir(.detalle(elemento)) }
            .accessibilityAction(named: estado.esFavorito(elemento) ? "Quitar de destacados" : "Destacar") {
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

/// Las acciones de deslizar de una fila: la papelera a la derecha (la última, en rojo) con «Más», y destacar a la izquierda.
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
                Button { pedir(.detalle(elemento)) } label: { Label("Más", systemImage: "ellipsis") }
                    .tint(.gray)
            }
            .swipeActions(edge: .leading) {
                Button {
                    Task { await estado.ponerFavorito(elemento, !estado.esFavorito(elemento)) }
                } label: {
                    Label(estado.esFavorito(elemento) ? "Quitar" : "Destacar", systemImage: estado.esFavorito(elemento) ? "star.slash" : "star")
                }
                .tint(.orange)
            }
    }
}

/// Las hojas: renombrar (un diálogo con el nombre), confirmar la papelera, mover y copiar (elegir carpeta), compartir y la del «⋯».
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
                        // Una sola hoja a la vez: esta se cierra antes de abrir la siguiente.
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

/// Un botón grande de la fila rápida de la hoja del «⋯»: el símbolo encima y una palabra debajo; si es un interruptor, se tiñe y
/// cambia de símbolo cuando está puesto.
struct BotonRapido: View {
    var titulo: String
    var simbolo: String
    var puesto: Bool?
    var accion: () -> Void

    var body: some View {
        Button(action: accion) {
            VStack(spacing: 6) {
                Image(systemName: simbolo)
                    .font(.title3)
                    .symbolVariant(puesto == true ? .fill : .none)
                    .frame(height: 26)
                Text(titulo)
                    .font(.footnote.weight(.medium))
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.85)
            }
            .foregroundStyle(puesto == true ? Color.accentColor : Color.primary)
            .frame(maxWidth: .infinity, minHeight: 72)
            .padding(.vertical, 6)
            .background(
                puesto == true ? Color.accentColor.opacity(0.14) : Color.ateneaFondoAgrupado,
                in: RoundedRectangle(cornerRadius: 14, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(EstiloDeTarjeta())
        .accessibilityAddTraits(puesto == true ? .isSelected : [])
    }
}

/// La hoja del «⋯»: el archivo (con su miniatura), tres acciones rápidas, todo lo demás en una lista, la información y la papelera la
/// última, en rojo.
public struct VistaDetalle: View {
    @Bindable var estado: EstadoApp
    public var elemento: Elemento
    public var pedir: (AccionPedida) -> Void

    @Environment(\.dismiss) private var cerrar
    @State private var id: String?
    @ScaledMetric(relativeTo: .body) private var altoDeMiniatura: CGFloat = 150

    public init(estado: EstadoApp, elemento: Elemento, pedir: @escaping (AccionPedida) -> Void) {
        self.estado = estado
        self.elemento = elemento
        self.pedir = pedir
    }

    public var body: some View {
        NavigationStack {
            List {
                Section {
                    cabecera
                    rapidas
                }
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 8, trailing: 0))

                if !elemento.esCarpeta {
                    Section {
                        Button {
                            Task { await estado.abrir(elemento); cerrar() }
                        } label: { Label("Abrir", systemImage: "eye") }
                        if estado.puedeCompartir {
                            Button { pedir(.compartir(elemento)) } label: { Label("Compartir con enlace", systemImage: "link") }
                        }
                        Button {
                            Task { await copiarCita(elemento, estado: estado) }
                        } label: { Label("Copiar la cita", systemImage: "quote.bubble") }
                    }
                }
                if estado.puedeGestionar {
                    Section {
                        Button { pedir(.renombrar(elemento)) } label: { Label("Renombrar", systemImage: "pencil") }
                        Button { pedir(.mover(elemento)) } label: { Label("Mover…", systemImage: "folder") }
                        Button { pedir(.copiar(elemento)) } label: { Label("Copiar en…", systemImage: "plus.square.on.square") }
                    }
                }
                Section("Información") {
                    LabeledContent("Dónde", value: RutaArchivos.titulo(elemento.carpeta))
                    if let tamano = elemento.tamano, !elemento.esCarpeta {
                        LabeledContent("Tamaño") { Text(Tamano.texto(tamano)).monospacedDigit() }
                    }
                    if let fecha = elemento.fecha {
                        LabeledContent("Modificado") { Text(FechaCorta.larga(fecha)).monospacedDigit() }
                    }
                    if let id = id ?? elemento.idDocumento {
                        LabeledContent("ID") { Text(id).font(.body.monospaced()).textSelection(.enabled) }
                    }
                }
                if estado.puedeGestionar {
                    Section {
                        Button(role: .destructive) { pedir(.tirar(elemento)) } label: { Label("A la papelera", systemImage: "trash") }
                    }
                }
            }
            #if os(iOS)
            .listSectionSpacing(.compact)
            #endif
            .tint(.primary)
            .navigationTitle("Información")
            .tituloCompacto()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { cerrar() }
                }
            }
            .task {
                if !elemento.esCarpeta, elemento.idDocumento == nil { id = try? await estado.idDe(elemento) }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var cabecera: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !elemento.esCarpeta {
                MiniaturaDeArchivo(elemento: elemento, local: { [estado, elemento] in await estado.archivoLocal(de: elemento) })
                    .frame(height: altoDeMiniatura)
                    .frame(maxWidth: .infinity)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
            HStack(spacing: 12) {
                IconoDeElemento(elemento: elemento, marcado: estado.estaMarcado(elemento), tamano: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(elemento.titulo)
                        .font(.headline)
                        .lineLimit(3)
                    Text(resumen)
                        .font(.subheadline)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }

    private var resumen: String {
        let tipo = TipoVisual.descripcion(elemento)
        var partes = [tipo.prefix(1).uppercased() + tipo.dropFirst()]
        if !elemento.esCarpeta, let tamano = elemento.tamano { partes.append(Tamano.texto(tamano)) }
        return partes.joined(separator: " · ")
    }

    /// Las tres de siempre, a mano: compartir (o mover, en una carpeta), destacar y sin conexión (o renombrar).
    private var rapidas: some View {
        HStack(spacing: 10) {
            if !elemento.esCarpeta && estado.puedeCompartir {
                BotonRapido(titulo: "Compartir", simbolo: "link", puesto: nil) { pedir(.compartir(elemento)) }
            } else if estado.puedeGestionar {
                BotonRapido(titulo: "Mover", simbolo: "folder", puesto: nil) { pedir(.mover(elemento)) }
            }
            BotonRapido(titulo: estado.esFavorito(elemento) ? "Destacado" : "Destacar", simbolo: "star",
                        puesto: estado.esFavorito(elemento)) {
                Task { await estado.ponerFavorito(elemento, !estado.esFavorito(elemento)) }
            }
            if !elemento.esCarpeta {
                BotonRapido(titulo: "Sin conexión", simbolo: "arrow.down.circle", puesto: estado.estaMarcado(elemento)) {
                    Task { await estado.marcarSinConexion(elemento, !estado.estaMarcado(elemento)) }
                }
                .accessibilityLabel("Disponible sin conexión")
                .accessibilityValue(estado.estaMarcado(elemento) ? "sí" : "no")
            } else if estado.puedeGestionar {
                BotonRapido(titulo: "Renombrar", simbolo: "pencil", puesto: nil) { pedir(.renombrar(elemento)) }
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
            pantalla("")
                .navigationDestination(for: String.self) { carpeta in pantalla(carpeta) }
        }
        .presentationDragIndicator(.visible)
    }

    /// Cada carpeta lleva su barra: Cancelar arriba y el botón de confirmar abajo, también al entrar en una subcarpeta.
    private func pantalla(_ carpeta: String) -> some View {
        ListaDeCarpetas(estado: estado, carpeta: carpeta, excluir: excluir)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") { cerrar() }
                }
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 1) {
                        Text(titulo).font(.headline).lineLimit(1)
                        Text("A «\(RutaArchivos.titulo(carpeta))»").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    .accessibilityElement(children: .combine)
                }
                #if os(iOS)
                ToolbarItem(placement: .bottomBar) { botonDeElegir(carpeta) }
                #else
                ToolbarItem(placement: .confirmationAction) { botonDeElegir(carpeta) }
                #endif
            }
    }

    private func botonDeElegir(_ carpeta: String) -> some View {
        Button {
            alElegir(carpeta)
            cerrar()
        } label: {
            Text("\(boton) · «\(RutaArchivos.titulo(carpeta))»")
                .lineLimit(1)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glassProminent)
        .accessibilityLabel(boton)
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
                    Label {
                        Text(elemento.titulo)
                    } icon: {
                        Image(systemName: "folder.fill").foregroundStyle(Color.accentColor)
                    }
                }
                .disabled(prohibida)
            }
        }
        .listStyle(.plain)
        .overlay {
            if carpetas.isEmpty && !estado.cargandoCarpetas.contains(carpeta) {
                VistaVacia(simbolo: "folder", titulo: "Sin carpetas dentro", detalle: "Puedes elegir esta.")
            }
        }
        .navigationTitle(RutaArchivos.titulo(carpeta))
        .tituloCompacto()
        .task { await estado.cargar(carpeta: carpeta) }
    }
}
