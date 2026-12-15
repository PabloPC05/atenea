// SPDX-License-Identifier: AGPL-3.0
// Las vistas se pintan sin romperse (también en oscuro y con la letra más grande) y dicen a VoiceOver lo que toca.

import AteneaKit
@testable import AteneaArchivos
import SwiftUI
import XCTest

@MainActor
final class VistasPruebas: XCTestCase {
    private let pdf = Elemento(idDocumento: "f_7k2m9xqa", titulo: "presupuesto.pdf", ruta: "Documentos/presupuesto.pdf", tamano: 18233, fecha: Date())
    private let carpeta = Elemento(tipo: "carpeta", titulo: "Fotos", ruta: "Fotos")

    /// Pinta una vista fuera de una ventana y dice qué tamaño ha salido.
    private func pintar(_ vista: some View, oscuro: Bool = false, letra: DynamicTypeSize = .large) -> CGSize? {
        let renderizador = ImageRenderer(content: vista
            .frame(width: 375)
            .padding()
            .environment(\.colorScheme, oscuro ? .dark : .light)
            .environment(\.dynamicTypeSize, letra))
        guard let imagen = renderizador.cgImage else { return nil }
        return CGSize(width: imagen.width, height: imagen.height)
    }

    func testLaFilaYLaCeldaSePintanEnClaroOscuroYLetraGrande() throws {
        for oscuro in [false, true] {
            for letra in [DynamicTypeSize.large, .accessibility3] {
                XCTAssertNotNil(pintar(FilaDeElemento(elemento: pdf, marcado: true, favorito: true), oscuro: oscuro, letra: letra))
                XCTAssertNotNil(pintar(CeldaDeElemento(elemento: carpeta), oscuro: oscuro, letra: letra))
            }
        }
        let normal = try XCTUnwrap(pintar(FilaDeElemento(elemento: pdf)))
        let grande = try XCTUnwrap(pintar(FilaDeElemento(elemento: pdf), letra: .accessibility3))
        XCTAssertGreaterThan(grande.height, normal.height, "la fila crece con la letra")
    }

    func testLoQueDiceVoiceOverDeUnaFila() {
        let etiqueta = FilaDeElemento(elemento: pdf, marcado: true, favorito: true).etiqueta
        XCTAssertTrue(etiqueta.hasPrefix("presupuesto.pdf, archivo PDF"))
        XCTAssertTrue(etiqueta.contains("disponible sin conexión"))
        XCTAssertTrue(etiqueta.contains("destacado"))
        XCTAssertTrue(FilaDeElemento(elemento: carpeta).etiqueta.contains("carpeta"))
    }

    func testCadaTipoTieneSuSimbolo() {
        XCTAssertEqual(TipoVisual.simbolo(carpeta), "folder.fill")
        XCTAssertEqual(TipoVisual.simbolo(pdf), "doc.richtext.fill")
        XCTAssertEqual(TipoVisual.simbolo(extension: "heic"), "photo.fill")
        XCTAssertEqual(TipoVisual.simbolo(extension: "raro"), "doc.fill")
    }

    func testLaBandaDeUnaSubidaDiceSuProgreso() throws {
        let subida = EstadoApp.SubidaEnCurso(id: "c1", nombre: "video.mov", carpeta: "Fotos", total: 1000, enviados: 250, fase: .enPausa)
        XCTAssertEqual(subida.fraccion, 0.25)
        let fila = FilaDeSubida(subida: subida)
        XCTAssertTrue(fila.detalle.hasPrefix("En pausa"))
        XCTAssertNotNil(pintar(fila))
    }

    func testLaBandaDeEstadoYLosAvisosSePintan() throws {
        let estado = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        let banda = BandaDeEstado(estado: estado)
        XCTAssertFalse(banda.hayAlgoQueDecir)
        estado.sinConexion = true
        estado.avisar("Sin conexión: se hará en cuanto vuelva.")
        XCTAssertTrue(banda.hayAlgoQueDecir)
        XCTAssertNotNil(pintar(banda, oscuro: true))
        XCTAssertNotNil(pintar(BandaSinConexion(ultima: Date(), pendientes: 2)))
    }

    /// Las pantallas enteras (con su barra, sus tareas y sus hojas) no caben en `ImageRenderer`: se montan en una ventana de verdad.
    private func montar(_ vista: some View) -> UIView {
        let escena = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let ventana = escena.map(UIWindow.init(windowScene:)) ?? UIWindow()
        ventana.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let anfitrion = UIHostingController(rootView: vista)
        ventana.rootViewController = anfitrion
        ventana.makeKeyAndVisible()
        anfitrion.view.layoutIfNeeded()
        return anfitrion.view
    }

    func testLasPantallasSeMontanVacias() throws {
        let estado = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        for vista in [
            AnyView(NavigationStack { VistaCarpeta(estado: estado, carpeta: "") }),
            AnyView(NavigationStack { VistaPapelera(estado: estado) }),
            AnyView(NavigationStack { VistaEnlaces(estado: estado) }),
            AnyView(NavigationStack { VistaListaLocal(estado: estado, cual: .favoritos) }),
            AnyView(NavigationStack { VistaBuscar(estado: estado) }),
            AnyView(VistaEmparejar(estado: estado) {}),
            AnyView(VistaCompartirEnlace(estado: estado, elemento: pdf)),
            AnyView(VistaDetalle(estado: estado, elemento: pdf) { _ in }),
            AnyView(VistaRaizIOS(estado: estado))
        ] {
            let montada = montar(vista)
            XCTAssertGreaterThan(montada.bounds.width, 0)
        }
    }
}
