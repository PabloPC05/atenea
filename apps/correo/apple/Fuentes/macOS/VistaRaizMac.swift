// SPDX-License-Identifier: AGPL-3.0
// La app de Correo en el Mac: tres columnas (buzones, lista y lectura), la búsqueda en la barra, acciones al pasar el ratón por
// una fila, menús con sus atajos y una ventana aparte para cada correo que se redacta.

import AteneaKit
import SwiftUI

/// La raíz de la app en el Mac.
public struct VistaRaizMac: View {
    @Bindable var estado: EstadoApp
    @State private var emparejando = false
    /// La barra lateral se puede plegar: la decide SwiftUI con `NavigationSplitView`, no una constante.
    @State private var columnas: NavigationSplitViewVisibility = .all
    /// La paleta de navegación (⌘K): busca buzones y cuentas y lleva a ellos sin salir del teclado.
    @State private var paleta = ModeloPaleta()
    @Environment(\.openWindow) private var abrirVentana

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        NavigationSplitView(columnVisibility: $columnas) {
            VistaBuzones(estado: estado, alRedactar: { redactarNuevo() })
                .navigationSplitViewColumnWidth(min: 200, ideal: 230, max: 320)
        } content: {
            VistaBandeja(estado: estado, alResponder: { conversacion in
                Task { await contestarDesdeLaLista(conversacion) }
            }) { conversacion in
                FilaConAcciones(estado: estado, conversacion: conversacion)
                    .tag(conversacion.id)
            }
            .navigationTitle(tituloDeLaBandeja)
            .navigationSubtitle(subtitulo)
            .navigationSplitViewColumnWidth(min: 320, ideal: 380)
            .toolbar {
                ToolbarItem {
                    Button {
                        Task { await estado.cargarBandeja() }
                    } label: {
                        Label("Actualizar", systemImage: "arrow.clockwise")
                    }
                    .help("Traer el correo nuevo")
                }
            }
            .onChange(of: estado.seleccionado) { _, nuevo in
                guard let id = nuevo, let mensaje = estado.mensajes.first(where: { $0.id == id }) else { return }
                Task { await estado.abrir(mensaje) }
            }
        } detail: {
            VistaLectura(
                estado: estado,
                alContestar: { accion, completo in
                    Task { await contestar(accion, a: completo) }
                },
                alMover: { completo, destino in
                    Task {
                        await estado.mover([completo.id], a: destino)
                        estado.cerrarMensaje()
                    }
                }
            )
            .navigationSplitViewColumnWidth(min: 440, ideal: 620)
            // Los avisos, abajo en la columna de lectura: no tapan la lista ni la barra lateral.
            .overlay(alignment: .bottom) {
                BandaDeEstado(estado: estado)
                    .frame(maxWidth: 520)
                    .padding(.bottom, 16)
            }
        }
        .overlay {
            VistaPaletaDeNavegacion(modelo: paleta, estado: estado)
        }
        .background {
            // El escucha del teclado vive en la ventana principal y no recibe clics: en Redactar las teclas no se tocan.
            AtajosDePaleta(modelo: paleta, estado: estado)
                .allowsHitTesting(false)
        }
        .sheet(isPresented: $emparejando) {
            VistaEmparejar(estado: estado) {
                emparejando = false
            }
            .frame(minWidth: 520, minHeight: 600)
        }
        .task {
            await estado.arrancar()
            if !estado.emparejado { emparejando = true }
            estado.empezarEventos()
        }
        .onChange(of: estado.necesitaEmparejar) { _, haceFalta in
            if haceFalta { emparejando = true }
        }
        .onChange(of: estado.pidiendoEmparejar) { _, pedido in
            if pedido {
                emparejando = true
                estado.pidiendoEmparejar = false
            }
        }
    }

    private var tituloDeLaBandeja: String {
        estado.consulta.isEmpty ? estado.buzon.titulo : "Resultados"
    }

    private var subtitulo: String {
        if let cuenta = estado.cuentaFiltrada { return cuenta }
        let sinLeer = estado.conversaciones.filter { !$0.leida }.count
        return sinLeer == 0 ? "" : (sinLeer == 1 ? "1 sin leer" : "\(sinLeer) sin leer")
    }

    private func redactarNuevo() {
        let cuenta = estado.cuentaFiltrada ?? estado.cuentas.first?.correo ?? ""
        abrirRedaccion(Borrador.nuevo(cuenta: cuenta))
    }

    private func abrirRedaccion(_ borrador: Borrador) {
        let id = UUID()
        estado.redacciones[id] = borrador
        abrirVentana(id: VentanaDeRedactar.identificador, value: id)
    }

    private func contestar(_ accion: AccionDeLectura, a mensaje: MensajeCompleto) async {
        if let borrador = await estado.prepararRespuesta(a: mensaje, modo: accion.modo, aTodos: accion.aTodos) {
            abrirRedaccion(borrador)
        }
    }

    private func contestarDesdeLaLista(_ conversacion: EstadoApp.Conversacion) async {
        let resumen = conversacion.mensaje
        let completo = MensajeCompleto(id: resumen.id, cuenta: resumen.cuenta, fecha: resumen.fecha, de: resumen.de, asunto: resumen.asunto)
        await contestar(.responder, a: completo)
    }
}

/// Una fila de la lista del Mac: al pasar el ratón por encima, archivar, papelera y leído/no leído a mano.
struct FilaConAcciones: View {
    @Bindable var estado: EstadoApp
    var conversacion: EstadoApp.Conversacion
    @State private var encima = false

    var body: some View {
        FilaDeConversacion(
            conversacion: conversacion,
            colorDeCuenta: estado.colorDeCuenta(conversacion.mensaje.cuenta),
            mostrarCuenta: estado.cuentaFiltrada == nil && estado.cuentas.count > 1
        )
        .overlay(alignment: .bottomTrailing) {
            if encima, estado.puedeGestionar {
                HStack(spacing: 2) {
                    boton("Archivar", "archivebox") { await estado.mover(conversacion.ids, a: "archivar") }
                    boton("Mover a la papelera", "trash") { await estado.mover(conversacion.ids, a: "papelera") }
                    boton(
                        conversacion.leida ? "Marcar como no leído" : "Marcar como leído",
                        conversacion.leida ? "envelope.badge" : "envelope.open"
                    ) { await estado.marcar(conversacion.ids, leido: !conversacion.leida) }
                }
                .padding(3)
                .glassEffect(.regular, in: Capsule())
                .transition(.opacity)
            }
        }
        .onHover { dentro in
            encima = dentro
        }
    }

    private func boton(_ titulo: String, _ simbolo: String, _ hacer: @escaping () async -> Void) -> some View {
        Button {
            Task { await hacer() }
        } label: {
            Image(systemName: simbolo)
                .frame(width: 26, height: 26)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .help(titulo)
        .accessibilityLabel(titulo)
    }
}

/// La ventana de redactar: un borrador de `EstadoApp.redacciones`, que se suelta al cerrarla.
struct VentanaDeRedactar: View {
    static let identificador = "redactar"

    @Bindable var estado: EstadoApp
    var id: UUID?
    @Environment(\.dismiss) private var cerrar

    var body: some View {
        if let id, let borrador = estado.redacciones[id] {
            VistaRedactar(estado: estado, borrador: borrador) {
                estado.redacciones[id] = nil
                cerrar()
            }
        } else {
            VistaVacia(simbolo: "square.and.pencil", titulo: "Nada que redactar", detalle: "Este borrador ya se ha cerrado.")
                .frame(minWidth: 400, minHeight: 300)
        }
    }
}

/// Los menús del Mac: todo lo de la barra de herramientas también está aquí, con su atajo.
struct ComandosDelCorreo: Commands {
    @Bindable var estado: EstadoApp
    @Environment(\.openWindow) private var abrirVentana

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("Redactar") {
                let borrador = Borrador.nuevo(cuenta: estado.cuentaFiltrada ?? estado.cuentas.first?.correo ?? "")
                abrir(borrador)
            }
            .keyboardShortcut("n", modifiers: .command)
            .disabled(!estado.puedeEnviar)
        }
        CommandMenu("Mensaje") {
            Button("Responder") { contestar(.responder) }
                .keyboardShortcut("r", modifiers: .command)
                .disabled(estado.abierto == nil || !estado.puedeEnviar)
            Button("Responder a todos") { contestar(.responderATodos) }
                .keyboardShortcut("r", modifiers: [.command, .option])
                .disabled(estado.abierto == nil || !estado.puedeEnviar)
            Button("Reenviar") { contestar(.reenviar) }
                .keyboardShortcut("r", modifiers: [.command, .shift])
                .disabled(estado.abierto == nil || !estado.puedeEnviar)
            Divider()
            // ⌫ solo archiva desde la ventana del correo (el botón de la lectura): en el menú iría también a la ventana de
            // redactar, y borrar una letra no puede archivar nada.
            Button("Archivar") { mover("archivar") }
                .keyboardShortcut("a", modifiers: [.command, .control])
                .disabled(estado.abierto == nil || !estado.puedeGestionar)
            Button("Mover a la papelera") { mover("papelera") }
                .keyboardShortcut(.delete, modifiers: .command)
                .disabled(estado.abierto == nil || !estado.puedeGestionar)
            Button("Marcar como spam") { mover("spam") }
                .disabled(estado.abierto == nil || !estado.puedeGestionar)
            Divider()
            Button("Marcar como no leído") {
                if let abierto = estado.abierto { Task { await estado.marcar([abierto.id], leido: false) } }
            }
            .keyboardShortcut("l", modifiers: [.command, .shift])
            .disabled(estado.abierto == nil || !estado.puedeGestionar)
            Button(estado.abierto?.destacado == true ? "Quitar de destacados" : "Destacar") {
                if let abierto = estado.abierto {
                    Task { await estado.marcar([abierto.id], destacado: !abierto.destacado) }
                }
            }
            .keyboardShortcut("s", modifiers: [.command, .shift])
            .disabled(estado.abierto == nil || !estado.puedeGestionar)
            Divider()
            Button("Actualizar") { Task { await estado.cargarBandeja() } }
                .keyboardShortcut("r", modifiers: [.command, .control])
        }
    }

    private func abrir(_ borrador: Borrador) {
        let id = UUID()
        estado.redacciones[id] = borrador
        abrirVentana(id: VentanaDeRedactar.identificador, value: id)
    }

    private func contestar(_ accion: AccionDeLectura) {
        guard let abierto = estado.abierto else { return }
        Task {
            if let borrador = await estado.prepararRespuesta(a: abierto, modo: accion.modo, aTodos: accion.aTodos) {
                abrir(borrador)
            }
        }
    }

    private func mover(_ destino: String) {
        guard let abierto = estado.abierto else { return }
        Task {
            await estado.mover([abierto.id], a: destino)
            estado.cerrarMensaje()
        }
    }
}
