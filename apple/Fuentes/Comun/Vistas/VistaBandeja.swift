// SPDX-License-Identifier: AGPL-3.0
// La bandeja unificada: todas las cuentas en una lista, con el color de cada una.

import AteneaKit
import SwiftUI

/// La lista de mensajes. Cada plataforma decide cómo se envuelve cada fila (un enlace, una selección).
public struct VistaBandeja<Fila: View>: View {
    @Bindable var estado: EstadoApp
    /// Cómo se pinta cada fila: en el iPhone, un enlace; en el Mac, una fila con su selección.
    public var fila: (MensajeResumen) -> Fila

    public init(estado: EstadoApp, @ViewBuilder fila: @escaping (MensajeResumen) -> Fila) {
        self.estado = estado
        self.fila = fila
    }

    public var body: some View {
        List(selection: $estado.seleccionado) {
            if estado.mensajes.isEmpty, !estado.cargando {
                VistaVacia(
                    simbolo: "tray",
                    titulo: estado.consulta.isEmpty ? "Nada por aquí" : "Sin resultados",
                    detalle: estado.consulta.isEmpty
                        ? "Cuando llegue correo, aparecerá en esta lista."
                        : "Prueba con otras palabras o quita el filtro."
                )
                .listRowSeparator(.hidden)
            }
            ForEach(estado.mensajes) { mensaje in
                fila(mensaje)
                    #if os(iOS)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) {
                            Task { await estado.mover([mensaje.id], a: "papelera") }
                        } label: {
                            Label("Papelera", systemImage: "trash")
                        }
                        Button {
                            Task { await estado.mover([mensaje.id], a: "archivar") }
                        } label: {
                            Label("Archivar", systemImage: "archivebox")
                        }
                        .tint(.indigo)
                    }
                    .swipeActions(edge: .leading, allowsFullSwipe: true) {
                        Button {
                            Task { await estado.marcar([mensaje.id], leido: !mensaje.leido) }
                        } label: {
                            Label(mensaje.leido ? "No leído" : "Leído", systemImage: mensaje.leido ? "envelope.badge" : "envelope.open")
                        }
                        .tint(.blue)
                        Button {
                            Task { await estado.marcar([mensaje.id], destacado: !mensaje.destacado) }
                        } label: {
                            Label(mensaje.destacado ? "Quitar" : "Destacar", systemImage: "star")
                        }
                        .tint(.orange)
                    }
                    #endif
            }
            // El cursor del §5: si el servidor dice que hay más, se puede pedir la página siguiente sin saltarse ningún correo.
            if estado.siguiente != nil {
                Button {
                    Task { await estado.cargarMas() }
                } label: {
                    HStack {
                        Spacer()
                        if estado.cargando {
                            ProgressView()
                        } else {
                            Text("Cargar más")
                        }
                        Spacer()
                    }
                }
                .buttonStyle(.plain)
                .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .searchable(text: $estado.consulta, prompt: "Buscar en el correo")
        .onSubmit(of: .search) {
            Task { await estado.cargarBandeja() }
        }
        .refreshable {
            await estado.cargarBandeja()
        }
        .toolbar {
            ToolbarItem {
                Button {
                    Task { await estado.cargarBandeja() }
                } label: {
                    Label("Actualizar", systemImage: "arrow.clockwise")
                }
            }
        }
        .overlay {
            if estado.cargando, estado.mensajes.isEmpty {
                ProgressView("Trayendo el correo…")
            }
        }
    }
}

/// La barra lateral con los buzones y las cuentas.
public struct VistaBuzones: View {
    @Bindable var estado: EstadoApp

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        List {
            Section("Buzones") {
                ForEach(EstadoApp.Buzon.allCases) { buzon in
                    filaDeBuzon(buzon)
                }
            }
            if !estado.cuentas.isEmpty {
                Section("Cuentas") {
                    filaDeTodas
                    ForEach(estado.cuentas.indices, id: \.self) { indice in
                        filaDeCuenta(indice)
                    }
                }
            }
            if estado.pendientes > 0 {
                Section("Sin conexión") {
                    Label("\(estado.pendientes) por mandar", systemImage: "clock.arrow.circlepath")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Button("Mandar ahora") {
                        Task { await estado.sincronizarPendientes() }
                    }
                    .font(.caption)
                }
            }
        }
        .navigationTitle("Correo")
    }

    @ViewBuilder
    private func filaDeBuzon(_ buzon: EstadoApp.Buzon) -> some View {
        Button {
            estado.buzon = buzon
            Task { await estado.cargarBandeja() }
        } label: {
            HStack(spacing: 8) {
                Label(buzon.titulo, systemImage: buzon.simbolo)
                Spacer(minLength: 4)
                if buzon == .entrada, estado.total > 0 {
                    // Con páginas por cargar el número es el de lo que ya está: se dice con un «+» en vez de mentir con el total.
                    Text(estado.total.formatted() + (buzon == estado.buzon && estado.siguiente != nil ? "+" : ""))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(estado.buzon == buzon ? Color.accentColor.opacity(0.12) : Color.clear)
    }

    private var filaDeTodas: some View {
        Button {
            estado.cuentaFiltrada = nil
            Task { await estado.cargarBandeja() }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "tray.2")
                Text("Todas")
                Spacer(minLength: 4)
                if estado.cuentaFiltrada == nil {
                    Image(systemName: "checkmark").font(.caption)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func filaDeCuenta(_ indice: Int) -> some View {
        let cuenta = estado.cuentas[indice]
        Button {
            estado.cuentaFiltrada = cuenta.correo
            Task { await estado.cargarBandeja() }
        } label: {
            HStack(spacing: 8) {
                PuntoDeCuenta(indice: indice)
                Text(cuenta.correo)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if estado.cuentaFiltrada == cuenta.correo {
                    Image(systemName: "checkmark").font(.caption)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
