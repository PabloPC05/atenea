// SPDX-License-Identifier: AGPL-3.0
// La app de Correo contra los **dos servidores de verdad**: la puerta y el servidor de Correo del clon de `servidores/`, arrancados
// por `pruebas-reales/arrancar.sh`. Nada de juguetes: dos cuentas IMAP/SMTP de mentira pero con el protocolo de verdad.
//
// Se saltan si no están las tres variables: `guion/pruebas-reales.sh` las pone.

import AteneaKit
import WebKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
import XCTest

@MainActor
final class IntegracionRealPruebas: XCTestCase {
    private func copiaNueva() throws -> CopiaCorreo {
        CopiaCorreo(copia: try CopiaLocal(temporal: "real-\(UUID().uuidString)"))
    }

    /// Un aparato emparejado con la puerta de verdad y la app con la bandeja ya cargada.
    private func montar(nombre: String = "Pruebas de la app contra la verdad") async throws -> (EstadoApp, CredencialDispositivo) {
        try XCTSkipUnless(ServidoresReales.hay, ServidoresReales.motivo)
        let credencial = try await ServidoresReales.emparejar(nombre: nombre)
        let estado = EstadoApp(credencial: credencial, copia: try copiaNueva(), llavero: LlaveroEnMemoria())
        await estado.cargarTodo()
        return (estado, credencial)
    }

    /// Espera a que se cumpla algo, mirando cada poco (los eventos y los relojes del servidor no son instantáneos).
    private func esperar(_ condicion: @escaping () async throws -> Bool, hasta segundos: Double = 20) async -> Bool {
        let limite = Date().addingTimeInterval(segundos)
        while Date() < limite {
            if (try? await condicion()) == true { return true }
            try? await Task.sleep(for: .milliseconds(300))
        }
        return (try? await condicion()) == true
    }

    func testLaBandejaUnificadaTraeLasDosCuentas() async throws {
        let (estado, _) = try await montar()
        XCTAssertEqual(estado.cuentas.map(\.correo).sorted(), ["ana@ejemplo.test", "leo@ejemplo.test"])
        XCTAssertTrue(estado.mensajes.contains { $0.cuenta == "ana@ejemplo.test" }, "falta la cuenta de ana en la bandeja")
        XCTAssertTrue(estado.mensajes.contains { $0.cuenta == "leo@ejemplo.test" }, "falta la cuenta de leo en la bandeja")
        XCTAssertFalse(estado.sinConexion)
        XCTAssertGreaterThan(estado.total, 0)
    }

    func testPasarDePaginaNoSeSaltaNiRepiteCorreos() async throws {
        let (estado, _) = try await montar(nombre: "El que pasa de página")
        let cliente = try XCTUnwrap(estado.cliente)

        estado.tamanoDePagina = 5
        await estado.cargarBandeja()
        XCTAssertEqual(estado.mensajes.count, 5)
        XCTAssertNotNil(estado.siguiente, "con más de cinco correos tiene que haber página siguiente")

        var vueltas = 0
        while estado.siguiente != nil, vueltas < 50 {
            await estado.cargarMas()
            vueltas += 1
        }
        XCTAssertNil(estado.siguiente)
        XCTAssertGreaterThan(estado.mensajes.count, 5)

        let claves = estado.mensajes.map { "\($0.cuenta)|\($0.id)" }
        XCTAssertEqual(Set(claves).count, claves.count, "la bandeja paginada no puede repetir un correo")

        // Y lo mismo que trae de una vez: ni uno de menos ni uno de más.
        let completo = try await cliente.correos(carpeta: "Recibidos", limite: 200).mensajes
        XCTAssertEqual(Set(claves), Set(completo.map { "\($0.cuenta)|\($0.id)" }))
        XCTAssertEqual(estado.mensajes.count, completo.count)
    }

    func testAbrirElHiloYElHtmlAislado() async throws {
        let (estado, _) = try await montar(nombre: "El que abre el HTML")

        let conHTML = try XCTUnwrap(
            estado.mensajes.first { $0.asunto == "Factura con HTML" },
            "no está el correo con HTML en la bandeja"
        )
        await estado.abrir(conHTML)
        let abierto = try XCTUnwrap(estado.abierto)
        let html = try XCTUnwrap(abierto.html, "el servidor manda `html` y la app tiene que leerlo")
        XCTAssertTrue(html.contains("<b>Ana</b>"))
        XCTAssertTrue(html.contains("<script>"), "el servidor manda el HTML tal cual: lo aísla la app")

        // El HTML no se pinta nunca como texto: va dentro de un documento con su CSP, sin scripts y sin red.
        let documento = HTMLAislado.documento(html)
        XCTAssertTrue(documento.contains("Content-Security-Policy"))
        XCTAssertTrue(documento.contains("default-src 'none'"))
        XCTAssertTrue(documento.contains(html))
        let configuracion = WKWebViewConfiguration()
        HTMLAislado.configurar(configuracion)
        XCTAssertFalse(configuracion.defaultWebpagePreferences.allowsContentJavaScript)
        XCTAssertFalse(HTMLAislado.esLaCargaInicial(URL(string: "https://ejemplo.test/pagar")))
        XCTAssertTrue(HTMLAislado.esLaCargaInicial(URL(string: "about:blank")))
        XCTAssertTrue(HTMLAislado.seAbreFuera(URL(string: "https://ejemplo.test/pagar")!))
        XCTAssertFalse(HTMLAislado.seAbreFuera(URL(string: "javascript:alert(1)")!))

        // Y el hilo: tres mensajes, del más viejo al más nuevo.
        let raiz = try XCTUnwrap(estado.mensajes.first { $0.asunto == "Presupuesto de noviembre" })
        await estado.abrir(raiz)
        XCTAssertEqual(estado.conversacion.count, 3)
        let fechas = estado.conversacion.map(\.fecha)
        XCTAssertEqual(fechas, fechas.sorted())
        XCTAssertEqual(estado.conversacion.first?.id, raiz.id)
    }

    func testDestacarYArchivarContraElServidorDeVerdad() async throws {
        let (estado, _) = try await montar(nombre: "El que destaca y archiva")
        let cliente = try XCTUnwrap(estado.cliente)
        // Un correo recién llegado, para no depender de lo que hayan dejado otras pasadas (esto se puede repetir sin limpiar nada).
        let asunto = "Para destacar y archivar \(UUID().uuidString.prefix(8))"
        try await ServidoresReales.nuevoCorreo(asunto: asunto)
        await estado.cargarBandeja()
        let objetivo = try XCTUnwrap(estado.mensajes.first { $0.asunto == asunto })

        await estado.marcar([objetivo.id], destacado: true)
        let abierto = try await cliente.leer(id: objetivo.id)
        XCTAssertTrue(abierto.destacado, "el destacado tiene que quedar en el servidor")

        await estado.mover([objetivo.id], a: "archivar")
        XCTAssertFalse(estado.mensajes.contains { $0.id == objetivo.id }, "archivado no puede seguir en la bandeja")
        let archivados = try await cliente.buscar(carpeta: "Archivo", limite: 200).mensajes
        XCTAssertTrue(archivados.contains { $0.id == objetivo.id }, "el servidor tiene que tenerlo en Archivo")
    }

    func testResponderYReenviarYElDeshacerNoManda() async throws {
        let (estado, _) = try await montar(nombre: "El que responde")
        let cliente = try XCTUnwrap(estado.cliente)
        let raiz = try XCTUnwrap(estado.mensajes.first { $0.asunto == "Presupuesto de noviembre" })

        let responder = try await cliente.preparar(id: raiz.id, modo: .responder)
        XCTAssertEqual(responder.para, ["leo@ejemplo.test"])
        XCTAssertFalse(responder.para.contains("ana@ejemplo.test"), "responder no puede ponerte a ti en «Para»")
        XCTAssertTrue(responder.asunto.hasPrefix("RE:"))
        XCTAssertTrue(responder.citado.contains("presupuesto"))

        let reenviar = try await cliente.preparar(id: raiz.id, modo: .reenviar)
        XCTAssertTrue(reenviar.para.isEmpty, "un reenvío va sin destinatario")
        XCTAssertTrue(reenviar.asunto.hasPrefix("RV:"))

        let antes = try await ServidoresReales.enviados()
        let envio = Envio(
            cuenta: "ana@ejemplo.test",
            para: responder.para,
            asunto: responder.asunto,
            texto: "Contesto desde la app de verdad.\n\n\(responder.citado)",
            enRespuestaA: responder.enRespuestaA,
            referencias: responder.referencias,
            hilo: responder.hilo
        )
        let resultado = await estado.enviar(envio)
        XCTAssertEqual(resultado?.estado, "retenido")
        XCTAssertNotNil(estado.envioReciente, "un envío retenido se tiene que poder deshacer")

        await estado.deshacerEnvio()
        try await Task.sleep(for: .seconds(10))
        let despues = try await ServidoresReales.enviados()
        XCTAssertEqual(despues, antes, "un envío deshecho no puede salir")
    }

    func testUnEnvioSaleUnaVezPorElJugueteDeSmtp() async throws {
        let (estado, _) = try await montar(nombre: "El que manda una vez")
        let cliente = try XCTUnwrap(estado.cliente)
        let antes = try await ServidoresReales.enviados()

        let envio = Envio(
            cuenta: "ana@ejemplo.test",
            para: ["leo@ejemplo.test"],
            asunto: "Un envío, una vez (app de verdad)",
            texto: "Este correo tiene que llegar una sola vez al juguete de SMTP."
        )
        let clave = "app-real-\(UUID().uuidString)"
        let uno = try await cliente.enviar(envio, idempotencia: clave)
        let dos = try await cliente.enviar(envio, idempotencia: clave)
        XCTAssertEqual(uno.envio, dos.envio)
        XCTAssertTrue(dos.estado == "retenido" || dos.estado == "enviado")

        let salio = await esperar({ try await ServidoresReales.enviados() == antes + 1 }, hasta: 25)
        XCTAssertTrue(salio, "el envío no ha llegado al juguete de SMTP")
        try await Task.sleep(for: .seconds(4))
        let alFinal = try await ServidoresReales.enviados()
        XCTAssertEqual(alFinal, antes + 1, "el mismo envío no puede salir dos veces")
    }

    func testUnCorreoNuevoLlegaPorLosEventos() async throws {
        let (estado, _) = try await montar(nombre: "El que escucha los eventos")
        let asunto = "Llegó por los eventos (app de verdad)"
        estado.empezarEventos()
        defer { estado.pararEventos() }

        try await ServidoresReales.nuevoCorreo(asunto: asunto)
        let llego = await esperar({ estado.mensajes.contains { $0.asunto == asunto } }, hasta: 20)
        XCTAssertTrue(llego, "el correo nuevo no ha llegado a la bandeja por los eventos")
    }

    func testSinConexionSeEncolaYAlVolverSeManda() async throws {
        let (estado, _) = try await montar(nombre: "El que se queda sin conexión")
        let cliente = try XCTUnwrap(estado.cliente)
        let asunto = "Para el sin conexión \(UUID().uuidString.prefix(8))"
        try await ServidoresReales.nuevoCorreo(asunto: asunto)
        await estado.cargarBandeja()
        let objetivo = try XCTUnwrap(estado.mensajes.first { $0.asunto == asunto })

        try await ServidoresReales.pararLaPuerta()
        await estado.mover([objetivo.id], a: "archivar")
        await estado.marcar([objetivo.id], destacado: true)
        XCTAssertTrue(estado.sinConexion, "sin la puerta, la app tiene que decir que no hay conexión")
        XCTAssertGreaterThanOrEqual(estado.pendientes, 1)
        XCTAssertFalse(estado.mensajes.contains { $0.id == objetivo.id })

        try await ServidoresReales.arrancarLaPuerta()
        var salieron = 0
        let subido = await esperar({
            salieron = await estado.sincronizarPendientes()
            return salieron > 0
        }, hasta: 25)
        XCTAssertTrue(subido, "los cambios de sin conexión no se han mandado al volver")

        let archivados = try await cliente.buscar(carpeta: "Archivo", limite: 200).mensajes
        XCTAssertTrue(archivados.contains { $0.id == objetivo.id }, "el servidor tiene que haber archivado el correo")
        let abierto = try await cliente.leer(id: objetivo.id)
        XCTAssertTrue(abierto.destacado, "y haberlo dejado destacado")
    }
}
