// SPDX-License-Identifier: AGPL-3.0
// Pruebas del cliente del correo: las acciones del prototipo, contra el servidor de juguete.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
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

        // Un remitente que no es ninguna de tus cuentas (leo@ejemplo.com lo es: a un correo tuyo se responde a quien iba).
        juguete.retocar("c_000000000001", de: "Lucía Ejemplo <lucia@ejemplo.org>")
        let preparado = try await correo.preparar(id: "c_000000000001", modo: .responder)
        XCTAssertEqual(preparado.modo, "responder")
        XCTAssertEqual(preparado.asunto, "RE: Presupuesto de noviembre")
        // `para` son `{ name, address }` (docs/API.md del servidor): se responde a quien lo mandó, con su nombre.
        XCTAssertEqual(preparado.para.map(\.direccion), ["lucia@ejemplo.org"])
        XCTAssertEqual(preparado.para.first?.nombre, "Lucía Ejemplo")
        XCTAssertEqual(preparado.cuenta, "ana@ejemplo.com")
        XCTAssertEqual(preparado.deSugerido, "ana@ejemplo.com", "deSugerido es tu dirección, no la del remitente")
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
        XCTAssertEqual(primero.id, "c_000000000091")
        XCTAssertEqual(primero.envio, "env_0001")
        XCTAssertEqual(primero.estado, "retenido")
        XCTAssertEqual(primero.retencion, 5)
        XCTAssertTrue(primero.sePuedeDeshacer)
        XCTAssertEqual(primero.deshacer, "/api/v1/correo/envios/env_0001/deshacer")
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
            XCTAssertEqual(error.estado, 400)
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

    func testDeshacerEnvioPorElIDDelEnvio() async throws {
        let juguete = try CorreoJuguete()
        let correo = cliente(juguete)
        let envio = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Hola", texto: "Un saludo")
        let resultado = try await correo.enviar(envio, idempotencia: "clave-deshacer")
        // El servidor pide el `envio`, no el `c_…`: con el `c_…` contesta 404.
        try await correo.deshacerEnvio(id: try XCTUnwrap(resultado.envio))
        XCTAssertEqual(juguete.enviosDeshechos, ["env_0001"])
        do {
            try await correo.deshacerEnvio(id: try XCTUnwrap(resultado.id))
            XCTFail("ese envío ya no está")
        } catch let error as ErrorAtenea {
            XCTAssertEqual(error.estado, 404)
        }
    }

    func testUnEnvioDudosoNoSeOfreceParaDeshacer() async throws {
        let juguete = try CorreoJuguete()
        juguete.estadoDelEnvio = "dudoso"
        let correo = cliente(juguete)
        let envio = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Hola", texto: "Un saludo")
        let resultado = try await correo.enviar(envio, idempotencia: "clave-dudosa")
        XCTAssertEqual(resultado.estado, "dudoso")
        XCTAssertTrue(resultado.sinConfirmar)
        XCTAssertFalse(resultado.sePuedeDeshacer)
        XCTAssertNil(resultado.retieneHasta)
        XCTAssertFalse(resultado.aviso?.isEmpty ?? true)
    }

    func testSaludDeLaPuerta() async throws {
        let juguete = try CorreoJuguete()
        let salud = try await cliente(juguete).cliente.salud()
        XCTAssertTrue(salud.ok)
        XCTAssertEqual(salud.estado, "ok")
        XCTAssertEqual(salud.apps, ["correo"])
    }

    func testLosUsosLleganConUsos() async throws {
        let juguete = try CorreoJuguete()
        let usos = try await cliente(juguete).cliente.usos(en: "correo", id: "c_000000000001")
        XCTAssertEqual(usos, ["Diario/2026-11-26.md"])
    }

    func testLasCarpetasSePidenDeVerdad() async throws {
        let juguete = try CorreoJuguete()
        let correo = cliente(juguete)
        let (recibidos, _) = try await correo.buscar(carpeta: "Recibidos")
        XCTAssertEqual(recibidos.count, 3)
        let (enviados, _) = try await correo.buscar(carpeta: "Enviados")
        XCTAssertTrue(enviados.isEmpty)

        _ = try await correo.mover(ids: ["c_000000000001"], destino: "archivar")
        let (archivados, _) = try await correo.buscar(carpeta: "Archivo")
        XCTAssertEqual(archivados.map(\.id), ["c_000000000001"])
        let (quedan, _) = try await correo.buscar(carpeta: "Recibidos")
        XCTAssertEqual(quedan.count, 2)

        let (destacados, _) = try await correo.buscar(destacados: true)
        XCTAssertTrue(destacados.isEmpty)
        _ = try await correo.marcar(ids: ["c_000000000002"], destacado: true)
        let (ahoraSi, _) = try await correo.buscar(destacados: true)
        XCTAssertEqual(ahoraSi.map(\.id), ["c_000000000002"])

        let (pocos, _) = try await correo.buscar(limite: 1)
        XCTAssertEqual(pocos.count, 1)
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
