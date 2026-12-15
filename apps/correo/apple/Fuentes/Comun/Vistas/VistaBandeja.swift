// SPDX-License-Identifier: AGPL-3.0
// La bandeja unificada: todas las cuentas en una lista (una fila por conversación si el servidor las dice), y la barra lateral
// con «Redactar», los buzones y las cuentas.

import AteneaKit
import SwiftUI

/// La lista de la bandeja. Cada plataforma decide cómo se envuelve cada fila (un enlace en el iPhone, una fila seleccionable en
/// el Mac); deslizar, el menú contextual, cargar más, buscar y los estados vacíos son de aquí.
public struct VistaBandeja<Fila: View>: View {
    @Bindable var estado: EstadoApp
    /// Cómo se pinta cada fila: en el iPhone, un enlace; en el Mac, una fila con su selección.
    public var fila: (EstadoApp.Conversacion) -> Fila
    /// Responder a una fila desde su menú contextual (lo pone la raíz, que sabe abrir la redacción).
    public var alResponder: ((EstadoApp.Conversacion) -> Void)?

    @State private var busquedaPendiente: Task<Void, Never>?

    public init(
        estado: EstadoApp,
        alResponder: ((EstadoApp.Conversacion) -> Void)? = nil,
        @ViewBuilder fila: @escaping (EstadoApp.Conversacion) -> Fila
    ) {
        self.estado = estado
        self.alResponder = alResponder
        self.fila = fila
    }

    public var body: some View {
        List(selection: $estado.seleccionado) {
            if estado.mensajes.isEmpty, estado.cargando {
                // Esqueletos mientras llega la primera página: la lista no salta al cargar.
                ForEach(0 ..< 8, id: \.self) { _ in
                    FilaDeConversacion(conversacion: Self.esqueleto, colorDeCuenta: 0, mostrarCuenta: false)
                        .redacted(reason: .placeholder)
                        .accessibilityHidden(true)
                }
            }
            ForEach(estado.conversaciones) { conversacion in
                fila(conversacion)
                    #if os(iOS)
                    .swipeActions(edge: .leading, allowsFullSwipe: true) {
                        Button {
                            Task { await estado.marcar(conversacion.ids, leido: !conversacion.leida) }
                        } label: {
                            Label(
                                conversacion.leida ? "No leído" : "Leído",
                                systemImage: conversacion.leida ? "envelope.badge" : "envelope.open"
                            )
                        }
                        .tint(.blue)
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button {
                            Task { await estado.mover(conversacion.ids, a: "archivar") }
                        } label: {
                            Label("Archivar", systemImage: "archivebox")
                        }
                        .tint(.green)
                        Button(role: .destructive) {
                            Task { await estado.mover(conversacion.ids, a: "papelera") }
                        } label: {
                            Label("Papelera", systemImage: "trash")
                        }
                    }
                    #endif
                    .contextMenu { menuDeFila(conversacion) }
                    .onAppear {
                        // Al llegar a la última fila, la página siguiente (el cursor del §5), sin que haya que pedirla.
                        if conversacion.id == estado.conversaciones.last?.id, estado.siguiente != nil {
                            Task { await estado.cargarMas() }
                        }
                    }
            }
            // Si el servidor dice que hay más, se puede pedir también a mano (y con el teclado).
            if estado.siguiente != nil, !estado.mensajes.isEmpty {
                Button {
                    Task { await estado.cargarMas() }
                } label: {
                    HStack {
                        Spacer()
                        if estado.cargando {
                            ProgressView().controlSize(.small)
                        } else {
                            Text("Cargar más")
                                .foregroundStyle(Color.accentColor)
                        }
                        Spacer()
                    }
                    .frame(minHeight: 36)
                }
                .buttonStyle(.borderless)
                .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .overlay {
            if estado.mensajes.isEmpty, !estado.cargando {
                vacio
            }
        }
        .searchable(text: $estado.consulta, placement: Self.lugarDeLaBusqueda, prompt: "Buscar en el correo")
        .searchScopes($estado.buscarEnTodo) {
            Text(estado.buzon.titulo).tag(false)
            Text("Todo el correo").tag(true)
        }
        .onChange(of: estado.consulta) { _, _ in
            // Los resultados según se escribe, sin pedir uno por tecla.
            busquedaPendiente?.cancel()
            busquedaPendiente = Task {
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
                await estado.cargarBandeja()
            }
        }
        .onChange(of: estado.buscarEnTodo) { _, _ in
            guard !estado.consulta.isEmpty else { return }
            Task { await estado.cargarBandeja() }
        }
        .onSubmit(of: .search) {
            busquedaPendiente?.cancel()
            Task { await estado.cargarBandeja() }
        }
        .refreshable {
            await estado.cargarBandeja()
        }
    }

    @ViewBuilder
    private var vacio: some View {
        if !estado.consulta.isEmpty {
            VistaVacia(
                simbolo: "magnifyingglass",
                titulo: "Sin resultados",
                detalle: estado.buscarEnTodo
                    ? "Nada en tu correo con «\(estado.consulta)»."
                    : "Nada en \(estado.buzon.titulo) con «\(estado.consulta)». Prueba en todo el correo.",
                accion: estado.buscarEnTodo ? nil : ("Buscar en todo el correo", { estado.buscarEnTodo = true })
            )
        } else {
            VistaVacia(
                simbolo: estado.buzon.simbolo,
                titulo: estado.buzon == .entrada ? "Estás al día" : "\(estado.buzon.titulo) está vacío",
                detalle: estado.buzon == .entrada
                    ? "Cuando llegue correo, aparecerá aquí."
                    : "No hay nada en \(estado.buzon.titulo.lowercased()).",
                accion: ("Actualizar", { Task { await estado.cargarBandeja() } })
            )
        }
    }

    @ViewBuilder
    private func menuDeFila(_ conversacion: EstadoApp.Conversacion) -> some View {
        if let alResponder {
            Button {
                alResponder(conversacion)
            } label: {
                Label("Responder", systemImage: "arrowshape.turn.up.left")
            }
            Divider()
        }
        Button {
            Task { await estado.marcar(conversacion.ids, leido: !conversacion.leida) }
        } label: {
            Label(
                conversacion.leida ? "Marcar como no leído" : "Marcar como leído",
                systemImage: conversacion.leida ? "envelope.badge" : "envelope.open"
            )
        }
        Button {
            Task { await estado.marcar(conversacion.ids, destacado: !conversacion.destacada) }
        } label: {
            Label(conversacion.destacada ? "Quitar de destacados" : "Destacar", systemImage: conversacion.destacada ? "star.slash" : "star")
        }
        Divider()
        Button {
            Task { await estado.mover(conversacion.ids, a: "archivar") }
        } label: {
            Label("Archivar", systemImage: "archivebox")
        }
        Button {
            Task { await estado.mover(conversacion.ids, a: "spam") }
        } label: {
            Label("Marcar como spam", systemImage: "xmark.bin")
        }
        Button(role: .destructive) {
            Task { await estado.mover(conversacion.ids, a: "papelera") }
        } label: {
            Label("Mover a la papelera", systemImage: "trash")
        }
    }

    private static var lugarDeLaBusqueda: SearchFieldPlacement {
        #if os(iOS)
        .navigationBarDrawer(displayMode: .always)
        #else
        .toolbar
        #endif
    }

    private static var esqueleto: EstadoApp.Conversacion {
        EstadoApp.Conversacion(MensajeResumen(
            id: "esqueleto",
            cuenta: "",
            fecha: Date(),
            de: "Remitente de ejemplo",
            asunto: "Un asunto que se está cargando",
            extracto: "El principio del correo, que llega enseguida.",
            leido: true
        ))
    }
}

/// La barra lateral: «Redactar», los buzones (con los no leídos), las cuentas con su color y lo que espera sin conexión.
public struct VistaBuzones: View {
    @Bindable var estado: EstadoApp
    /// Abre la redacción (el botón grande de arriba). Sin él, no se enseña (en el iPhone, «Redactar» flota sobre la lista).
    public var alRedactar: (() -> Void)?
    /// Se llama al elegir un buzón o una cuenta (en el iPhone, para cerrar la hoja).
    public var alElegir: (() -> Void)?

    public init(estado: EstadoApp, alRedactar: (() -> Void)? = nil, alElegir: (() -> Void)? = nil) {
        self.estado = estado
        self.alRedactar = alRedactar
        self.alElegir = alElegir
    }

    private var seleccion: Binding<EstadoApp.Buzon?> {
        Binding(
            get: { estado.buzon },
            set: { nuevo in
                guard let nuevo else { return }
                elegir(buzon: nuevo)
            }
        )
    }

    public var body: some View {
        List(selection: seleccion) {
            if let alRedactar {
                Button(action: alRedactar) {
                    Label("Redactar", systemImage: "square.and.pencil")
                        .font(.body.weight(.semibold))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 4)
                }
                .buttonStyle(.glassProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .disabled(!estado.puedeEnviar)
                .help("Redactar un correo nuevo (⌘N)")
                .listRowSeparator(.hidden)
                .padding(.vertical, 8)
                .selectionDisabled()
            }

            Section {
                ForEach(EstadoApp.Buzon.enOrden) { buzon in
                    Label(buzon.titulo, systemImage: buzon.simbolo)
                        .badge(buzon == .entrada ? estado.noLeidosEnRecibidos : 0)
                        .tag(buzon)
                }
            }

            if !estado.cuentas.isEmpty {
                Section("Cuentas") {
                    filaDeCuenta(titulo: "Todas las cuentas", correo: nil, indice: nil)
                    ForEach(estado.cuentas.indices, id: \.self) { indice in
                        filaDeCuenta(titulo: estado.cuentas[indice].correo, correo: estado.cuentas[indice].correo, indice: indice)
                    }
                }
            }

            if estado.pendientes > 0 {
                Section("Sin conexión") {
                    Label("\(estado.pendientes) por mandar", systemImage: "clock.arrow.circlepath")
                        .foregroundStyle(.secondary)
                        .selectionDisabled()
                    Button {
                        Task { await estado.sincronizarPendientes() }
                    } label: {
                        Label("Mandar ahora", systemImage: "arrow.up.circle")
                    }
                    .buttonStyle(.borderless)
                    .selectionDisabled()
                }
            }
        }
        #if os(macOS)
        .listStyle(.sidebar)
        #else
        .listStyle(.insetGrouped)
        #endif
        .navigationTitle("Correo")
    }

    private func filaDeCuenta(titulo: String, correo: String?, indice: Int?) -> some View {
        Button {
            estado.cuentaFiltrada = correo
            Task { await estado.cargarBandeja() }
            alElegir?()
        } label: {
            HStack(spacing: 10) {
                Group {
                    if let indice {
                        Image(systemName: "circle.fill")
                            .foregroundStyle(ColorDeCuenta.color(indice))
                            .imageScale(.small)
                    } else {
                        Image(systemName: "tray.2")
                            .foregroundStyle(Color.accentColor)
                    }
                }
                .frame(width: 28)
                .accessibilityHidden(true)
                Text(titulo)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 4)
                if estado.cuentaFiltrada == correo {
                    Image(systemName: "checkmark")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                        .accessibilityLabel("elegida")
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .selectionDisabled()
    }

    private func elegir(buzon: EstadoApp.Buzon) {
        estado.buzon = buzon
        Task { await estado.cargarBandeja() }
        alElegir?()
    }
}
