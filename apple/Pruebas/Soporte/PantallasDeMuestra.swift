// SPDX-License-Identifier: AGPL-3.0
// Cómo se monta cada pantalla de la app para fotografiarla (`CapturasPruebas`): lo mismo que monta la raíz de cada plataforma,
// pero con el estado ya puesto, para que la foto salga igual cada vez.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
#else
@testable import AteneaCorreoMac
#endif
import SwiftUI

@MainActor
enum PantallasDeMuestra {
    /// La raíz de la app (la bandeja; en el Mac, las tres columnas).
    static func raiz(_ estado: EstadoApp) -> some View {
        #if os(iOS)
        VistaRaizIOS(estado: estado)
        #else
        VistaRaizMac(estado: estado)
        #endif
    }

    /// Los buzones y las cuentas.
    static func buzones(_ estado: EstadoApp) -> some View {
        NavigationStack {
            VistaBuzones(estado: estado)
        }
    }

    /// Un correo abierto. En el Mac es la ventana entera con el mensaje elegido.
    static func lectura(_ estado: EstadoApp) -> some View {
        #if os(iOS)
        NavigationStack {
            VistaLectura(estado: estado, alContestar: { _, _ in }, alMover: { _, _ in })
        }
        #else
        VistaRaizMac(estado: estado)
        #endif
    }

    static func borradorDeRespuesta(_ estado: EstadoApp, id: String) async throws -> Borrador {
        let cliente = try XCTUnwrapCliente(estado)
        let preparado = try await cliente.preparar(id: id, modo: .responder)
        return Borrador.contestar(preparado, cuenta: "ana@ejemplo.com", original: id)
    }

    static func redactar(_ estado: EstadoApp, _ borrador: Borrador) -> some View {
        VistaRedactar(estado: estado, borrador: borrador, alCerrar: {})
    }

    static func ajustes(_ estado: EstadoApp) -> some View {
        NavigationStack {
            VistaAjustes(estado: estado, alEmparejar: {})
        }
    }

    static func emparejar(_ estado: EstadoApp) -> some View {
        VistaEmparejar(estado: estado, alTerminar: {})
    }

    private static func XCTUnwrapCliente(_ estado: EstadoApp) throws -> ClienteCorreo {
        guard let cliente = estado.cliente else {
            throw ErrorAtenea(codigo: "sin_cliente", mensaje: "el estado no tiene cliente", estado: 0)
        }
        return cliente
    }
}
