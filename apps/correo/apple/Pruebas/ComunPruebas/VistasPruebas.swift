// SPDX-License-Identifier: AGPL-3.0
// Pruebas de las vistas que se pueden probar: que se pinten sin romperse y que enseñen lo que toca.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
import SwiftUI
import XCTest

@MainActor
final class VistasPruebas: XCTestCase {
    private func mensaje() throws -> MensajeResumen {
        MensajeResumen(
            id: "c_000000000001",
            cuenta: "ana@ejemplo.com",
            fecha: try XCTUnwrap(FormatoFecha.leerIso("2026-11-26T09:30:00Z")),
            de: "Leo Ejemplo <leo@ejemplo.com>",
            asunto: "Presupuesto de noviembre",
            extracto: "Te mando el presupuesto cerrado.",
            leido: false,
            destacado: true,
            adjuntos: [Adjunto(indice: 0, nombre: "presupuesto.pdf", tipo: "application/pdf", tamano: 1234)],
            carpetas: ["Recibidos"]
        )
    }

    /// Pinta una vista fuera de una ventana y dice si ha salido algo.
    private func pintar(_ vista: some View) -> CGSize? {
        let renderizador = ImageRenderer(content: vista.frame(width: 360).padding())
        guard let imagen = renderizador.cgImage else { return nil }
        return CGSize(width: imagen.width, height: imagen.height)
    }

    func testLaFilaDeLaBandejaSePinta() throws {
        let tamano = pintar(FilaDeMensaje(mensaje: try mensaje(), colorDeCuenta: 0))
        let medidas = try XCTUnwrap(tamano, "la fila no se ha podido pintar")
        XCTAssertGreaterThan(medidas.width, 100)
        XCTAssertGreaterThan(medidas.height, 20)
    }

    func testLosAvisosYLasBandasSePintan() throws {
        XCTAssertNotNil(pintar(BandaDeAviso(texto: "Sin conexión: se hará en cuanto vuelva.", esError: false) {}))
        XCTAssertNotNil(pintar(BandaDeAviso(texto: "No he podido enviar el correo.", esError: true) {}))
        XCTAssertNotNil(pintar(BandaSinConexion(ultima: Date())))
        XCTAssertNotNil(
            pintar(
                BandaDeshacer(
                    envio: EstadoApp.EnvioReciente(
                        id: "c_000000000099",
                        para: ["leo@ejemplo.com"],
                        asunto: "Hola",
                        hasta: Date().addingTimeInterval(4)
                    ),
                    alDeshacer: {}
                )
            )
        )
    }

    func testLosHuecosVaciosSePintan() {
        XCTAssertNotNil(pintar(VistaVacia(simbolo: "tray", titulo: "Nada por aquí", detalle: "Cuando llegue correo, aparecerá.")))
    }

    func testLaBarraLateralSePintaConEstado() async throws {
        let juguete = try CorreoJuguete()
        let estado = try EstadoApp(
            credencial: CredencialDispositivo(
                dispositivoID: "d_1",
                clave: juguete.clave,
                servidor: juguete.base,
                nombre: "Mac",
                permisos: [.leer, .enviar, .gestionar]
            ),
            copia: CopiaCorreo(copia: try CopiaLocal(temporal: "vistas")),
            llavero: LlaveroEnMemoria()
        )
        await estado.cargarTodo()
        XCTAssertFalse(estado.cuentas.isEmpty)

        XCTAssertNotNil(pintar(VistaBuzones(estado: estado)))
        XCTAssertNotNil(pintar(VistaBandeja(estado: estado) { conversacion in
            FilaDeConversacion(conversacion: conversacion, colorDeCuenta: estado.colorDeCuenta(conversacion.mensaje.cuenta))
        }))
    }

    func testElColorDeCadaCuentaEsSiempreElMismo() async throws {
        let juguete = try CorreoJuguete()
        let estado = try EstadoApp(
            credencial: CredencialDispositivo(
                dispositivoID: "d_1",
                clave: juguete.clave,
                servidor: juguete.base,
                nombre: "Mac",
                permisos: [.leer]
            ),
            copia: CopiaCorreo(copia: try CopiaLocal(temporal: "vistas")),
            llavero: LlaveroEnMemoria()
        )
        await estado.cargarCuentas()
        let primera = estado.colorDeCuenta("ana@ejemplo.com")
        XCTAssertEqual(primera, estado.colorDeCuenta("ana@ejemplo.com"))
        XCTAssertNotEqual(primera, estado.colorDeCuenta("leo@ejemplo.com"))
        XCTAssertEqual(ColorDeCuenta.paleta.count, 8)
    }

    func testLaBandaDeEstadoSePintaEnLaRaiz() throws {
        // La banda que tiene que verse con un mensaje abierto: es la que lleva el «deshacer» y los avisos.
        let estado = EstadoApp(copia: CopiaCorreo(copia: try CopiaLocal(temporal: "banda")), llavero: LlaveroEnMemoria())
        let banda = BandaDeEstado(estado: estado)
        XCTAssertFalse(banda.hayAlgoQueDecir)

        estado.aviso = EstadoApp.Aviso(texto: "Sin conexión: se hará en cuanto vuelva.")
        XCTAssertTrue(banda.hayAlgoQueDecir)
        XCTAssertNotNil(pintar(BandaDeEstado(estado: estado)))

        estado.envioReciente = EstadoApp.EnvioReciente(
            id: "env_0001",
            para: ["leo@ejemplo.com"],
            asunto: "Hola",
            hasta: Date().addingTimeInterval(4)
        )
        XCTAssertTrue(banda.hayAlgoQueDecir)
        XCTAssertNotNil(pintar(BandaDeEstado(estado: estado)), "el «deshacer» tiene que poder pintarse en cualquier pantalla")

        estado.aviso = nil
        estado.envioReciente = nil
        estado.sinConexion = true
        XCTAssertTrue(banda.hayAlgoQueDecir)
    }

    func testLaListaYaNoLlevaLaBandaDentro() throws {
        // La banda se ha ido a la raíz: la lista se pinta sin ella y no deja de verse.
        let estado = EstadoApp(copia: CopiaCorreo(copia: try CopiaLocal(temporal: "banda")), llavero: LlaveroEnMemoria())
        estado.aviso = EstadoApp.Aviso(texto: "Un aviso cualquiera")
        XCTAssertNotNil(pintar(VistaBandeja(estado: estado) { conversacion in
            FilaDeConversacion(conversacion: conversacion, colorDeCuenta: 0)
        }))
    }

    func testLasInicialesYElColorDelAvatarSonEstables() {
        XCTAssertEqual(Avatar.iniciales(nombre: "Lucía Fernández", direccion: "lucia@ejemplo.org"), "LF")
        XCTAssertEqual(Avatar.iniciales(nombre: "", direccion: "boletin@ejemplo.org"), "B")
        XCTAssertEqual(Avatar.iniciales(nombre: "ana@ejemplo.com", direccion: "ana@ejemplo.com"), "A")
        XCTAssertEqual(Avatar.iniciales(nombre: "\"Pérez, Luis\"", direccion: "luis@x"), "PL")
        XCTAssertEqual(Avatar.color(para: "Lucia@Ejemplo.org"), Avatar.color(para: "lucia@ejemplo.org"))
    }

    func testElExtractoDeLaFilaVaEnUnaLineaYSinCitas() {
        XCTAssertEqual(FilaDeConversacion.extracto("Hola, Ana:\n\nTe mando esto.\n> lo de antes"), "Hola, Ana: Te mando esto.")
    }

    func testLasTarjetasDelHiloVanDeLaMasViejaALaMasNueva() throws {
        let ahora = Date()
        let abierto = MensajeCompleto(id: "c_2", fecha: ahora, de: "Ana <ana@x>", texto: "segundo", html: "<p>2</p>")
        let hilo = [
            MensajeDeHilo(id: "c_1", fecha: ahora.addingTimeInterval(-60), de: "Leo <leo@x>", texto: "primero"),
            MensajeDeHilo(id: "c_2", fecha: ahora, de: "Ana <ana@x>", texto: "segundo")
        ]
        let tarjetas = VistaLectura.tarjetas(de: abierto, conversacion: hilo)
        XCTAssertEqual(tarjetas.map(\.id), ["c_1", "c_2"])
        XCTAssertEqual(tarjetas.last?.html, "<p>2</p>", "el abierto lleva su HTML")
        XCTAssertTrue(tarjetas.last?.esElAbierto ?? false)
        XCTAssertEqual(VistaLectura.tarjetas(de: abierto, conversacion: []).map(\.id), ["c_2"])
    }
}
