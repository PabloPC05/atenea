// SPDX-License-Identifier: AGPL-3.0
// La paleta de navegación del Mac, pintada con SwiftUI: una lámina centrada arriba, el campo de búsqueda, los buzones y las
// cuentas, y las pistas de teclado. No es una ventana: se superpone a la principal y el teclado lo lleva `AtajosDePaleta`.

import AteneaKit
import SwiftUI

/// La capa visible de la paleta. Si `modelo.abierta` es falso no pinta nada.
struct VistaPaletaDeNavegacion: View {
    @Bindable var modelo: ModeloPaleta
    var estado: EstadoApp
    @FocusState private var buscadorEnfocado: Bool
    @Environment(\.accessibilityReduceMotion) private var menosMovimiento

    var body: some View {
        if modelo.abierta {
            ZStack(alignment: .top) {
                Color.black.opacity(0.18)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { modelo.cerrar() }
                    .accessibilityHidden(true)

                panel
                    .padding(.top, 64)
                    .padding(.horizontal, 28)
                    .padding(.bottom, 28)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
            .onAppear { buscadorEnfocado = true }
            .onExitCommand { modelo.cerrar() }
            .onChange(of: estado.cuentas) { _, cuentas in
                modelo.actualizar(cuentas: cuentas)
            }
        }
    }

    private var panel: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                TextField("Buscar buzón o cuenta", text: $modelo.consulta)
                    .textFieldStyle(.plain)
                    .font(.title3)
                    .focused($buscadorEnfocado)
                    .accessibilityIdentifier("paleta-busqueda")
                    .onSubmit {
                        Task { @MainActor in await modelo.ejecutarSeleccionada(en: estado) }
                    }
                if !modelo.consulta.isEmpty {
                    Button {
                        modelo.consulta = ""
                        buscadorEnfocado = true
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                    .help("Borrar la búsqueda")
                    .accessibilityLabel("Borrar la búsqueda")
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)

            Divider()

            resultados

            Divider()

            pie
        }
        .frame(maxWidth: 560)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(.primary.opacity(0.12), lineWidth: 0.5)
        }
        .shadow(color: .black.opacity(0.28), radius: 28, y: 14)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Paleta de navegación")
    }

    @ViewBuilder
    private var resultados: some View {
        let lista = modelo.resultados
        if lista.isEmpty {
            VStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.title2)
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
                Text("Sin buzones que coincidan")
                    .font(.headline)
                Text("Prueba con otro nombre de buzón o cuenta.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 34)
            .accessibilityElement(children: .combine)
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(Array(lista.enumerated()), id: \.element.id) { indice, entrada in
                            Button {
                                modelo.seleccionar(indice)
                                Task { @MainActor in await modelo.ejecutarSeleccionada(en: estado) }
                            } label: {
                                FilaDePaleta(
                                    entrada: entrada,
                                    seleccionada: modelo.indiceSeleccionado == indice,
                                    actual: esActual(entrada)
                                )
                            }
                            .buttonStyle(.plain)
                            .id(entrada.id)
                        }
                    }
                    .padding(6)
                }
                .frame(maxHeight: 330)
                .onChange(of: modelo.seleccion) { _, _ in
                    desplazarHastaSeleccion(proxy)
                }
                .onChange(of: modelo.consulta) { _, _ in
                    if let primera = modelo.resultados.first {
                        proxy.scrollTo(primera.id, anchor: .top)
                    }
                }
            }
        }
    }

    private var pie: some View {
        HStack(spacing: 14) {
            pista("↑↓", "Moverse")
            pista("↵", "Ir")
            pista("esc", "Cerrar")
            Spacer(minLength: 8)
            Text("\(modelo.resultados.count) \(modelo.resultados.count == 1 ? "resultado" : "resultados")")
                .monospacedDigit()
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
    }

    private func pista(_ teclas: String, _ texto: String) -> some View {
        HStack(spacing: 4) {
            Text(teclas)
                .font(.caption2.weight(.semibold))
                .padding(.horizontal, 5)
                .padding(.vertical, 2)
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
            Text(texto)
        }
        .accessibilityElement(children: .combine)
    }

    private func esActual(_ entrada: EntradaDePaleta) -> Bool {
        switch entrada.destino {
        case .buzon(let buzon):
            return estado.buzon == buzon
        case .cuenta(let correo):
            return estado.cuentaFiltrada == correo
        }
    }

    private func desplazarHastaSeleccion(_ proxy: ScrollViewProxy) {
        guard let id = modelo.seleccionada?.id else { return }
        if menosMovimiento {
            proxy.scrollTo(id, anchor: .center)
        } else {
            withAnimation(.snappy(duration: 0.15)) {
                proxy.scrollTo(id, anchor: .center)
            }
        }
    }
}

/// Una fila de la paleta: símbolo o punto de cuenta, título, qué es (buzón o cuenta) y una marca si ya es el destino actual.
struct FilaDePaleta: View {
    var entrada: EntradaDePaleta
    var seleccionada: Bool
    var actual: Bool

    var body: some View {
        HStack(spacing: 10) {
            Group {
                if let indice = entrada.indiceDeCuenta {
                    PuntoDeCuenta(indice: indice, tamano: 9)
                } else {
                    Image(systemName: entrada.simbolo)
                        .foregroundStyle(seleccionada ? Color.white : Color.accentColor)
                }
            }
            .frame(width: 22)

            VStack(alignment: .leading, spacing: 1) {
                Text(entrada.titulo)
                    .font(.body.weight(seleccionada ? .semibold : .regular))
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(entrada.detalle)
                    .font(.caption)
                    .foregroundStyle(seleccionada ? Color.white.opacity(0.82) : Color.secondary)
            }

            Spacer(minLength: 8)

            if actual {
                Image(systemName: "checkmark")
                    .font(.caption.weight(.semibold))
            }
        }
        .foregroundStyle(seleccionada ? Color.white : Color.primary)
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(seleccionada ? Color.accentColor : Color.clear)
        )
        .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(entrada.titulo), \(entrada.detalle)\(actual ? ", actual" : "")")
        .accessibilityAddTraits(seleccionada ? [.isButton, .isSelected] : .isButton)
    }
}
