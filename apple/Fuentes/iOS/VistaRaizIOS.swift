// SPDX-License-Identifier: AGPL-3.0
// La app de Correo en el iPhone: una lista, el mensaje, y deslizar para ordenar.

import AteneaKit
import SwiftUI

/// La raíz de la app en el iPhone.
public struct VistaRaizIOS: View {
    @Bindable var estado: EstadoApp
    @State private var camino = NavigationPath()
    @State private var redactando: EnvioEnCurso?
    @State private var emparejando = false
    @State private var ajustes = false

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        TabView {
            NavigationStack(path: $camino) {
                VistaBandeja(estado: estado) { mensaje in
                    NavigationLink(value: mensaje) {
                        FilaDeMensaje(
                            mensaje: mensaje,
                            colorDeCuenta: estado.colorDeCuenta(mensaje.cuenta),
                            mostrarCuenta: estado.cuentaFiltrada == nil && estado.cuentas.count > 1
                        )
                    }
                }
                .navigationTitle(estado.buzon.titulo)
                .navigationBarTitleDisplayMode(.inline)
                .navigationDestination(for: MensajeResumen.self) { mensaje in
                    VistaLectura(
                        estado: estado,
                        alContestar: { modo, completo in
                            Task { await contestar(modo, a: completo) }
                        },
                        alArchivar: { completo in
                            Task {
                                await estado.mover([completo.id], a: "archivar")
                                estado.cerrarMensaje()
                                if !camino.isEmpty { camino.removeLast() }
                            }
                        }
                    )
                    .task { await estado.abrir(mensaje) }
                }
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Button {
                            redactarNuevo()
                        } label: {
                            Label("Redactar", systemImage: "square.and.pencil")
                        }
                        .disabled(!estado.puedeEnviar)
                    }
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            ajustes = true
                        } label: {
                            Label("Ajustes", systemImage: "gearshape")
                        }
                    }
                }
            }
            .tabItem {
                Label("Correo", systemImage: "tray.full")
            }

            NavigationStack {
                VistaAjustes(estado: estado, alEmparejar: { emparejando = true })
            }
            .tabItem {
                Label("Ajustes", systemImage: "gearshape")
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
            }
        }
        .sheet(isPresented: $emparejando) {
            VistaEmparejar(estado: estado) {
                emparejando = false
            }
        }
        // La banda va en la raíz: con un mensaje abierto (empujado por encima de la lista) también se ve el «deshacer» de un envío.
        .safeAreaInset(edge: .bottom) {
            BandaDeEstado(estado: estado)
        }
        .task {
            await estado.arrancar()
            if !estado.emparejado { emparejando = true }
            estado.empezarEventos()
        }
        .onChange(of: estado.necesitaEmparejar) { _, haceFalta in
            if haceFalta { emparejando = true }
        }
        .onChange(of: estado.seleccionado) { _, nuevo in
            // Si se vacía la selección (al archivar), se cierra el mensaje.
            if nuevo == nil { estado.cerrarMensaje() }
        }
    }

    private func redactarNuevo() {
        let cuenta = estado.cuentaFiltrada ?? estado.cuentas.first?.correo ?? ""
        redactando = EnvioEnCurso(borrador: Borrador.nuevo(cuenta: cuenta))
    }

    private func contestar(_ modo: ModoRespuesta, a mensaje: MensajeCompleto) async {
        guard let cliente = estado.cliente else { return }
        do {
            let preparado = try await cliente.preparar(id: mensaje.id, modo: modo)
            redactando = EnvioEnCurso(
                borrador: Borrador.contestar(preparado, cuenta: mensaje.cuenta)
            )
        } catch {
            estado.avisar("No he podido preparar la respuesta.", esError: true)
        }
    }
}
