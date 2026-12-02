// SPDX-License-Identifier: AGPL-3.0
// Una carpeta: lo que hay dentro en lista o en cuadrícula, y el botón de añadir (subir de Archivos, de Fotos o de la cámara, o una
// carpeta nueva).

import AteneaKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A dónde se navega dentro de una pestaña.
public enum Destino: Hashable {
    case carpeta(String)
}

/// Cómo se ve una carpeta.
public enum ModoDeVista: String, CaseIterable, Identifiable {
    case lista
    case cuadricula

    public var id: String { rawValue }
    public var titulo: String { self == .lista ? "Lista" : "Cuadrícula" }
    public var simbolo: String { self == .lista ? "list.bullet" : "square.grid.2x2" }
}

/// Lo que hay en una carpeta.
public struct VistaCarpeta: View {
    @Bindable var estado: EstadoApp
    public var carpeta: String

    @AppStorage("archivos.modo") private var modo: ModoDeVista = .lista
    @State private var accion: AccionPedida?
    @State private var creandoCarpeta = false
    @State private var nombreDeCarpeta = ""
    @State private var importando = false
    @State private var fotos: [PhotosPickerItem] = []
    @State private var eligiendoFotos = false
    @State private var conCamara = false
    @ScaledMetric(relativeTo: .body) private var anchoDeCelda: CGFloat = 104

    public init(estado: EstadoApp, carpeta: String) {
        self.estado = estado
        self.carpeta = RutaArchivos.limpiar(carpeta)
    }

    private var elementos: [Elemento] { estado.contenido(de: carpeta) }

    public var body: some View {
        Group {
            switch modo {
            case .lista: lista
            case .cuadricula: cuadricula
            }
        }
        .overlay {
            if elementos.isEmpty && !estado.cargandoCarpetas.contains(carpeta) && estado.contenidos[carpeta] != nil {
                VistaVacia(
                    simbolo: "folder",
                    titulo: "Carpeta vacía",
                    detalle: estado.puedeGestionar ? "Sube algo con el botón de añadir o compártelo desde otra app." : "Aquí no hay nada todavía."
                )
            } else if estado.contenidos[carpeta] == nil && estado.cargandoCarpetas.contains(carpeta) {
                ProgressView("Cargando…")
            }
        }
        .navigationTitle(RutaArchivos.titulo(carpeta))
        .toolbar { barra }
        .refreshable { await estado.cargar(carpeta: carpeta) }
        .task { await estado.cargar(carpeta: carpeta) }
        .onAppear { estado.visibles.insert(carpeta) }
        .onDisappear { estado.visibles.remove(carpeta) }
        .hojasDeAcciones(estado: estado, accion: $accion)
        .alert("Carpeta nueva", isPresented: $creandoCarpeta) {
            TextField("Nombre", text: $nombreDeCarpeta)
                .accessibilityLabel("Nombre de la carpeta nueva")
            Button("Cancelar", role: .cancel) {}
            Button("Crear") {
                let nombre = nombreDeCarpeta
                Task { await estado.crearCarpeta(nombre, en: carpeta) }
            }
        } message: {
            Text("En «\(RutaArchivos.titulo(carpeta))».")
        }
        .fileImporter(isPresented: $importando, allowedContentTypes: [.item], allowsMultipleSelection: true) { resultado in
            guard case let .success(urls) = resultado else { return }
            Task { for url in urls { await estado.subir(url, a: carpeta) } }
        }
        .photosPicker(isPresented: $eligiendoFotos, selection: $fotos, maxSelectionCount: 20, matching: .any(of: [.images, .videos]))
        .onChange(of: fotos) { _, elegidas in
            guard !elegidas.isEmpty else { return }
            fotos = []
            Task { await subirFotos(elegidas) }
        }
        #if os(iOS)
        .fullScreenCover(isPresented: $conCamara) {
            Camara { datos, nombre in
                conCamara = false
                if let datos { Task { await estado.subir(datos: datos, nombre: nombre, a: carpeta) } }
            }
            .ignoresSafeArea()
        }
        #endif
    }

    // MARK: - Lista y cuadrícula

    private var lista: some View {
        List {
            ForEach(elementos) { elemento in
                fila(elemento)
                    .modifier(DeslizarFila(elemento: elemento, estado: estado) { accion = $0 })
            }
        }
        .listStyle(.plain)
    }

    private var cuadricula: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: anchoDeCelda), spacing: 16)], spacing: 20) {
                ForEach(elementos) { elemento in
                    enlace(elemento) {
                        CeldaDeElemento(
                            elemento: elemento,
                            marcado: estado.estaMarcado(elemento),
                            favorito: estado.esFavorito(elemento),
                            cargando: estado.abriendo == elemento.ruta
                        )
                    }
                    .buttonStyle(.plain)
                    .accionesDe(elemento, estado: estado) { accion = $0 }
                }
            }
            .padding()
        }
    }

    private func fila(_ elemento: Elemento) -> some View {
        enlace(elemento) {
            FilaDeElemento(
                elemento: elemento,
                marcado: estado.estaMarcado(elemento),
                favorito: estado.esFavorito(elemento),
                cargando: estado.abriendo == elemento.ruta
            )
        }
        .accionesDe(elemento, estado: estado) { accion = $0 }
    }

    /// Una carpeta navega; un archivo se abre en la vista previa.
    @ViewBuilder
    private func enlace(_ elemento: Elemento, @ViewBuilder contenido: () -> some View) -> some View {
        if elemento.esCarpeta {
            NavigationLink(value: Destino.carpeta(elemento.ruta)) { contenido() }
        } else {
            Button {
                Task { await estado.abrir(elemento) }
            } label: { contenido() }
            .foregroundStyle(.primary)
        }
    }

    // MARK: - La barra

    @ToolbarContentBuilder
    private var barra: some ToolbarContent {
        if estado.puedeGestionar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button { importando = true } label: { Label("Subir de Archivos", systemImage: "doc.badge.plus") }
                    Button { eligiendoFotos = true } label: { Label("Subir de Fotos", systemImage: "photo.on.rectangle") }
                    #if os(iOS)
                    if Camara.hayCamara {
                        Button { conCamara = true } label: { Label("Hacer una foto", systemImage: "camera") }
                    }
                    #endif
                    Divider()
                    Button {
                        nombreDeCarpeta = ""
                        creandoCarpeta = true
                    } label: { Label("Carpeta nueva", systemImage: "folder.badge.plus") }
                } label: {
                    Label("Añadir", systemImage: "plus")
                }
            }
        }
        ToolbarItem(placement: .secondaryAction) {
            Picker("Ver como", selection: $modo) {
                ForEach(ModoDeVista.allCases) { modo in
                    Label(modo.titulo, systemImage: modo.simbolo).tag(modo)
                }
            }
        }
    }

    private func subirFotos(_ elegidas: [PhotosPickerItem]) async {
        for (indice, item) in elegidas.enumerated() {
            guard let archivo = try? await item.loadTransferable(type: ArchivoDeFotos.self) else {
                estado.avisar("No he podido leer una de las fotos.", esError: true)
                continue
            }
            let ext = archivo.url.pathExtension.isEmpty ? "jpg" : archivo.url.pathExtension
            let nombre = "\(ArchivoDeFotos.nombreBase(Date()))\(elegidas.count > 1 ? " \(indice + 1)" : "").\(ext)"
            await estado.subir(archivo.url, nombre: nombre, a: carpeta, moverOrigen: true)
        }
    }
}

/// Una foto o un vídeo de la fototeca, como archivo (sin cargar un vídeo entero en memoria).
public struct ArchivoDeFotos: Transferable {
    public let url: URL

    public static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { recibido in try Self(copiando: recibido.file) }
        FileRepresentation(importedContentType: .image) { recibido in try Self(copiando: recibido.file) }
    }

    init(copiando origen: URL) throws {
        let destino = FileManager.default.temporaryDirectory
            .appendingPathComponent("atenea-foto-\(UUID().uuidString)")
            .appendingPathExtension(origen.pathExtension)
        try FileManager.default.copyItem(at: origen, to: destino)
        url = destino
    }

    /// `Foto 2026-12-02 20.15.03`: un nombre que se ordena bien y no choca con otro.
    public static func nombreBase(_ fecha: Date) -> String {
        let formato = DateFormatter()
        formato.locale = Locale(identifier: "es_ES")
        formato.dateFormat = "yyyy-MM-dd HH.mm.ss"
        return "Foto \(formato.string(from: fecha))"
    }
}

/// Lo que se ha guardado en el aparato o se ha abierto: recientes y favoritos.
public struct VistaListaLocal: View {
    public enum Cual { case recientes, favoritos }

    @Bindable var estado: EstadoApp
    public var cual: Cual
    @State private var accion: AccionPedida?

    public init(estado: EstadoApp, cual: Cual) {
        self.estado = estado
        self.cual = cual
    }

    private var elementos: [Elemento] { cual == .recientes ? estado.recientes : estado.favoritos }

    public var body: some View {
        List {
            ForEach(elementos) { elemento in
                Group {
                    if elemento.esCarpeta {
                        NavigationLink(value: Destino.carpeta(elemento.ruta)) {
                            FilaDeElemento(elemento: elemento, favorito: estado.esFavorito(elemento), mostrarCarpeta: true)
                        }
                    } else {
                        Button {
                            Task { await estado.abrir(elemento) }
                        } label: {
                            FilaDeElemento(
                                elemento: elemento,
                                marcado: estado.estaMarcado(elemento),
                                favorito: estado.esFavorito(elemento),
                                cargando: estado.abriendo == elemento.ruta,
                                mostrarCarpeta: true
                            )
                        }
                        .foregroundStyle(.primary)
                    }
                }
                .accionesDe(elemento, estado: estado) { accion = $0 }
                .modifier(DeslizarFila(elemento: elemento, estado: estado) { accion = $0 })
            }
        }
        .listStyle(.plain)
        .overlay {
            if elementos.isEmpty {
                if cual == .recientes {
                    VistaVacia(simbolo: "clock", titulo: "Nada reciente", detalle: "Lo que abras saldrá aquí.")
                } else {
                    VistaVacia(simbolo: "star", titulo: "Sin favoritos", detalle: "Mantén pulsado un archivo o una carpeta y elige «Añadir a favoritos».")
                }
            }
        }
        .navigationTitle(cual == .recientes ? "Recientes" : "Favoritos")
        .hojasDeAcciones(estado: estado, accion: $accion)
        .task { await estado.cargarLoLocal() }
    }
}

/// La papelera: lo tirado, cuándo se purga y recuperarlo.
public struct VistaPapelera: View {
    @Bindable var estado: EstadoApp

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        List {
            ForEach(estado.papelera) { elemento in
                HStack(spacing: 12) {
                    IconoDeElemento(elemento: Elemento(tipo: elemento.tipo, titulo: elemento.nombre, ruta: elemento.ruta))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(elemento.nombre)
                        Text(detalle(elemento))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if estado.puedeGestionar {
                        Button("Recuperar") { Task { await estado.recuperar(elemento) } }
                            .buttonStyle(.bordered)
                            .accessibilityLabel("Recuperar \(elemento.nombre)")
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityAction(named: "Recuperar") { Task { await estado.recuperar(elemento) } }
            }
        }
        .listStyle(.plain)
        .overlay {
            if estado.papelera.isEmpty {
                VistaVacia(simbolo: "trash", titulo: "La papelera está vacía", detalle: "Lo que tires se guarda aquí 30 días y se puede recuperar, con su mismo ID.")
            }
        }
        .navigationTitle("Papelera")
        .refreshable { await estado.cargarPapelera() }
        .task { await estado.cargarPapelera() }
    }

    private func detalle(_ elemento: ElementoDePapelera) -> String {
        var partes = ["Estaba en «\(RutaArchivos.titulo(RutaArchivos.padre(elemento.ruta)))»"]
        if let caduca = elemento.caduca { partes.append("se borra el \(caduca.formatted(date: .abbreviated, time: .omitted))") }
        return partes.joined(separator: " · ")
    }
}

/// Buscar en todos los archivos: por el nombre y dentro del texto.
public struct VistaBuscar: View {
    @Bindable var estado: EstadoApp
    @State private var consulta = ""
    @State private var accion: AccionPedida?

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        List {
            ForEach(estado.resultados) { elemento in
                Group {
                    if elemento.esCarpeta {
                        NavigationLink(value: Destino.carpeta(elemento.ruta)) {
                            FilaDeElemento(elemento: elemento, mostrarCarpeta: true)
                        }
                    } else {
                        Button {
                            Task { await estado.abrir(elemento) }
                        } label: {
                            FilaDeElemento(
                                elemento: elemento,
                                marcado: estado.estaMarcado(elemento),
                                favorito: estado.esFavorito(elemento),
                                cargando: estado.abriendo == elemento.ruta,
                                mostrarCarpeta: true
                            )
                        }
                        .foregroundStyle(.primary)
                    }
                }
                .accionesDe(elemento, estado: estado) { accion = $0 }
            }
        }
        .listStyle(.plain)
        .overlay {
            if estado.buscando {
                ProgressView("Buscando…")
            } else if consulta.isEmpty {
                VistaVacia(simbolo: "magnifyingglass", titulo: "Buscar", detalle: "Por el nombre y dentro del texto de los documentos (PDF, Word, hojas de cálculo…).")
            } else if estado.resultados.isEmpty {
                ContentUnavailableView.search(text: consulta)
            }
        }
        .navigationTitle("Buscar")
        .searchable(text: $consulta, prompt: "Nombre o texto")
        .task(id: consulta) {
            // Se espera un poco a que se deje de escribir.
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            await estado.buscar(consulta)
        }
        .hojasDeAcciones(estado: estado, accion: $accion)
    }
}
