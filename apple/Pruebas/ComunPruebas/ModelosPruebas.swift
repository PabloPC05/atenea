// SPDX-License-Identifier: AGPL-3.0
// Los modelos de la API de Archivos se leen como los da el servidor de verdad, y las rutas se manejan bien.

import AteneaKit
@testable import AteneaArchivos
import XCTest

final class ModelosPruebas: XCTestCase {
    private func leer<T: Decodable>(_ tipo: T.Type, _ json: String) throws -> T {
        try ClienteArchivos.decodificar(T.self, Respuesta(estado: 200, cuerpo: Data(json.utf8)))
    }

    func testUnListadoConCarpetasSinIDyUnArchivoReciénLlegadoSinID() throws {
        // La forma de `GET /archivos` del servidor de verdad: las carpetas no tienen ID, y un archivo que el escaneo no ha visto, tampoco.
        let pagina = try leer(PaginaDeCarpeta.self, #"""
        {"carpeta":"","total":3,"truncado":false,"elementos":[
          {"id":null,"tipo":"carpeta","titulo":"Documentos","ruta":"Documentos","tamano":null,"fecha":"2026-12-02T19:14:32Z","ruta_web":"/archivos/Documentos"},
          {"id":null,"tipo":"archivo","titulo":"nuevo.txt","ruta":"nuevo.txt","tamano":3,"fecha":"2026-12-02T19:14:32Z","ruta_web":"/archivos/nuevo.txt"},
          {"id":"f_xxd8ra5w","tipo":"archivo","titulo":"Léeme.md","ruta":"Léeme.md","tamano":70,"fecha":"2026-12-02T19:14:32Z","ruta_web":"/archivos/L%C3%A9eme.md"}
        ],"siguiente":null}
        """#)
        XCTAssertEqual(pagina.elementos.count, 3)
        XCTAssertTrue(pagina.elementos[0].esCarpeta)
        XCTAssertNil(pagina.elementos[0].idDocumento)
        XCTAssertNil(pagina.elementos[1].idDocumento)
        XCTAssertNil(pagina.elementos[1].cita, "sin ID no hay cita")
        XCTAssertEqual(pagina.elementos[2].cita, "[doc: f_xxd8ra5w · Léeme.md]")
        XCTAssertEqual(pagina.elementos[2].tamano, 70)
        XCTAssertNotNil(pagina.elementos[2].fecha)
    }

    func testUnEnlaceRecienCreadoTraeSuURLyElListadoNo() throws {
        let creado = try leer(Enlace.self, #"""
        {"id":"e_9y3zfjcj","tipo":"descarga","documento":"f_taw2fbtm","ruta":"Documentos/sonda.txt","carpeta":null,"nombre":null,"creado":"2026-12-02T19:14:48Z","caduca":"2099-12-02T20:14:48Z","usos":1,"usos_hechos":0,"revocado":null,"usado":null,"ip":null,"bytes":null,"caducado":false,"vivo":true,"url":"https://atenea.ejemplo.com/api/v1/archivos/compartido/abc","token":"abc"}
        """#)
        XCTAssertEqual(creado.url, "https://atenea.ejemplo.com/api/v1/archivos/compartido/abc")
        XCTAssertEqual(creado.estadoLegible, "Activo")
        let gastado = Enlace(id: "e_1", usos: 1, usosHechos: 1, vivo: false)
        XCTAssertEqual(gastado.estadoLegible, "Ya usado")
        let revocado = Enlace(id: "e_2", revocado: Date(), vivo: false)
        XCTAssertEqual(revocado.estadoLegible, "Revocado")
    }

    func testLaPapeleraYLaSubida() throws {
        let papelera = try leer(PaginaDe<ElementoDePapelera>.self, #"""
        {"total":1,"elementos":[{"id":"f_19cjpmt8","ruta":"Documentos/presupuesto.pdf","tipo":"archivo","nombre":"presupuesto.pdf","borrado":"2026-12-02T10:00:00Z","copia":"f_19cjpmt8","sujeto":null,"caduca":"2027-01-01T10:00:00Z","ruta_web":"/archivos/Documentos/presupuesto.pdf"}],"siguiente":null}
        """#)
        XCTAssertEqual(papelera.elementos.first?.nombre, "presupuesto.pdf")
        XCTAssertNotNil(papelera.elementos.first?.caduca)
        let subida = try leer(SubidaPreparada.self, #"{"id":"s_mx6i98eh6e6224c0","carpeta":"Documentos","nombre":"sonda.txt","bytes":10,"recibidos":0,"caduca":"2026-12-03T19:14:48Z"}"#)
        XCTAssertEqual(subida.id, "s_mx6i98eh6e6224c0")
        XCTAssertEqual(subida.bytes, 10)
    }

    func testLasRutas() {
        XCTAssertEqual(RutaArchivos.limpiar("/A//B/"), "A/B")
        XCTAssertEqual(RutaArchivos.unir("", "x.pdf"), "x.pdf")
        XCTAssertEqual(RutaArchivos.unir("A/B", "x.pdf"), "A/B/x.pdf")
        XCTAssertEqual(RutaArchivos.padre("A/B/x.pdf"), "A/B")
        XCTAssertEqual(RutaArchivos.padre("x.pdf"), "")
        XCTAssertEqual(RutaArchivos.nombre("A/B/x.pdf"), "x.pdf")
        XCTAssertEqual(RutaArchivos.extensionDe("Informe.Final.PDF"), "pdf")
        XCTAssertEqual(RutaArchivos.extensionDe(".oculto"), "")
        XCTAssertEqual(RutaArchivos.camino("A/B"), ["", "A", "A/B"])
        XCTAssertTrue(RutaArchivos.estaDentro("A/B/c", de: "A"))
        XCTAssertFalse(RutaArchivos.estaDentro("AB/c", de: "A"))
        XCTAssertTrue(RutaArchivos.nombreValido("Fotos 2026"))
        XCTAssertFalse(RutaArchivos.nombreValido("a/b"))
        XCTAssertFalse(RutaArchivos.nombreValido(".."))
        XCTAssertFalse(RutaArchivos.nombreValido("   "))
        XCTAssertEqual(RutaArchivos.titulo(""), "Mi unidad")
    }

    func testMoverUnElementoCambiaSuRutaYNoSuID() {
        let elemento = Elemento(idDocumento: "f_7k2m9xqa", titulo: "tasa.pdf", ruta: "Universidad/tasa.pdf")
        let movido = elemento.movido(a: "Archivo", nombre: "tasa-2026.pdf")
        XCTAssertEqual(movido.ruta, "Archivo/tasa-2026.pdf")
        XCTAssertEqual(movido.idDocumento, "f_7k2m9xqa")
        XCTAssertEqual(movido.cita, "[doc: f_7k2m9xqa · Archivo/tasa-2026.pdf]")
    }

    func testPorDondeVaUnaSubidaSeLeeDelMensajeDelServidor() {
        XCTAssertEqual(Subidor.porDondeVa("Esta subida va por 16777216 bytes: el trozo tiene que empezar ahí («desde=16777216»)."), 16_777_216)
        XCTAssertNil(Subidor.porDondeVa("otra cosa"))
    }
}
