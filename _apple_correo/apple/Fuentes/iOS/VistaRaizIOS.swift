// SPDX-License-Identifier: AGPL-3.0
// La app de Correo en el iPhone: la búsqueda arriba (con los buzones a la izquierda y tu aparato a la derecha), la lista con
// deslizar, «Redactar» flotante que se encoge al bajar, la lectura a pantalla completa y las hojas.

import AteneaKit
import SwiftUI

/// La raíz de la app en el iPhone.
public struct VistaRaizIOS: View {
    @Bindable var estado: EstadoApp
    @State private var camino = NavigationPath()
    @State private var redactando: EnvioEnCurso?
    @State private var emparejando = false
    @State private var ajustes = false
    @State private var buzones = false
    /// Si se está bajando por la lista: «Redactar» se queda en su icono para no tapar las filas.
    @State private var bajando = false

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    public var body: some View {
        NavigationStack(path: $camino) {
            VistaBandeja(estado: estado, alResponder: { conversacion in
                Task { await contestarDesdeLaLista(conversacion) }
            }) { conversacion in
                NavigationLink(value: conversacion.mensaje) {
                    FilaDeConversacion(
                        conversacion: conversacion,
                        colorDeCuenta: estado.colorDeCuenta(conversacion.mensaje.cuenta),
                        mostrarCuenta: estado.cuentaFiltrada == nil && estado.cuentas.count > 1,
                        alDestacar: estado.puedeGestionar ? {
                            Task { await estado.marcar(conversacion.ids, destacado: !conversacion.destacada) }
                        } : nil
                    )
                }
                .navigationLinkIndicatorVisibility(.hidden)
            }
            .onScrollGeometryChange(for: CGFloat.self, of: { $0.contentOffset.y + $0.contentInsets.top }) { antes, ahora in
                let nuevo = ahora > 24 && ahora > antes
                if nuevo != bajando, abs(ahora - antes) > 2 { bajando = nuevo }
            }
            .navigationTitle(tituloDeLaBandeja)
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: MensajeResumen.self) { mensaje in
                VistaLectura(
                    estado: estado,
                    alContestar: { accion, completo in
                        Task { await contestar(accion, a: completo) }
                    },
                    alMover: { completo, destino in
                        Task {
                            await estado.mover([completo.id], a: destino)
                            estado.cerrarMensaje()
                            if !camino.isEmpty { camino.removeLast() }
                        }
                    }
                )
                .task { await estado.abrir(mensaje) }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        buzones = true
                    } label: {
                        Label("Buzones y cuentas", systemImage: "line.3.horizontal")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        ajustes = true
                    } label: {
                        Label("Ajustes", systemImage: "person.crop.circle")
                    }
                    .accessibilityLabel("Ajustes")
                }
            }
        }
        .sheet(isPresented: $buzones) {
            NavigationStack {
                VistaBuzones(estado: estado, alElegir: { buzones = false })
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Hecho") { buzones = false }
                        }
                    }
            }
            .presentationDetents([.medium, .large])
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
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Hecho") { ajustes = false }
                    }
                }
            }
        }
        .sheet(isPresented: $emparejando) {
            VistaEmparejar(estado: estado) {
                emparejando = false
            }
        }
        // La banda va en la raíz: con un mensaje abierto (empujado por encima de la lista) también se ve el «deshacer» de un envío.
        // «Redactar» flota encima de ella, en la lista (en la lectura se contesta con sus botones).
        .safeAreaInset(edge: .bottom) {
            VStack(alignment: .trailing, spacing: 10) {
                if camino.isEmpty {
                    BotonRedactar(compacto: bajando) { redactarNuevo() }
                        .disabled(!estado.puedeEnviar)
                        .padding(.trailing, 16)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
                BandaDeEstado(estado: estado)
            }
            .padding(.bottom, 4)
        }
        .task {
            await estado.arrancar()
            if !estado.emparejado { emparejando = true }
            estado.empezarEventos()
        }
        .onChange(of: estado.necesitaEmparejar) { _, haceFalta in
            if haceFalta { emparejando = true }
        }
        .onChange(of: camino.count) { _, cuantos in
            // Al volver a la lista, la lectura se vacía: el siguiente correo no puede enseñar este mientras carga.
            if cuantos == 0 { estado.cerrarMensaje() }
        }
        .onChange(of: estado.seleccionado) { _, nuevo in
            // Si se vacía la selección (al archivar), se cierra el mensaje.
            if nuevo == nil { estado.cerrarMensaje() }
        }
    }

    private var tituloDeLaBandeja: String {
        guard let cuenta = estado.cuentaFiltrada else { return estado.buzon.titulo }
        return "\(estado.buzon.titulo) · \(cuenta.split(separator: "@").first.map(String.init) ?? cuenta)"
    }

    private func redactarNuevo() {
        let cuenta = estado.cuentaFiltrada ?? estado.cuentas.first?.correo ?? ""
        redactando = EnvioEnCurso(borrador: Borrador.nuevo(cuenta: cuenta))
    }

    private func contestar(_ accion: AccionDeLectura, a mensaje: MensajeCompleto) async {
        if let borrador = await estado.prepararRespuesta(a: mensaje, modo: accion.modo, aTodos: accion.aTodos) {
            redactando = EnvioEnCurso(borrador: borrador)
        }
    }

    private func contestarDesdeLaLista(_ conversacion: EstadoApp.Conversacion) async {
        let resumen = conversacion.mensaje
        let completo = MensajeCompleto(id: resumen.id, cuenta: resumen.cuenta, fecha: resumen.fecha, de: resumen.de, asunto: resumen.asunto)
        await contestar(.responder, a: completo)
    }
}

/// «Redactar», flotando abajo a la derecha: en cápsula con su nombre arriba de la lista, y solo el lápiz mientras se baja.
struct BotonRedactar: View {
    var compacto: Bool
    var alPulsar: () -> Void
    @Environment(\.accessibilityReduceMotion) private var sinMovimiento
    @Environment(\.dynamicTypeSize) private var tamanoDeLetra

    var body: some View {
        Button(action: alPulsar) {
            HStack(spacing: 8) {
                Image(systemName: "square.and.pencil")
                    .font(.title3.weight(.semibold))
                // Con letra de accesibilidad, solo el icono (su nombre lo dice VoiceOver): la cápsula taparía media lista.
                if !compacto, !tamanoDeLetra.isAccessibilitySize {
                    Text("Redactar")
                        .font(.body.weight(.semibold))
                        .transition(.opacity.combined(with: .move(edge: .trailing)))
                }
            }
            .padding(.horizontal, compacto ? 4 : 10)
            .frame(minWidth: 44, minHeight: 44)
        }
        .buttonStyle(.glassProminent)
        .buttonBorderShape(.capsule)
        .controlSize(.large)
        .animation(sinMovimiento ? nil : .snappy(duration: 0.22), value: compacto)
        .accessibilityLabel("Redactar")
        .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
    }
}
