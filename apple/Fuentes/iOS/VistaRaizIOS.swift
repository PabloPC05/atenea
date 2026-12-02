// SPDX-License-Identifier: AGPL-3.0
// La app de Archivos en el iPhone: pestañas (Archivos, Recientes, Favoritos, Enlaces y Buscar), la vista previa y la banda de abajo.

import AteneaKit
import SwiftUI

/// La raíz de la app en el iPhone.
public struct VistaRaizIOS: View {
    @Bindable var estado: EstadoApp
    @State private var emparejando = false
    @State private var ajustes = false
    @State private var papelera = false
    @State private var caminoArchivos: [Destino] = []
    @State private var caminoRecientes: [Destino] = []
    @State private var caminoFavoritos: [Destino] = []
    @State private var caminoBuscar: [Destino] = []
    @Environment(\.scenePhase) private var fase

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        TabView {
            Tab("Archivos", systemImage: "folder") {
                NavigationStack(path: $caminoArchivos) {
                    VistaCarpeta(estado: estado, carpeta: "")
                        .toolbar { botonesDeLaRaiz }
                        .navigationDestination(for: Destino.self, destination: destino)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
            Tab("Recientes", systemImage: "clock") {
                NavigationStack(path: $caminoRecientes) {
                    VistaListaLocal(estado: estado, cual: .recientes)
                        .navigationDestination(for: Destino.self, destination: destino)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
            Tab("Favoritos", systemImage: "star") {
                NavigationStack(path: $caminoFavoritos) {
                    VistaListaLocal(estado: estado, cual: .favoritos)
                        .navigationDestination(for: Destino.self, destination: destino)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
            Tab("Enlaces", systemImage: "link") {
                NavigationStack {
                    VistaEnlaces(estado: estado)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
            Tab(role: .search) {
                NavigationStack(path: $caminoBuscar) {
                    VistaBuscar(estado: estado)
                        .navigationDestination(for: Destino.self, destination: destino)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
        }
        .fullScreenCover(item: $estado.abierto) { abierto in
            VistaPrevia(abierto: abierto) { estado.cerrarAbierto() }
        }
        .sheet(isPresented: $ajustes) {
            NavigationStack {
                VistaAjustes(estado: estado) {
                    ajustes = false
                    emparejando = true
                }
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Hecho") { ajustes = false } }
                }
            }
        }
        .sheet(isPresented: $papelera) {
            NavigationStack {
                VistaPapelera(estado: estado)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) { Button("Hecho") { papelera = false } }
                    }
            }
        }
        .sheet(isPresented: $emparejando) {
            VistaEmparejar(estado: estado) { emparejando = false }
                .interactiveDismissDisabled(!estado.emparejado)
        }
        .task {
            await estado.arrancar()
            if !estado.emparejado { emparejando = true }
            estado.empezarEventos()
            await estado.ponerAlDiaLoMarcado()
        }
        .onChange(of: estado.necesitaEmparejar) { _, haceFalta in
            if haceFalta { emparejando = true }
        }
        .onChange(of: fase) { _, nueva in
            if nueva == .active { Task { await estado.alVolver() } }
        }
    }

    @ToolbarContentBuilder
    private var botonesDeLaRaiz: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Menu {
                Button { papelera = true } label: { Label("Papelera", systemImage: "trash") }
                Button { ajustes = true } label: { Label("Ajustes", systemImage: "gearshape") }
            } label: {
                Label("Más", systemImage: "ellipsis.circle")
            }
        }
    }

    private func destino(_ destino: Destino) -> some View {
        switch destino {
        case let .carpeta(ruta):
            VistaCarpeta(estado: estado, carpeta: ruta)
        }
    }
}
