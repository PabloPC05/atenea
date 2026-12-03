// SPDX-License-Identifier: AGPL-3.0
// Lo que cambió en el servidor del correo y la app tiene que entender (su `docs/API.md`, rama `fase-1`):
//
//   - `correo_cambiado`: algo cambió o se borró en otro sitio; la bandeja se refresca.
//   - Las escrituras que no hicieron nada son un error (`404 no_esta`, `422 no_se_hizo`), y las que hicieron una parte contestan
//     `200` con `errores` y `pendientes`: la app dice la verdad y no da por hecho lo que no se hizo.
//   - `preparar`: `para`, `cc` y `cco` son `[{ name, address }]` y `deSugerido` es **tu** dirección. Responder, responder a todos y
//     reenviar van a quien toca, desde la cuenta que toca, y reenviar lleva el original y sus adjuntos una sola vez.
//   - `correos` con `hilos`: una fila por conversación si el servidor lo dice; si no, como siempre.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
import XCTest

@MainActor
final class ServidorAlDiaPruebas: XCTestCase {
    private func montar(_ juguete: CorreoJuguete) throws -> EstadoApp {
        EstadoApp(
            credencial: CredencialDispositivo(
                dispositivoID: "d_1",
                clave: juguete.clave,
                servidor: juguete.base,
                nombre: "Pruebas",
                permisos: [.leer, .enviar, .gestionar]
            ),
            copia: CopiaCorreo(copia: try CopiaLocal(temporal: "al-dia")),
            llavero: LlaveroEnMemoria()
        )
    }

    private func pedidasDeLaBandeja(_ juguete: CorreoJuguete) -> Int {
        juguete.recibidas.filter { $0.metodo == "GET" && $0.camino == "/api/v1/correo/correos" }.count
    }

    // MARK: - correo_cambiado

    func testUnCorreoCambiadoEnOtroSitioRefrescaLaBandeja() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()
        XCTAssertFalse(estado.mensajes.first { $0.id == "c_000000000001" }?.leido ?? true)

        // Se lee en el móvil: el servidor lo sabe y avisa con `correo_cambiado` (sin aviso para el iPhone).
        juguete.retocar("c_000000000001", leido: true)
        let antes = pedidasDeLaBandeja(juguete)
        await estado.recibir(Evento(
            id: "41",
            tipo: "correo_cambiado",
            datos: .objeto(["cuantos": .numero(1), "borrados": .numero(0), "cambiados": .numero(1)])
        ))
        XCTAssertEqual(pedidasDeLaBandeja(juguete), antes + 1, "correo_cambiado vuelve a pedir la bandeja")
        XCTAssertEqual(estado.mensajes.first { $0.id == "c_000000000001" }?.leido, true)

        // Y uno borrado desde otro cliente desaparece de la lista.
        juguete.retocar("c_000000000002", carpeta: "Papelera")
        await estado.recibir(Evento(id: "42", tipo: "correo_cambiado", datos: .objeto(["borrados": .numero(1)])))
        XCTAssertNil(estado.mensajes.first { $0.id == "c_000000000002" })
    }

    // MARK: - Lo que no se hizo

    func testUnArchivadoAMediasDevuelveLoQueNoSeHizoYLoDice() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()

        // Uno está, el otro ya no (se borró en otro sitio): el servidor contesta 200 con `hechos` y `errores`.
        estado.mensajes.append(MensajeResumen(id: "c_00000000dead", cuenta: "ana@ejemplo.com", fecha: Date(), de: "x@ejemplo.com"))
        await estado.mover(["c_000000000001", "c_00000000dead"], a: "archivar")

        XCTAssertNil(estado.mensajes.first { $0.id == "c_000000000001" }, "lo que se hizo se queda fuera")
        XCTAssertNotNil(estado.mensajes.first { $0.id == "c_00000000dead" }, "lo que no se hizo vuelve a la lista")
        XCTAssertEqual(juguete.estadoDe("c_000000000001")?.carpeta, "Archivo")
        let aviso = try XCTUnwrap(estado.aviso)
        XCTAssertTrue(aviso.esError)
        XCTAssertTrue(aviso.texto.contains("1 de 2"), aviso.texto)
        XCTAssertTrue(aviso.texto.contains("ya no está"), aviso.texto)
        XCTAssertEqual(estado.pendientes, 0, "un rechazo del servidor no se encola")
    }

    func testArchivarAlgoQueYaNoEstaEsUn404YNoSeDaPorHecho() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()

        estado.mensajes.insert(MensajeResumen(id: "c_00000000dead", cuenta: "ana@ejemplo.com", fecha: Date(), de: "x@ejemplo.com"), at: 0)
        await estado.mover(["c_00000000dead"], a: "archivar")

        let aviso = try XCTUnwrap(estado.aviso)
        XCTAssertTrue(aviso.esError)
        XCTAssertTrue(aviso.texto.contains("ya no está"), aviso.texto)
        XCTAssertEqual(estado.pendientes, 0, "un 404 no es un corte de red: no se encola")
        XCTAssertEqual(estado.mensajes.count, 3, "la bandeja es la del servidor")
    }

    func testMoverAUnaCarpetaQueNoExisteEsUn422ConSuMotivo() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()

        await estado.mover(["c_000000000001"], a: "Viejos")

        XCTAssertNotNil(estado.mensajes.first { $0.id == "c_000000000001" }, "no se movió: sigue en la lista")
        XCTAssertEqual(juguete.estadoDe("c_000000000001")?.carpeta, "Recibidos")
        let aviso = try XCTUnwrap(estado.aviso)
        XCTAssertTrue(aviso.esError)
        XCTAssertTrue(aviso.texto.hasPrefix("No se ha hecho"), aviso.texto)
        XCTAssertTrue(aviso.texto.contains("No existe la carpeta"), aviso.texto)
        XCTAssertEqual(estado.pendientes, 0)
    }

    func testLoQueQuedaPendienteEnElServidorSeDiceComoPendiente() async throws {
        let juguete = try CorreoJuguete()
        juguete.idsQueQuedanPendientes = ["c_000000000001"]
        let estado = try montar(juguete)
        await estado.cargarTodo()

        await estado.mover(["c_000000000001"], a: "archivar")

        let aviso = try XCTUnwrap(estado.aviso)
        XCTAssertFalse(aviso.esError, "pendiente no es un fallo")
        XCTAssertTrue(aviso.texto.contains("pendiente"), aviso.texto)
        XCTAssertFalse(aviso.texto.lowercased().contains("archivado"), "no se dice que está hecho")
    }

    func testDestacarAMediasDevuelveLaEstrellaDeLoQueNoSeHizo() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()
        estado.mensajes.append(MensajeResumen(id: "c_00000000dead", cuenta: "ana@ejemplo.com", fecha: Date(), de: "x@ejemplo.com"))

        await estado.marcar(["c_000000000001", "c_00000000dead"], destacado: true)

        XCTAssertEqual(estado.mensajes.first { $0.id == "c_000000000001" }?.destacado, true)
        XCTAssertEqual(estado.mensajes.first { $0.id == "c_00000000dead" }?.destacado, false, "no se hizo: sin estrella")
        XCTAssertEqual(juguete.estadoDe("c_000000000001")?.destacado, true)
        XCTAssertTrue(estado.aviso?.esError ?? false)
    }

    func testDestacarElAbiertoCambiaLaEstrellaDeLaLectura() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()
        let primero = try XCTUnwrap(estado.mensajes.first { $0.id == "c_000000000001" })
        await estado.abrir(primero)
        XCTAssertEqual(estado.abierto?.destacado, false)

        await estado.marcar([primero.id], destacado: true)
        XCTAssertEqual(estado.abierto?.destacado, true, "la lectura ofrece ahora «Quitar de destacados»")
    }

    func testUnResultadoConSoloPendientesNoEsUnError() throws {
        let resultado = ResultadoAccion(hechos: [], errores: [.init(id: "c_2", error: "x", codigo: "no_esta")], pendientes: ["c_1"])
        XCTAssertNoThrow(try resultado.exigirQueSeHizoAlgo())
        let nada = ResultadoAccion(hechos: [], errores: [.init(id: "c_2", error: "x", codigo: "no_esta")])
        XCTAssertThrowsError(try nada.exigirQueSeHizoAlgo()) { error in
            XCTAssertEqual((error as? ErrorAtenea)?.codigo, "no_esta")
        }
    }

    // MARK: - preparar, responder y reenviar

    func testPrepararLeeLasDireccionesConSuNombre() throws {
        let json = #"""
        {"modo":"responder","para":[{"name":"Pérez, Luis","address":"luis@ejemplo.com"}],"cc":[{"name":"","address":"eva@ejemplo.com"}],"cco":[],"asunto":"RE: x","citado":"","deSugerido":"ana@ejemplo.com","cuenta":"ana@ejemplo.com","adjuntos":[]}
        """#
        let preparado = try JSONDecoder().decode(Preparado.self, from: Data(json.utf8))
        XCTAssertEqual(preparado.para, [Direccion(nombre: "Pérez, Luis", direccion: "luis@ejemplo.com")])
        XCTAssertEqual(preparado.cc.map(\.direccion), ["eva@ejemplo.com"])
        XCTAssertEqual(preparado.cuenta, "ana@ejemplo.com")

        // El nombre con coma va entre comillas en el campo, y vuelve a salir una sola dirección.
        let borrador = Borrador.contestar(preparado, cuenta: "otra@ejemplo.com")
        XCTAssertEqual(borrador.para, #""Pérez, Luis" <luis@ejemplo.com>"#)
        XCTAssertEqual(Direcciones.fichas(borrador.para), [Direccion(nombre: "Pérez, Luis", direccion: "luis@ejemplo.com")])
        XCTAssertEqual(borrador.envio.para, ["luis@ejemplo.com"])
        XCTAssertEqual(borrador.envio.cc, ["eva@ejemplo.com"])

        // Las de antes (cadenas sueltas) se siguen leyendo.
        let viejo = try JSONDecoder().decode(Preparado.self, from: Data(#"{"para":["Leo <leo@ejemplo.com>"],"cc":[]}"#.utf8))
        XCTAssertEqual(viejo.para, [Direccion(nombre: "Leo", direccion: "leo@ejemplo.com")])
    }

    func testResponderVaAlReplyToDesdeLaCuentaDelCorreoYConTuDireccion() async throws {
        let juguete = try CorreoJuguete()
        // Un correo a leo@ (la segunda cuenta), con `Reply-To`.
        juguete.retocar(
            "c_000000000002",
            de: "Carmen <carmen@ejemplo.org>",
            para: "Leo <leo@ejemplo.com>",
            responderA: "Respuestas <respuestas@ejemplo.org>"
        )
        let estado = try montar(juguete)
        await estado.cargarTodo()
        let cliente = try XCTUnwrap(estado.cliente)

        let preparado = try await cliente.preparar(id: "c_000000000002", modo: .responder)
        // La cuenta que se le pasa es otra a propósito: manda la que dice el servidor.
        let borrador = Borrador.contestar(preparado, cuenta: "ana@ejemplo.com", original: "c_000000000002")
        borrador.texto = "Hecho."
        let envio = borrador.envio
        XCTAssertEqual(envio.para, ["respuestas@ejemplo.org"], "al Reply-To")
        XCTAssertEqual(envio.cuenta, "leo@ejemplo.com", "desde la cuenta que recibió el correo")
        XCTAssertEqual(envio.de, "leo@ejemplo.com", "con tu dirección (deSugerido), no la del remitente")
        XCTAssertTrue(envio.adjuntos.isEmpty, "responder no lleva los adjuntos del original")

        _ = await estado.enviar(envio)
        let detalle = try XCTUnwrap(juguete.detallesDeLosEnvios.last)
        XCTAssertEqual(detalle.cuenta, "leo@ejemplo.com")
        XCTAssertEqual(detalle.de, "leo@ejemplo.com")
        XCTAssertEqual(juguete.correosEnviados.last?.para, ["respuestas@ejemplo.org"])

        // Si se cambia la cuenta de salida, la dirección sugerida (que es de la otra cuenta) ya no se manda.
        borrador.cuenta = "ana@ejemplo.com"
        XCTAssertNil(borrador.envio.de)
    }

    func testResponderATodosPoneALosDemasYNuncaATi() async throws {
        let juguete = try CorreoJuguete()
        juguete.retocar(
            "c_000000000001",
            de: "Lucía <lucia@ejemplo.org>",
            para: "Ana Ejemplo <ana@ejemplo.com>, Eva <eva@ejemplo.org>",
            cc: "Marcos <marcos@ejemplo.org>, Leo <leo@ejemplo.com>"
        )
        let estado = try montar(juguete)
        await estado.cargarTodo()
        let cliente = try XCTUnwrap(estado.cliente)

        let preparado = try await cliente.preparar(id: "c_000000000001", modo: .responder, aTodos: true)
        let borrador = Borrador.contestar(preparado, cuenta: "ana@ejemplo.com", original: "c_000000000001", aTodos: true)
        XCTAssertEqual(borrador.envio.para, ["lucia@ejemplo.org", "eva@ejemplo.org"], "el remitente y los demás de Para, sin ti")
        XCTAssertEqual(borrador.envio.cc, ["marcos@ejemplo.org"], "los de Cc, sin ninguna dirección tuya")
        XCTAssertTrue(borrador.mostrarCco, "con copia, los campos de copia se ven")
        XCTAssertTrue(borrador.aTodos)
    }

    func testReenviarLlevaElOriginalYSusAdjuntosUnaSolaVez() async throws {
        let juguete = try CorreoJuguete()
        juguete.retocar("c_000000000001", adjuntos: [("presupuesto.pdf", "application/pdf", 2048), ("plano.png", "image/png", 4096)])
        let estado = try montar(juguete)
        await estado.cargarTodo()
        let cliente = try XCTUnwrap(estado.cliente)

        let preparado = try await cliente.preparar(id: "c_000000000001", modo: .reenviar)
        XCTAssertTrue(preparado.para.isEmpty, "reenviar no lleva a quién: lo pone quien reenvía")
        let borrador = Borrador.contestar(preparado, cuenta: "leo@ejemplo.com", original: "c_000000000001")
        XCTAssertEqual(borrador.modo, .reenviar)
        XCTAssertEqual(borrador.adjuntosDelOriginal.map(\.nombre), ["presupuesto.pdf", "plano.png"])
        borrador.para = "Eva <eva@ejemplo.org>"
        borrador.texto = "Te lo reenvío."

        let envio = borrador.envio
        XCTAssertEqual(envio.cuenta, "ana@ejemplo.com", "desde la cuenta del correo")
        XCTAssertEqual(envio.texto.components(separatedBy: "presupuesto cerrado").count - 1, 1, "el original, una sola vez")
        XCTAssertEqual(envio.adjuntos, [AdjuntoReferido(de: "c_000000000001", indice: 0), AdjuntoReferido(de: "c_000000000001", indice: 1)])

        _ = await estado.enviar(envio)
        XCTAssertEqual(juguete.correosEnviados.count, 1)
        XCTAssertEqual(juguete.detallesDeLosEnvios.last?.adjuntos, ["c_000000000001|0", "c_000000000001|1"], "cada adjunto, una vez")
        XCTAssertEqual(juguete.correosEnviados.last?.asunto, "RV: Presupuesto de noviembre")

        // Quitar un adjunto del reenvío lo deja fuera.
        borrador.adjuntosDelOriginal.removeAll { $0.indice == 1 }
        XCTAssertEqual(borrador.envio.adjuntos, [AdjuntoReferido(de: "c_000000000001", indice: 0)])
    }

    func testUnEnvioEncoladoGuardaSusAdjuntosYSuRemitente() throws {
        let envio = Envio(
            cuenta: "ana@ejemplo.com",
            de: "ana@ejemplo.com",
            para: ["eva@ejemplo.org"],
            asunto: "RV: x",
            adjuntos: [AdjuntoReferido(de: "c_000000000001", indice: 0)]
        )
        let argumentos = envio.argumentos
        XCTAssertEqual(argumentos["de"], .texto("ana@ejemplo.com"))
        XCTAssertEqual(argumentos["adjuntos"], .lista([.objeto(["de": .texto("c_000000000001"), "indice": .numero(0)])]))
        XCTAssertNil(Envio(cuenta: "a@x", para: ["b@x"], asunto: "y").argumentos["adjuntos"], "sin adjuntos no se manda la clave")
    }

    // MARK: - Conversaciones

    func testConHilosLaBandejaEnseñaUnaFilaPorConversacion() async throws {
        let juguete = try CorreoJuguete()
        juguete.retocar("c_000000000001", leido: false, hilo: "h-1")
        juguete.retocar("c_000000000003", leido: false, hilo: "h-1")
        let estado = try montar(juguete)
        await estado.cargarTodo()

        let pedida = try XCTUnwrap(juguete.recibidas.last { $0.camino == "/api/v1/correo/correos" })
        XCTAssertEqual(pedida.consulta["hilos"], "true", "la app pide las conversaciones")
        XCTAssertEqual(estado.mensajes.count, 3, "la lista de correos sigue entera")
        let filas = estado.conversaciones
        XCTAssertEqual(filas.count, 2)
        let hilo = try XCTUnwrap(filas.first { $0.ids.contains("c_000000000003") })
        XCTAssertEqual(hilo.mensaje.id, "c_000000000001", "la fila es la del más reciente")
        XCTAssertEqual(Set(hilo.ids), ["c_000000000001", "c_000000000003"])
        XCTAssertEqual(hilo.total, 2)
        XCTAssertEqual(hilo.sinLeer, 2)

        // Archivar la fila archiva la conversación entera que hay en la lista.
        await estado.mover(hilo.ids, a: "archivar")
        XCTAssertEqual(estado.conversaciones.count, 1)
        XCTAssertEqual(juguete.estadoDe("c_000000000003")?.carpeta, "Archivo")
    }

    func testSinHilosEsUnaFilaPorCorreoComoSiempre() async throws {
        let estado = EstadoApp(copia: nil, llavero: LlaveroEnMemoria())
        estado.mensajes = [
            MensajeResumen(id: "c_1", cuenta: "a@x", fecha: Date(), de: "b@x"),
            MensajeResumen(id: "c_2", cuenta: "a@x", fecha: Date(), de: "b@x", leido: true)
        ]
        XCTAssertEqual(estado.conversaciones.map(\.id), ["c_1", "c_2"])
        XCTAssertEqual(estado.conversaciones.map(\.sinLeer), [1, 0])
    }

    // MARK: - Lo del informe visual

    func testAlAbrirOtroCorreoNuncaSeVeElAnteriorYSiFallaSeDiceConReintentar() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()
        let primero = try XCTUnwrap(estado.mensajes.first { $0.id == "c_000000000001" })
        await estado.abrir(primero)
        XCTAssertEqual(estado.abierto?.id, primero.id)

        // Uno que el servidor ya no tiene: la lectura enseña lo que trae la lista de ESE correo y el error, no el de antes.
        let perdido = MensajeResumen(
            id: "c_00000000dead", cuenta: "ana@ejemplo.com", fecha: Date(), de: "Carmen <carmen@ejemplo.org>",
            asunto: "Cena del viernes", extracto: "¿Te viene bien a las nueve?"
        )
        await estado.abrir(perdido)
        XCTAssertEqual(estado.abierto?.id, perdido.id, "nunca el correo de antes")
        XCTAssertEqual(estado.abierto?.asunto, "Cena del viernes")
        XCTAssertEqual(estado.abierto?.texto, "¿Te viene bien a las nueve?", "mientras tanto, lo que traía la lista")
        XCTAssertNotNil(estado.errorAlAbrir, "el fallo se dice en la lectura")
        XCTAssertFalse(estado.abriendo)

        // Reintentar con uno que sí está lo abre y quita el error; y al cerrar, la lectura se vacía.
        await estado.abrir(primero)
        XCTAssertNil(estado.errorAlAbrir)
        estado.cerrarMensaje()
        XCTAssertNil(estado.abierto)
    }

    func testLasCabecerasCodificadasSeLeenConSusAcentos() throws {
        XCTAssertEqual(CabeceraMIME.decodificar("=?UTF-8?B?TWFtw6E=?= <mama@ejemplo.com>"), "Mamá <mama@ejemplo.com>")
        XCTAssertEqual(CabeceraMIME.decodificar("=?ISO-8859-1?Q?Jos=E9_P=E9rez?="), "José Pérez")
        XCTAssertEqual(CabeceraMIME.decodificar("=?utf-8?q?Caf=C3=A9?= =?utf-8?q?_con_leche?="), "Café con leche", "dos seguidas se juntan")
        XCTAssertEqual(CabeceraMIME.decodificar("Re: =?UTF-8?B?w6FyYm9s?= grande"), "Re: árbol grande")
        XCTAssertEqual(CabeceraMIME.decodificar("Sin codificar"), "Sin codificar")
        XCTAssertEqual(CabeceraMIME.decodificar("=?x-raro?B?no-es-base64?="), "=?x-raro?B?no-es-base64?=", "lo que no se entiende, tal cual")

        let fila = try JSONDecoder().decode(MensajeResumen.self, from: Data(#"""
        {"id":"c_1","cuenta":"a@x","fecha":"2026-11-26T09:30:00Z","de":"=?UTF-8?B?TWFtw6E=?= <mama@x>","asunto":"=?UTF-8?Q?Cumplea=C3=B1os?="}
        """#.utf8))
        XCTAssertEqual(fila.remitente, "Mamá")
        XCTAssertEqual(fila.asunto, "Cumpleaños")
    }

    func testLaLineaQuePresentaLaCitaVaConLaCita() {
        let texto = "Me parece bien.\n\nEl mié, 25 nov 2026 a las 19:02, Marcos Pérez escribió:\n> ¿Quedamos el jueves?\n"
        let partes = Citas.sinCitar(texto)
        XCTAssertEqual(partes.texto, "Me parece bien.")
        XCTAssertTrue(partes.citado.hasPrefix("El mié, 25 nov 2026 a las 19:02, Marcos Pérez escribió:"))
        // Un texto que acaba en «:» sin decir quién escribió no se toca.
        XCTAssertEqual(Citas.sinCitar("Lo que falta:\n> nada").texto, "Lo que falta:")
    }

    func testLosPermisosSeDicenEnCristiano() {
        XCTAssertEqual(VistaAjustes.permisosEnCristiano("leer,enviar,gestionar"), "Leer, enviar y gestionar")
        XCTAssertEqual(VistaAjustes.permisosEnCristiano("leer"), "Leer")
    }
}
