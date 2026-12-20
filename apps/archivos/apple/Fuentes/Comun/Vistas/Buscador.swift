// SPDX-License-Identifier: AGPL-3.0
// Buscar, como en un Drive: la cápsula arriba en cada pestaña (con lupa y borrar), resultados según se escribe, el ámbito (todo o
// esta carpeta) y los filtros de Tipo y Modificado en fichas encima de los resultados. Busca el servidor (nombre y texto, §7); sin red,
// por el nombre en lo que se ha visto (lo decide `EstadoApp.buscar`).

import AteneaKit
import SwiftUI

/// Dónde se busca.
public enum AmbitoDeBusqueda: Hashable {
    case todo
    case carpeta
}

/// El filtro de «Modificado».
public enum FiltroDeFecha: String, CaseIterable, Identifiable {
    case hoy, semana, mes, ano

    public var id: String { rawValue }

    public var titulo: String {
        switch self {
        case .hoy: return "Hoy"
        case .semana: return "Últimos 7 días"
        case .mes: return "Últimos 30 días"
        case .ano: return "Este año"
        }
    }

    public func admite(_ fecha: Date?, ahora: Date = Date()) -> Bool {
        guard let fecha else { return false }
        let calendario = Calendar.current
        switch self {
        case .hoy: return calendario.isDate(fecha, inSameDayAs: ahora)
        case .semana: return fecha > ahora.addingTimeInterval(-7 * 86400)
        case .mes: return fecha > ahora.addingTimeInterval(-30 * 86400)
        case .ano: return calendario.component(.year, from: fecha) == calendario.component(.year, from: ahora)
        }
    }
}

/// La búsqueda de una pantalla: la cápsula, y encima del contenido, mientras haya algo escrito, los resultados.
struct BuscadorDeArchivos: ViewModifier {
    @Bindable var estado: EstadoApp
    var carpeta: String
    var siempreVisible: Bool

    @State private var consulta = ""
    @State private var ambito: AmbitoDeBusqueda = .todo
    @State private var clase: TipoVisual.Clase?
    @State private var modificado: FiltroDeFecha?
    @State private var accion: AccionPedida?

    func body(content: Content) -> some View {
        content
            .overlay {
                if !consulta.trimmingCharacters(in: .whitespaces).isEmpty {
                    ResultadosDeBusqueda(estado: estado, consulta: consulta, clase: $clase, modificado: $modificado) { accion = $0 }
                        .background(Color.ateneaFondo)
                }
            }
            #if os(iOS)
            .searchable(
                text: $consulta,
                placement: .navigationBarDrawer(displayMode: siempreVisible ? .always : .automatic),
                prompt: carpeta.isEmpty ? "Buscar en tus archivos" : "Buscar en «\(RutaArchivos.titulo(carpeta))»"
            )
            #else
            .searchable(
                text: $consulta,
                placement: .toolbar,
                prompt: carpeta.isEmpty ? "Buscar en tus archivos" : "Buscar en «\(RutaArchivos.titulo(carpeta))»"
            )
            #endif
            .modifier(Ambitos(ambito: $ambito, carpeta: carpeta))
            .task(id: [consulta, carpeta, ambito == .todo ? "todo" : "carpeta"]) {
                // Se espera un poco a que se deje de escribir.
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled, !consulta.trimmingCharacters(in: .whitespaces).isEmpty else { return }
                await estado.buscar(consulta, en: ambito == .carpeta && !carpeta.isEmpty ? carpeta : nil)
            }
            .hojasDeAcciones(estado: estado, accion: $accion)
    }

    /// El ámbito solo tiene sentido dentro de una carpeta: en la raíz, todo es todo.
    private struct Ambitos: ViewModifier {
        @Binding var ambito: AmbitoDeBusqueda
        var carpeta: String

        func body(content: Content) -> some View {
            if carpeta.isEmpty {
                content
            } else {
                content.searchScopes($ambito, activation: .onSearchPresentation) {
                    Text("Todo").tag(AmbitoDeBusqueda.todo)
                    Text("En esta carpeta").tag(AmbitoDeBusqueda.carpeta)
                }
            }
        }
    }
}

/// Los resultados: las fichas de filtro y la lista.
struct ResultadosDeBusqueda: View {
    @Bindable var estado: EstadoApp
    var consulta: String
    @Binding var clase: TipoVisual.Clase?
    @Binding var modificado: FiltroDeFecha?
    var pedir: (AccionPedida) -> Void

    private var filtrados: [Elemento] {
        estado.resultados.filter { elemento in
            (clase == nil || TipoVisual.clase(elemento) == clase) && (modificado?.admite(elemento.fecha) ?? true)
        }
    }

    var body: some View {
        // Las fichas van en la primera fila de la lista: así quedan debajo de la cápsula y se desplazan con los resultados.
        List {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    FichaDeFiltro(titulo: "Tipo", valor: clase?.titulo) {
                        Picker("Tipo", selection: $clase) {
                            Text("Cualquiera").tag(TipoVisual.Clase?.none)
                            ForEach(TipoVisual.Clase.allCases) { clase in
                                Label(clase.titulo, systemImage: clase.simbolo).tag(Optional(clase))
                            }
                        }
                    }
                    FichaDeFiltro(titulo: "Modificado", valor: modificado?.titulo) {
                        Picker("Modificado", selection: $modificado) {
                            Text("Cuando sea").tag(FiltroDeFecha?.none)
                            ForEach(FiltroDeFecha.allCases) { Text($0.titulo).tag(Optional($0)) }
                        }
                    }
                    if clase != nil || modificado != nil {
                        Button("Quitar filtros") {
                            clase = nil
                            modificado = nil
                        }
                        .font(.subheadline)
                        .buttonStyle(.borderless)
                        .frame(minHeight: 44)
                    }
                }
                .padding(.horizontal, 16)
            }
            .scrollClipDisabled()
            .listRowInsets(EdgeInsets())
            .listRowSeparator(.hidden)
            ForEach(filtrados) { elemento in
                FilaConAcciones(estado: estado, elemento: elemento, mostrarCarpeta: true, pedir: pedir)
            }
        }
        .listStyle(.plain)
        .overlay {
            if estado.buscando && estado.resultados.isEmpty {
                ProgressView("Buscando…")
            } else if filtrados.isEmpty && !estado.buscando {
                if estado.resultados.isEmpty {
                    ContentUnavailableView.search(text: consulta)
                } else {
                    VistaVacia(simbolo: "line.3.horizontal.decrease.circle", titulo: "Nada con esos filtros",
                               detalle: "Hay \(estado.resultados.count) resultados sin filtrar.",
                               accion: (titulo: "Quitar filtros", simbolo: "xmark", hacer: { clase = nil; modificado = nil }))
                }
            }
        }
    }
}

/// Una ficha de filtro en cápsula: dice el filtro o su valor, y se tiñe cuando está puesto (y lleva una marca: no solo el color).
struct FichaDeFiltro<Opciones: View>: View {
    var titulo: String
    var valor: String?
    @ViewBuilder var opciones: () -> Opciones

    var body: some View {
        Menu {
            opciones()
        } label: {
            HStack(spacing: 6) {
                if valor != nil { Image(systemName: "checkmark").imageScale(.small) }
                Text(valor ?? titulo)
                Image(systemName: "chevron.down").imageScale(.small)
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(valor != nil ? Color.accentColor : Color.primary)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(valor != nil ? Color.accentColor.opacity(0.14) : Color.ateneaFondoSecundario, in: Capsule())
            .overlay { Capsule().strokeBorder(Color.ateneaSeparador.opacity(valor != nil ? 0 : 0.6)) }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(valor.map { "\(titulo): \($0)" } ?? titulo)
    }
}

/// Buscar en una pantalla propia (la app la lleva en la cápsula de cada pestaña; esta queda para quien la quiera sola).
public struct VistaBuscar: View {
    @Bindable var estado: EstadoApp

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        VistaVacia(simbolo: "magnifyingglass", titulo: "Buscar",
                   detalle: "Por el nombre y dentro del texto de los documentos (PDF, Word, hojas de cálculo…).")
            .navigationTitle("Buscar")
            .modifier(BuscadorDeArchivos(estado: estado, carpeta: "", siempreVisible: true))
    }
}
