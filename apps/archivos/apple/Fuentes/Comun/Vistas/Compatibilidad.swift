// SPDX-License-Identifier: AGPL-3.0
// Lo que cambia entre iPhone y Mac en las vistas compartidas: los colores del sistema con su nombre en cada plataforma y los
// modificadores de barra que solo existen en iOS. Así lo común se compila en los dos destinos sin copiar pantallas.

import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

extension Color {
    /// El fondo de la ventana o del papel (lo que queda detrás de las filas).
    public static var ateneaFondo: Color {
        #if os(iOS)
        Color(uiColor: .systemBackground)
        #else
        Color(nsColor: .windowBackgroundColor)
        #endif
    }

    /// El fondo de una tarjeta o de una ficha sobre el fondo principal.
    public static var ateneaFondoSecundario: Color {
        #if os(iOS)
        Color(uiColor: .secondarySystemBackground)
        #else
        Color(nsColor: .controlBackgroundColor)
        #endif
    }

    /// El fondo agrupado de un botón o de una tarjeta dentro de una hoja.
    public static var ateneaFondoAgrupado: Color {
        #if os(iOS)
        Color(uiColor: .secondarySystemGroupedBackground)
        #else
        Color(nsColor: .controlBackgroundColor)
        #endif
    }

    /// La línea fina que separa dos cosas.
    public static var ateneaSeparador: Color {
        #if os(iOS)
        Color(uiColor: .separator)
        #else
        Color(nsColor: .separatorColor)
        #endif
    }
}

extension View {
    /// El título pequeño en la barra, como en el iPhone. En el Mac la barra no tiene ese modo: se deja tal cual.
    @ViewBuilder
    public func tituloCompacto() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }
}
