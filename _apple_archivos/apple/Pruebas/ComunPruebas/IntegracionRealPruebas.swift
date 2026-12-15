// SPDX-License-Identifier: AGPL-3.0
// La app de Archivos contra los **servidores de verdad**: la puerta del repo `atenea` y el servidor de Archivos de este repo,
// arrancados en 127.0.0.1:8890-8899 por `pruebas-reales/arrancar.sh`. Nada de juguetes: la firma de la puerta, la idempotencia del
// servidor, las subidas por trozos y los enlaces públicos son los de verdad.
//
// Cada prueba trabaja en su carpeta, con un UUID, para que la tanda se pueda repetir. Se saltan si no están las tres variables.

import AteneaKit
import CryptoKit
@testable import AteneaArchivos
import XCTest

@MainActor
final class IntegracionRealPruebas: XCTestCase {
    /// Un aparato emparejado con la puerta de verdad y una carpeta propia para la prueba.
    private func montar(_ nombre: String = "Pruebas de la app de Archivos") async throws -> (EstadoApp, String) {
        try XCTSkipUnless(ServidoresReales.hay, ServidoresReales.motivo)
        // Si una prueba tira la puerta y falla antes de levantarla, la siguiente no puede pagarlo.
        addTeardownBlock { try? await ServidoresReales.arrancarLaPuerta() }
        let credencial = try await ServidoresReales.emparejar(nombre: nombre)
        let estado = EstadoApp(credencial: credencial, copia: .temporal(), llavero: LlaveroEnMemoria([credencial]))
        estado.esperaDeReintento = .seconds(3600)
        let carpeta = "Pruebas \(UUID().uuidString.prefix(8))"
        let creada = await estado.crearCarpeta(carpeta, en: "")
        XCTAssertTrue(creada, "no se ha podido crear la carpeta de la prueba: \(estado.aviso?.texto ?? "")")
        return (estado, carpeta)
    }

    private func sha256(_ datos: Data) -> String {
        SHA256.hash(data: datos).map { String(format: "%02x", $0) }.joined()
    }

    func testVerLaRaizAbrirYLaCita() async throws {
        let (estado, _) = try await montar()
        await estado.cargar(carpeta: "")
        XCTAssertTrue(estado.contenido(de: "").contains { $0.ruta == "Documentos" && $0.esCarpeta })
        await estado.cargar(carpeta: "Documentos")
        let presupuesto = try XCTUnwrap(estado.contenido(de: "Documentos").first { $0.titulo == "presupuesto.pdf" })
        let abierto = await estado.abrir(presupuesto)
        let datos = try Data(contentsOf: try XCTUnwrap(abierto?.url))
        XCTAssertTrue(String(decoding: datos.prefix(8), as: UTF8.self).hasPrefix("%PDF"), "lo bajado es el PDF")
        let cita = await estado.cita(de: presupuesto)
        XCTAssertTrue(cita?.hasPrefix("[doc: f_") ?? false)
        XCTAssertTrue(cita?.hasSuffix(" · Documentos/presupuesto.pdf]") ?? false)
    }

    func testCarpetaNuevaRenombrarMoverCopiarPapeleraYRecuperar() async throws {
        let (estado, carpeta) = try await montar()
        let datos = Data("Hola desde la app.\n".utf8)
        _ = await estado.subir(datos: datos, nombre: "hola.txt", a: carpeta)
        let hecho1 = await estado.crearCarpeta("Dentro", en: carpeta)
        XCTAssertTrue(hecho1)
        await estado.cargar(carpeta: carpeta)
        let hola = try XCTUnwrap(estado.contenido(de: carpeta).first { $0.titulo == "hola.txt" })
        let id = try await estado.idDe(hola)

        let hecho2 = await estado.renombrar(hola, a: "saludo.txt")
        XCTAssertTrue(hecho2)
        let saludo = try XCTUnwrap(estado.contenido(de: carpeta).first { $0.titulo == "saludo.txt" })
        XCTAssertEqual(saludo.idDocumento, id, "renombrar no cambia el ID")

        let hecho3 = await estado.mover(saludo, a: "\(carpeta)/Dentro")
        XCTAssertTrue(hecho3)
        await estado.cargar(carpeta: "\(carpeta)/Dentro")
        let movido = try XCTUnwrap(estado.contenido(de: "\(carpeta)/Dentro").first)
        let hecho4 = try await estado.idDe(movido)
        XCTAssertEqual(hecho4, id, "mover no cambia el ID")

        let hecho5 = await estado.copiar(movido, a: carpeta)
        XCTAssertTrue(hecho5)
        let copia = try await ServidoresReales.disco("\(carpeta)/saludo.txt")
        XCTAssertEqual(copia["sha256"] as? String, sha256(datos))

        let hecho6 = await estado.tirar(movido)
        XCTAssertTrue(hecho6)
        let tirado = try await ServidoresReales.disco("\(carpeta)/Dentro/saludo.txt")
        XCTAssertEqual(tirado["existe"] as? Bool, false)
        await estado.cargarPapelera()
        let enPapelera = try XCTUnwrap(estado.papelera.first { $0.id == id })
        let hecho7 = await estado.recuperar(enPapelera)
        XCTAssertTrue(hecho7)
        let vuelto = try await ServidoresReales.disco("\(carpeta)/Dentro/saludo.txt")
        XCTAssertEqual(vuelto["existe"] as? Bool, true, "vuelve a su sitio")
        let documento = try await XCTUnwrapAsync { try await estado.cliente?.resolver(id) }
        XCTAssertEqual(documento.ruta, "\(carpeta)/Dentro/saludo.txt", "con su mismo ID")
    }

    func testSubirPorTrozosConLaPuertaCaidaAMitadSigueYNoDuplica() async throws {
        let (estado, carpeta) = try await montar("El que sube con cortes")
        let cliente = try XCTUnwrap(estado.cliente)
        let copia = try XCTUnwrap(estado.copia)
        let datos = Ayudas.bytes(3 * 1024 * 1024 + 123)
        let cambio = Idempotencia.nueva()
        try datos.write(to: copia.archivoDeSubida(cambio))
        let peticion = PeticionDeSubida(carpeta: carpeta, nombre: "grande.bin", bytes: Int64(datos.count))
        // Trozos pequeños para que haya muchos; al pasar del primer mega se tira la puerta, en mitad de la subida.
        let subidor = Subidor(cliente: cliente, copia: copia, tamanoDeTrozo: 256 * 1024)
        let tirada = Visto()
        do {
            _ = try await subidor.subir(cambio: cambio, peticion: peticion, alConfirmar: { confirmados in
                if confirmados >= 1024 * 1024, tirada.veces == 0 {
                    tirada.apuntar(confirmados, 0)
                    try? await ServidoresReales.pararLaPuerta()
                }
            }, progreso: { _, _ in })
            XCTFail("con la puerta caída no puede acabar")
        } catch {
            XCTAssertTrue(EstadoApp.esPasajero(error), "un corte es pasajero: \(error)")
        }
        let aMedias = try await copia.estadoDeSubida(cambio)
        let confirmados = try XCTUnwrap(aMedias?.recibidos)
        XCTAssertEqual(confirmados, 1024 * 1024, "cuatro trozos de 256 KiB, y se cortó en el quinto")
        XCTAssertLessThan(confirmados, Int64(datos.count), "se cortó a mitad")

        try await ServidoresReales.arrancarLaPuerta()
        let fin = try await subidor.subir(cambio: cambio, peticion: peticion) { _, _ in }
        XCTAssertEqual(fin.ruta, "\(carpeta)/grande.bin")
        let enDisco = try await ServidoresReales.disco("\(carpeta)/grande.bin")
        XCTAssertEqual(enDisco["bytes"] as? Int, datos.count)
        XCTAssertEqual(enDisco["sha256"] as? String, sha256(datos), "llega entero y bien")
        let carpetaEnDisco = try await ServidoresReales.disco(carpeta)
        XCTAssertEqual(carpetaEnDisco["nombres"] as? [String], ["grande.bin"], "una sola vez: ni «grande (1).bin»")
    }

    func testUnaSubidaDeLaAppConProgresoLlegaEntera() async throws {
        let (estado, carpeta) = try await montar("El que sube")
        let datos = Ayudas.bytes(9 * 1024 * 1024 + 7)
        let origen = try Ayudas.archivo(datos, nombre: "foto.heic")
        _ = await estado.subir(origen, a: carpeta)
        XCTAssertEqual(estado.subidas.first?.fase, .hecha)
        XCTAssertEqual(estado.subidas.first?.fraccion, 1)
        let enDisco = try await ServidoresReales.disco("\(carpeta)/foto.heic")
        XCTAssertEqual(enDisco["sha256"] as? String, sha256(datos), "dos trozos de 8 MiB como pide el contrato, y entero")
        XCTAssertTrue(estado.contenido(de: carpeta).contains { $0.titulo == "foto.heic" })
    }

    func testSinConexionSeEncolaYSeMandaAlVolverUnaVez() async throws {
        let (estado, carpeta) = try await montar("El que trabaja sin red")
        await estado.cargar(carpeta: carpeta)
        try await ServidoresReales.pararLaPuerta()
        do {
            let hecho8 = await estado.crearCarpeta("Hecha sin red", en: carpeta)
            XCTAssertTrue(hecho8)
            _ = await estado.subir(datos: Data("sin red".utf8), nombre: "sin-red.txt", a: carpeta)
            XCTAssertEqual(estado.pendientes, 2)
            XCTAssertTrue(estado.sinConexion)
            XCTAssertTrue(estado.contenido(de: carpeta).contains { $0.titulo == "Hecha sin red" }, "se ve ya, antes de mandarse")
            // Muchas pasadas sin red no pierden nada.
            for _ in 0 ..< 6 { await estado.sincronizarPendientes() }
            XCTAssertEqual(estado.pendientes, 2)
        }
        try await ServidoresReales.arrancarLaPuerta()
        await estado.cargar(carpeta: carpeta)
        let vacia = await Ayudas.esperar(hasta: 20) { estado.pendientes == 0 }
        XCTAssertTrue(vacia, "la cola sale sola al volver")
        await estado.sincronizarPendientes()
        let enDisco = try await ServidoresReales.disco(carpeta)
        XCTAssertEqual(enDisco["nombres"] as? [String], ["Hecha sin red", "sin-red.txt"], "una vez cada cosa")
        XCTAssertFalse(estado.sinConexion)
    }

    func testLoMarcadoSinConexionSeAbreConLaPuertaCaida() async throws {
        let (estado, carpeta) = try await montar("El que se lo lleva")
        _ = await estado.subir(datos: Data("para el avión".utf8), nombre: "viaje.txt", a: carpeta)
        await estado.cargar(carpeta: carpeta)
        let viaje = try XCTUnwrap(estado.contenido(de: carpeta).first { $0.titulo == "viaje.txt" })
        var conId = viaje
        conId.idDocumento = try await estado.idDe(viaje)
        await estado.marcarSinConexion(conId, true)
        XCTAssertTrue(estado.estaMarcado(conId))

        try await ServidoresReales.pararLaPuerta()
        let abierto = await estado.abrir(conId)
        XCTAssertEqual(abierto.map { try? Data(contentsOf: $0.url) }, Data("para el avión".utf8))
        XCTAssertTrue(abierto?.desdeLaCopia ?? false)
        try await ServidoresReales.arrancarLaPuerta()
    }

    func testCompartirConEnlaceDeUnSoloUsoYRevocar() async throws {
        let (estado, carpeta) = try await montar("El que comparte")
        let datos = Data("para quien no tiene cuenta".utf8)
        _ = await estado.subir(datos: datos, nombre: "compartido.txt", a: carpeta)
        await estado.cargar(carpeta: carpeta)
        let elemento = try XCTUnwrap(estado.contenido(de: carpeta).first { $0.titulo == "compartido.txt" })

        // Un solo uso: la primera descarga, sin cuenta, vale; la segunda no.
        let hecho9 = await estado.compartir(elemento, caduca: Caducidad.unaHora.rawValue, usos: 1)
        let unaVez = try XCTUnwrap(hecho9)
        let url = try XCTUnwrap(unaVez.url.flatMap(URL.init(string:)))
        let (primera, r1) = try await URLSession.shared.data(from: url)
        XCTAssertEqual((r1 as? HTTPURLResponse)?.statusCode, 200)
        XCTAssertEqual(primera, datos)
        let (_, r2) = try await URLSession.shared.data(from: url)
        XCTAssertEqual((r2 as? HTTPURLResponse)?.statusCode, 404, "un solo uso")

        // Varios usos, revocado: ya no vale.
        let hecho10 = await estado.compartir(elemento, caduca: Caducidad.unDia.rawValue, usos: 5)
        let otro = try XCTUnwrap(hecho10)
        XCTAssertNotNil(otro.caduca)
        let hecho11 = await estado.revocar(otro)
        XCTAssertTrue(hecho11)
        let (_, r3) = try await URLSession.shared.data(from: try XCTUnwrap(otro.url.flatMap(URL.init(string:))))
        XCTAssertEqual((r3 as? HTTPURLResponse)?.statusCode, 404, "revocado")
        XCTAssertEqual(estado.enlaces.first { $0.id == otro.id }?.estadoLegible, "Revocado")
        XCTAssertEqual(estado.enlaces.first { $0.id == unaVez.id }?.estadoLegible, "Ya usado")
    }

    func testBuscarPorElNombre() async throws {
        let (estado, carpeta) = try await montar("El que busca")
        let marca = "busqueda\(UUID().uuidString.prefix(6).lowercased())"
        _ = await estado.subir(datos: Data("texto".utf8), nombre: "\(marca).txt", a: carpeta)
        await estado.buscar(marca)
        XCTAssertEqual(estado.resultados.map(\.ruta), ["\(carpeta)/\(marca).txt"])
    }

    func testUnAparatoRevocadoPideEmparejar() async throws {
        let (estado, _) = try await montar("El que revocan")
        let id = try XCTUnwrap(estado.credencial?.dispositivoID)
        try await ServidoresReales.revocar(id)
        await estado.cargar(carpeta: "")
        XCTAssertTrue(estado.necesitaEmparejar)
        XCTAssertFalse(estado.emparejado)
    }

    func testSinGestionarNoSeCambiaNada() async throws {
        try XCTSkipUnless(ServidoresReales.hay, ServidoresReales.motivo)
        let credencial = try await ServidoresReales.emparejar(nombre: "Solo mirar", permisos: ["leer"])
        let estado = EstadoApp(credencial: credencial, copia: .temporal(), llavero: LlaveroEnMemoria([credencial]))
        XCTAssertFalse(estado.puedeGestionar)
        await estado.cargar(carpeta: "")
        XCTAssertFalse(estado.contenido(de: "").isEmpty)
        // El servidor también dice que no, si se le pide directamente.
        do {
            _ = try await estado.cliente?.crearCarpeta(en: "", nombre: "No")
            XCTFail("sin gestionar, el servidor no deja")
        } catch let error as ErrorAtenea {
            XCTAssertEqual(error.estado, 403)
        }
    }
}

/// `XCTUnwrap` con algo asíncrono.
@MainActor
func XCTUnwrapAsync<T>(_ hacer: () async throws -> T?, file: StaticString = #filePath, line: UInt = #line) async throws -> T {
    let valor = try await hacer()
    return try XCTUnwrap(valor, file: file, line: line)
}
