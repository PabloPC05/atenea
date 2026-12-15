// SPDX-License-Identifier: AGPL-3.0
// La app de Archivos en el iPhone, organizada como un Drive: cuatro pestañas abajo (Recientes, Destacados, Compartidos y Archivos),
// la búsqueda en cápsula arriba de cada una, el avatar de la cuenta (ajustes) arriba a la derecha, la vista previa a pantalla completa
// y la banda de abajo (subidas y avisos).

import AteneaKit
import SwiftUI

/// Las pestañas.
public enum Pestana: String, Hashable {
    case recientes, destacados, compartidos, archivos
}

/// La raíz de la app en el iPhone.
public struct VistaRaizIOS: View {
    @Bindable var estado: EstadoApp
    @State private var emparejando = false
    @State private var ajustes = false
    @State private var papelera = false
    @SceneStorage("archivos.pestana") private var pestana: Pestana = .archivos
    @State private var caminoArchivos: [Destino] = []
    @State private var caminoRecientes: [Destino] = []
    @State private var caminoDestacados: [Destino] = []
    @State private var caminoCompartidos: [Destino] = []
    @Environment(\.scenePhase) private var fase

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        TabView(selection: $pestana) {
            Tab("Recientes", systemImage: "clock", value: Pestana.recientes) {
                NavigationStack(path: $caminoRecientes) {
                    VistaListaLocal(estado: estado, cual: .recientes)
                        .toolbar { botonDeCuenta }
                        .navigationDestination(for: Destino.self, destination: destino)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
            Tab("Destacados", systemImage: "star", value: Pestana.destacados) {
                NavigationStack(path: $caminoDestacados) {
                    VistaListaLocal(estado: estado, cual: .favoritos)
                        .toolbar { botonDeCuenta }
                        .navigationDestination(for: Destino.self, destination: destino)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
            Tab("Compartidos", systemImage: "person.2", value: Pestana.compartidos) {
                NavigationStack(path: $caminoCompartidos) {
                    VistaEnlaces(estado: estado)
                        .toolbar { botonDeCuenta }
                        .navigationDestination(for: Destino.self, destination: destino)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
            Tab("Archivos", systemImage: "folder", value: Pestana.archivos) {
                NavigationStack(path: $caminoArchivos) {
                    VistaCarpeta(estado: estado, carpeta: "") { papelera = true }
                        .toolbar { botonDeCuenta }
                        .navigationDestination(for: Destino.self, destination: destino)
                }
                .safeAreaInset(edge: .bottom) { BandaDeEstado(estado: estado) }
            }
        }
        // Al bajar por una lista la barra se encoge y deja más sitio a los archivos (vuelve al subir o al tocarla).
        .tabBarMinimizeBehavior(.onScrollDown)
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
                    ToolbarItem(placement: .cancellationAction) { Button(role: .close) { ajustes = false } }
                }
            }
        }
        .sheet(isPresented: $papelera) {
            NavigationStack {
                VistaPapelera(estado: estado)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button(role: .close) { papelera = false } }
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

    /// El avatar de la cuenta: la instalación, el aparato, la conexión y los ajustes.
    @ToolbarContentBuilder
    private var botonDeCuenta: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Button { ajustes = true } label: {
                AvatarDeCuenta(texto: estado.credencial?.servidor.host() ?? "?", tamano: 30)
            }
            .accessibilityLabel("Cuenta y ajustes")
            .help("Cuenta y ajustes")
        }
        .sharedBackgroundVisibility(.hidden)
    }

    private func destino(_ destino: Destino) -> some View {
        switch destino {
        case let .carpeta(ruta):
            VistaCarpeta(estado: estado, carpeta: ruta)
        }
    }
}
