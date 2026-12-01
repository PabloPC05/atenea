// SPDX-License-Identifier: AGPL-3.0
// Pruebas del estado de la app: la bandeja, abrir, archivar, la copia sin conexión, el envío y el deshacer.

import AteneaKit
import XCTest

@MainActor
final class EstadoAppPruebas: XCTestCase {
    private func credencial(servidor: URL, permisos: Permisos = [.leer, .enviar, .gestionar]) -> CredencialDispositivo {
        CredencialDispositivo(
            dispositivoID: "d_1",
            clave: "clave-de-juguete-0123456789",
            servidor: servidor,
            nombre: "Mac de pruebas",
            permisos: permisos
        )
    }

    private func copiaVacia() throws -> CopiaCorreo {
        CopiaCorreo(copia: try CopiaLocal(temporal: "pruebas"))
    }

    private func montar(
        _ juguete: CorreoJuguete,
        copia: CopiaCorreo? = nil,
        llavero: LlaveroEnMemoria = LlaveroEnMemoria(),
        permisos: Permisos = [.leer, .enviar, .gestionar]
    ) throws -> EstadoApp {
        try EstadoApp(
            credencial: credencial(servidor: juguete.base, permisos: permisos),
            copia: copia ?? copiaVacia(),
            llavero: llavero
        )
    }

    func testCargarTodoTraeCuentasYCarpetasYLaBandeja() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarTodo()

        XCTAssertEqual(estado.cuentas.count, 2)
        XCTAssertEqual(estado.carpetas.count, 2)
        XCTAssertEqual(estado.mensajes.count, 3)
        XCTAssertEqual(estado.total, 3)
        XCTAssertFalse(estado.sinConexion)
        XCTAssertTrue(estado.puedeEnviar)
        XCTAssertTrue(estado.puedeGestionar)
    }

    func testAbrirUnMensajeLoMarcaLeidoYLoGuardaEnLaCopia() async throws {
        let juguete = try CorreoJuguete()
        let copia = try copiaVacia()
        let estado = try montar(juguete, copia: copia)
        await estado.cargarBandeja()
        let primero = try XCTUnwrap(estado.mensajes.first)

        await estado.abrir(primero)
        XCTAssertEqual(estado.abierto?.id, primero.id)
        XCTAssertTrue(estado.abierto?.texto.contains("presupuesto cerrado") ?? false)
        XCTAssertEqual(estado.mensajes.first?.leido, true)
        XCTAssertEqual(juguete.estadoDe(primero.id)?.leido, true)

        let guardado = try await copia.completo(primero.id)
        XCTAssertEqual(guardado?.id, primero.id)
    }

    func testArchivarQuitaElMensajeDeLaListaYLoDiceAlServidor() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarBandeja()
        let primero = try XCTUnwrap(estado.mensajes.first)

        await estado.mover([primero.id], a: "archivar")
        XCTAssertFalse(estado.mensajes.contains { $0.id == primero.id })
        XCTAssertEqual(juguete.estadoDe(primero.id)?.carpeta, "Archivo")
    }

    func testSinConexionSeUsaLaCopiaDelAparato() async throws {
        let copia = try copiaVacia()
        let mensaje = MensajeResumen(
            id: "c_000000000001",
            cuenta: "ana@ejemplo.com",
            fecha: FormatoFecha.leerIso("2026-11-26T09:30:00Z")!,
            de: "Leo <leo@ejemplo.com>",
            asunto: "De la copia",
            extracto: "esto estaba guardado"
        )
        try await copia.guardarBandeja([mensaje])

        // Un puerto donde no escucha nadie: la conexión se rechaza.
        let muerta = URL(string: "http://127.0.0.1:9")!
        let estado = EstadoApp(
            credencial: credencial(servidor: muerta),
            copia: copia,
            llavero: LlaveroEnMemoria()
        )
        await estado.cargarBandeja()

        XCTAssertTrue(estado.sinConexion)
        XCTAssertEqual(estado.mensajes.map(\.id), [mensaje.id])
        XCTAssertEqual(estado.mensajes.first?.asunto, "De la copia")
        XCTAssertNotNil(estado.aviso)
    }

    func testEnviarYDeshacer() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarBandeja()

        let envio = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Hola", texto: "Un saludo")
        let resultado = try await estado.enviar(envio)
        XCTAssertEqual(resultado?.id, "c_000000000099")
        XCTAssertEqual(juguete.correosEnviados.count, 1)

        let reciente = try XCTUnwrap(estado.envioReciente)
        XCTAssertEqual(reciente.id, "c_000000000099")
        XCTAssertEqual(reciente.segundosQueQuedan, 5)
        XCTAssertTrue(reciente.segundosQueQuedan > 0)

        await estado.deshacerEnvio()
        XCTAssertNil(estado.envioReciente)
        XCTAssertEqual(juguete.enviosDeshechos, ["c_000000000099"])
    }

    func testEnviarSinConexionDejaElCorreoEnLaCola() async throws {
        let copia = try copiaVacia()
        let muerta = URL(string: "http://127.0.0.1:9")!
        let estado = EstadoApp(
            credencial: credencial(servidor: muerta),
            copia: copia,
            llavero: LlaveroEnMemoria()
        )
        let envio = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Sin red", texto: "Ya saldrá")
        let resultado = await estado.enviar(envio)

        XCTAssertNil(resultado)
        XCTAssertEqual(estado.pendientes, 1)
        XCTAssertTrue(estado.sinConexion)
        XCTAssertNil(estado.envioReciente, "sin conexión no hay nada que deshacer")
        let cola = try await copia.copia.pendientes()
        XCTAssertEqual(cola.first?.accion, "enviar")
    }

    func testMandarLoPendienteAlVolverLaConexion() async throws {
        let juguete = try CorreoJuguete()
        let copia = try copiaVacia()
        let estado = try montar(juguete, copia: copia)
        await estado.cargarBandeja()

        // Un cambio que se quedó esperando (como si se hubiera hecho sin conexión).
        let datos = try JSONEncoder().encode(
            ["ids": ValorJSON.lista([.texto("c_000000000001")]), "destino": ValorJSON.texto("archivar")]
        )
        try await copia.copia.encolar(
            CambioPendiente(coleccion: "correo.cambios", accion: "mover", datos: datos)
        )

        let enviados = await estado.sincronizarPendientes()
        XCTAssertEqual(enviados, 1)
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertEqual(juguete.estadoDe("c_000000000001")?.carpeta, "Archivo")
    }

    func testSinPermisoDeEnviarNoSeManda() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete, permisos: [.leer])
        XCTAssertFalse(estado.puedeEnviar)
        let envio = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "No", texto: "No")
        let resultado = await estado.enviar(envio)
        XCTAssertNil(resultado)
        XCTAssertEqual(juguete.correosEnviados.count, 0)
        XCTAssertTrue(estado.aviso?.esError ?? false)
    }

    func testEmparejarGuardaLaClaveYTraeElCorreo() async throws {
        let juguete = try CorreoJuguete()
        let llavero = LlaveroEnMemoria()
        let estado = EstadoApp(copia: try copiaVacia(), llavero: llavero)
        XCTAssertFalse(estado.emparejado)

        let bien = await estado.emparejar(
            "\(juguete.base.absoluteString)/emparejar?codigo=ABCD2345",
            nombre: "Mac de pruebas",
            servidor: juguete.base
        )
        XCTAssertTrue(bien)
        XCTAssertTrue(estado.emparejado)
        XCTAssertEqual(estado.cuentas.count, 2)
        XCTAssertEqual(estado.mensajes.count, 3)
        let guardada = try llavero.leer(servidor: juguete.base)
        XCTAssertEqual(guardada?.dispositivoID, "d_1")
        XCTAssertEqual(guardada?.permisos.cadena, "leer,enviar,gestionar")
    }

    func testUnEventoDeCorreoNuevoRecargaLaBandeja() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarBandeja()
        XCTAssertEqual(estado.mensajes.count, 3)

        await estado.recibir(Evento(id: "1", tipo: "correo.nuevo", datos: .objeto([:])))
        XCTAssertEqual(estado.mensajes.count, 3)
        XCTAssertFalse(estado.sinConexion)

        // Un evento que no nos toca no rompe nada.
        await estado.recibir(Evento(id: "2", tipo: "archivos.subido"))
        XCTAssertEqual(estado.mensajes.count, 3)
    }

    func testLosPermisosDelContratoDecidenQueSePuedeHacer() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete, permisos: [.enviar])
        // `enviar` incluye `leer`, pero no `gestionar`.
        XCTAssertTrue(estado.puedeEnviar)
        XCTAssertFalse(estado.puedeGestionar)
        XCTAssertEqual(estado.credencial?.permisos.cadena, "leer,enviar")
    }
}
