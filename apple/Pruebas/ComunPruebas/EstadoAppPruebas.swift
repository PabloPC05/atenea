// SPDX-License-Identifier: AGPL-3.0
// El estado de la app contra el juguete: navegar, abrir, sin conexión, la cola que se manda al volver sin duplicar, las subidas, la
// papelera, compartir, favoritos, recientes, el buzón de la extensión y el emparejamiento.

import AteneaKit
@testable import AteneaArchivos
import XCTest

@MainActor
final class EstadoAppPruebas: XCTestCase {
    // MARK: - Navegar y abrir

    func testCargarLaRaizYUnaCarpetaYGuardarlasEnLaCopia() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargar(carpeta: "")
        await estado.cargar(carpeta: "Documentos")
        XCTAssertEqual(estado.contenido(de: "").map(\.titulo), ["Documentos", "Fotos", "Léeme.md"])
        XCTAssertEqual(estado.contenido(de: "Documentos").count, 2)
        XCTAssertFalse(estado.sinConexion)
        let guardada = try await copia.carpetaGuardada("Documentos")
        XCTAssertEqual(guardada?.elementos.count, 2)
    }

    func testSinConexionSeVeLaCopiaDelAparato() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        await Ayudas.estado(juguete, copia: copia).cargar(carpeta: "Documentos")

        juguete.apagar()
        let otra = Ayudas.estado(juguete, copia: copia)
        await otra.cargar(carpeta: "Documentos")
        XCTAssertTrue(otra.sinConexion)
        XCTAssertEqual(otra.contenido(de: "Documentos").map(\.titulo), ["notas.txt", "presupuesto.pdf"])
    }

    func testAbrirBajaElArchivoYLoApuntaEnRecientes() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        await estado.cargar(carpeta: "")
        let leeme = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })
        let abierto = await estado.abrir(leeme)
        XCTAssertEqual(abierto.map { try? Data(contentsOf: $0.url) }, Data("# Hola".utf8))
        XCTAssertEqual(abierto?.url.lastPathComponent, "Léeme.md", "la vista previa sabe el tipo por la extensión")
        XCTAssertEqual(estado.abierto?.elemento.ruta, "Léeme.md")
        XCTAssertEqual(estado.recientes.map(\.ruta), ["Léeme.md"])
        XCTAssertFalse(abierto?.desdeLaCopia ?? true)
    }

    func testLoMarcadoSinConexionSeAbreSinRed() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargar(carpeta: "Documentos")
        let notas = try XCTUnwrap(estado.contenido(de: "Documentos").first { $0.titulo == "notas.txt" })
        await estado.marcarSinConexion(notas, true)
        XCTAssertTrue(estado.estaMarcado(notas))

        juguete.apagar()
        // Otra sesión de la app, con la misma copia: lo marcado sigue ahí y se abre sin red.
        let otra = Ayudas.estado(juguete, copia: copia)
        await otra.cargarLoLocal()
        await otra.cargar(carpeta: "Documentos")
        let deLaCopia = try XCTUnwrap(otra.contenido(de: "Documentos").first { $0.titulo == "notas.txt" })
        XCTAssertTrue(otra.estaMarcado(deLaCopia))
        let abierto = await otra.abrir(deLaCopia)
        XCTAssertEqual(abierto.map { try? Data(contentsOf: $0.url) }, Data("Notas de la reunión.".utf8))
        XCTAssertTrue(abierto?.desdeLaCopia ?? false)

        // Lo que no está marcado (ni se abrió antes) no se puede abrir sin red, y se dice.
        let presupuesto = try XCTUnwrap(otra.contenido(de: "Documentos").first { $0.titulo == "presupuesto.pdf" })
        let nada = await otra.abrir(presupuesto)
        XCTAssertNil(nada)
        XCTAssertEqual(otra.aviso?.esError, true)
    }

    func testQuitarDeSinConexionBorraLosBytes() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargar(carpeta: "Documentos")
        let notas = try XCTUnwrap(estado.contenido(de: "Documentos").first { $0.titulo == "notas.txt" })
        await estado.marcarSinConexion(notas, true)
        let id = try XCTUnwrap(notas.idDocumento)
        let local = try await copia.archivoSinConexion(id)
        XCTAssertNotNil(local)
        await estado.marcarSinConexion(notas, false)
        XCTAssertFalse(estado.estaMarcado(notas))
        let despues = try await copia.archivoSinConexion(id)
        XCTAssertNil(despues)
    }

    func testLoMarcadoSePoneAlDiaSiCambiaEnElServidor() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargar(carpeta: "")
        let leeme = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })
        await estado.marcarSinConexion(leeme, true)
        let id = try XCTUnwrap(leeme.idDocumento)
        // El archivo cambia en el servidor, editado en su sitio (con el mismo ID): el servidor manda y la copia se pone al día.
        juguete.reescribir("Léeme.md", "# Hola, versión dos")
        await estado.ponerAlDiaLoMarcado()
        let local = try await copia.archivoSinConexion(id)
        XCTAssertEqual(try local.map { try Data(contentsOf: $0) }, Data("# Hola, versión dos".utf8))
    }

    // MARK: - Escribir con red

    func testCrearRenombrarMoverCopiarYTirarConRed() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        await estado.cargar(carpeta: "")

        let resultado1 = await estado.crearCarpeta("Proyectos", en: "")
        XCTAssertTrue(resultado1)
        XCTAssertTrue(juguete.existeCarpeta("Proyectos"))
        XCTAssertTrue(estado.contenido(de: "").contains { $0.ruta == "Proyectos" })

        let leeme = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })
        let id = try XCTUnwrap(leeme.idDocumento)
        let resultado2 = await estado.renombrar(leeme, a: "LEEME.md")
        XCTAssertTrue(resultado2)
        XCTAssertEqual(juguete.id("LEEME.md"), id)

        let renombrado = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "LEEME.md" })
        let resultado3 = await estado.mover(renombrado, a: "Proyectos")
        XCTAssertTrue(resultado3)
        XCTAssertEqual(juguete.id("Proyectos/LEEME.md"), id)

        await estado.cargar(carpeta: "Proyectos")
        let movido = try XCTUnwrap(estado.contenido(de: "Proyectos").first)
        let resultado4 = await estado.copiar(movido, a: "Proyectos")
        XCTAssertTrue(resultado4)
        XCTAssertEqual(juguete.nombres(en: "Proyectos"), ["LEEME (1).md", "LEEME.md"])

        let resultado5 = await estado.tirar(movido)
        XCTAssertTrue(resultado5)
        XCTAssertEqual(juguete.nombres(en: "Proyectos"), ["LEEME (1).md"])
        await estado.cargarPapelera()
        XCTAssertEqual(estado.papelera.map(\.id), [id])
        let tirado = try XCTUnwrap(estado.papelera.first)
        let resultado6 = await estado.recuperar(tirado)
        XCTAssertTrue(resultado6)
        XCTAssertEqual(juguete.id("Proyectos/LEEME.md"), id, "vuelve a su sitio con su ID")
        XCTAssertTrue(estado.papelera.isEmpty)
    }

    func testUnaCarpetaNoSeMueveDentroDeSiMisma() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        await estado.cargar(carpeta: "")
        let documentos = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Documentos" })
        let resultado7 = await estado.mover(documentos, a: "Documentos/Dentro")
        XCTAssertFalse(resultado7)
        XCTAssertEqual(estado.aviso?.esError, true)
    }

    func testUnRechazoDelServidorSeDiceYNoSeEncola() async throws {
        let juguete = try ArchivosJuguete()
        juguete.rechazar["/carpetas"] = 409
        let estado = Ayudas.estado(juguete)
        let resultado8 = await estado.crearCarpeta("Otra", en: "")
        XCTAssertFalse(resultado8)
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertEqual(estado.aviso?.esError, true)
    }

    func testUnNombreQueNoValeNoLlegaAlServidor() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        let resultado9 = await estado.crearCarpeta("a/b", en: "")
        XCTAssertFalse(resultado9)
        XCTAssertFalse(juguete.peticiones.contains { $0.metodo == "POST" })
    }

    func testSinGestionarNoSeCambiaNada() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete, permisos: [.leer])
        XCTAssertFalse(estado.puedeGestionar)
        XCTAssertFalse(estado.puedeCompartir)
        let resultado10 = await estado.crearCarpeta("X", en: "")
        XCTAssertFalse(resultado10)
        let nada = await estado.subir(datos: Data("x".utf8), nombre: "x.txt", a: "")
        XCTAssertNil(nada)
        XCTAssertFalse(juguete.peticiones.contains { $0.metodo != "GET" })
    }

    // MARK: - Sin conexión: la cola se manda al volver, una vez

    func testLoHechoSinRedSeVeYaYSeMandaAlVolverSinDuplicar() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargar(carpeta: "")
        await estado.cargar(carpeta: "Documentos")
        let notas = try XCTUnwrap(estado.contenido(de: "Documentos").first { $0.titulo == "notas.txt" })
        let leeme = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })

        juguete.apagar()
        let resultado11 = await estado.crearCarpeta("Sin red", en: "")
        XCTAssertTrue(resultado11)
        let resultado12 = await estado.renombrar(notas, a: "notas-sin-red.txt")
        XCTAssertTrue(resultado12)
        let resultado13 = await estado.tirar(leeme)
        XCTAssertTrue(resultado13)
        XCTAssertEqual(estado.pendientes, 3)
        XCTAssertTrue(estado.sinConexion)
        // La pantalla (y la copia) ya dicen lo que pasará.
        XCTAssertTrue(estado.contenido(de: "").contains { $0.ruta == "Sin red" })
        XCTAssertFalse(estado.contenido(de: "").contains { $0.ruta == "Léeme.md" })
        XCTAssertTrue(estado.contenido(de: "Documentos").contains { $0.titulo == "notas-sin-red.txt" })
        let guardada = try await copia.carpetaGuardada("")
        XCTAssertTrue(guardada?.elementos.contains { $0.ruta == "Sin red" } ?? false)

        // Muchas pasadas sin red no pierden nada (un corte no gasta intentos).
        for _ in 0 ..< 7 { await estado.sincronizarPendientes() }
        XCTAssertEqual(estado.pendientes, 3)
        XCTAssertEqual(estado.descartados, 0)

        try juguete.encender()
        let enviados = await estado.sincronizarPendientes()
        XCTAssertEqual(enviados, 3)
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertTrue(juguete.existeCarpeta("Sin red"))
        XCTAssertNotNil(juguete.datos("Documentos/notas-sin-red.txt"))
        XCTAssertEqual(juguete.enPapelera(), ["Léeme.md"])
        // Otra pasada no repite nada.
        await estado.sincronizarPendientes()
        XCTAssertFalse(juguete.existeCarpeta("Sin red (1)"))
        XCTAssertFalse(estado.sinConexion)
    }

    func testSiLaPeticionLlegoYSePerdioLaRespuestaElReintentoNoLaRepite() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        juguete.perderRespuestaDe = ["/carpetas"]
        // El servidor crea la carpeta y contesta 503: la app lo encola con la misma clave.
        let resultado14 = await estado.crearCarpeta("Una vez", en: "")
        XCTAssertTrue(resultado14)
        XCTAssertEqual(estado.pendientes, 1)
        XCTAssertTrue(juguete.existeCarpeta("Una vez"))
        await estado.sincronizarPendientes()
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertFalse(juguete.existeCarpeta("Una vez (1)"), "la clave de idempotencia es la misma: no se repite")
        let claves = juguete.peticiones.filter { $0.ruta.hasSuffix("/carpetas") }.compactMap(\.idempotencia)
        XCTAssertEqual(claves.count, 2)
        XCTAssertEqual(Set(claves).count, 1)
    }

    func testLaColaSeMandaSolaAlCargarCuandoVuelveLaRed() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        juguete.apagar()
        let resultado15 = await estado.crearCarpeta("Al volver", en: "")
        XCTAssertTrue(resultado15)
        try juguete.encender()
        // Cualquier carga que llega al servidor es la señal: la cola sale sin pulsar nada.
        await estado.cargar(carpeta: "")
        XCTAssertTrue(juguete.existeCarpeta("Al volver"))
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertTrue(estado.contenido(de: "").contains { $0.ruta == "Al volver" })
    }

    func testLaColaSobreviveACerrarLaApp() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        juguete.apagar()
        let antes = Ayudas.estado(juguete, copia: copia)
        let resultado16 = await antes.crearCarpeta("Persistente", en: "")
        XCTAssertTrue(resultado16)
        try juguete.encender()
        // Otra «ejecución» con la misma copia: al arrancar manda lo que quedó.
        let despues = Ayudas.estado(juguete, copia: copia)
        await despues.arrancar()
        XCTAssertTrue(juguete.existeCarpeta("Persistente"))
        XCTAssertEqual(despues.pendientes, 0)
    }

    func testLoQueElServidorRechazaSiempreSeAparta() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        juguete.apagar()
        let resultado17 = await estado.crearCarpeta("Imposible", en: "")
        XCTAssertTrue(resultado17)
        try juguete.encender()
        juguete.rechazar["/carpetas"] = 422
        for _ in 0 ..< CopiaLocal.intentosMaximos { await estado.sincronizarPendientes() }
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertEqual(estado.descartados, 1)
        let apartados = await estado.descartadosEnLaCola()
        XCTAssertEqual(apartados.count, 1)
        await estado.olvidarDescartado(try XCTUnwrap(apartados.first))
        XCTAssertEqual(estado.descartados, 0)
    }

    // MARK: - Subir

    func testSubirUnArchivoPorTrozosConProgreso() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        estado.tamanoDeTrozo = 4096
        let datos = Ayudas.bytes(20_000)
        let origen = try Ayudas.archivo(datos, nombre: "informe.pdf")
        let cambio = await estado.subir(origen, a: "Documentos")
        XCTAssertNotNil(cambio)
        XCTAssertEqual(juguete.datos("Documentos/informe.pdf"), datos)
        XCTAssertTrue(FileManager.default.fileExists(atPath: origen.path), "el original no se toca")
        XCTAssertEqual(estado.subidas.first?.fase, .hecha)
        XCTAssertEqual(estado.subidas.first?.fraccion, 1)
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertTrue(estado.contenido(de: "Documentos").contains { $0.titulo == "informe.pdf" }, "la carpeta se recarga al acabar")
    }

    func testUnaSubidaCortadaSigueAlVolverYNoSeDuplica() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let estado = Ayudas.estado(juguete, copia: copia)
        estado.tamanoDeTrozo = 4096
        let datos = Ayudas.bytes(30_000)
        juguete.trozosAntesDeCortar = 3
        let resultado18 = await estado.subir(datos: datos, nombre: "video.mov", a: "Fotos")
        let cambio = try XCTUnwrap(resultado18)
        XCTAssertEqual(estado.pendientes, 1, "se ha cortado: sigue en la cola")
        XCTAssertEqual(estado.subidas.first?.fase, .enPausa)
        let progreso = await Ayudas.esperar { estado.subidas.first?.enviados == 3 * 4096 }
        XCTAssertTrue(progreso, "la banda dice lo que el servidor tiene: \(String(describing: estado.subidas.first?.enviados))")

        // Otra sesión de la app (se cerró a mitad), con la misma copia: sigue desde donde iba.
        juguete.trozosAntesDeCortar = nil
        let otra = Ayudas.estado(juguete, copia: copia)
        otra.tamanoDeTrozo = 4096
        await otra.cargarLoLocal()
        XCTAssertEqual(otra.subidas.first?.id, cambio)
        XCTAssertEqual(otra.subidas.first?.enviados, 3 * 4096, "la banda dice por dónde iba")
        await otra.sincronizarPendientes()
        XCTAssertEqual(juguete.datos("Fotos/video.mov"), datos)
        XCTAssertEqual(juguete.nombres(en: "Fotos"), ["playa.png", "video.mov"])
        XCTAssertEqual(juguete.peticiones.filter { $0.metodo == "POST" && $0.ruta == "/api/v1/archivos/subidas" }.count, 1, "una sola subida abierta")
    }

    func testUnaSubidaSinRedSaleAlVolver() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        juguete.apagar()
        _ = await estado.subir(datos: Data("hecho sin red".utf8), nombre: "nota.txt", a: "")
        XCTAssertEqual(estado.pendientes, 1)
        XCTAssertEqual(estado.subidas.first?.fase, .enPausa)
        try juguete.encender()
        await estado.sincronizarPendientes()
        XCTAssertEqual(juguete.datos("nota.txt"), Data("hecho sin red".utf8))
        await estado.sincronizarPendientes()
        XCTAssertNil(juguete.datos("nota (1).txt"))
    }

    func testCancelarUnaSubidaLaQuitaDeLaCola() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        juguete.apagar()
        let resultado19 = await estado.subir(datos: Data("x".utf8), nombre: "x.txt", a: "")
        let cambio = try XCTUnwrap(resultado19)
        await estado.cancelarSubida(cambio)
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertTrue(estado.subidas.isEmpty)
    }

    // MARK: - El buzón de la extensión de compartir

    func testLoCompartidoDesdeOtraAppSeSubeAlAbrirLaApp() async throws {
        let juguete = try ArchivosJuguete()
        let buzon = BuzonCompartido(carpeta: FileManager.default.temporaryDirectory.appendingPathComponent("buzon-\(UUID().uuidString)"))
        try buzon.dejar(datos: Data("desde Safari".utf8), nombre: "pagina.txt", carpeta: "Documentos")
        let estado = Ayudas.estado(juguete, buzon: buzon)
        await estado.arrancar()
        XCTAssertEqual(juguete.datos("Documentos/pagina.txt"), Data("desde Safari".utf8))
        XCTAssertTrue(buzon.pendientes().isEmpty)
        XCTAssertFalse(buzon.carpetasConocidas().isEmpty, "la app le dice a la extensión qué carpetas hay")
    }

    // MARK: - Compartir, cita, favoritos, buscar

    func testCompartirConEnlaceYRevocarlo() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        await estado.cargar(carpeta: "Documentos")
        let presupuesto = try XCTUnwrap(estado.contenido(de: "Documentos").first { $0.titulo == "presupuesto.pdf" })
        let resultado20 = await estado.compartir(presupuesto, caduca: Caducidad.unaHora.rawValue, usos: 1)
        let enlace = try XCTUnwrap(resultado20)
        XCTAssertNotNil(enlace.url)
        XCTAssertEqual(estado.enlaces(de: presupuesto).count, 1)
        let resultado21 = await estado.revocar(enlace)
        XCTAssertTrue(resultado21)
        XCTAssertEqual(estado.enlaces(de: presupuesto).first?.estadoLegible, "Revocado")
    }

    func testCompartirSinRedSeDiceYNoSeEncola() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        await estado.cargar(carpeta: "Documentos")
        let presupuesto = try XCTUnwrap(estado.contenido(de: "Documentos").first { $0.titulo == "presupuesto.pdf" })
        juguete.apagar()
        let nada = await estado.compartir(presupuesto, caduca: 3600, usos: 1)
        XCTAssertNil(nada)
        XCTAssertEqual(estado.pendientes, 0)
        XCTAssertEqual(estado.aviso?.esError, true)
    }

    func testLaCitaDeUnArchivoSinIDLoPideAlServidor() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        let sinID = Elemento(titulo: "notas.txt", ruta: "Documentos/notas.txt")
        let id = try XCTUnwrap(juguete.id("Documentos/notas.txt"))
        let cita = await estado.cita(de: sinID)
        XCTAssertEqual(cita, "[doc: \(id) · Documentos/notas.txt]")
    }

    func testFavoritosSobrevivenARenombrar() async throws {
        let juguete = try ArchivosJuguete()
        let copia = CopiaArchivos.temporal()
        let estado = Ayudas.estado(juguete, copia: copia)
        await estado.cargar(carpeta: "")
        let leeme = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })
        let fotos = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Fotos" })
        await estado.ponerFavorito(leeme, true)
        await estado.ponerFavorito(fotos, true)
        XCTAssertEqual(Set(estado.favoritos.map(\.titulo)), ["Léeme.md", "Fotos"])
        XCTAssertTrue(estado.esFavorito(leeme))
        let resultado22 = await estado.renombrar(leeme, a: "Portada.md")
        XCTAssertTrue(resultado22)
        XCTAssertEqual(Set(estado.favoritos.map(\.titulo)), ["Portada.md", "Fotos"], "el favorito sigue al archivo")
        await estado.ponerFavorito(fotos, false)
        XCTAssertEqual(estado.favoritos.map(\.titulo), ["Portada.md"])
    }

    func testBuscarConRedYSinRed() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        await estado.cargar(carpeta: "")
        await estado.cargar(carpeta: "Documentos")
        await estado.buscar("notas")
        XCTAssertEqual(estado.resultados.map(\.ruta), ["Documentos/notas.txt"])
        juguete.apagar()
        await estado.buscar("LEEME")
        XCTAssertTrue(estado.sinConexion)
        XCTAssertEqual(estado.resultados.map(\.ruta), ["Léeme.md"], "sin acentos ni mayúsculas, en lo que se ha visto")
    }

    // MARK: - Emparejar y sesión

    func testEmparejarConElCodigoGuardaLaClaveYCargaLaRaiz() async throws {
        let juguete = try ArchivosJuguete()
        let llavero = LlaveroEnMemoria()
        let estado = EstadoApp(copia: .temporal(), llavero: llavero)
        // Se lee como dice el contrato: las minúsculas y el guion no importan.
        let bien = await estado.emparejar("abcd-2345", nombre: "iPhone", servidor: juguete.base)
        XCTAssertTrue(bien)
        XCTAssertTrue(estado.emparejado)
        XCTAssertEqual(try llavero.todas().count, 1)
        XCTAssertFalse(estado.contenido(de: "").isEmpty)
        estado.pararEventos()
    }

    func testUnCodigoQueNoEsDelAlfabetoSeDiceSinLlamar() async throws {
        let juguete = try ArchivosJuguete()
        let estado = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        let mal = await estado.emparejar("UUUU-UUUU", nombre: "iPhone", servidor: juguete.base)
        XCTAssertFalse(mal)
        XCTAssertTrue(juguete.peticiones.isEmpty)
    }

    func testUnAparatoRevocadoPideEmparejarOtraVez() async throws {
        let juguete = try ArchivosJuguete()
        let llavero = LlaveroEnMemoria([Ayudas.credencial(servidor: juguete.base)])
        let estado = Ayudas.estado(juguete, llavero: llavero)
        juguete.revocar()
        await estado.cargar(carpeta: "")
        XCTAssertTrue(estado.necesitaEmparejar)
        XCTAssertFalse(estado.emparejado)
        XCTAssertTrue(try llavero.todas().isEmpty, "la clave que ya no vale se borra")
    }

    func testLaCopiaQuedaFueraDeLaCopiaDeSeguridad() throws {
        let carpeta = FileManager.default.temporaryDirectory.appendingPathComponent("proteger-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        EstadoApp.proteger(carpeta)
        let valores = try carpeta.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(valores.isExcludedFromBackup, true)
    }
}
