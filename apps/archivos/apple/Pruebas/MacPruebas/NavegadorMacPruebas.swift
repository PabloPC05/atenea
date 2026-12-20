// SPDX-License-Identifier: AGPL-3.0
// El navegador del Mac sin red ni ventanas: secciones, historial de carpetas, selección, estados de la lista y datos del detalle.

import AteneaKit
import XCTest

@MainActor
final class NavegadorMacPruebas: XCTestCase {
    func testEmpiezaEnMiUnidadEnLaRaiz() {
        let navegador = NavegadorMac()
        XCTAssertEqual(navegador.seccion, .miUnidad)
        XCTAssertEqual(navegador.ruta, "")
        XCTAssertEqual(navegador.camino, [""])
        XCTAssertEqual(navegador.titulo, "Mi unidad")
        XCTAssertFalse(navegador.puedeVolver)
        XCTAssertFalse(navegador.puedeAvanzar)
        XCTAssertFalse(navegador.puedeSubir)
        XCTAssertNil(navegador.seleccion)
        XCTAssertEqual(SeccionMac.allCases.map(\.titulo), ["Mi unidad", "Recientes", "Destacados", "Compartidos", "Papelera"])
        XCTAssertEqual(SeccionMac.miUnidad.simbolo, "folder")
        XCTAssertEqual(SeccionMac.papelera.simbolo, "trash")
    }

    func testEntrarVolverAvanzarYSubir() {
        let navegador = NavegadorMac()
        navegador.entrar("Documentos")
        XCTAssertEqual(navegador.ruta, "Documentos")
        XCTAssertEqual(navegador.camino, ["", "Documentos"])
        XCTAssertEqual(navegador.titulo, "Documentos")
        XCTAssertTrue(navegador.puedeVolver)
        XCTAssertTrue(navegador.puedeSubir)
        XCTAssertFalse(navegador.puedeAvanzar)

        navegador.entrar("/Documentos/2026/")
        XCTAssertEqual(navegador.ruta, "Documentos/2026")
        XCTAssertEqual(navegador.camino, ["", "Documentos", "Documentos/2026"])

        // Subir a la carpeta de encima es una visita más del historial: volver atrás regresa a donde se estaba.
        navegador.subir()
        XCTAssertEqual(navegador.ruta, "Documentos")
        navegador.volver()
        XCTAssertEqual(navegador.ruta, "Documentos/2026")
        navegador.volver()
        XCTAssertEqual(navegador.ruta, "Documentos")
        navegador.volver()
        XCTAssertEqual(navegador.ruta, "")
        XCTAssertFalse(navegador.puedeVolver)
        XCTAssertTrue(navegador.puedeAvanzar)

        navegador.avanzar()
        XCTAssertEqual(navegador.ruta, "Documentos")
        XCTAssertTrue(navegador.puedeVolver)

        // Al volver atrás y entrar en otra carpeta, lo que había delante se olvida.
        navegador.volver()
        navegador.entrar("Fotos")
        XCTAssertEqual(navegador.ruta, "Fotos")
        XCTAssertFalse(navegador.puedeAvanzar)
        navegador.volver()
        XCTAssertEqual(navegador.ruta, "")

        // Ir a la misma carpeta no duplica el historial; reiniciarlo sí lo deja solo con ella.
        navegador.irA("Fotos")
        navegador.irA("Fotos")
        navegador.volver()
        XCTAssertEqual(navegador.ruta, "")
        navegador.irA("Fotos")
        navegador.irA("Fotos", reiniciarSiIgual: true)
        XCTAssertFalse(navegador.puedeVolver)

        // En la raíz, subir no hace nada.
        navegador.irA("")
        navegador.subir()
        XCTAssertEqual(navegador.ruta, "")
    }

    func testCambiarDeSeccionLimpiaLaSeleccion() {
        let navegador = NavegadorMac()
        navegador.seleccion = "Léeme.md"
        navegador.mostrar(.destacados)
        XCTAssertEqual(navegador.seccion, .destacados)
        XCTAssertNil(navegador.seleccion)
        navegador.seleccion = "Documentos"
        navegador.irA("Fotos")
        XCTAssertNil(navegador.seleccion)
    }

    func testListasPorSeccionDeduplicanYOrdenan() {
        let estado = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        let a = Elemento(idDocumento: "f_aaaaaaaa", titulo: "a.txt", ruta: "a.txt")
        let b = Elemento(idDocumento: "f_bbbbbbbb", titulo: "b.txt", ruta: "b.txt")
        let c = Elemento(idDocumento: "f_cccccccc", titulo: "c.txt", ruta: "c.txt")
        estado.recientes = [a, a, b]
        estado.favoritos = [c, c]

        let navegador = NavegadorMac()
        navegador.mostrar(.recientes)
        XCTAssertEqual(navegador.elementos(en: estado).map(\.ruta), ["a.txt", "b.txt"])
        navegador.mostrar(.destacados)
        XCTAssertEqual(navegador.elementos(en: estado).map(\.ruta), ["c.txt"])
        navegador.mostrar(.compartidos)
        XCTAssertTrue(navegador.elementos(en: estado).isEmpty)
        navegador.mostrar(.papelera)
        XCTAssertTrue(navegador.elementos(en: estado).isEmpty)
    }

    func testAbrirCarpetaLlevaAMiUnidadYArchivoSoloSeElige() async throws {
        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        await estado.cargar(carpeta: "")
        let carpeta = try XCTUnwrap(estado.contenido(de: "").first { $0.esCarpeta })
        let archivo = try XCTUnwrap(estado.contenido(de: "").first { $0.titulo == "Léeme.md" })

        // Desde otra sección, abrir una carpeta cambia a «Mi unidad» y entra en ella.
        let navegador = NavegadorMac()
        navegador.mostrar(.recientes)
        navegador.abrir(carpeta)
        XCTAssertEqual(navegador.seccion, .miUnidad)
        XCTAssertEqual(navegador.ruta, carpeta.ruta)
        XCTAssertNil(navegador.seleccion)

        // Un archivo no navega: se queda elegido para el detalle.
        navegador.irA("")
        navegador.abrir(archivo)
        XCTAssertEqual(navegador.ruta, "")
        XCTAssertEqual(navegador.seleccion, archivo.id)
        XCTAssertEqual(navegador.seleccionado(en: estado)?.titulo, "Léeme.md")
    }

    func testEstadosDeListaSinEmparejarCargandoVacioErrorYListo() async throws {
        let sinEmparejar = EstadoApp(copia: .temporal(), llavero: LlaveroEnMemoria())
        let navegador = NavegadorMac()
        XCTAssertEqual(navegador.estadoDeLista(en: sinEmparejar), .sinEmparejar)
        navegador.mostrar(.compartidos)
        XCTAssertEqual(navegador.estadoDeLista(en: sinEmparejar), .sinEmparejar)

        let juguete = try ArchivosJuguete()
        let estado = Ayudas.estado(juguete)
        navegador.mostrar(.miUnidad)

        // Cargando la raíz por primera vez: no hay contenido guardado y está en marcha.
        estado.cargandoCarpetas.insert("")
        XCTAssertEqual(navegador.estadoDeLista(en: estado), .cargando)
        estado.cargandoCarpetas.remove("")

        // Un error del servidor con la lista vacía se enseña como error, con su mensaje.
        estado.avisar("Sin permiso para ver esta carpeta.", esError: true)
        XCTAssertEqual(navegador.estadoDeLista(en: estado), .error("Sin permiso para ver esta carpeta."))
        estado.cerrarAviso()

        // La raíz tiene contenido.
        await estado.cargar(carpeta: "")
        XCTAssertEqual(navegador.estadoDeLista(en: estado), .conElementos)

        // Una carpeta nueva y vacía.
        let creada = await estado.crearCarpeta("Vacía", en: "")
        XCTAssertTrue(creada)
        navegador.entrar("Vacía")
        await estado.cargar(carpeta: "Vacía")
        XCTAssertEqual(navegador.estadoDeLista(en: estado), .vacio)

        // Un rechazo del servidor al cargar: error con el mensaje del contrato, no una carpeta vacía cualquiera.
        let otro = Ayudas.estado(juguete)
        juguete.rechazar["/archivos"] = 403
        await otro.cargar(carpeta: "")
        let navegadorOtro = NavegadorMac()
        XCTAssertEqual(navegadorOtro.estadoDeLista(en: otro), .error("el juguete rechaza «/archivos»"))
        juguete.rechazar["/archivos"] = nil

        // Sin permiso para compartir no es un error: la lista vacía lo dice en su estado vacío.
        let lector = Ayudas.estado(juguete, permisos: [.leer])
        await lector.cargar(carpeta: "")
        navegadorOtro.mostrar(.compartidos)
        XCTAssertFalse(lector.puedeCompartir)
        XCTAssertEqual(navegadorOtro.estadoDeLista(en: lector), .vacio)

        // La papelera empieza vacía y pasa a tener elementos al tirar algo y recargarla (con permiso para cambiar).
        let pleno = Ayudas.estado(juguete)
        await pleno.cargar(carpeta: "")
        navegadorOtro.mostrar(.papelera)
        XCTAssertEqual(navegadorOtro.estadoDeLista(en: pleno), .vacio)
        let leeme = try XCTUnwrap(pleno.contenido(de: "").first { $0.titulo == "Léeme.md" })
        await pleno.tirar(leeme)
        await pleno.cargarPapelera()
        XCTAssertEqual(navegadorOtro.estadoDeLista(en: pleno), .conElementos)
    }

    func testEmparejarEnElMacReutilizaElEstadoYElEmparejador() async throws {
        XCTAssertEqual(Aparato.nombreDelSitio, "Mac")
        XCTAssertFalse(Aparato.nombreSugerido.isEmpty)

        let juguete = try ArchivosJuguete()
        let llavero = LlaveroEnMemoria()
        let estado = EstadoApp(copia: .temporal(), llavero: llavero)
        XCTAssertFalse(estado.emparejado)
        let navegador = NavegadorMac()
        XCTAssertEqual(navegador.estadoDeLista(en: estado), .sinEmparejar)

        let bien = await estado.emparejar(juguete.codigo, nombre: "Mac de pruebas", servidor: juguete.base)
        XCTAssertTrue(bien)
        XCTAssertTrue(estado.emparejado)
        XCTAssertEqual(estado.credencial?.nombre, "Mac de pruebas")
        XCTAssertEqual(estado.credencial?.permisos.contains(.gestionar), true)
        XCTAssertEqual(estado.contenido(de: "").map(\.titulo), ["Documentos", "Fotos", "Léeme.md"])
        XCTAssertEqual(navegador.estadoDeLista(en: estado), .conElementos)
        XCTAssertEqual(try llavero.todas().count, 1)

        let mal = await estado.emparejar("UUUU-UUUU", nombre: "Mac", servidor: juguete.base)
        XCTAssertFalse(mal)
        XCTAssertEqual(estado.aviso?.esError, true)
        estado.pararEventos()
    }

    func testDatosDeDetalle() {
        let fecha = Date(timeIntervalSince1970: 1_800_000_000)
        let pdf = Elemento(idDocumento: "f_7k2m9xqa", titulo: "presupuesto.pdf", ruta: "Documentos/presupuesto.pdf", tamano: 18_233, fecha: fecha)
        XCTAssertEqual(DatosDeDetalleMac.tipo(pdf), "Archivo PDF")
        XCTAssertEqual(DatosDeDetalleMac.ubicacion(pdf), "Documentos")
        XCTAssertEqual(DatosDeDetalleMac.tamano(pdf), Tamano.texto(18_233))
        XCTAssertEqual(DatosDeDetalleMac.modificado(pdf), FechaCorta.larga(fecha))
        XCTAssertEqual(DatosDeDetalleMac.cita(pdf), "[doc: f_7k2m9xqa · Documentos/presupuesto.pdf]")

        let carpeta = Elemento(tipo: "carpeta", titulo: "Fotos", ruta: "Fotos")
        XCTAssertEqual(DatosDeDetalleMac.tipo(carpeta), "Carpeta")
        XCTAssertEqual(DatosDeDetalleMac.ubicacion(carpeta), "Mi unidad")
        XCTAssertNil(DatosDeDetalleMac.tamano(carpeta))
        XCTAssertNil(DatosDeDetalleMac.modificado(carpeta))
        XCTAssertNil(DatosDeDetalleMac.cita(carpeta))

        // Un archivo recién llegado sin ID en el listado: la cita se puede armar con el ID consultado aparte.
        let sinID = Elemento(titulo: "nuevo.txt", ruta: "nuevo.txt", tamano: 3)
        XCTAssertNil(DatosDeDetalleMac.cita(sinID))
        XCTAssertEqual(DatosDeDetalleMac.cita(sinID, id: "f_xxd8ra5w"), "[doc: f_xxd8ra5w · nuevo.txt]")
        XCTAssertEqual(DatosDeDetalleMac.ubicacion(sinID), "Mi unidad")
    }
}
