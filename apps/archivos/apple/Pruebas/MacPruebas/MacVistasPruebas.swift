// SPDX-License-Identifier: AGPL-3.0
// Las vistas del Mac se montan sin abrir ninguna ventana (con NSHostingView): la raíz, la barra lateral, el navegador con sus
// estados (sin emparejar, vacío y error), el detalle con sus datos, y las pantallas comunes de emparejar y ajustes.

import AppKit
import AteneaKit
import SwiftUI
import XCTest

@MainActor
final class MacVistasPruebas: XCTestCase {
    /// Monta una vista en un anfitrión de AppKit sin ventana y la devuelve para medirla.
    private func montar(_ vista: some View, tamano: CGSize = CGSize(width: 1000, height: 700)) -> NSHostingView<AnyView> {
        _ = NSApplication.shared
        let anfitrion = NSHostingView(rootView: AnyView(vista.frame(width: tamano.width, height: tamano.height)))
        anfitrion.frame = NSRect(origin: .zero, size: tamano)
        anfitrion.layoutSubtreeIfNeeded()
        return anfitrion
    }

    private func estadoEmparejadoDeMentira() -> EstadoApp {
        let servidor = URL(string: "http://127.0.0.1:1")!
        return EstadoApp(credencial: Ayudas.credencial(servidor: servidor), copia: .temporal(), llavero: LlaveroEnMemoria())
    }

    func testLaBarraLateralElNavegadorYElDetalleSeMontanEnCadaSeccion() {
        let estado = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        let navegador = NavegadorMac()
        for seccion in SeccionMac.allCases {
            navegador.mostrar(seccion)
            let lateral = montar(VistaLateralMac(estado: estado, navegador: navegador) {})
            XCTAssertEqual(lateral.frame.width, 1000)
            let navegadorVista = montar(VistaNavegadorMac(estado: estado, navegador: navegador) {})
            XCTAssertGreaterThan(navegadorVista.fittingSize.width, 0)
            let detalle = montar(VistaDetalleMac(estado: estado, navegador: navegador) {})
            XCTAssertGreaterThan(detalle.fittingSize.width, 0)
        }
    }

    func testElDetalleSeMontaConUnArchivoYUnaCarpeta() {
        let estado = estadoEmparejadoDeMentira()
        let fecha = Date(timeIntervalSince1970: 1_800_000_000)
        let archivo = Elemento(idDocumento: "f_7k2m9xqa", titulo: "presupuesto.pdf", ruta: "Documentos/presupuesto.pdf", tamano: 18_233, fecha: fecha)
        let carpeta = Elemento(tipo: "carpeta", titulo: "Documentos", ruta: "Documentos")
        estado.contenidos[""] = PaginaDeCarpeta(carpeta: "", elementos: [carpeta])
        estado.contenidos["Documentos"] = PaginaDeCarpeta(carpeta: "Documentos", elementos: [archivo])

        let navegador = NavegadorMac()
        navegador.seleccion = carpeta.id
        let conCarpeta = montar(VistaDetalleMac(estado: estado, navegador: navegador) {})
        XCTAssertGreaterThan(conCarpeta.fittingSize.width, 0)

        navegador.irA("Documentos")
        navegador.seleccion = archivo.id
        let conArchivo = montar(VistaDetalleMac(estado: estado, navegador: navegador) {})
        XCTAssertGreaterThan(conArchivo.fittingSize.width, 0)
    }

    func testElNavegadorSeMontaConLaCarpetaVaciaConErrorYSinEmparejar() async throws {
        let servidor = URL(string: "http://127.0.0.1:1")!
        let estado = EstadoApp(credencial: Ayudas.credencial(servidor: servidor), copia: .temporal(), llavero: LlaveroEnMemoria())
        let navegador = NavegadorMac()
        estado.contenidos[""] = PaginaDeCarpeta(carpeta: "", elementos: [])
        let vacio = montar(VistaNavegadorMac(estado: estado, navegador: navegador) {})
        XCTAssertGreaterThan(vacio.fittingSize.width, 0)

        estado.avisar("La instalación no deja ver esta carpeta.", esError: true)
        let conError = montar(VistaNavegadorMac(estado: estado, navegador: navegador) {})
        XCTAssertGreaterThan(conError.fittingSize.width, 0)
        estado.cerrarAviso()

        let sinEmparejar = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        let sinNada = montar(VistaNavegadorMac(estado: sinEmparejar, navegador: NavegadorMac()) {})
        XCTAssertGreaterThan(sinNada.fittingSize.width, 0)
    }

    func testLasPantallasComunesDeEmparejarYAjustesYLaRaizSeMontanEnElMac() {
        let estado = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        XCTAssertGreaterThan(montar(VistaEmparejar(estado: estado) {}).fittingSize.width, 0)
        XCTAssertGreaterThan(montar(VistaAjustes(estado: estado) {}).fittingSize.width, 0)
        XCTAssertGreaterThan(montar(VistaRaizMac(estado: estado), tamano: CGSize(width: 1180, height: 740)).fittingSize.width, 0)
    }

    func testLasFilasLosEstadosVaciosYLaBandaDeEstadoSeMontanEnElMac() {
        let pdf = Elemento(idDocumento: "f_7k2m9xqa", titulo: "presupuesto.pdf", ruta: "Documentos/presupuesto.pdf", tamano: 18_233, fecha: Date())
        XCTAssertGreaterThan(montar(FilaDeElemento(elemento: pdf, marcado: true, favorito: true)).fittingSize.width, 0)
        XCTAssertGreaterThan(montar(VistaVacia(simbolo: "folder", titulo: "Carpeta vacía", detalle: "Aquí no hay nada todavía.")).fittingSize.width, 0)

        let estado = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        estado.avisar("Sin conexión: se hará en cuanto vuelva.", esError: true)
        XCTAssertGreaterThan(montar(BandaDeEstado(estado: estado)).fittingSize.width, 0)
    }
}
