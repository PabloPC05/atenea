// SPDX-License-Identifier: AGPL-3.0
// Lo que comparten las pruebas: una credencial de juguete, un estado montado contra el juguete y esperar a que pase algo.

import AteneaKit
#if os(iOS)
@testable import AteneaArchivos
#endif
import Foundation
import XCTest

enum Ayudas {
    static func credencial(servidor: URL, permisos: Permisos = [.leer, .enviar, .gestionar], clave: String = "clave-de-juguete-0123456789") -> CredencialDispositivo {
        CredencialDispositivo(dispositivoID: "d_1", clave: clave, servidor: servidor, nombre: "iPhone de pruebas", permisos: permisos)
    }

    @MainActor
    static func estado(
        _ juguete: ArchivosJuguete,
        copia: CopiaArchivos = .temporal(),
        permisos: Permisos = [.leer, .enviar, .gestionar],
        llavero: LlaveroEnMemoria = LlaveroEnMemoria(),
        buzon: BuzonCompartido? = nil
    ) -> EstadoApp {
        let estado = EstadoApp(credencial: credencial(servidor: juguete.base, permisos: permisos), copia: copia, llavero: llavero, buzon: buzon)
        // El reintento automático de la cola, lejos: las pruebas mandan la cola a mano cuando toca.
        estado.esperaDeReintento = .seconds(3600)
        return estado
    }

    /// Un archivo temporal con unos bytes.
    static func archivo(_ datos: Data, nombre: String = "prueba.bin") throws -> URL {
        let carpeta = FileManager.default.temporaryDirectory.appendingPathComponent("pruebas-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        let url = carpeta.appendingPathComponent(nombre)
        try datos.write(to: url)
        return url
    }

    /// Bytes al azar (con semilla fija no hace falta: basta con que no se repitan los trozos).
    static func bytes(_ cuantos: Int) -> Data {
        var datos = Data(count: cuantos)
        datos.withUnsafeMutableBytes { puntero in
            for i in 0 ..< cuantos { puntero[i] = UInt8(truncatingIfNeeded: (i &* 2_654_435_761) >> 13) }
        }
        return datos
    }

    /// Espera a que se cumpla algo, mirando cada poco.
    @MainActor
    static func esperar(hasta segundos: Double = 5, _ condicion: () async -> Bool) async -> Bool {
        let limite = Date().addingTimeInterval(segundos)
        while Date() < limite {
            if await condicion() { return true }
            try? await Task.sleep(for: .milliseconds(30))
        }
        return await condicion()
    }
}
