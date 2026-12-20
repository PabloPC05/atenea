// SPDX-License-Identifier: AGPL-3.0
// La paleta de navegación del Mac: buscar un buzón o una cuenta y ir con el teclado (⌘K para abrir, Escape para cerrar).
//
// No modifica `EstadoApp`: lee sus cuentas y escribe los mismos campos que la barra lateral (`buzon`, `cuentaFiltrada`,
// `consulta`) y pide la bandeja con `cargarBandeja()`. La parte de AppKit solo escucha el teclado de la ventana principal:
// en la ventana de redactar (o en Ajustes) las teclas pasan de largo y el foco no se toca.

import AppKit
import AteneaKit
import Observation
import SwiftUI

/// Lo que se puede alcanzar desde la paleta: un buzón o una cuenta (sin correo = todas las cuentas).
enum DestinoDePaleta: Hashable, Sendable {
    case buzon(EstadoApp.Buzon)
    case cuenta(String?)
}

/// Una fila de la paleta: lo que se enseña y lo que se hace al elegirla.
struct EntradaDePaleta: Identifiable, Hashable, Sendable {
    var id: String
    var titulo: String
    var detalle: String
    var simbolo: String
    /// Para pintar el punto del color de la cuenta; `nil` en buzones y en «Todas las cuentas».
    var indiceDeCuenta: Int?
    var destino: DestinoDePaleta
    /// Lo que se compara con lo que se escribe (sin mayúsculas ni tildes).
    var textoDeBusqueda: String
}

/// La lógica pura de la paleta: qué entradas hay, cómo se filtra y cómo se ejecuta la navegación.
enum PaletaDeNavegacion {
    /// Los buzones en el mismo orden que la barra lateral y, si hay cuentas, «Todas las cuentas» y cada cuenta.
    static func entradas(cuentas: [Cuenta]) -> [EntradaDePaleta] {
        var lista = EstadoApp.Buzon.enOrden.map { buzon in
            EntradaDePaleta(
                id: "buzon-\(buzon.rawValue)",
                titulo: buzon.titulo,
                detalle: "Buzón",
                simbolo: buzon.simbolo,
                indiceDeCuenta: nil,
                destino: .buzon(buzon),
                textoDeBusqueda: "\(buzon.titulo) \(buzon.rawValue) buzón"
            )
        }
        guard !cuentas.isEmpty else { return lista }
        lista.append(EntradaDePaleta(
            id: "cuenta-todas",
            titulo: "Todas las cuentas",
            detalle: "Cuenta",
            simbolo: "tray.2",
            indiceDeCuenta: nil,
            destino: .cuenta(nil),
            textoDeBusqueda: "Todas las cuentas cuenta"
        ))
        for (indice, cuenta) in cuentas.enumerated() {
            lista.append(EntradaDePaleta(
                id: "cuenta-\(cuenta.id)",
                titulo: cuenta.correo,
                detalle: "Cuenta",
                simbolo: "circle.fill",
                indiceDeCuenta: indice,
                destino: .cuenta(cuenta.correo),
                textoDeBusqueda: "Cuenta \(cuenta.correo)"
            ))
        }
        return lista
    }

    /// Pasa a minúsculas y quita tildes y anchos raros: «Leídos» se encuentra escribiendo «leidos».
    static func normalizar(_ texto: String) -> String {
        texto.folding(
            options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive],
            locale: Locale(identifier: "es_ES")
        )
    }

    /// Se queda con las entradas que tienen todas las palabras escritas (en cualquier orden y sin tildes).
    static func filtrar(_ entradas: [EntradaDePaleta], consulta: String) -> [EntradaDePaleta] {
        let terminos = normalizar(consulta).split(whereSeparator: { $0.isWhitespace }).map(String.init)
        guard !terminos.isEmpty else { return entradas }
        return entradas.filter { entrada in
            let texto = normalizar(entrada.textoDeBusqueda)
            return terminos.allSatisfy { texto.contains($0) }
        }
    }

    /// Mueve la selección dando la vuelta por la lista; si no hay resultados, no hay selección.
    static func desplazar(_ seleccion: Int?, en total: Int, paso: Int) -> Int? {
        guard total > 0 else { return nil }
        guard let seleccion else { return paso >= 0 ? 0 : total - 1 }
        let actual = min(max(seleccion, 0), total - 1)
        return ((actual + paso) % total + total) % total
    }

    /// Navega con `EstadoApp` igual que la barra lateral: cambia el destino, limpia una búsqueda vieja y pide la bandeja.
    @MainActor
    static func ejecutar(_ destino: DestinoDePaleta, en estado: EstadoApp) async {
        switch destino {
        case .buzon(let buzon):
            estado.buzon = buzon
        case .cuenta(let correo):
            estado.cuentaFiltrada = correo
        }
        estado.consulta = ""
        estado.buscarEnTodo = false
        await estado.cargarBandeja()
    }

    /// Al cerrar, el foco vuelve al control que lo tenía. Si era el editor de un campo de texto, vuelve al campo (el editor
    /// es compartido y para entonces ya es el de la paleta) en vez de al editor.
    @MainActor
    static func objetivoDeFoco(desde anterior: NSResponder) -> NSResponder {
        if let editor = anterior as? NSTextView, editor.isFieldEditor, let campo = editor.delegate as? NSResponder {
            return campo
        }
        return anterior
    }
}

/// Lo que puede hacer una tecla en la paleta.
enum AccionDeTecladoDePaleta: Equatable {
    case abrir
    case cerrar
    case anterior
    case siguiente
    case ejecutar
    case pasar
}

/// Traduce una tecla física de AppKit a lo que se hace con la paleta, sin tocar el foco ni el texto.
@MainActor
enum TeclasDePaleta {
    static func accion(para evento: NSEvent, esVentanaPrincipal: Bool, paletaAbierta: Bool) -> AccionDeTecladoDePaleta {
        // La ventana de redactar (y cualquier otra que no sea la principal) no sabe de la paleta: aquí no se consume nada.
        guard evento.type == .keyDown, esVentanaPrincipal else { return .pasar }
        let modificadores = evento.modifierFlags.intersection([.command, .option, .control, .shift])
        let esCommandK = modificadores == .command
            && (evento.charactersIgnoringModifiers?.lowercased() == "k" || evento.keyCode == 40)
        if paletaAbierta {
            if esCommandK || evento.keyCode == 53 { return .cerrar }
            if evento.keyCode == 126 { return .anterior }
            if evento.keyCode == 125 { return .siguiente }
            if evento.keyCode == 36 || evento.keyCode == 76 { return .ejecutar }
            // Las letras y lo demás siguen su camino hasta el campo de búsqueda.
            return .pasar
        }
        return esCommandK ? .abrir : .pasar
    }
}

/// El estado de la paleta abierta: la consulta, la selección y el foco que había antes.
@MainActor
@Observable
final class ModeloPaleta {
    private(set) var abierta = false
    var consulta = "" {
        didSet { if consulta != oldValue { seleccion = 0 } }
    }
    private(set) var seleccion = 0
    private(set) var entradas: [EntradaDePaleta] = []

    @ObservationIgnored private weak var ventana: NSWindow?
    @ObservationIgnored private var focoAnterior: NSResponder?

    var resultados: [EntradaDePaleta] {
        PaletaDeNavegacion.filtrar(entradas, consulta: consulta)
    }

    var indiceSeleccionado: Int? {
        let total = resultados.count
        guard total > 0 else { return nil }
        return min(max(seleccion, 0), total - 1)
    }

    var seleccionada: EntradaDePaleta? {
        guard let indice = indiceSeleccionado else { return nil }
        return resultados[indice]
    }

    /// Se actualiza la lista de cuentas sin perder la consulta ni la selección si ya estaba abierta.
    func actualizar(cuentas: [Cuenta]) {
        let nuevas = PaletaDeNavegacion.entradas(cuentas: cuentas)
        if nuevas != entradas { entradas = nuevas }
    }

    /// Abre la paleta recordando quién tenía el foco en la ventana principal.
    func abrir(ventana: NSWindow? = nil, cuentas: [Cuenta]) {
        guard !abierta else { return }
        self.ventana = ventana
        focoAnterior = ventana?.firstResponder.map { PaletaDeNavegacion.objetivoDeFoco(desde: $0) }
        actualizar(cuentas: cuentas)
        consulta = ""
        seleccion = 0
        abierta = true
    }

    /// Cierra la paleta y devuelve el foco a quien lo tenía (si la ventana sigue siendo la que recibe las teclas).
    func cerrar(devolviendoFoco: Bool = true) {
        guard abierta else { return }
        let ventana = self.ventana
        let anterior = self.focoAnterior
        self.focoAnterior = nil
        abierta = false
        consulta = ""
        seleccion = 0
        guard devolviendoFoco, let ventana, ventana.isKeyWindow, let anterior else { return }
        if !ventana.makeFirstResponder(anterior) {
            _ = ventana.makeFirstResponder(ventana.contentView)
        }
    }

    func seleccionar(_ indice: Int) {
        let total = resultados.count
        guard total > 0 else {
            seleccion = 0
            return
        }
        seleccion = min(max(indice, 0), total - 1)
    }

    func mover(_ paso: Int) {
        seleccion = PaletaDeNavegacion.desplazar(seleccion, en: resultados.count, paso: paso) ?? 0
    }

    /// Ejecuta la entrada seleccionada después de cerrar y devolver el foco: así la carga de la bandeja no se come el foco.
    func ejecutarSeleccionada(en estado: EstadoApp) async {
        guard let destino = seleccionada?.destino else { return }
        cerrar()
        await Task.yield()
        await PaletaDeNavegacion.ejecutar(destino, en: estado)
    }

    /// Aplica una acción ya interpretada. Devuelve si hay que consumir la tecla.
    @discardableResult
    func aplicar(_ accion: AccionDeTecladoDePaleta, en estado: EstadoApp, ventana: NSWindow? = nil) -> Bool {
        switch accion {
        case .pasar:
            return false
        case .abrir:
            if !abierta { abrir(ventana: ventana, cuentas: estado.cuentas) }
            return true
        case .cerrar:
            cerrar()
            return true
        case .anterior:
            mover(-1)
            return true
        case .siguiente:
            mover(1)
            return true
        case .ejecutar:
            Task { @MainActor [weak self] in
                await self?.ejecutarSeleccionada(en: estado)
            }
            return true
        }
    }
}

/// Instala en la ventana principal el escucha del teclado de la paleta. Vive en una vista de fondo que no recibe clics.
struct AtajosDePaleta: NSViewRepresentable {
    let modelo: ModeloPaleta
    let estado: EstadoApp

    func makeCoordinator() -> Coordinador {
        Coordinador(modelo: modelo, estado: estado)
    }

    func makeNSView(context: Context) -> VistaDeAtajos {
        let vista = VistaDeAtajos()
        vista.coordinador = context.coordinator
        context.coordinator.preparar(vista: vista)
        return vista
    }

    func updateNSView(_ nsView: VistaDeAtajos, context: Context) {
        context.coordinator.modelo = modelo
        context.coordinator.estado = estado
    }

    static func dismantleNSView(_ nsView: VistaDeAtajos, coordinator: Coordinador) {
        coordinator.desinstalar()
        nsView.coordinador = nil
    }

    /// La vista que avisa cuando entra o sale de una ventana.
    @MainActor
    final class VistaDeAtajos: NSView {
        weak var coordinador: Coordinador?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            coordinador?.cambioDeVentana()
        }

        override func hitTest(_ punto: NSPoint) -> NSView? { nil }
    }

    /// Escucha las teclas dirigidas a su ventana y cierra la paleta si esa ventana deja de ser la activa.
    @MainActor
    final class Coordinador {
        var modelo: ModeloPaleta
        var estado: EstadoApp
        weak var vista: VistaDeAtajos?
        private var monitor: Any?
        private var observadorDeResignacion: NSObjectProtocol?

        init(modelo: ModeloPaleta, estado: EstadoApp) {
            self.modelo = modelo
            self.estado = estado
        }

        func preparar(vista: VistaDeAtajos) {
            self.vista = vista
            if monitor == nil {
                monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] evento in
                    // El escucha local llega en el hilo principal. `assumeIsolated` devuelve un Bool (enviable); el evento
                    // se queda fuera para no cruzar actores con un `NSEvent`, que AppKit no declara `Sendable`.
                    let consumir = MainActor.assumeIsolated { () -> Bool in
                        guard let self else { return false }
                        return self.consumir(evento)
                    }
                    return consumir ? nil : evento
                }
            }
            observarVentana()
        }

        func cambioDeVentana() {
            observarVentana()
        }

        private func observarVentana() {
            if let observadorDeResignacion {
                NotificationCenter.default.removeObserver(observadorDeResignacion)
                self.observadorDeResignacion = nil
            }
            guard let ventana = vista?.window else { return }
            observadorDeResignacion = NotificationCenter.default.addObserver(
                forName: NSWindow.didResignKeyNotification,
                object: ventana,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    // Al pasar a la ventana de redactar (o a otra), la paleta se cierra sin tocar el foco de esa ventana.
                    self.modelo.cerrar(devolviendoFoco: false)
                }
            }
        }

        private func consumir(_ evento: NSEvent) -> Bool {
            guard let ventana = vista?.window, ventana.isKeyWindow, evento.window === ventana else { return false }
            let accion = TeclasDePaleta.accion(para: evento, esVentanaPrincipal: true, paletaAbierta: modelo.abierta)
            return modelo.aplicar(accion, en: estado, ventana: ventana)
        }

        func desinstalar() {
            if let monitor {
                NSEvent.removeMonitor(monitor)
                self.monitor = nil
            }
            if let observadorDeResignacion {
                NotificationCenter.default.removeObserver(observadorDeResignacion)
                self.observadorDeResignacion = nil
            }
            vista = nil
        }
    }
}
