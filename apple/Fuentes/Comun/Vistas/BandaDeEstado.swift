// SPDX-License-Identifier: AGPL-3.0
// La banda de abajo: lo que la app tiene que decir en cualquier pantalla (un envío que se puede deshacer, un aviso, que no hay
// conexión).

import AteneaKit
import SwiftUI

/// La banda que va en la **raíz** de la app, no dentro de la lista.
///
/// Lo que se dice al enviar (o al fallar) tiene que verse en cualquier sitio: en el iPhone, responder se hace con el mensaje abierto,
/// que está empujado por encima de la lista, así que una banda dentro de la lista no se vería justo cuando se manda el correo. Es la
/// misma pieza para el iPhone y el Mac.
public struct BandaDeEstado: View {
    @Bindable var estado: EstadoApp

    public init(estado: EstadoApp) {
        self.estado = estado
    }

    /// Si hay algo que enseñar (lo usan las pruebas y la animación).
    public var hayAlgoQueDecir: Bool {
        estado.envioReciente != nil || estado.aviso != nil || estado.sinConexion
    }

    public var body: some View {
        VStack(spacing: 6) {
            if let reciente = estado.envioReciente {
                BandaDeshacer(envio: reciente) {
                    Task { await estado.deshacerEnvio() }
                }
            }
            if let aviso = estado.aviso {
                BandaDeAviso(texto: aviso.texto, esError: aviso.esError) {
                    estado.cerrarAviso()
                }
            }
            if estado.sinConexion {
                BandaSinConexion(ultima: estado.ultimaActualizacion)
            }
        }
        .animation(.default, value: estado.aviso?.id)
        .animation(.default, value: estado.envioReciente?.id)
    }
}
