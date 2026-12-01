// SPDX-License-Identifier: AGPL-3.0
// La app de Correo en el Mac: tres columnas, teclado y ventanas como las de siempre.

import AteneaKit
import SwiftUI

/// La raíz de la app en el Mac.
public struct VistaRaizMac: View {
    @Bindable var estado: EstadoApp
    @State private var redactando: EnvioEnCurso?
    @State private var emparejando = false
    @State private var ajustes = false

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        NavigationSplitView(columnVisibility: .constant(.all)) {
            VistaBuzones(estado: estado)
                .navigationSplitViewColumnWidth(min: 190, ideal: 220, max: 320)
                .toolbar {
                    ToolbarItem {
                        Button {
                            redactarNuevo()
                        } label: {
                            Label("Redactar", systemImage: "square.and.pencil")
                        }
                        .keyboardShortcut("n", modifiers: .command)
                        .disabled(!estado.puedeEnviar)
                    }
                }
        } content: {
            VistaBandeja(estado: estado) { mensaje in
                FilaDeMensaje(
                    mensaje: mensaje,
                    colorDeCuenta: estado.colorDeCuenta(mensaje.cuenta),
                    mostrarCuenta: estado.cuentaFiltrada == nil && estado.cuentas.count > 1
                )
                .tag(mensaje.id)
            }
            .navigationTitle(estado.buzon.titulo)
            .navigationSplitViewColumnWidth(min: 300, ideal: 360)
            .onChange(of: estado.seleccionado) { _, nuevo in
                guard let id = nuevo, let mensaje = estado.mensajes.first(where: { $0.id == id }) else { return }
                Task { await estado.abrir(mensaje) }
            }
        } detail: {
            VistaLectura(
                estado: estado,
                alContestar: { modo, completo in
                    Task { await contestar(modo, a: completo) }
                },
                alArchivar: { completo in
                    Task {
                        await estado.mover([completo.id], a: "archivar")
                        estado.cerrarMensaje()
                    }
                }
            )
            .navigationSplitViewColumnWidth(min: 420, ideal: 560)
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    ajustes = true
                } label: {
                    Label("Ajustes", systemImage: "gearshape")
                }
                .keyboardShortcut(",", modifiers: .command)
            }
            ToolbarItem {
                Button {
                    if let completo = estado.abierto {
                        Task { await estado.marcar([completo.id], leido: false) }
                    }
                } label: {
                    Label("Marcar como no leído", systemImage: "envelope.badge")
                }
                .keyboardShortcut("l", modifiers: [.command, .shift])
                .disabled(estado.abierto == nil)
            }
        }
        .sheet(item: $redactando) { curso in
            VistaRedactar(estado: estado, borrador: curso.borrador) {
                redactando = nil
            }
        }
        .sheet(isPresented: $ajustes) {
            NavigationStack {
                VistaAjustes(estado: estado) {
                    ajustes = false
                    emparejando = true
                }
                .frame(minWidth: 520, minHeight: 480)
            }
        }
        .sheet(isPresented: $emparejando) {
            VistaEmparejar(estado: estado) {
                emparejando = false
            }
            .frame(minWidth: 520, minHeight: 520)
        }
        .task {
            await estado.arrancar()
            if !estado.emparejado { emparejando = true }
        }
    }

    private func redactarNuevo() {
        let cuenta = estado.cuentaFiltrada ?? estado.cuentas.first?.correo ?? ""
        redactando = EnvioEnCurso(borrador: Borrador.nuevo(cuenta: cuenta))
    }

    private func contestarElAbierto(_ modo: ModoRespuesta) {
        guard let completo = estado.abierto else { return }
        Task { await contestar(modo, a: completo) }
    }

    private func archivarElAbierto() {
        guard let completo = estado.abierto else { return }
        Task {
            await estado.mover([completo.id], a: "archivar")
            estado.cerrarMensaje()
        }
    }

    private func destacarElAbierto() {
        guard let completo = estado.abierto else { return }
        Task { await estado.marcar([completo.id], destacado: true) }
    }

    private func contestar(_ modo: ModoRespuesta, a mensaje: MensajeCompleto) async {
        guard let cliente = estado.cliente else { return }
        do {
            let preparado = try await cliente.preparar(id: mensaje.id, modo: modo)
            redactando = EnvioEnCurso(borrador: Borrador.contestar(preparado, cuenta: mensaje.cuenta))
        } catch {
            estado.avisar("No he podido preparar la respuesta.", esError: true)
        }
    }
}
