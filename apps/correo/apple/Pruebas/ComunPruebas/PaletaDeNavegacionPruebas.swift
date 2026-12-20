// SPDX-License-Identifier: AGPL-3.0
// Pruebas de la paleta de navegación del Mac: qué lista, cómo filtra, cómo responde al teclado, que no toca la ventana de
// redactar y que navega reutilizando `EstadoApp` contra el servidor de juguete.

#if os(macOS)
import AppKit
import AteneaKit
@testable import AteneaCorreoMac
import SwiftUI
import XCTest

@MainActor
private final class CampoDePrueba: NSResponder, NSTextViewDelegate {}

@MainActor
final class PaletaDeNavegacionPruebas: XCTestCase {
    private func cuentas() -> [Cuenta] {
        [
            Cuenta(id: "cta_ana", correo: "ana@ejemplo.com"),
            Cuenta(id: "cta_leo", correo: "leo@ejemplo.com")
        ]
    }

    private func estadoDePrueba() -> EstadoApp {
        let estado = EstadoApp(llavero: LlaveroEnMemoria())
        estado.cuentas = cuentas()
        return estado
    }

    /// Una tecla como la que entrega AppKit, sin ventana ni sesión gráfica.
    private func tecla(
        _ codigo: UInt16,
        _ caracteres: String = "",
        modificadores: NSEvent.ModifierFlags = []
    ) -> NSEvent {
        NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: modificadores,
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            characters: caracteres,
            charactersIgnoringModifiers: caracteres,
            isARepeat: false,
            keyCode: codigo
        )!
    }

    private func pintar(_ vista: some View) -> CGSize? {
        let renderizador = ImageRenderer(content: vista.frame(width: 600, height: 500))
        guard let imagen = renderizador.cgImage else { return nil }
        return CGSize(width: imagen.width, height: imagen.height)
    }

    private func montar(_ juguete: CorreoJuguete) throws -> EstadoApp {
        EstadoApp(
            credencial: CredencialDispositivo(
                dispositivoID: "d_1",
                clave: juguete.clave,
                servidor: juguete.base,
                nombre: "Mac de pruebas",
                permisos: [.leer, .enviar, .gestionar]
            ),
            copia: CopiaCorreo(copia: try CopiaLocal(temporal: "paleta")),
            llavero: LlaveroEnMemoria()
        )
    }

    func testLaPaletaListaLosBuzonesEnElOrdenDeLaBarraYLuegoLasCuentas() {
        let entradas = PaletaDeNavegacion.entradas(cuentas: cuentas())
        let cuantosBuzones = EstadoApp.Buzon.enOrden.count
        let buzones = Array(entradas.prefix(cuantosBuzones))

        XCTAssertEqual(buzones.map(\.titulo), EstadoApp.Buzon.enOrden.map(\.titulo))
        XCTAssertEqual(buzones.map(\.destino), EstadoApp.Buzon.enOrden.map { DestinoDePaleta.buzon($0) })
        XCTAssertTrue(buzones.allSatisfy { $0.detalle == "Buzón" })

        let resto = Array(entradas.dropFirst(cuantosBuzones))
        XCTAssertEqual(resto.map(\.titulo), ["Todas las cuentas", "ana@ejemplo.com", "leo@ejemplo.com"])
        XCTAssertEqual(resto.map(\.destino), [.cuenta(nil), .cuenta("ana@ejemplo.com"), .cuenta("leo@ejemplo.com")])
        XCTAssertEqual(resto.map(\.indiceDeCuenta), [nil, 0, 1])

        // Sin cuentas, solo están los buzones (como en la barra lateral, que no enseña la sección «Cuentas»).
        XCTAssertEqual(PaletaDeNavegacion.entradas(cuentas: []).map(\.titulo), EstadoApp.Buzon.enOrden.map(\.titulo))
    }

    func testLaBusquedaDeBuzonesIgnoraMayusculasTildesYElOrdenDePalabras() {
        let entradas = PaletaDeNavegacion.entradas(cuentas: cuentas())
        func titulos(_ consulta: String) -> [String] {
            PaletaDeNavegacion.filtrar(entradas, consulta: consulta).map(\.titulo)
        }

        XCTAssertEqual(titulos("recibidos"), ["Recibidos"])
        XCTAssertEqual(titulos("  RECIBÍDOS "), ["Recibidos"])
        XCTAssertEqual(titulos("leidos"), ["No leídos"])
        XCTAssertEqual(titulos("no lei"), ["No leídos"])
        XCTAssertEqual(titulos("papel"), ["Papelera"])
        XCTAssertEqual(titulos("envia"), ["Enviados"])
        XCTAssertEqual(titulos("todas"), ["Todas las cuentas"])
        XCTAssertEqual(titulos("LEO@"), ["leo@ejemplo.com"])
        XCTAssertEqual(titulos("buzon"), EstadoApp.Buzon.enOrden.map(\.titulo))
        XCTAssertEqual(titulos("no existe"), [])
        XCTAssertEqual(titulos("   ").count, entradas.count)
    }

    func testElModeloFiltraMueveLaSeleccionYDaLosResultadosVacios() {
        let modelo = ModeloPaleta()
        modelo.abrir(cuentas: cuentas())
        XCTAssertTrue(modelo.abierta)
        XCTAssertEqual(modelo.seleccionada?.titulo, "Recibidos")

        modelo.mover(1)
        XCTAssertEqual(modelo.seleccionada?.titulo, "Destacados")
        modelo.mover(-1)
        XCTAssertEqual(modelo.seleccionada?.titulo, "Recibidos")
        modelo.mover(-1)
        XCTAssertEqual(modelo.seleccionada?.titulo, "leo@ejemplo.com", "la selección da la vuelta al subir desde la primera")

        modelo.consulta = "papelera"
        XCTAssertEqual(modelo.seleccion, 0, "al cambiar la búsqueda se vuelve a la primera")
        XCTAssertEqual(modelo.resultados.map(\.titulo), ["Papelera"])
        XCTAssertEqual(modelo.seleccionada?.titulo, "Papelera")

        modelo.consulta = "zzz"
        XCTAssertTrue(modelo.resultados.isEmpty)
        XCTAssertNil(modelo.indiceSeleccionado)
        XCTAssertNil(modelo.seleccionada)
        modelo.mover(1)
        XCTAssertNil(modelo.seleccionada)

        modelo.consulta = ""
        XCTAssertEqual(modelo.resultados.count, modelo.entradas.count)
        XCTAssertEqual(modelo.seleccionada?.titulo, "Recibidos")
        XCTAssertEqual(PaletaDeNavegacion.desplazar(nil, en: 0, paso: 1), nil)
        XCTAssertEqual(PaletaDeNavegacion.desplazar(nil, en: 3, paso: 1), 0)
        XCTAssertEqual(PaletaDeNavegacion.desplazar(2, en: 3, paso: 1), 0)
        XCTAssertEqual(PaletaDeNavegacion.desplazar(0, en: 3, paso: -1), 2)
    }

    func testElTecladoInterpretaCmdKEscapeFlechasYRetorno() throws {
        let cmdK = tecla(40, "k", modificadores: .command)

        XCTAssertEqual(TeclasDePaleta.accion(para: cmdK, esVentanaPrincipal: true, paletaAbierta: false), .abrir)
        XCTAssertEqual(TeclasDePaleta.accion(para: tecla(40, "k"), esVentanaPrincipal: true, paletaAbierta: false), .pasar)
        XCTAssertEqual(
            TeclasDePaleta.accion(para: tecla(40, "k", modificadores: [.command, .shift]), esVentanaPrincipal: true, paletaAbierta: false),
            .pasar
        )
        XCTAssertEqual(
            TeclasDePaleta.accion(para: tecla(40, "k", modificadores: [.command, .option]), esVentanaPrincipal: true, paletaAbierta: false),
            .pasar
        )
        XCTAssertEqual(TeclasDePaleta.accion(para: cmdK, esVentanaPrincipal: false, paletaAbierta: false), .pasar)

        XCTAssertEqual(TeclasDePaleta.accion(para: cmdK, esVentanaPrincipal: true, paletaAbierta: true), .cerrar)
        XCTAssertEqual(
            TeclasDePaleta.accion(para: tecla(53, "\u{1b}"), esVentanaPrincipal: true, paletaAbierta: true),
            .cerrar
        )
        XCTAssertEqual(TeclasDePaleta.accion(para: tecla(126), esVentanaPrincipal: true, paletaAbierta: true), .anterior)
        XCTAssertEqual(TeclasDePaleta.accion(para: tecla(125), esVentanaPrincipal: true, paletaAbierta: true), .siguiente)
        XCTAssertEqual(
            TeclasDePaleta.accion(para: tecla(36, "\r"), esVentanaPrincipal: true, paletaAbierta: true),
            .ejecutar
        )
        XCTAssertEqual(
            TeclasDePaleta.accion(para: tecla(76, "\r"), esVentanaPrincipal: true, paletaAbierta: true),
            .ejecutar
        )
        // Escribir una «k» normal en la búsqueda no se consume.
        XCTAssertEqual(
            TeclasDePaleta.accion(para: tecla(40, "k"), esVentanaPrincipal: true, paletaAbierta: true),
            .pasar
        )
        // Escape con la paleta cerrada sigue su camino (no se traga la tecla).
        XCTAssertEqual(
            TeclasDePaleta.accion(para: tecla(53, "\u{1b}"), esVentanaPrincipal: true, paletaAbierta: false),
            .pasar
        )
    }

    func testLaPaletaSeAbreConCmdKYSoloConsumeTeclasEnLaVentanaPrincipal() throws {
        let estado = estadoDePrueba()
        let modelo = ModeloPaleta()
        let cmdK = tecla(40, "k", modificadores: .command)

        // En la ventana de redactar (cualquiera que no sea la principal) Cmd+K no abre ni se consume.
        let enRedactar = TeclasDePaleta.accion(para: cmdK, esVentanaPrincipal: false, paletaAbierta: modelo.abierta)
        XCTAssertEqual(enRedactar, .pasar)
        XCTAssertFalse(modelo.aplicar(enRedactar, en: estado))
        XCTAssertFalse(modelo.abierta)

        // En la principal, Cmd+K abre por el primer resultado.
        let abrir = TeclasDePaleta.accion(para: cmdK, esVentanaPrincipal: true, paletaAbierta: modelo.abierta)
        XCTAssertEqual(abrir, .abrir)
        XCTAssertTrue(modelo.aplicar(abrir, en: estado))
        XCTAssertTrue(modelo.abierta)
        XCTAssertEqual(modelo.seleccionada?.titulo, "Recibidos")

        // Con la paleta abierta, la «k» suelta no se consume (la escribe el campo de búsqueda)...
        let kSuelta = tecla(40, "k")
        let accionK = TeclasDePaleta.accion(para: kSuelta, esVentanaPrincipal: true, paletaAbierta: modelo.abierta)
        XCTAssertEqual(accionK, .pasar)
        XCTAssertFalse(modelo.aplicar(accionK, en: estado))

        // ...la flecha abajo mueve la selección y Escape cierra sin navegar ni tocar la ventana de redactar.
        let abajo = TeclasDePaleta.accion(para: tecla(125), esVentanaPrincipal: true, paletaAbierta: modelo.abierta)
        XCTAssertTrue(modelo.aplicar(abajo, en: estado))
        XCTAssertEqual(modelo.seleccionada?.titulo, "Destacados")
        let escapar = TeclasDePaleta.accion(para: tecla(53, "\u{1b}"), esVentanaPrincipal: true, paletaAbierta: modelo.abierta)
        XCTAssertTrue(modelo.aplicar(escapar, en: estado))
        XCTAssertFalse(modelo.abierta)
        XCTAssertEqual(estado.buzon, .entrada)

        // Ya abierta, las teclas de la ventana de redactar tampoco se consumen ni mueven la paleta.
        for evento in [tecla(53, "\u{1b}"), tecla(125), tecla(36, "\r")] {
            let accion = TeclasDePaleta.accion(para: evento, esVentanaPrincipal: false, paletaAbierta: true)
            XCTAssertEqual(accion, .pasar)
            XCTAssertFalse(modelo.aplicar(accion, en: estado))
        }
    }

    func testEjecutarLaNavegacionReutilizaEstadoAppConElJuguete() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()
        XCTAssertEqual(estado.cuentas.count, 2)
        XCTAssertEqual(estado.mensajes.count, 3)

        estado.consulta = "presupuesto"
        estado.buscarEnTodo = true

        let modelo = ModeloPaleta()
        modelo.abrir(cuentas: estado.cuentas)
        modelo.consulta = "papelera"
        await modelo.ejecutarSeleccionada(en: estado)

        XCTAssertFalse(modelo.abierta)
        XCTAssertEqual(estado.buzon, .papelera)
        XCTAssertEqual(estado.consulta, "", "navegar a un buzón no deja puesta una búsqueda vieja")
        XCTAssertFalse(estado.buscarEnTodo)

        await PaletaDeNavegacion.ejecutar(.buzon(.entrada), en: estado)
        XCTAssertEqual(estado.buzon, .entrada)
        XCTAssertEqual(estado.mensajes.count, 3)
        XCTAssertNil(estado.cuentaFiltrada)

        await PaletaDeNavegacion.ejecutar(.cuenta("leo@ejemplo.com"), en: estado)
        XCTAssertEqual(estado.cuentaFiltrada, "leo@ejemplo.com")
        XCTAssertEqual(estado.buzon, .entrada)
        XCTAssertFalse(estado.mensajes.isEmpty)
        XCTAssertTrue(estado.mensajes.allSatisfy { $0.cuenta == "leo@ejemplo.com" })

        await PaletaDeNavegacion.ejecutar(.cuenta(nil), en: estado)
        XCTAssertNil(estado.cuentaFiltrada)
        XCTAssertEqual(estado.mensajes.count, 3)
    }

    func testRetornoConLaListaVaciaNoCierraNiNavega() async throws {
        let estado = estadoDePrueba()
        estado.buzon = .archivo
        let modelo = ModeloPaleta()
        modelo.abrir(cuentas: estado.cuentas)
        modelo.consulta = "no existe"
        XCTAssertTrue(modelo.resultados.isEmpty)

        let retorno = TeclasDePaleta.accion(para: tecla(36, "\r"), esVentanaPrincipal: true, paletaAbierta: modelo.abierta)
        XCTAssertEqual(retorno, .ejecutar)
        XCTAssertTrue(modelo.aplicar(retorno, en: estado))
        await Task.yield()
        await Task.yield()
        XCTAssertTrue(modelo.abierta, "sin resultados la paleta sigue abierta para corregir la búsqueda")
        XCTAssertEqual(estado.buzon, .archivo)
    }

    func testElFocoVuelveAlControlAnteriorYNoAlEditorCompartido() {
        let campo = CampoDePrueba()
        let editor = NSTextView(frame: .zero)
        editor.isFieldEditor = true
        editor.delegate = campo
        XCTAssertTrue(editor.isFieldEditor)

        // Si el foco estaba en un campo de texto, se guarda su control (no el editor compartido, que la paleta reutiliza).
        XCTAssertTrue(PaletaDeNavegacion.objetivoDeFoco(desde: editor) === campo)
        // Si estaba en cualquier otro control, se guarda tal cual.
        let boton = NSButton(frame: .zero)
        XCTAssertTrue(PaletaDeNavegacion.objetivoDeFoco(desde: boton) === boton)
    }

    func testLaPaletaYLaFilaSePintanConYSinResultados() {
        let estado = estadoDePrueba()
        let modelo = ModeloPaleta()
        modelo.abrir(cuentas: estado.cuentas)

        XCTAssertNotNil(pintar(VistaPaletaDeNavegacion(modelo: modelo, estado: estado)))
        modelo.consulta = "papelera"
        XCTAssertNotNil(pintar(VistaPaletaDeNavegacion(modelo: modelo, estado: estado)))
        modelo.consulta = "no existe"
        XCTAssertNotNil(pintar(VistaPaletaDeNavegacion(modelo: modelo, estado: estado)))

        let fila = FilaDePaleta(entrada: modelo.entradas[0], seleccionada: true, actual: true)
        XCTAssertNotNil(pintar(fila))
    }
}
#endif
