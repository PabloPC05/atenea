// SPDX-License-Identifier: AGPL-3.0
// Pruebas del estado de la app: la bandeja, abrir, archivar, la copia sin conexión, el envío y el deshacer.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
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

    /// Espera a que pase algo (el juguete contesta en su hilo), hasta un segundo y medio.
    private func esperar(_ condicion: @escaping () -> Bool, hasta segundos: Double = 1.5) async throws -> Bool {
        let limite = Date().addingTimeInterval(segundos)
        while Date() < limite {
            if condicion() { return true }
            try await Task.sleep(for: .milliseconds(20))
        }
        return condicion()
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
        XCTAssertEqual(resultado?.id, "c_000000000091")
        XCTAssertEqual(resultado?.envio, "env_0001")
        XCTAssertEqual(juguete.correosEnviados.count, 1)

        let reciente = try XCTUnwrap(estado.envioReciente)
        // El «deshacer» se pide con el `envio` del servidor, no con el `c_…` del correo.
        XCTAssertEqual(reciente.id, "env_0001")
        XCTAssertEqual(reciente.segundosQueQuedan, 5)
        XCTAssertTrue(reciente.segundosQueQuedan > 0)

        await estado.deshacerEnvio()
        XCTAssertNil(estado.envioReciente)
        XCTAssertEqual(juguete.enviosDeshechos, ["env_0001"])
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

    /// Si la petición llegó y lo que se cortó fue la respuesta, el reintento de la cola tiene que llevar la **misma** clave que el
    /// primer intento: con una nueva, el servidor no lo reconoce y el correo sale dos veces.
    func testUnEnvioEncoladoConservaSuClaveDeIdempotencia() async throws {
        let copia = try copiaVacia()
        let estado = EstadoApp(
            credencial: credencial(servidor: URL(string: "http://127.0.0.1:9")!),
            copia: copia,
            llavero: LlaveroEnMemoria()
        )
        let envio = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Sin red", texto: "Ya saldrá")
        _ = await estado.enviar(envio, idempotencia: "clave-del-primer-intento")

        let cola = try await copia.copia.pendientes()
        XCTAssertEqual(cola.map(\.id), ["clave-del-primer-intento"])
    }

    func testAlMandarLaColaElEnvioLlevaLaClaveDelPrimerIntento() async throws {
        let juguete = try CorreoJuguete()
        let copia = try copiaVacia()
        let estado = try montar(juguete, copia: copia)
        let datos = try JSONEncoder().encode(Envio(
            cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Sin red", texto: "Ya saldrá"
        ).argumentos)
        try await copia.copia.encolar(
            CambioPendiente(id: "clave-del-primer-intento", coleccion: "correo.envios", accion: "enviar", datos: datos)
        )

        let enviados = await estado.sincronizarPendientes()
        XCTAssertEqual(enviados, 1)
        XCTAssertEqual(juguete.correosEnviados.map(\.idempotencia), ["clave-del-primer-intento"])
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

    // MARK: - Lo que la auditoría encontró

    func testLaCopiaSinConexionConservaLaFechaYLaCita() async throws {
        let copia = try copiaVacia()
        let fecha = try XCTUnwrap(FormatoFecha.leerIso("2026-11-26T09:30:00Z"))
        let mensaje = MensajeResumen(
            id: "c_000000000001",
            cuenta: "ana@ejemplo.com",
            fecha: fecha,
            de: "Leo <leo@ejemplo.com>",
            asunto: "Presupuesto de noviembre",
            extracto: "esto estaba guardado"
        )
        try await copia.guardarBandeja([mensaje])

        let estado = EstadoApp(
            credencial: credencial(servidor: URL(string: "http://127.0.0.1:9")!),
            copia: copia,
            llavero: LlaveroEnMemoria()
        )
        await estado.cargarBandeja()
        XCTAssertTrue(estado.sinConexion)

        let leido = try XCTUnwrap(estado.mensajes.first)
        XCTAssertEqual(leido.fecha, fecha, "la fecha de la copia no puede quedarse en 1970")
        XCTAssertEqual(leido.cita, "[correo: c_000000000001 · 2026-11-26 · «Presupuesto de noviembre»]")

        // Y el mensaje abierto de la copia también trae su fecha y su cita.
        await estado.abrir(leido)
        let abierto = try XCTUnwrap(estado.abierto)
        XCTAssertEqual(abierto.fecha, fecha)
    }

    func testArchivarSinConexionQuitaElMensajeDeLaLista() async throws {
        let copia = try copiaVacia()
        let fecha = try XCTUnwrap(FormatoFecha.leerIso("2026-11-26T09:30:00Z"))
        try await copia.guardarBandeja([
            MensajeResumen(id: "c_000000000001", cuenta: "ana@ejemplo.com", fecha: fecha, de: "Leo", asunto: "Uno"),
            MensajeResumen(id: "c_000000000002", cuenta: "ana@ejemplo.com", fecha: fecha, de: "Ana", asunto: "Dos")
        ])
        let estado = EstadoApp(
            credencial: credencial(servidor: URL(string: "http://127.0.0.1:9")!),
            copia: copia,
            llavero: LlaveroEnMemoria()
        )
        await estado.cargarBandeja()
        XCTAssertEqual(estado.mensajes.count, 2)

        await estado.mover(["c_000000000001"], a: "archivar")
        XCTAssertFalse(estado.mensajes.contains { $0.id == "c_000000000001" }, "el mensaje tiene que seguir archivado a la vista")
        XCTAssertEqual(estado.pendientes, 1, "y el cambio, en la cola")

        // Y la copia lo apunta: al reabrir la app el correo no vuelve a Recibidos.
        let guardados = try await copia.bandeja()
        XCTAssertFalse(guardados.contains { $0.id == "c_000000000001" })
        XCTAssertTrue(guardados.contains { $0.id == "c_000000000002" })
    }

    func testUnaRecargaQueLlegaAlServidorMandaLaCola() async throws {
        let juguete = try CorreoJuguete()
        let copia = try copiaVacia()
        let estado = try montar(juguete, copia: copia)
        let datos = try JSONEncoder().encode(
            ["ids": ValorJSON.lista([.texto("c_000000000001")]), "destino": ValorJSON.texto("archivar")]
        )
        try await copia.copia.encolar(CambioPendiente(coleccion: "correo.cambios", accion: "mover", datos: datos))
        estado.pendientes = 1

        // Sin arrancar ni pulsar nada: una recarga de la bandeja que llega al servidor es la señal de que la conexión ha vuelto.
        await estado.cargarBandeja()
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertEqual(juguete.estadoDe("c_000000000001")?.carpeta, "Archivo")
        XCTAssertFalse(estado.mensajes.contains { $0.id == "c_000000000001" }, "la bandeja que queda es la de después de mandar")
    }

    func testAlVolverLaConexionSeMandaLaColaSola() async throws {
        let juguete = try CorreoJuguete()
        let copia = try copiaVacia()
        let estado = try montar(juguete, copia: copia)
        await estado.cargarBandeja()

        // Un cambio que quedó esperando (como si se hubiera hecho sin conexión).
        let datos = try JSONEncoder().encode(
            ["ids": ValorJSON.lista([.texto("c_000000000001")]), "destino": ValorJSON.texto("archivar")]
        )
        try await copia.copia.encolar(CambioPendiente(coleccion: "correo.cambios", accion: "mover", datos: datos))
        estado.pendientes = 1

        // Al arrancar (que es cuando vuelve la conexión) se manda sin que nadie pulse nada.
        await estado.arrancar()
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertEqual(juguete.estadoDe("c_000000000001")?.carpeta, "Archivo")
    }

    func testUnEnvioDudosoSeDiceYNoSeVuelveAMandar() async throws {
        let juguete = try CorreoJuguete()
        juguete.estadoDelEnvio = "dudoso"
        let estado = try montar(juguete)
        await estado.cargarBandeja()

        let envio = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Hola", texto: "Un saludo")
        let resultado = await estado.enviar(envio)
        XCTAssertNotNil(resultado)
        XCTAssertNil(estado.envioReciente, "un envío dudoso no se puede deshacer")
        XCTAssertNotNil(estado.envioDudoso)
        XCTAssertTrue(estado.aviso?.persistente ?? false)
        XCTAssertTrue(estado.aviso?.esError ?? false)
        let dicho = try XCTUnwrap(estado.aviso?.texto)
        XCTAssertTrue(dicho.contains("Enviados"), "tiene que mandar a mirar Enviados: \(dicho)")
        XCTAssertFalse(dicho.contains("reintentará"), "no puede prometer un reintento que el servidor niega")

        // El mismo borrador no se manda otra vez sin mirar.
        XCTAssertFalse(estado.puedeMandar(envio))
        let otro = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Otra cosa", texto: "Otro")
        XCTAssertTrue(estado.puedeMandar(otro))
    }

    func testSiLaInstalacionYaNoReconoceElAparatoSePideEmparejar() async throws {
        let juguete = try CorreoJuguete()
        let llavero = LlaveroEnMemoria()
        let estado = try montar(juguete, llavero: llavero)
        await estado.cargarBandeja()
        XCTAssertTrue(estado.emparejado)

        juguete.revocar()
        await estado.cargarBandeja()
        XCTAssertTrue(estado.necesitaEmparejar)
        XCTAssertFalse(estado.emparejado, "la clave revocada se borra")
        XCTAssertTrue(estado.aviso?.persistente ?? false)
        XCTAssertNil(try llavero.leer(servidor: juguete.base))
    }

    func testAlEmparejarSeEmpiezanAEscucharLosEventos() async throws {
        let juguete = try CorreoJuguete()
        let estado = EstadoApp(copia: try copiaVacia(), llavero: LlaveroEnMemoria())
        estado.esperaDeEventos = .milliseconds(120)

        // Sin aparato no hay flujo que abrir, y la app no se queda con la tarea puesta (era el fallo: se quedaba y el flujo
        // no se abría nunca hasta reiniciar).
        estado.empezarEventos()
        XCTAssertEqual(juguete.recibidas.filter { $0.camino == "/api/v1/eventos" }.count, 0)

        let bien = await estado.emparejar("ABCD2345", nombre: "Mac de pruebas", servidor: juguete.base)
        XCTAssertTrue(bien)
        XCTAssertTrue(estado.emparejado)

        // Y se abre con la clave nueva, sin cerrar y abrir la app.
        let abierto = try await esperar { juguete.recibidas.contains { $0.camino == "/api/v1/eventos" } }
        XCTAssertTrue(abierto, "al emparejar tiene que abrirse el flujo de eventos")
        estado.pararEventos()
    }

    func testElCodigoDelEmparejamientoSeLeeComoDiceElContrato() async throws {
        let juguete = try CorreoJuguete()
        let estado = EstadoApp(copia: try copiaVacia(), llavero: LlaveroEnMemoria())
        // §4.2: da igual mayúsculas o minúsculas, y los guiones y los espacios se ignoran. La dirección va aparte: el QR lleva
        // solo el código.
        let bien = await estado.emparejar(" abcd-2345 ", nombre: "Mac de pruebas", servidor: juguete.base)
        XCTAssertTrue(bien, "un código del §4.2 con guion y en minúscula tenía que valer: \(estado.aviso?.texto ?? "")")
        let emparejado = juguete.recibidas.last { $0.camino == "/api/v1/dispositivos/emparejar" }
        XCTAssertEqual(emparejado?.json["codigo"] as? String, "ABCD2345")

        // La U no es del alfabeto del contrato: se dice antes de molestar a la puerta.
        let otro = EstadoApp(copia: try copiaVacia(), llavero: LlaveroEnMemoria())
        let conU = await otro.emparejar("ABCU2345", nombre: "Mac", servidor: juguete.base)
        XCTAssertFalse(conU)
        XCTAssertTrue(otro.aviso?.esError ?? false)
        XCTAssertTrue(otro.aviso?.texto.contains("8 caracteres") ?? false)
        XCTAssertFalse(juguete.recibidas.contains { $0.camino == "/api/v1/dispositivos/emparejar" && $0.json["codigo"] as? String == "ABCU2345" })
    }

    func testUnEnvioDudosoSeDesbloqueaAlDecirQueSeHaMirado() async throws {
        let juguete = try CorreoJuguete()
        juguete.estadoDelEnvio = "dudoso"
        let estado = try montar(juguete)
        await estado.cargarBandeja()

        let envio = Envio(cuenta: "ana@ejemplo.com", para: ["leo@ejemplo.com"], asunto: "Hola", texto: "Un saludo")
        _ = await estado.enviar(envio)
        XCTAssertFalse(estado.puedeMandar(envio), "no se manda otra vez a ciegas")

        // Pero hay salida: quien lo mira en Enviados y ve que no salió, lo desbloquea.
        estado.olvidarEnvioDudoso()
        XCTAssertNil(estado.envioDudoso)
        XCTAssertTrue(estado.puedeMandar(envio), "tiene que poder volver a mandarlo")
        XCTAssertNil(estado.aviso, "el aviso de «pudo salir» se cierra con él")
    }

    func testLosEventosSeEscuchanSinMartillearElServidor() async throws {
        // Un juguete con un flujo de eventos que contesta 200 y cierra: el caso que antes daba 927 peticiones en 0,4 s.
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        estado.esperaDeEventos = .milliseconds(120)
        await estado.cargarBandeja()

        let tarea = Task { await estado.escucharEventos() }
        try await Task.sleep(for: .milliseconds(500))
        tarea.cancel()
        _ = await tarea.value

        let deEventos = juguete.recibidas.filter { $0.camino == "/api/v1/eventos" }
        XCTAssertLessThanOrEqual(deEventos.count, 6, "no puede reconectar sin esperar: \(deEventos.count) peticiones")
        XCTAssertGreaterThanOrEqual(deEventos.count, 1, "tiene que escuchar de verdad")
    }

    func testUnEventoCorreoNuevoRecargaLaBandeja() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        await estado.cargarBandeja()
        let antes = juguete.recibidas.count

        // El nombre del servidor del correo es `correo_nuevo`, con guion bajo.
        await estado.recibir(Evento(id: "correo:1", tipo: "correo_nuevo", datos: .objeto([:])))
        XCTAssertGreaterThan(juguete.recibidas.count, antes, "tiene que volver a pedir la bandeja")
    }

    func testLeerSinGestionarNoPideMarcarLeido() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete, permisos: [.leer])
        await estado.cargarBandeja()
        let primero = try XCTUnwrap(estado.mensajes.first)
        await estado.abrir(primero)
        XCTAssertNotNil(estado.abierto)

        let peticion = try XCTUnwrap(juguete.recibidas.last { $0.camino.hasPrefix("/api/v1/correo/acciones/leer") })
        XCTAssertEqual(peticion.json["marcar_leido"] as? Bool, false, "sin gestionar no se escribe en el buzón")
    }

    func testElTokenDeAvisosVadeLaRutaDeLaPuerta() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        let token = String(repeating: "ab", count: 32)
        let bien = await estado.registrarAvisos(token: token, entorno: "desarrollo")
        XCTAssertTrue(bien)
        let peticion = try XCTUnwrap(juguete.recibidas.last)
        XCTAssertEqual(peticion.camino, "/api/v1/dispositivos/avisos")
        XCTAssertEqual(peticion.json["token"] as? String, token)
        XCTAssertEqual(peticion.json["entorno"] as? String, "desarrollo")
    }

    func testElColorDeUnaCuentaDesconocidaNoCambia() throws {
        // Un hash estable: el mismo texto, el mismo número, en cualquier ejecución.
        XCTAssertEqual(EstadoApp.hashEstable("ana@ejemplo.com"), EstadoApp.hashEstable("ana@ejemplo.com"))
        // FNV-1a de 64 bits de «ana@ejemplo.com»: el número es el mismo en cualquier arranque.
        XCTAssertEqual(EstadoApp.hashEstable("ana@ejemplo.com"), 13_629_156_761_356_321_420)
        let estado = EstadoApp(copia: try copiaVacia(), llavero: LlaveroEnMemoria())
        XCTAssertEqual(estado.colorDeCuenta("nadie@ejemplo.com"), estado.colorDeCuenta("nadie@ejemplo.com"))
    }

    func testLaCopiaQuedaFueraDeLasCopiasDeSeguridad() throws {
        let carpeta = FileManager.default.temporaryDirectory.appendingPathComponent("atenea-copia-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: carpeta) }
        EstadoApp.proteger(carpeta)
        let valores = try carpeta.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(valores.isExcludedFromBackup, true, "los cuerpos del correo no van a la copia de iCloud")
    }

    /// La bandeja de una carpeta se pide con la lista paginada del §5, y `cargarMas()` no repite ni se salta ninguno.
    func testLaBandejaPasaDePaginaSinRepetirNiSaltarseCorreos() async throws {
        let filas = (1 ... 7).map { indice in
            (
                id: String(format: "c_%012d", indice),
                cuenta: indice % 2 == 0 ? "ana@ejemplo.com" : "leo@ejemplo.com",
                fecha: "2026-11-2\(indice)T09:30:00Z",
                de: "Leo <leo@ejemplo.com>",
                asunto: "Correo \(indice)",
                texto: "Cuerpo \(indice)"
            )
        }
        let juguete = try CorreoJuguete(mensajes: filas)
        let estado = try montar(juguete)
        estado.tamanoDePagina = 3

        await estado.cargarBandeja()
        XCTAssertEqual(estado.mensajes.count, 3)
        XCTAssertNotNil(estado.siguiente)

        var vueltas = 0
        while estado.siguiente != nil, vueltas < 10 {
            let nuevos = await estado.cargarMas()
            XCTAssertGreaterThanOrEqual(nuevos, 0)
            vueltas += 1
        }
        XCTAssertNil(estado.siguiente)
        XCTAssertEqual(estado.mensajes.count, 7)
        XCTAssertEqual(Set(estado.mensajes.map(\.id)).count, 7, "no puede repetir correos al pasar de página")
        XCTAssertEqual(estado.total, 7)
    }

    /// Con una búsqueda puesta no hay cursor: la acción `buscar` no pagina y la app no inventa páginas.
    func testUnaBusquedaNoDejaCursor() async throws {
        let juguete = try CorreoJuguete()
        let estado = try montar(juguete)
        estado.consulta = "cerrado"
        await estado.cargarBandeja()
        XCTAssertNil(estado.siguiente)
        XCTAssertEqual(estado.mensajes.count, 1)
    }
}
