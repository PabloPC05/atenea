// SPDX-License-Identifier: AGPL-3.0
// Pruebas del cliente del correo: las acciones del prototipo, contra el servidor de juguete.

import AteneaKit
import XCTest

final class ClienteCorreoPruebas: XCTestCase {
    private func cliente(_ juguete: CorreoJuguete) -> ClienteCorreo {
        ClienteCorreo(
            cliente: ClienteAtenea(
                configuracion: ConfiguracionAtenea(servidor: juguete.base, clave: juguete.clave, agente: "AteneaCorreo/Pruebas")
            )
        )
    }

    func testCuentasYCarpetas() async throws {
        let juguete = try CorreoJuguete()
        let correo = cliente(juguete)

        let cuentas = try await correo.cuentas()
        XCTAssertEqual(cuentas.count, 2)
        XCTAssertEqual(cuentas.first?.correo, "ana@ejemplo.com")
        XCTAssertEqual(cuentas.first?.nombre, "ana")

        let carpetas = try await correo.carpetas()
        XCTAssertEqual(carpetas.count, 2)
        XCTAssertEqual(carpetas.first?.carpetas.first?.ruta, "Recibidos")
        XCTAssertEqual(carpetas.first?.carpetas.first?.uso, "entrada")
        XCTAssertEqual(carpetas.first?.carpetas.first?.noLeidos, 2)
    }

    func testBuscarDevuelveLosMensajesConSuIDDelContrato() async throws {
        let juguete = try CorreoJuguete()
        let (mensajes, total) = try await cliente(juguete).buscar(limite: 50)
        XCTAssertEqual(total, 3)
        XCTAssertEqual(mensajes.count, 3)
        let primero = try XCTUnwrap(mensajes.first)
        XCTAssertEqual(primero.id, "c_000000000001")
        XCTAssertNotNil(primero.identificador, "el ID tiene que ser un c_ del contrato")
        XCTAssertEqual(primero.remitente, "Leo Ejemplo")
        XCTAssertEqual(primero.direccionRemitente, "leo@ejemplo.com")
        XCTAssertNotNil(primero.cita)
        XCTAssertTrue(primero.cita?.hasPrefix("[correo: c_000000000001 · 2026-11-26 · «Presupuesto") == true)
        XCTAssertFalse(primero.leido)
    }

    func testBuscarFiltraPorCuentaYNoLeidos() async throws {
        let juguete = try CorreoJuguete()
        let correo = cliente(juguete)
        let (deLeo, _) = try await correo.buscar(cuenta: "leo@ejemplo.com")
        XCTAssertEqual(deLeo.map(\.id), ["c_000000000002"])

        let (noLeidos, _) = try await correo.buscar(noLeidos: true)
        XCTAssertEqual(noLeidos.count, 2)
    }

    func testLeerMarcaComoLeidoYTraeElTexto() async throws {
        let juguete = try CorreoJuguete()
        let mensaje = try await cliente(juguete).leer(id: "c_000000000001", marcarLeido: true)
        XCTAssertEqual(mensaje.asunto, "Presupuesto de noviembre")
        XCTAssertTrue(mensaje.texto.contains("presupuesto cerrado"))
        XCTAssertEqual(mensaje.carpetas, ["Recibidos"])
        XCTAssertEqual(juguete.estadoDe("c_000000000001")?.leido, true)
    }

    func testLeerUnCorreoQueNoEsta() async throws {
        let juguete = try CorreoJuguete()
        do {
            _ = try await cliente(juguete).leer(id: "c_0000000000zz")
            XCTFail("ese correo no existe")
        } catch let error as ErrorAtenea {
            XCTAssertEqual(error.estado, 404)
            XCTAssertEqual(error.codigo, "no_encontrado")
        }
    }

    func testHiloYPrepararResponder() async throws {
        let juguete = try CorreoJuguete()
        let correo = cliente(juguete)
        let hilo = try await correo.hilo(id: "c_000000000001")
        XCTAssertEqual(hilo.count, 1)
        XCTAssertEqual(hilo.first?.para, ["ana@ejemplo.com"])

        let preparado = try await correo.preparar(id: "c_000000000001", modo: .responder)
        XCTAssertEqual(preparado.modo, "responder")
        XCTAssertEqual(preparado.asunto, "RE: Presupuesto de noviembre")
        XCTAssertEqual(preparado.para, ["leo@ejemplo.com"])
        XCTAssertTrue(preparado.citado.contains("presupuesto cerrado"))
        XCTAssertEqual(preparado.enRespuestaA, "<c_000000000001@ejemplo.com>")
    }

    func testPrepararReenviar() async throws {
        let juguete = try CorreoJuguete()
        let preparado = try await cliente(juguete).preparar(id: "c_000000000001", modo: .reenviar)
        XCTAssertEqual(preparado.asunto, "RV: Presupuesto de noviembre")
        XCTAssertTrue(preparado.para.isEmpty, "un reenvío no lleva destinatario puesto")
    }

    func testEnviarYNoRepetirConLaMismaClave() async throws {
        let juguete = try CorreoJuguete()
        let correo = cliente(juguete)
        let envio = Envio(
            cuenta: "ana@ejemplo.com",
            para: ["leo@ejemplo.com"],
            asunto: "Hola",
            texto: "Un saludo"
        )
        let primero = try await correo.enviar(envio, idempotencia: "clave-1")
        XCTAssertEqual(primero.id, "c_000000000099")
        XCTAssertEqual(primero.retencion, 5)
        XCTAssertEqual(juguete.correosEnviados.count, 1)

        // La misma clave, la misma respuesta y ningún envío más (§5).
        let segundo = try await correo.enviar(envio, idempotencia: "clave-1")
        XCTAssertEqual(segundo.id, primero.id)
        XCTAssertEqual(juguete.correosEnviados.count, 1)

        // Otra clave, otro envío.
        _ = try await correo.enviar(envio, idempotencia: "clave-2")
        XCTAssertEqual(juguete.correosEnviados.count, 2)
        XCTAssertEqual(juguete.correosEnviados.first?.texto, "Un saludo")
    }

    func testEnviarSinDestinatarioLoDiceElServidor() async throws {
        let juguete = try CorreoJuguete()
        let envio = Envio(cuenta: "ana@ejemplo.com", asunto: "Sin nadie")
        do {
            _ = try await cliente(juguete).enviar(envio, idempotencia: "x")
            XCTFail("sin destinatario no se manda")
        } catch let error as ErrorAtenea {
            XCTAssertEqual(error.estado, 422)
            XCTAssertEqual(error.codigo, "falta_para")
        }
    }

    func testMoverYMarcar() async throws {
        let juguete = try CorreoJuguete()
        let correo = cliente(juguete)
        let movido = try await correo.mover(ids: ["c_000000000001"], destino: "archivar")
        XCTAssertEqual(movido.hechos, ["c_000000000001"])
        XCTAssertEqual(juguete.estadoDe("c_000000000001")?.carpeta, "Archivo")

        let marcado = try await correo.marcar(ids: ["c_000000000002"], leido: true, destacado: true)
        XCTAssertEqual(marcado.hechos, ["c_000000000002"])
        XCTAssertEqual(juguete.estadoDe("c_000000000002")?.leido, true)
        XCTAssertEqual(juguete.estadoDe("c_000000000002")?.destacado, true)
    }

    func testDeshacerEnvio() async throws {
        let juguete = try CorreoJuguete()
        try await cliente(juguete).deshacerEnvio(id: "c_000000000099")
        XCTAssertEqual(juguete.enviosDeshechos, ["c_000000000099"])
    }

    func testAdjuntoDeTexto() async throws {
        let juguete = try CorreoJuguete()
        let adjunto = try await cliente(juguete).adjunto(id: "c_000000000001", indice: 0)
        XCTAssertEqual(adjunto.nombre, "nota.txt")
        XCTAssertEqual(adjunto.texto, "hola")
        XCTAssertEqual(adjunto.datos, Data("hola".utf8))
    }

    func testSinClaveNoSeHabla() async throws {
        let juguete = try CorreoJuguete()
        let sinClave = ClienteCorreo(cliente: ClienteAtenea(configuracion: ConfiguracionAtenea(servidor: juguete.base)))
        do {
            _ = try await sinClave.cuentas()
            XCTFail("sin clave no se entra")
        } catch let error as ErrorAtenea {
            XCTAssertEqual(error.estado, 401)
            XCTAssertEqual(error.codigo, "sin_sesion")
            XCTAssertTrue(error.esDeSesion)
        }
    }

    func testUnaAccionQueNoExiste() async throws {
        let juguete = try CorreoJuguete()
        do {
            _ = try await cliente(juguete).accionJSON("volar", [:])
            XCTFail("esa acción no existe")
        } catch let error as ErrorAtenea {
            XCTAssertEqual(error.estado, 404)
            XCTAssertEqual(error.codigo, "accion_desconocida")
        }
    }
}
