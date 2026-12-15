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
        // Este correo es de leo@ a ana@: las dos son cuentas tuyas, así que el servidor no pone a nadie (docs/API.md, «Responder
        // y reenviar»: a un correo tuyo se responde a quien iba, y nunca a ti). Se manda a otra persona.
        XCTAssertEqual(responder.para.map(\.direccion), [], "un correo entre tus cuentas no se contesta a ti mismo")
        XCTAssertFalse(responder.para.map(\.direccion).contains("ana@ejemplo.test"), "responder no puede ponerte a ti en «Para»")
        XCTAssertTrue(responder.asunto.hasPrefix("RE:"))
        XCTAssertTrue(responder.citado.contains("presupuesto"))

        let reenviar = try await cliente.preparar(id: raiz.id, modo: .reenviar)
        XCTAssertTrue(reenviar.para.isEmpty, "un reenvío va sin destinatario")
        XCTAssertTrue(reenviar.asunto.hasPrefix("RV:"))

        let antes = try await ServidoresReales.enviados()
        let envio = Envio(
            cuenta: "ana@ejemplo.test",
            para: ["eva@ejemplo.test"],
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
        // Un asunto que no esté ya: con uno fijo, la segunda tanda (el simulador, después del Mac) lo encontraba en la bandeja
        // al montar y la prueba pasaba sin que llegara ningún evento.
        let asunto = "Llegó por los eventos \(UUID().uuidString.prefix(8))"
        XCTAssertFalse(estado.mensajes.contains { $0.asunto == asunto })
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

    // MARK: - Lo que el encargo pide y no estaba probado contra los servidores de verdad

    func testPasarDePaginaMientrasLlegaUnCorreoNoSeSaltaNinguno() async throws {
        let (estado, _) = try await montar(nombre: "El que pasa de página mientras llega correo")
        let cliente = try XCTUnwrap(estado.cliente)
        let antes = Set(try await cliente.correos(carpeta: "Recibidos", limite: 200).mensajes.map { "\($0.cuenta)|\($0.id)" })

        estado.tamanoDePagina = 4
        await estado.cargarBandeja()
        XCTAssertNotNil(estado.siguiente)
        // Llega un correo con la primera página ya pintada: el cursor no puede desplazarse y saltarse uno de los de antes.
        let asunto = "Llega entre páginas \(UUID().uuidString.prefix(8))"
        try await ServidoresReales.nuevoCorreo(asunto: asunto)

        var vueltas = 0
        while estado.siguiente != nil, vueltas < 60 {
            await estado.cargarMas()
            vueltas += 1
        }
        let vistos = estado.mensajes.map { "\($0.cuenta)|\($0.id)" }
        XCTAssertEqual(Set(vistos).count, vistos.count, "la bandeja paginada no puede repetir un correo")
        let faltan = antes.subtracting(vistos)
        XCTAssertTrue(faltan.isEmpty, "se ha saltado correos que ya estaban: \(faltan)")
    }

    func testReenviarSinDeshacerSaleUnaVezConSuAsunto() async throws {
        let (estado, _) = try await montar(nombre: "El que reenvía")
        let cliente = try XCTUnwrap(estado.cliente)
        let raiz = try XCTUnwrap(estado.mensajes.first { $0.asunto == "Presupuesto de noviembre" })
        let reenviar = try await cliente.preparar(id: raiz.id, modo: .reenviar)
        let marca = UUID().uuidString.prefix(8)
        let antes = try await ServidoresReales.enviados()

        let envio = Envio(
            cuenta: "ana@ejemplo.test",
            para: ["eva@ejemplo.test"],
            asunto: "\(reenviar.asunto) [\(marca)]",
            texto: "Te lo reenvío.\n\n\(reenviar.citado)"
        )
        let resultado = await estado.enviar(envio)
        XCTAssertEqual(resultado?.estado, "retenido")
        XCTAssertNotNil(estado.envioReciente, "el «deshacer» se ofrece mientras el servidor lo retiene")

        // Sin deshacer: el reloj del servidor lo manda al acabar la retención, y una sola vez.
        let salio = await esperar({ try await ServidoresReales.enviados() == antes + 1 }, hasta: 30)
        XCTAssertTrue(salio, "el reenvío no ha llegado al juguete de SMTP")
        try await Task.sleep(for: .seconds(4))
        let alFinal = try await ServidoresReales.enviados()
        XCTAssertEqual(alFinal, antes + 1, "el reenvío no puede salir dos veces")
        let asuntos = try await ServidoresReales.asuntosEnviados()
        XCTAssertEqual(asuntos.filter { $0.contains(marca) }.count, 1)
        XCTAssertTrue(asuntos.contains { $0.hasPrefix("RV:") && $0.contains(marca) })
    }

    func testUnEnvioSinConexionSaleUnaVezAlVolver() async throws {
        let (estado, _) = try await montar(nombre: "El que manda sin conexión")
        let marca = UUID().uuidString.prefix(8)
        let antes = try await ServidoresReales.enviados()

        try await ServidoresReales.pararLaPuerta()
        let envio = Envio(
            cuenta: "ana@ejemplo.test",
            para: ["leo@ejemplo.test"],
            asunto: "Sin red [\(marca)]",
            texto: "Sale al volver, una vez."
        )
        let resultado = await estado.enviar(envio)
        XCTAssertNil(resultado)
        XCTAssertEqual(estado.pendientes, 1)
        XCTAssertTrue(estado.sinConexion)

        try await ServidoresReales.arrancarLaPuerta()
        let subido = await esperar({ await estado.sincronizarPendientes() > 0 || estado.pendientes == 0 }, hasta: 20)
        XCTAssertTrue(subido)
        XCTAssertEqual(estado.pendientes, 0)
        // Otra pasada no puede mandarlo de nuevo.
        _ = await estado.sincronizarPendientes()

        let salio = await esperar({ try await ServidoresReales.enviados() >= antes + 1 }, hasta: 30)
        XCTAssertTrue(salio, "el envío de sin conexión no ha salido al volver")
        try await Task.sleep(for: .seconds(4))
        let asuntos = try await ServidoresReales.asuntosEnviados()
        XCTAssertEqual(asuntos.filter { $0.contains(marca) }.count, 1, "el envío de sin conexión tiene que salir una sola vez")
    }

    func testSinConexionLaColaAguantaVariosIntentosSinPerderNada() async throws {
        let (estado, _) = try await montar(nombre: "El que insiste sin conexión")
        let cliente = try XCTUnwrap(estado.cliente)
        let asunto = "Para archivar tras mucho insistir \(UUID().uuidString.prefix(8))"
        try await ServidoresReales.nuevoCorreo(asunto: asunto)
        await estado.cargarBandeja()
        let objetivo = try XCTUnwrap(estado.mensajes.first { $0.asunto == asunto })

        try await ServidoresReales.pararLaPuerta()
        await estado.mover([objetivo.id], a: "archivar")
        XCTAssertEqual(estado.pendientes, 1)
        // Quien pulsa «Mandar ahora» una y otra vez sin red (o abre la app muchas veces) no puede perder el cambio.
        for _ in 0 ..< (CopiaLocal.intentosMaximos + 2) {
            _ = await estado.sincronizarPendientes()
        }
        XCTAssertEqual(estado.pendientes, 1, "un corte de red no es un rechazo: el cambio sigue en la cola")
        XCTAssertEqual(estado.descartados, 0, "un corte de red no aparta el cambio")

        try await ServidoresReales.arrancarLaPuerta()
        let subido = await esperar({ await estado.sincronizarPendientes() > 0 }, hasta: 20)
        XCTAssertTrue(subido)
        let archivados = try await cliente.buscar(carpeta: "Archivo", limite: 200).mensajes
        XCTAssertTrue(archivados.contains { $0.id == objetivo.id })
    }

    func testAlVolverLaConexionLaBandejaEsLaDelServidor() async throws {
        let (estado, _) = try await montar(nombre: "El que vuelve y obedece al servidor")
        let cliente = try XCTUnwrap(estado.cliente)

        try await ServidoresReales.pararLaPuerta()
        await estado.cargarBandeja()
        XCTAssertTrue(estado.sinConexion)
        // Mientras la app no llega, el servidor sigue recibiendo correo.
        let asunto = "Llegó mientras no había conexión \(UUID().uuidString.prefix(8))"
        try await ServidoresReales.nuevoCorreo(asunto: asunto, sincronizar: false)
        try await ServidoresReales.arrancarLaPuerta()
        try await ServidoresReales.sincronizar()

        await estado.cargarBandeja()
        XCTAssertFalse(estado.sinConexion)
        XCTAssertTrue(estado.mensajes.contains { $0.asunto == asunto }, "al volver, la bandeja tiene que traer lo que llegó entretanto")
        let delServidor = try await cliente.correos(carpeta: "Recibidos", limite: estado.tamanoDePagina).mensajes
        XCTAssertEqual(estado.mensajes.map(\.id), delServidor.map(\.id), "al volver manda el servidor, no la copia")
    }

    func testLosEventosVuelvenSolosCuandoLaPuertaVuelve() async throws {
        let (estado, _) = try await montar(nombre: "El que escucha a través de un corte")
        estado.esperaDeEventos = .milliseconds(500)
        estado.empezarEventos()
        defer { estado.pararEventos() }
        try await Task.sleep(for: .seconds(1))

        try await ServidoresReales.pararLaPuerta()
        try await Task.sleep(for: .seconds(1))
        try await ServidoresReales.arrancarLaPuerta()

        let asunto = "Llegó por los eventos tras el corte \(UUID().uuidString.prefix(8))"
        try await ServidoresReales.nuevoCorreo(asunto: asunto)
        let llego = await esperar({ estado.mensajes.contains { $0.asunto == asunto } }, hasta: 20)
        XCTAssertTrue(llego, "después de un corte, los eventos tienen que volver solos")
    }

    func testUnAparatoRevocadoPideEmparejarOtraVez() async throws {
        let (estado, credencial) = try await montar(nombre: "El que revocan")
        XCTAssertTrue(estado.emparejado)
        try await ServidoresReales.revocar(credencial.dispositivoID)

        await estado.cargarBandeja()
        XCTAssertTrue(estado.necesitaEmparejar, "un 401 de la puerta tiene que pedir emparejar otra vez")
        XCTAssertFalse(estado.emparejado)
        XCTAssertNil(estado.cliente)
    }

    func testAlRecargarConLaConexionDeVueltaSeMandaLaCola() async throws {
        let (estado, _) = try await montar(nombre: "El que recarga al volver")
        let cliente = try XCTUnwrap(estado.cliente)
        let asunto = "Archivado sin red y recargado \(UUID().uuidString.prefix(8))"
        try await ServidoresReales.nuevoCorreo(asunto: asunto)
        await estado.cargarBandeja()
        let objetivo = try XCTUnwrap(estado.mensajes.first { $0.asunto == asunto })

        try await ServidoresReales.pararLaPuerta()
        await estado.mover([objetivo.id], a: "archivar")
        XCTAssertEqual(estado.pendientes, 1)

        // Vuelve la puerta y lo único que pasa es una recarga de la bandeja (tirar hacia abajo, un evento): con eso basta.
        try await ServidoresReales.arrancarLaPuerta()
        await estado.cargarBandeja()
        XCTAssertEqual(estado.pendientes, 0, "al llegar otra vez al servidor, la cola se manda sola")
        XCTAssertFalse(estado.sinConexion)
        XCTAssertFalse(estado.mensajes.contains { $0.id == objetivo.id }, "y la bandeja que queda es la del servidor, ya archivado")
        let archivados = try await cliente.buscar(carpeta: "Archivo", limite: 200).mensajes
        XCTAssertTrue(archivados.contains { $0.id == objetivo.id })
    }

    // MARK: - Al día con el servidor: responder, responder a todos y reenviar, y lo que no se hizo

    /// Un correo a la cuenta de leo, de alguien de fuera, con `Reply-To`, otros en `Para` y `Cc` (y ana, que es tuya) y dos
    /// adjuntos. Devuelve su fila en la bandeja.
    private func correoParaContestar(_ estado: EstadoApp, marca: String) async throws -> MensajeResumen {
        try await ServidoresReales.nuevoCorreo([
            "cuenta": "leo",
            "asunto": "Para contestar \(marca)",
            "de": "Lucía Fernández <lucia@ejemplo.test>",
            "para": "leo@ejemplo.test, Eva <eva@ejemplo.test>",
            "cc": "Marcos <marcos@ejemplo.test>, ana@ejemplo.test",
            "responderA": "Respuestas <respuestas@ejemplo.test>",
            "texto": "Hola: os mando el presupuesto. ORIGINAL-\(marca)\n",
            "adjuntos": [
                ["nombre": "presupuesto-\(marca).txt", "tipo": "text/plain", "contenido": "El presupuesto, cerrado."],
                ["nombre": "plano-\(marca).txt", "tipo": "text/plain", "contenido": "El plano de la cocina."]
            ]
        ])
        await estado.cargarBandeja()
        return try XCTUnwrap(estado.mensajes.first { $0.asunto == "Para contestar \(marca)" }, "no ha llegado el correo de la prueba")
    }

    func testResponderYResponderATodosVanAQuienTocaDesdeLaCuentaQueToca() async throws {
        let (estado, _) = try await montar(nombre: "El que responde a quien toca")
        let marca = String(UUID().uuidString.prefix(8))
        let fila = try await correoParaContestar(estado, marca: marca)
        XCTAssertEqual(fila.cuenta, "leo@ejemplo.test")
        await estado.abrir(fila)
        let abierto = try XCTUnwrap(estado.abierto)

        // Responder: al Reply-To, desde leo (la cuenta del correo) y con su dirección.
        let respuestaPreparado = await estado.prepararRespuesta(a: abierto, modo: .responder)
        let respuesta = try XCTUnwrap(respuestaPreparado)
        XCTAssertEqual(respuesta.envio.para, ["respuestas@ejemplo.test"], "responder va al Reply-To")
        XCTAssertEqual(respuesta.envio.cc, [])
        XCTAssertEqual(respuesta.envio.cuenta, "leo@ejemplo.test", "desde la cuenta que recibió el correo")
        XCTAssertEqual(respuesta.envio.de, "leo@ejemplo.test", "deSugerido es tu dirección")
        XCTAssertTrue(respuesta.envio.adjuntos.isEmpty)

        // Responder a todos: además los demás de Para y los de Cc; nunca tú (ni leo ni ana, que son tus cuentas).
        let aTodosPreparado = await estado.prepararRespuesta(a: abierto, modo: .responder, aTodos: true)
        let aTodos = try XCTUnwrap(aTodosPreparado)
        XCTAssertEqual(Set(aTodos.envio.para), ["respuestas@ejemplo.test", "eva@ejemplo.test"])
        XCTAssertEqual(aTodos.envio.cc, ["marcos@ejemplo.test"])
        let todas = aTodos.envio.para + aTodos.envio.cc
        XCTAssertFalse(todas.contains("leo@ejemplo.test") || todas.contains("ana@ejemplo.test"), "no te contestas a ti: \(todas)")

        // Y sale así de verdad: una vez, desde leo, a quien toca.
        aTodos.texto = "Contesto a todos. \(marca)"
        _ = await estado.enviar(aTodos.envio)
        let salio = await esperar({
            try await ServidoresReales.enviadosConDetalle().contains { ($0["asunto"] as? String)?.contains(marca) == true }
        }, hasta: 30)
        XCTAssertTrue(salio, "la respuesta no ha llegado al juguete de SMTP")
        try await Task.sleep(for: .seconds(3))
        let llegados = try await ServidoresReales.enviadosConDetalle().filter { ($0["asunto"] as? String)?.contains(marca) == true }
        XCTAssertEqual(llegados.count, 1, "la respuesta sale una sola vez")
        let llegado = try XCTUnwrap(llegados.first)
        XCTAssertEqual(Set((llegado["para"] as? [String]) ?? []), ["respuestas@ejemplo.test", "eva@ejemplo.test", "marcos@ejemplo.test"])
        XCTAssertTrue((llegado["cabeceraDe"] as? String)?.contains("leo@ejemplo.test") == true, "From: \(llegado["cabeceraDe"] ?? "nada")")
        XCTAssertTrue((llegado["asunto"] as? String)?.hasPrefix("RE:") == true)
    }

    func testReenviarLlevaElOriginalYSusAdjuntosUnaSolaVez() async throws {
        let (estado, _) = try await montar(nombre: "El que reenvía con adjuntos")
        let marca = String(UUID().uuidString.prefix(8))
        let fila = try await correoParaContestar(estado, marca: marca)
        await estado.abrir(fila)
        let abierto = try XCTUnwrap(estado.abierto)
        XCTAssertEqual(abierto.adjuntos.count, 2)

        let reenvioPreparado = await estado.prepararRespuesta(a: abierto, modo: .reenviar)
        let reenvio = try XCTUnwrap(reenvioPreparado)
        XCTAssertTrue(reenvio.envio.para.isEmpty, "reenviar no pone a quién")
        XCTAssertEqual(reenvio.adjuntosDelOriginal.count, 2)
        reenvio.para = "Eva <eva@ejemplo.test>"
        reenvio.texto = "Te lo reenvío. \(marca)"
        XCTAssertEqual(reenvio.envio.cuenta, "leo@ejemplo.test")
        _ = await estado.enviar(reenvio.envio)

        let salio = await esperar({
            try await ServidoresReales.enviadosConDetalle().contains { ($0["asunto"] as? String)?.contains(marca) == true }
        }, hasta: 30)
        XCTAssertTrue(salio, "el reenvío no ha llegado al juguete de SMTP")
        try await Task.sleep(for: .seconds(3))
        let llegados = try await ServidoresReales.enviadosConDetalle().filter { ($0["asunto"] as? String)?.contains(marca) == true }
        XCTAssertEqual(llegados.count, 1, "el reenvío sale una sola vez")
        let llegado = try XCTUnwrap(llegados.first)
        XCTAssertEqual(llegado["para"] as? [String], ["eva@ejemplo.test"])
        XCTAssertTrue((llegado["asunto"] as? String)?.hasPrefix("RV:") == true)
        XCTAssertTrue((llegado["cabeceraDe"] as? String)?.contains("leo@ejemplo.test") == true)
        let texto = llegado["texto"] as? String ?? ""
        XCTAssertEqual(texto.components(separatedBy: "ORIGINAL-\(marca)").count - 1, 1, "el original va una sola vez: \(texto)")
        let adjuntos = ((llegado["adjuntos"] as? [[String: Any]]) ?? []).compactMap { $0["nombre"] as? String }
        XCTAssertEqual(adjuntos.sorted(), ["plano-\(marca).txt", "presupuesto-\(marca).txt"], "cada adjunto, una vez")
    }

    func testLoQueNoSeHizoNoSeDaPorHechoContraElServidorDeVerdad() async throws {
        let (estado, _) = try await montar(nombre: "El que comprueba lo que no se hizo")
        let primero = try XCTUnwrap(estado.mensajes.first)

        // Una carpeta que el proveedor no tiene: 422 no_se_hizo, y el correo sigue donde estaba.
        await estado.mover([primero.id], a: "Carpeta que no existe \(UUID().uuidString.prefix(4))")
        let aviso = try XCTUnwrap(estado.aviso, "no se ha dicho nada")
        XCTAssertTrue(aviso.esError)
        XCTAssertTrue(aviso.texto.hasPrefix("No se ha hecho"), aviso.texto)
        XCTAssertTrue(estado.mensajes.contains { $0.id == primero.id }, "no se movió: sigue en la lista")
        XCTAssertEqual(estado.pendientes, 0, "un rechazo no se encola")

        // Un correo que no está: 404 no_esta.
        estado.cerrarAviso()
        estado.mensajes.insert(MensajeResumen(id: "c_000000000000", cuenta: primero.cuenta, fecha: Date(), de: "x@ejemplo.test"), at: 0)
        await estado.mover(["c_000000000000"], a: "archivar")
        let otro = try XCTUnwrap(estado.aviso)
        XCTAssertTrue(otro.texto.contains("ya no está"), otro.texto)
        XCTAssertFalse(estado.mensajes.contains { $0.id == "c_000000000000" })

        // A medias: uno que está y otro que no. Se archiva el que está y el otro se dice.
        estado.cerrarAviso()
        estado.mensajes.insert(MensajeResumen(id: "c_000000000000", cuenta: primero.cuenta, fecha: Date(), de: "x@ejemplo.test"), at: 0)
        await estado.marcar([primero.id, "c_000000000000"], destacado: true)
        XCTAssertEqual(estado.mensajes.first { $0.id == primero.id }?.destacado, true)
        XCTAssertEqual(estado.mensajes.first { $0.id == "c_000000000000" }?.destacado, false, "lo que no se hizo no se pinta hecho")
        XCTAssertTrue(estado.aviso?.texto.contains("1 de 2") ?? false, estado.aviso?.texto ?? "sin aviso")
        await estado.marcar([primero.id], destacado: false)
    }
}
