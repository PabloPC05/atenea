// SPDX-License-Identifier: AGPL-3.0
// La raíz de Archivos en el Mac: tres columnas (barra lateral, navegador de carpetas y detalle), el emparejamiento y los ajustes
// en hojas, la banda de avisos abajo y la carga de la sección que se ve.

import AteneaKit
import SwiftUI

/// La raíz de la app en el Mac.
public struct VistaRaizMac: View {
    @Bindable var estado: EstadoApp
    @State private var navegador = NavegadorMac()
    @State private var columnas: NavigationSplitViewVisibility = .all
    @State private var emparejando = false
    @State private var ajustes = false
    @Environment(\.scenePhase) private var fase

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    /// Lo que hay que volver a cargar cuando cambia: si ya hay aparato, la sección y la carpeta que se ven.
    private var tareaDeCarga: String {
        "\(estado.emparejado ? "1" : "0")-\(navegador.seccion.rawValue)-\(navegador.ruta)"
    }

    public var body: some View {
        NavigationSplitView(columnVisibility: $columnas) {
            VistaLateralMac(estado: estado, navegador: navegador) { ajustes = true }
                .navigationSplitViewColumnWidth(min: 190, ideal: 220, max: 300)
        } content: {
            VistaNavegadorMac(estado: estado, navegador: navegador) { emparejando = true }
                .navigationSplitViewColumnWidth(min: 340, ideal: 420, max: 560)
        } detail: {
            VistaDetalleMac(estado: estado, navegador: navegador) { emparejando = true }
                .navigationSplitViewColumnWidth(min: 360, ideal: 460)
        }
        .overlay(alignment: .bottom) {
            BandaDeEstado(estado: estado)
                .frame(maxWidth: 520)
                .padding(.bottom, 16)
        }
        .sheet(isPresented: $emparejando) {
            VistaEmparejar(estado: estado) { emparejando = false }
                .frame(minWidth: 520, minHeight: 600)
        }
        .sheet(isPresented: $ajustes) {
            NavigationStack {
                VistaAjustes(estado: estado) {
                    ajustes = false
                    emparejando = true
                }
                .frame(minWidth: 520, minHeight: 560)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Hecho") { ajustes = false }
                    }
                }
            }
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
        .task(id: tareaDeCarga) {
            await cargarLoQueSeVe()
        }
    }

    /// Carga la carpeta o la sección que se está viendo y apunta cuál es la visible para los eventos (§8).
    private func cargarLoQueSeVe() async {
        guard estado.emparejado else { return }
        switch navegador.seccion {
        case .miUnidad:
            estado.visibles = [navegador.ruta]
            await estado.cargar(carpeta: navegador.ruta)
        case .recientes, .destacados:
            estado.visibles = []
            await estado.cargarLoLocal()
        case .compartidos:
            estado.visibles = []
            await estado.cargarEnlaces()
        case .papelera:
            estado.visibles = []
            await estado.cargarPapelera()
        }
    }
}
