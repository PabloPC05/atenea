// SPDX-License-Identifier: AGPL-3.0
// La miniatura de un archivo en la cuadrícula: la de verdad (QuickLook) si el archivo ya está en el aparato, y si no, el símbolo de
// su tipo sobre su color.
//
// El servidor no da miniaturas todavía: la app no baja nada para pintarlas (sería gastar datos y llenar la copia sin que se pida).
// Lo que está guardado sin conexión o se ha abierto alguna vez sí tiene su miniatura.

import AteneaKit
import QuickLookThumbnailing
import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

public extension EstadoApp {
    /// Dónde está un archivo en el aparato, si está: lo marcado sin conexión o la caché de lo abierto. Solo mira; no baja nada.
    func archivoLocal(de elemento: Elemento) async -> URL? {
        guard !elemento.esCarpeta, let copia else { return nil }
        if let id = elemento.idDocumento, let marcado = try? await copia.archivoSinConexion(id) { return marcado }
        let abierto = copia.destinoDeAbierto(elemento)
        return FileManager.default.fileExists(atPath: abierto.path) ? abierto : nil
    }
}

/// La miniatura (o el símbolo del tipo) que llena la parte de arriba de una tarjeta.
public struct MiniaturaDeArchivo: View {
    public var elemento: Elemento
    public var local: (@MainActor () async -> URL?)?

    @State private var imagen: Image?
    @Environment(\.displayScale) private var escala
    @ScaledMetric(relativeTo: .largeTitle) private var lado: CGFloat = 44

    public init(elemento: Elemento, local: (@MainActor () async -> URL?)? = nil) {
        self.elemento = elemento
        self.local = local
    }

    public var body: some View {
        ZStack {
            TipoVisual.color(elemento).opacity(0.12)
            if let imagen {
                // Una foto se recorta por el centro; un documento enseña su principio (la parte de arriba de la página).
                imagen
                    .resizable()
                    .scaledToFill()
                    .frame(maxWidth: .infinity, maxHeight: .infinity,
                           alignment: TipoVisual.clase(elemento) == .imagen || TipoVisual.clase(elemento) == .video ? .center : .top)
                    .clipped()
                    .transition(.opacity)
            } else {
                Image(systemName: TipoVisual.simbolo(elemento))
                    .font(.system(size: lado))
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(TipoVisual.color(elemento))
            }
        }
        .accessibilityHidden(true)
        .task(id: elemento.ruta) { await cargar() }
    }

    private func cargar() async {
        guard let local, let url = await local() else { return }
        #if canImport(UIKit)
        let peticion = QLThumbnailGenerator.Request(
            fileAt: url, size: CGSize(width: 360, height: 240), scale: escala, representationTypes: .thumbnail
        )
        guard let representacion = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: peticion) else { return }
        let nueva = Image(uiImage: representacion.uiImage)
        withAnimation(.easeOut(duration: 0.2)) { imagen = nueva }
        #elseif canImport(AppKit)
        let peticion = QLThumbnailGenerator.Request(
            fileAt: url, size: CGSize(width: 360, height: 240), scale: escala, representationTypes: .thumbnail
        )
        guard let representacion = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: peticion) else { return }
        let nueva = Image(nsImage: representacion.nsImage)
        withAnimation(.easeOut(duration: 0.2)) { imagen = nueva }
        #endif
    }
}
