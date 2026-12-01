// SPDX-License-Identifier: AGPL-3.0
// Pruebas de lo que se escribe: direcciones, el borrador, las citas y cómo se enseñan las fechas.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
import XCTest

@MainActor
final class RedaccionPruebas: XCTestCase {
    func testDireccionesSeparaComasPuntosYComasYEspacios() {
        XCTAssertEqual(
            Direcciones.de("ana@ejemplo.com, leo@ejemplo.com; boletin@ejemplo.com"),
            ["ana@ejemplo.com", "leo@ejemplo.com", "boletin@ejemplo.com"]
        )
        XCTAssertEqual(Direcciones.de("  ana@ejemplo.com  "), ["ana@ejemplo.com"])
        XCTAssertEqual(Direcciones.de("<ana@ejemplo.com>"), ["ana@ejemplo.com"])
        XCTAssertEqual(Direcciones.de("Ana <ana@ejemplo.com>"), ["ana@ejemplo.com"])
        XCTAssertTrue(Direcciones.de("sin arroba").isEmpty)
        XCTAssertTrue(Direcciones.de("@ejemplo.com").isEmpty)
        XCTAssertTrue(Direcciones.de("ana@").isEmpty)
        XCTAssertTrue(Direcciones.de("").isEmpty)
        XCTAssertTrue(Direcciones.esValida("ana@ejemplo.com"))
        XCTAssertFalse(Direcciones.esValida("ana@ejemplo.com, leo@ejemplo.com"))
        XCTAssertEqual(Direcciones.linea(["a@b.c", "d@e.f"]), "a@b.c, d@e.f")
    }

    func testUnBorradorNuevoNoEstaListoHastaQueHayAAQuienYAsunto() {
        let borrador = Borrador.nuevo(cuenta: "ana@ejemplo.com")
        XCTAssertTrue(borrador.estaVacio)
        XCTAssertFalse(borrador.estaListo)
        borrador.para = "leo@ejemplo.com"
        XCTAssertFalse(borrador.estaVacio)
        // El servidor pide asunto (`OBLIGATORIO.enviar`): sin él no está listo, aunque haya a quién.
        XCTAssertFalse(borrador.estaListo)
        borrador.asunto = "Hola"
        XCTAssertTrue(borrador.estaListo)
        XCTAssertEqual(borrador.envio.para, ["leo@ejemplo.com"])
        XCTAssertEqual(borrador.envio.cuenta, "ana@ejemplo.com")

        // Un asunto de espacios es como no tenerlo.
        borrador.asunto = "   "
        XCTAssertFalse(borrador.estaListo)
        XCTAssertFalse(borrador.envio.estaListo)
    }

    func testUnBorradorSinCuentaNoSePuedeMandar() {
        let borrador = Borrador(cuenta: "", para: "leo@ejemplo.com", asunto: "Hola")
        XCTAssertFalse(borrador.estaListo)
    }

    func testResponderPoneElAsuntoYElOriginalCitado() throws {
        let preparado = Preparado(
            modo: "responder",
            para: ["leo@ejemplo.com"],
            cc: [],
            asunto: "RE: Presupuesto",
            citado: "El original, citado:\n> hola",
            enRespuestaA: "<c_000000000001@ejemplo.com>",
            referencias: ["<c_000000000001@ejemplo.com>"],
            hilo: "hilo-0",
            deSugerido: "ana@ejemplo.com"
        )
        let borrador = Borrador.contestar(preparado, cuenta: "ana@ejemplo.com")
        XCTAssertEqual(borrador.para, "leo@ejemplo.com")
        XCTAssertEqual(borrador.asunto, "RE: Presupuesto")
        XCTAssertEqual(borrador.enRespuestaA, "<c_000000000001@ejemplo.com>")
        XCTAssertEqual(borrador.hilo, "hilo-0")
        borrador.texto = "Vale, gracias."
        XCTAssertEqual(borrador.textoCompleto, "Vale, gracias.\n\nEl original, citado:\n> hola")
        XCTAssertEqual(borrador.envio.texto, borrador.textoCompleto)
        XCTAssertEqual(borrador.envio.referencias, ["<c_000000000001@ejemplo.com>"])
    }

    func testUnReenvioVaSinDestinatario() {
        let preparado = Preparado(modo: "reenviar", para: [], asunto: "RV: Presupuesto", citado: "> hola")
        let borrador = Borrador.contestar(preparado, cuenta: "ana@ejemplo.com")
        XCTAssertEqual(borrador.para, "")
        XCTAssertFalse(borrador.estaListo, "un reenvío necesita a quién")
        XCTAssertEqual(borrador.envio.para, [])
    }

    func testLasCitasSeSeparanDelTexto() {
        let texto = "Esto es lo mío.\n\n> Lo tuyo, citado.\n> Y esto también.\n"
        let partes = Citas.sinCitar(texto)
        XCTAssertEqual(partes.texto, "Esto es lo mío.")
        XCTAssertEqual(partes.citado, "> Lo tuyo, citado.\n> Y esto también.")

        let sinCita = Citas.sinCitar("Solo texto, sin nada citado.")
        XCTAssertEqual(sinCita.texto, "Solo texto, sin nada citado.")
        XCTAssertEqual(sinCita.citado, "")

        let soloCita = Citas.sinCitar("> Nada mío")
        XCTAssertEqual(soloCita.texto, "")
        XCTAssertEqual(soloCita.citado, "> Nada mío")
    }

    func testLasFechasSeEnsenanComoSeLeen() {
        let ahora = FormatoFecha.leerIso("2026-12-01T12:00:00Z")!
        let hoy = ahora
        XCTAssertTrue(FechaCorta.texto(hoy, ahora: ahora).contains(":"), "hoy se enseña la hora")
        let esteAno = FormatoFecha.leerIso("2026-11-26T09:30:00Z")!
        let texto = FechaCorta.texto(esteAno, ahora: ahora)
        XCTAssertTrue(texto.contains("26"))
        XCTAssertFalse(texto.contains("2026"), "del año en curso no se pone el año")
        let viejo = FormatoFecha.leerIso("2024-03-05T09:30:00Z")!
        XCTAssertTrue(FechaCorta.texto(viejo, ahora: ahora).contains("2024"))
        XCTAssertTrue(FechaCorta.larga(esteAno).contains("2026"))
    }

    func testLaCitaDeUnMensajeEsLaDelContrato() throws {
        let mensaje = MensajeResumen(
            id: "c_3hq8z0v2k1ma",
            cuenta: "ana@ejemplo.com",
            fecha: try XCTUnwrap(FormatoFecha.leerIso("2026-11-26T09:30:00Z")),
            de: "Leo <leo@ejemplo.com>",
            asunto: "Presupuesto"
        )
        XCTAssertEqual(mensaje.cita, "[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Presupuesto»]")
        // Un ID que no es del contrato no tiene cita, pero el mensaje se sigue leyendo.
        var raro = mensaje
        raro.id = "ana.g.17f0"
        XCTAssertNil(raro.cita)
        XCTAssertNil(raro.identificador)
    }
}
