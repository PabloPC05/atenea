// SPDX-License-Identifier: AGPL-3.0
// Una carpeta, como en un Drive: arriba la búsqueda; luego el orden y el conmutador lista/cuadrícula; las filas con su «⋯» (o las
// fichas de carpeta y las tarjetas con miniatura); «+» flotante para subir o crear; y la selección múltiple con su barra de acciones.
// También los recientes, los destacados y la papelera, que son listas de lo mismo.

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

/// Por qué se ordena una carpeta (las carpetas van siempre primero, como en un Drive).
public enum Orden: String, CaseIterable, Identifiable {
    case nombre
    case modificado
    case tamano

    public var id: String { rawValue }

    public var titulo: String {
        switch self {
        case .nombre: return "Nombre"
        case .modificado: return "Modificado"
        case .tamano: return "Tamaño"
        }
    }

    /// Lo natural de cada orden: el nombre de la A a la Z; la fecha y el tamaño, lo más nuevo y lo más grande primero.
    public var ascendentePorDefecto: Bool { self == .nombre }

    public func ordenar(_ elementos: [Elemento], ascendente: Bool) -> [Elemento] {
        elementos.sorted { a, b in
            if a.esCarpeta != b.esCarpeta { return a.esCarpeta }
            let porNombre = a.titulo.localizedStandardCompare(b.titulo)
            switch self {
            case .nombre:
                return ascendente ? porNombre == .orderedAscending : porNombre == .orderedDescending
            case .modificado:
                let fa = a.fecha ?? .distantPast, fb = b.fecha ?? .distantPast
                if fa == fb { return porNombre == .orderedAscending }
                return ascendente ? fa < fb : fa > fb
            case .tamano:
                let ta = a.tamano ?? 0, tb = b.tamano ?? 0
                if ta == tb { return porNombre == .orderedAscending }
                return ascendente ? ta < tb : ta > tb
            }
        }
    }
}

/// Un botón que se ve pulsado (las tarjetas de la cuadrícula): se atenúa y, si no se pide reducir el movimiento, encoge un poco.
struct EstiloDeTarjeta: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reducir

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.7 : 1)
            .scaleEffect(configuration.isPressed && !reducir ? 0.97 : 1)
            .animation(reducir ? nil : .spring(duration: 0.2), value: configuration.isPressed)
    }
}

/// Una fila de una lista de elementos: la fila (que abre o entra), su «⋯», su menú contextual y sus acciones de deslizar.
struct FilaConAcciones: View {
    @Bindable var estado: EstadoApp
    var elemento: Elemento
    var mostrarCarpeta = false
    var pedir: (AccionPedida) -> Void
    var seleccionar: (() -> Void)?

    var body: some View {
        HStack(spacing: 0) {
            if elemento.esCarpeta {
                NavigationLink(value: Destino.carpeta(elemento.ruta)) { fila }
                    .navigationLinkIndicatorVisibility(.hidden)
            } else {
                Button {
                    Task { await estado.abrir(elemento) }
                } label: { fila }
                .foregroundStyle(.primary)
            }
            BotonDeMasAcciones(titulo: elemento.titulo) { pedir(.detalle(elemento)) }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 6))
        .accionesDe(elemento, estado: estado, seleccionar: seleccionar, pedir: pedir)
        .modifier(DeslizarFila(elemento: elemento, estado: estado, pedir: pedir))
    }

    private var fila: some View {
        FilaDeElemento(
            elemento: elemento,
            marcado: estado.estaMarcado(elemento),
            favorito: estado.esFavorito(elemento),
            cargando: estado.abriendo == elemento.ruta,
            mostrarCarpeta: mostrarCarpeta
        )
    }
}

/// Filas grises mientras llega una carpeta que no se ha visto nunca (en vez de un hueco en blanco).
struct EsqueletoDeLista: View {
    var body: some View {
        List {
            ForEach(0 ..< 7, id: \.self) { indice in
                FilaDeElemento(elemento: Elemento(tipo: indice < 3 ? "carpeta" : "archivo", titulo: "Cargando la carpeta",
                                                  ruta: "esqueleto-\(indice)", tamano: 1000, fecha: Date()))
                    .redacted(reason: .placeholder)
            }
        }
        .listStyle(.plain)
        .scrollDisabled(true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Cargando…")
    }
}

/// Lo que hay en una carpeta.
public struct VistaCarpeta: View {
    @Bindable var estado: EstadoApp
    public var carpeta: String
    /// Solo en la raíz: abrir la papelera desde el menú «Más».
    public var alAbrirPapelera: (() -> Void)?

    @AppStorage("archivos.modo") private var modo: ModoDeVista = .lista
    @AppStorage("archivos.orden") private var orden: Orden = .nombre
    @AppStorage("archivos.ascendente") private var ascendente = true
    @State private var accion: AccionPedida?
    @State private var creandoCarpeta = false
    @State private var nombreDeCarpeta = ""
    @State private var importando = false
    @State private var fotos: [PhotosPickerItem] = []
    @State private var eligiendoFotos = false
    @State private var conCamara = false
    @State private var seleccionando = false
    @State private var seleccion: Set<String> = []
    @State private var moviendoSeleccion = false
    @State private var tirandoSeleccion = false
    @ScaledMetric(relativeTo: .body) private var anchoDeTarjeta: CGFloat = 150

    public init(estado: EstadoApp, carpeta: String, alAbrirPapelera: (() -> Void)? = nil) {
        self.estado = estado
        self.carpeta = RutaArchivos.limpiar(carpeta)
        self.alAbrirPapelera = alAbrirPapelera
    }

    private var elementos: [Elemento] { orden.ordenar(estado.contenido(de: carpeta), ascendente: ascendente) }
    private var elegidos: [Elemento] { elementos.filter { seleccion.contains($0.ruta) } }
    private var titulo: String { carpeta.isEmpty ? RutaArchivos.titulo("") : RutaArchivos.titulo(carpeta) }

    public var body: some View {
        Group {
            if estado.contenidos[carpeta] == nil && estado.cargandoCarpetas.contains(carpeta) {
                EsqueletoDeLista()
            } else {
                switch modo {
                case .lista: lista
                case .cuadricula: cuadricula
                }
            }
        }
        .overlay {
            if elementos.isEmpty && !estado.cargandoCarpetas.contains(carpeta) && estado.contenidos[carpeta] != nil {
                VistaVacia(
                    simbolo: "folder",
                    titulo: "Carpeta vacía",
                    detalle: estado.puedeGestionar ? "Sube algo con «+» o compártelo desde otra app." : "Aquí no hay nada todavía.",
                    accion: estado.puedeGestionar ? (titulo: "Subir un archivo", simbolo: "arrow.up.doc", hacer: { importando = true }) : nil
                )
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if estado.puedeGestionar && !seleccionando { botonNuevo }
        }
        .navigationTitle(seleccionando ? tituloDeSeleccion : titulo)
        #if os(iOS)
        .navigationBarTitleDisplayMode(carpeta.isEmpty && !seleccionando ? .large : .inline)
        .navigationBarBackButtonHidden(seleccionando)
        .toolbar { if seleccionando { barraDeSeleccion } else { barra } }
        .toolbar(seleccionando ? .hidden : .automatic, for: .tabBar)
        #endif
        .modifier(BuscadorDeArchivos(estado: estado, carpeta: carpeta, siempreVisible: carpeta.isEmpty))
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
            Text("En «\(titulo)».")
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
        .sheet(isPresented: $moviendoSeleccion) {
            VistaElegirCarpeta(estado: estado, titulo: "Mover \(textoDeCuantos(seleccion.count))", boton: "Mover aquí", excluir: nil) { destino in
                let lista = elegidos
                terminarSeleccion()
                Task { await moverTodos(lista, a: destino) }
            }
        }
        .confirmationDialog("¿Tirar \(textoDeCuantos(seleccion.count)) a la papelera?", isPresented: $tirandoSeleccion, titleVisibility: .visible) {
            Button("A la papelera", role: .destructive) {
                let lista = elegidos
                terminarSeleccion()
                Task {
                    for elemento in lista { await estado.tirar(elemento) }
                    estado.avisar(lista.count == 1 ? "1 elemento en la papelera." : "\(lista.count) elementos en la papelera.")
                }
            }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text("Se guarda 30 días y se puede recuperar desde la papelera.")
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

    // MARK: - El orden y el conmutador

    private var cabecera: some View {
        HStack {
            Menu {
                selectorDeOrden
            } label: {
                HStack(spacing: 4) {
                    Text(orden.titulo)
                    Image(systemName: ascendente ? "arrow.up" : "arrow.down")
                        .imageScale(.small)
                }
                .font(.subheadline.weight(.medium))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Ordenar por \(orden.titulo.lowercased()), \(ascendente ? "ascendente" : "descendente")")
            Spacer()
            Button {
                modo = modo == .lista ? .cuadricula : .lista
            } label: {
                Image(systemName: modo == .lista ? ModoDeVista.cuadricula.simbolo : ModoDeVista.lista.simbolo)
                    .font(.body)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(modo == .lista ? "Ver como cuadrícula" : "Ver como lista")
            .help(modo == .lista ? "Ver como cuadrícula" : "Ver como lista")
        }
        .foregroundStyle(.secondary)
        .tint(.secondary)
    }

    @ViewBuilder
    private var selectorDeOrden: some View {
        Picker("Ordenar por", selection: Binding(get: { orden }, set: { nuevo in
            if nuevo == orden { ascendente.toggle() } else { orden = nuevo; ascendente = nuevo.ascendentePorDefecto }
        })) {
            ForEach(Orden.allCases) { Text($0.titulo).tag($0) }
        }
        Picker("Sentido", selection: $ascendente) {
            Label(orden == .nombre ? "De la A a la Z" : (orden == .modificado ? "Lo más antiguo primero" : "Lo más pequeño primero"),
                  systemImage: "arrow.up").tag(true)
            Label(orden == .nombre ? "De la Z a la A" : (orden == .modificado ? "Lo más reciente primero" : "Lo más grande primero"),
                  systemImage: "arrow.down").tag(false)
        }
    }

    // MARK: - Lista y cuadrícula

    private var lista: some View {
        List {
            cabecera
                .listRowSeparator(.hidden)
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 6))
            ForEach(elementos) { elemento in
                if seleccionando {
                    filaParaElegir(elemento)
                } else {
                    FilaConAcciones(estado: estado, elemento: elemento, pedir: { accion = $0 }, seleccionar: { empezarSeleccion(elemento) })
                }
            }
        }
        .listStyle(.plain)
        .contentMargins(.bottom, 88, for: .scrollContent)
    }

    private func filaParaElegir(_ elemento: Elemento) -> some View {
        let elegido = seleccion.contains(elemento.ruta)
        return Button {
            alternar(elemento)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: elegido ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(elegido ? Color.accentColor : Color.secondary)
                    .accessibilityHidden(true)
                FilaDeElemento(elemento: elemento, marcado: estado.estaMarcado(elemento), favorito: estado.esFavorito(elemento))
            }
        }
        .foregroundStyle(.primary)
        .listRowBackground(elegido ? Color.accentColor.opacity(0.12) : nil)
        .accessibilityAddTraits(elegido ? .isSelected : [])
    }

    private var cuadricula: some View {
        let columnas = [GridItem(.adaptive(minimum: anchoDeTarjeta), spacing: 12)]
        let carpetas = elementos.filter(\.esCarpeta)
        let archivos = elementos.filter { !$0.esCarpeta }
        return ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                cabecera
                    .padding(.trailing, -10)
                if !carpetas.isEmpty {
                    tituloDeGrupo("Carpetas")
                    LazyVGrid(columns: columnas, spacing: 12) {
                        ForEach(carpetas) { celda($0) }
                    }
                }
                if !archivos.isEmpty {
                    tituloDeGrupo("Archivos")
                        .padding(.top, carpetas.isEmpty ? 0 : 8)
                    LazyVGrid(columns: columnas, spacing: 12) {
                        ForEach(archivos) { celda($0) }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 96)
        }
    }

    private func tituloDeGrupo(_ texto: String) -> some View {
        Text(texto)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder
    private func celda(_ elemento: Elemento) -> some View {
        let tarjeta = CeldaDeElemento(
            elemento: elemento,
            marcado: estado.estaMarcado(elemento),
            favorito: estado.esFavorito(elemento),
            cargando: estado.abriendo == elemento.ruta,
            seleccionado: seleccionando ? seleccion.contains(elemento.ruta) : nil,
            local: { [estado] in await estado.archivoLocal(de: elemento) }
        )
        if seleccionando {
            Button { alternar(elemento) } label: { tarjeta }
                .buttonStyle(EstiloDeTarjeta())
        } else {
            Group {
                if elemento.esCarpeta {
                    NavigationLink(value: Destino.carpeta(elemento.ruta)) { tarjeta }
                } else {
                    Button { Task { await estado.abrir(elemento) } } label: { tarjeta }
                }
            }
            .buttonStyle(EstiloDeTarjeta())
            .overlay(alignment: .bottomTrailing) {
                BotonDeMasAcciones(titulo: elemento.titulo) { accion = .detalle(elemento) }
                    .padding(.bottom, elemento.esCarpeta ? 4 : 4)
            }
            .accionesDe(elemento, estado: estado, seleccionar: { empezarSeleccion(elemento) }) { accion = $0 }
        }
    }

    // MARK: - «+» (nuevo)

    private var botonNuevo: some View {
        Menu {
            Button {
                nombreDeCarpeta = ""
                creandoCarpeta = true
            } label: { Label("Carpeta nueva", systemImage: "folder.badge.plus") }
            Divider()
            Button { importando = true } label: { Label("Subir de Archivos", systemImage: "arrow.up.doc") }
            Button { eligiendoFotos = true } label: { Label("Subir de Fotos", systemImage: "photo.on.rectangle") }
            #if os(iOS)
            if Camara.hayCamara {
                Button { conCamara = true } label: { Label("Hacer una foto", systemImage: "camera") }
            }
            #endif
        } label: {
            Image(systemName: "plus")
                .font(.title2.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 56, height: 56)
                .glassEffect(.regular.tint(.accentColor).interactive(), in: .circle)
                .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
        }
        .accessibilityLabel("Añadir")
        .help("Subir o crear")
        .padding(.trailing, 20)
        .padding(.bottom, 16)
    }

    // MARK: - Las barras

    #if os(iOS)
    @ToolbarContentBuilder
    private var barra: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Button { empezarSeleccion(nil) } label: { Label("Seleccionar", systemImage: "checkmark.circle") }
                    .disabled(elementos.isEmpty)
                Picker(selection: $modo) {
                    ForEach(ModoDeVista.allCases) { Label($0.titulo, systemImage: $0.simbolo).tag($0) }
                } label: {
                    Label("Ver como", systemImage: modo.simbolo)
                }
                .pickerStyle(.menu)
                Menu {
                    selectorDeOrden
                } label: {
                    Label("Ordenar por", systemImage: "arrow.up.arrow.down")
                }
                if let alAbrirPapelera {
                    Divider()
                    Button(action: alAbrirPapelera) { Label("Papelera", systemImage: "trash") }
                }
            } label: {
                Label("Más", systemImage: "ellipsis")
            }
            .help("Más")
        }
    }

    @ToolbarContentBuilder
    private var barraDeSeleccion: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button(seleccion.count == elementos.count ? "Ninguno" : "Todo") {
                seleccion = seleccion.count == elementos.count ? [] : Set(elementos.map(\.ruta))
            }
        }
        ToolbarItem(placement: .confirmationAction) {
            Button("Hecho") { terminarSeleccion() }
        }
        ToolbarItemGroup(placement: .bottomBar) {
            if estado.puedeGestionar {
                Button { moviendoSeleccion = true } label: { Label("Mover", systemImage: "folder") }
                    .help("Mover")
            }
            Spacer()
            Button {
                let lista = elegidos
                let todosDestacados = lista.allSatisfy { estado.esFavorito($0) }
                terminarSeleccion()
                Task { for elemento in lista { await estado.ponerFavorito(elemento, !todosDestacados) } }
            } label: {
                Label(elegidos.allSatisfy { estado.esFavorito($0) } && !elegidos.isEmpty ? "Quitar de destacados" : "Destacar",
                      systemImage: "star")
            }
            .help("Destacar")
            Spacer()
            Button {
                let archivos = elegidos.filter { !$0.esCarpeta }
                terminarSeleccion()
                Task { for elemento in archivos { await estado.marcarSinConexion(elemento, true) } }
            } label: {
                Label("Disponible sin conexión", systemImage: "arrow.down.circle")
            }
            .disabled(elegidos.allSatisfy(\.esCarpeta))
            .help("Disponible sin conexión")
            if estado.puedeGestionar {
                Spacer()
                Button(role: .destructive) { tirandoSeleccion = true } label: { Label("A la papelera", systemImage: "trash") }
                    .tint(.red)
                    .help("A la papelera")
            }
        }
    }
    #endif

    // MARK: - Selección

    private var tituloDeSeleccion: String {
        switch seleccion.count {
        case 0: return "Elige"
        case 1: return "1 elegido"
        default: return "\(seleccion.count) elegidos"
        }
    }

    private func textoDeCuantos(_ cuantos: Int) -> String {
        cuantos == 1 ? "1 elemento" : "\(cuantos) elementos"
    }

    private func empezarSeleccion(_ elemento: Elemento?) {
        seleccion = elemento.map { [$0.ruta] } ?? []
        seleccionando = true
    }

    private func terminarSeleccion() {
        seleccionando = false
        seleccion = []
    }

    private func alternar(_ elemento: Elemento) {
        if seleccion.contains(elemento.ruta) { seleccion.remove(elemento.ruta) } else { seleccion.insert(elemento.ruta) }
    }

    private func moverTodos(_ lista: [Elemento], a destino: String) async {
        var movidos = 0
        for elemento in lista where elemento.carpeta != RutaArchivos.limpiar(destino) {
            // Una carpeta no puede ir dentro de sí misma: esa se salta.
            if elemento.esCarpeta && RutaArchivos.estaDentro(destino, de: elemento.ruta) { continue }
            if await estado.mover(elemento, a: destino) { movidos += 1 }
        }
        if movidos > 0 {
            estado.avisar(movidos == 1 ? "1 elemento movido a «\(RutaArchivos.titulo(destino))»." : "\(movidos) elementos movidos a «\(RutaArchivos.titulo(destino))».")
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

/// Lo que se ha abierto o destacado en este aparato: Recientes y Destacados.
public struct VistaListaLocal: View {
    public enum Cual { case recientes, favoritos }

    @Bindable var estado: EstadoApp
    public var cual: Cual
    @State private var accion: AccionPedida?

    public init(estado: EstadoApp, cual: Cual) {
        self.estado = estado
        self.cual = cual
    }

    /// Una vez cada ruta (lo más reciente primero, que es como llega).
    private var elementos: [Elemento] {
        var vistos: Set<String> = []
        return (cual == .recientes ? estado.recientes : estado.favoritos).filter { vistos.insert($0.ruta).inserted }
    }

    public var body: some View {
        List {
            ForEach(elementos) { elemento in
                FilaConAcciones(estado: estado, elemento: elemento, mostrarCarpeta: true, pedir: { accion = $0 })
            }
        }
        .listStyle(.plain)
        .overlay {
            if elementos.isEmpty {
                if cual == .recientes {
                    VistaVacia(simbolo: "clock", titulo: "Nada reciente", detalle: "Lo que abras en este \(Aparato.nombreDelSitio) saldrá aquí.")
                } else {
                    VistaVacia(simbolo: "star", titulo: "Sin destacados",
                               detalle: "Toca «⋯» en un archivo o una carpeta, o mantenlo pulsado, y elige «Destacar».")
                }
            }
        }
        .navigationTitle(cual == .recientes ? "Recientes" : "Destacados")
        .modifier(BuscadorDeArchivos(estado: estado, carpeta: "", siempreVisible: true))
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
            if !estado.papelera.isEmpty {
                Section {
                    ForEach(estado.papelera) { elemento in
                        fila(elemento)
                    }
                } header: {
                    Text("Lo que está aquí se borra solo a los 30 días. Hasta entonces se puede recuperar, con su mismo ID.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .textCase(nil)
                        .padding(.bottom, 4)
                }
            }
        }
        .listStyle(.plain)
        .overlay {
            if estado.papelera.isEmpty {
                VistaVacia(simbolo: "trash", titulo: "La papelera está vacía", detalle: "Lo que tires se guarda aquí 30 días y se puede recuperar.")
            }
        }
        .navigationTitle("Papelera")
        .refreshable { await estado.cargarPapelera() }
        .task { await estado.cargarPapelera() }
    }

    private func fila(_ elemento: ElementoDePapelera) -> some View {
        HStack(spacing: 14) {
            IconoDeElemento(elemento: Elemento(tipo: elemento.tipo, titulo: elemento.nombre, ruta: elemento.ruta), tamano: 30)
            VStack(alignment: .leading, spacing: 3) {
                Text(elemento.nombre)
                    .lineLimit(2)
                    .truncationMode(.middle)
                Text(detalle(elemento))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            if estado.puedeGestionar {
                Button {
                    Task { await estado.recuperar(elemento) }
                } label: {
                    Label("Recuperar", systemImage: "arrow.uturn.backward")
                        .labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Recuperar \(elemento.nombre)")
                .help("Recuperar")
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAction(named: "Recuperar") { Task { await estado.recuperar(elemento) } }
        .swipeActions(edge: .leading) {
            if estado.puedeGestionar {
                Button { Task { await estado.recuperar(elemento) } } label: { Label("Recuperar", systemImage: "arrow.uturn.backward") }
                    .tint(.accentColor)
            }
        }
        .contextMenu {
            if estado.puedeGestionar {
                Button { Task { await estado.recuperar(elemento) } } label: { Label("Recuperar", systemImage: "arrow.uturn.backward") }
            }
        }
    }

    private func detalle(_ elemento: ElementoDePapelera) -> String {
        var partes = ["Estaba en «\(RutaArchivos.titulo(RutaArchivos.padre(elemento.ruta)))»"]
        if let caduca = elemento.caduca { partes.append("se borra el \(caduca.formatted(.dateTime.day().month(.abbreviated)))") }
        return partes.joined(separator: " · ")
    }
}
