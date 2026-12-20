// SPDX-License-Identifier: AGPL-3.0
// La columna del navegador en el Mac: las migas de pan y la lista de la carpeta actual (o de Recientes, Destacados,
// Compartidos y Papelera), con sus estados vacíos, de carga y de error. Reutiliza las filas y los modelos de la app común.

import AppKit
import AteneaKit
import SwiftUI
import UniformTypeIdentifiers

/// La columna central: navegar por las carpetas de «Mi unidad» y las demás secciones de la barra lateral.
public struct VistaNavegadorMac: View {
    /// Las listas locales (lo que no es una carpeta de «Mi unidad»).
    public enum ListaLocal: Equatable {
        case recientes
        case destacados
    }

    @Bindable var estado: EstadoApp
    @Bindable var navegador: NavegadorMac
    public var alEmparejar: () -> Void

    @State private var accion: AccionPedida?
    @State private var creandoCarpeta = false
    @State private var nombreDeCarpeta = ""
    @State private var importando = false

    public init(estado: EstadoApp, navegador: NavegadorMac, alEmparejar: @escaping () -> Void) {
        self.estado = estado
        self.navegador = navegador
        self.alEmparejar = alEmparejar
    }

    public var body: some View {
        Group {
            switch navegador.seccion {
            case .miUnidad:
                miUnidad
            case .recientes:
                listaLocal(.recientes)
            case .destacados:
                listaLocal(.destacados)
            case .compartidos:
                compartidos
            case .papelera:
                papelera
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationTitle(tituloDeLaColumna)
        .navigationSubtitle(subtituloDeLaColumna)
        .toolbar { barra }
        .hojasDeAcciones(estado: estado, accion: $accion)
        .alert("Carpeta nueva", isPresented: $creandoCarpeta) {
            TextField("Nombre", text: $nombreDeCarpeta)
                .accessibilityLabel("Nombre de la carpeta nueva")
            Button("Cancelar", role: .cancel) {}
            Button("Crear") {
                let nombre = nombreDeCarpeta
                let carpeta = navegador.ruta
                Task { await estado.crearCarpeta(nombre, en: carpeta) }
            }
        } message: {
            Text("En «\(navegador.titulo)».")
        }
        .fileImporter(isPresented: $importando, allowedContentTypes: [.item], allowsMultipleSelection: true) { resultado in
            guard case let .success(urls) = resultado else { return }
            let carpeta = navegador.ruta
            Task { for url in urls { await estado.subir(url, a: carpeta) } }
        }
    }

    // MARK: - Títulos de la columna

    private var tituloDeLaColumna: String {
        navegador.seccion == .miUnidad ? navegador.titulo : navegador.seccion.titulo
    }

    private var subtituloDeLaColumna: String {
        guard estado.emparejado else { return "Sin emparejar" }
        if estado.sinConexion { return "Sin conexión" }
        guard navegador.seccion == .miUnidad else { return "" }
        let cuantos = navegador.elementos(en: estado).count
        return cuantos == 1 ? "1 elemento" : "\(cuantos) elementos"
    }

    // MARK: - Mi unidad

    @ViewBuilder
    private var miUnidad: some View {
        switch navegador.estadoDeLista(en: estado) {
        case .sinEmparejar:
            vistaSinEmparejar
        case .cargando:
            vistaCargando
        case let .error(mensaje):
            vistaDeError(mensaje)
        case .vacio:
            VistaVacia(
                simbolo: "folder",
                titulo: "Carpeta vacía",
                detalle: estado.puedeGestionar ? "Crea una carpeta o sube un archivo con «+»." : "Aquí no hay nada todavía.",
                accion: estado.puedeGestionar ? (titulo: "Nueva carpeta", simbolo: "folder.badge.plus", hacer: { nombreDeCarpeta = ""; creandoCarpeta = true }) : nil
            )
        case .conElementos:
            VStack(spacing: 0) {
                migas
                Divider()
                listaDeElementos(navegador.elementos(en: estado))
            }
        }
    }

    private var migas: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 2) {
                ForEach(navegador.camino, id: \.self) { carpeta in
                    if !carpeta.isEmpty {
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                    Button {
                        navegador.irA(carpeta)
                    } label: {
                        Text(RutaArchivos.titulo(carpeta))
                            .font(.subheadline.weight(carpeta == navegador.ruta ? .semibold : .regular))
                            .foregroundStyle(carpeta == navegador.ruta ? Color.primary : Color.accentColor)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 5)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(carpeta == navegador.ruta)
                    .accessibilityLabel("Ir a \(RutaArchivos.titulo(carpeta))")
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
        }
    }

    // MARK: - Recientes y Destacados

    @ViewBuilder
    private func listaLocal(_ cual: ListaLocal) -> some View {
        switch navegador.estadoDeLista(en: estado) {
        case .sinEmparejar:
            vistaSinEmparejar
        case .cargando:
            vistaCargando
        case let .error(mensaje):
            vistaDeError(mensaje)
        case .vacio:
            if cual == .recientes {
                VistaVacia(simbolo: "clock", titulo: "Nada reciente", detalle: "Lo que abras en este Mac saldrá aquí.")
            } else {
                VistaVacia(simbolo: "star", titulo: "Sin destacados", detalle: "Marca un archivo o una carpeta con «Destacar» y aparecerá aquí.")
            }
        case .conElementos:
            listaDeElementos(navegador.elementos(en: estado))
        }
    }

    // MARK: - La lista de elementos

    private func listaDeElementos(_ elementos: [Elemento]) -> some View {
        List(selection: $navegador.seleccion) {
            ForEach(elementos) { elemento in
                FilaDeElemento(
                    elemento: elemento,
                    marcado: estado.estaMarcado(elemento),
                    favorito: estado.esFavorito(elemento),
                    cargando: estado.abriendo == elemento.ruta,
                    mostrarCarpeta: navegador.seccion != .miUnidad
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .tag(elemento.id)
                .onTapGesture(count: 2) { abrir(elemento) }
                .contextMenu {
                    MenuDeAcciones(estado: estado, elemento: elemento, pedir: { accion = $0 })
                }
                .accessibilityAction(named: "Abrir") { abrir(elemento) }
            }
        }
        .listStyle(.plain)
    }

    /// Abre un elemento: una carpeta se navega; un archivo se baja y se abre con la app del sistema.
    private func abrir(_ elemento: Elemento) {
        if elemento.esCarpeta {
            navegador.abrir(elemento)
        } else {
            Task {
                if let abierto = await estado.abrir(elemento) {
                    NSWorkspace.shared.open(abierto.url)
                }
            }
        }
    }

    // MARK: - Compartidos

    @ViewBuilder
    private var compartidos: some View {
        if !estado.emparejado {
            vistaSinEmparejar
        } else if !estado.puedeCompartir {
            VistaVacia(
                simbolo: "person.2",
                titulo: "Sin permiso para compartir",
                detalle: "Este \(Aparato.nombreDelSitio) puede ver tus archivos, pero no compartirlos: el dueño eligió sus permisos al emparejarlo."
            )
        } else {
            switch navegador.estadoDeLista(en: estado) {
            case .conElementos:
                List {
                    ForEach(estado.enlaces) { enlace in
                        HStack(spacing: 8) {
                            FilaDeEnlace(enlace: enlace)
                            Spacer(minLength: 8)
                            if enlace.revocado == nil {
                                Button(role: .destructive) {
                                    Task { await estado.revocar(enlace) }
                                } label: {
                                    Label("Revocar", systemImage: "link.badge.minus")
                                }
                                .buttonStyle(.borderless)
                                .help("Revocar el enlace")
                            }
                        }
                        .contextMenu {
                            if enlace.revocado == nil {
                                Button(role: .destructive) {
                                    Task { await estado.revocar(enlace) }
                                } label: {
                                    Label("Revocar", systemImage: "link.badge.minus")
                                }
                            }
                        }
                        .accessibilityAction(named: "Revocar") {
                            if enlace.revocado == nil { Task { await estado.revocar(enlace) } }
                        }
                    }
                }
                .listStyle(.plain)
            case let .error(mensaje):
                vistaDeError(mensaje)
            case .cargando:
                vistaCargando
            case .sinEmparejar:
                vistaSinEmparejar
            case .vacio:
                VistaVacia(
                    simbolo: "person.2",
                    titulo: "Nada compartido",
                    detalle: "Comparte un archivo con enlace desde su detalle: los enlaces salen aquí, con su caducidad y sus usos."
                )
            }
        }
    }

    // MARK: - Papelera

    @ViewBuilder
    private var papelera: some View {
        if !estado.emparejado {
            vistaSinEmparejar
        } else {
            switch navegador.estadoDeLista(en: estado) {
            case .conElementos:
                List {
                    ForEach(estado.papelera) { elemento in
                        HStack(spacing: 12) {
                            IconoDeElemento(
                                elemento: Elemento(tipo: elemento.tipo, titulo: elemento.nombre, ruta: elemento.ruta),
                                tamano: 30
                            )
                            VStack(alignment: .leading, spacing: 2) {
                                Text(elemento.nombre)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Text(detalleDePapelera(elemento))
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 8)
                            if estado.puedeGestionar {
                                Button {
                                    Task { await estado.recuperar(elemento) }
                                } label: {
                                    Label("Recuperar", systemImage: "arrow.uturn.backward")
                                }
                                .buttonStyle(.borderless)
                                .help("Recuperar")
                            }
                        }
                        .padding(.vertical, 4)
                        .accessibilityElement(children: .combine)
                        .contextMenu {
                            if estado.puedeGestionar {
                                Button {
                                    Task { await estado.recuperar(elemento) }
                                } label: {
                                    Label("Recuperar", systemImage: "arrow.uturn.backward")
                                }
                            }
                        }
                        .accessibilityAction(named: "Recuperar") {
                            if estado.puedeGestionar { Task { await estado.recuperar(elemento) } }
                        }
                    }
                }
                .listStyle(.plain)
            case let .error(mensaje):
                vistaDeError(mensaje)
            case .cargando:
                vistaCargando
            case .sinEmparejar:
                vistaSinEmparejar
            case .vacio:
                VistaVacia(
                    simbolo: "trash",
                    titulo: "La papelera está vacía",
                    detalle: "Lo que tires se guarda aquí 30 días y se puede recuperar."
                )
            }
        }
    }

    private func detalleDePapelera(_ elemento: ElementoDePapelera) -> String {
        var partes = ["Estaba en «\(RutaArchivos.titulo(RutaArchivos.padre(elemento.ruta)))»"]
        if let caduca = elemento.caduca {
            partes.append("se borra el \(caduca.formatted(.dateTime.day().month(.abbreviated)))")
        }
        return partes.joined(separator: " · ")
    }

    // MARK: - Estados que se repiten

    private var vistaSinEmparejar: some View {
        VistaVacia(
            simbolo: "folder.badge.person.crop",
            titulo: "Sin emparejar",
            detalle: "Empareja este Mac con tu instalación para ver tus archivos.",
            accion: (titulo: "Emparejar…", simbolo: "link", hacer: alEmparejar)
        )
    }

    private var vistaCargando: some View {
        ProgressView("Cargando…")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func vistaDeError(_ mensaje: String) -> some View {
        VistaVacia(
            simbolo: "exclamationmark.triangle",
            titulo: "No he podido cargar",
            detalle: mensaje,
            accion: (titulo: "Reintentar", simbolo: "arrow.clockwise", hacer: { Task { await recargar() } })
        )
    }

    // MARK: - La barra de la columna

    @ToolbarContentBuilder
    private var barra: some ToolbarContent {
        ToolbarItemGroup(placement: .navigation) {
            Button { navegador.volver() } label: {
                Label("Atrás", systemImage: "chevron.left")
            }
            .disabled(!(navegador.seccion == .miUnidad && navegador.puedeVolver))
            .help("Atrás")
            .accessibilityLabel("Atrás")
            Button { navegador.avanzar() } label: {
                Label("Adelante", systemImage: "chevron.right")
            }
            .disabled(!(navegador.seccion == .miUnidad && navegador.puedeAvanzar))
            .help("Adelante")
            .accessibilityLabel("Adelante")
        }
        ToolbarItemGroup(placement: .primaryAction) {
            Button {
                Task { await recargar() }
            } label: {
                Label("Actualizar", systemImage: "arrow.clockwise")
            }
            .disabled(!estado.emparejado)
            .help("Actualizar")
            .accessibilityLabel("Actualizar")
            if navegador.seccion == .miUnidad && estado.puedeGestionar {
                Menu {
                    Button {
                        nombreDeCarpeta = ""
                        creandoCarpeta = true
                    } label: {
                        Label("Carpeta nueva…", systemImage: "folder.badge.plus")
                    }
                    Button {
                        importando = true
                    } label: {
                        Label("Subir archivo…", systemImage: "arrow.up.doc")
                    }
                } label: {
                    Label("Añadir", systemImage: "plus")
                }
                .help("Crear una carpeta o subir un archivo")
                .accessibilityLabel("Añadir")
            }
        }
    }

    private func recargar() async {
        switch navegador.seccion {
        case .miUnidad:
            await estado.cargar(carpeta: navegador.ruta)
        case .recientes, .destacados:
            await estado.cargarLoLocal()
        case .compartidos:
            await estado.cargarEnlaces()
        case .papelera:
            await estado.cargarPapelera()
        }
    }
}
