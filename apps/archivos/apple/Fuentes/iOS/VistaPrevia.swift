// SPDX-License-Identifier: AGPL-3.0
// La vista previa de un documento con QuickLook (lo que pide la HIG para los archivos que la app no abre por sí misma), dentro de una
// barra propia con «Hecho», el nombre, de dónde sale (la copia del aparato o el servidor) y «Compartir» el archivo.

#if os(iOS)
import QuickLook
import SwiftUI
import UIKit

/// La hoja de la vista previa.
public struct VistaPrevia: View {
    public var abierto: EstadoApp.Abierto
    public var alCerrar: () -> Void

    public init(abierto: EstadoApp.Abierto, alCerrar: @escaping () -> Void) {
        self.abierto = abierto
        self.alCerrar = alCerrar
    }

    public var body: some View {
        NavigationStack {
            PrevisualizadorQL(url: abierto.url)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle(abierto.elemento.titulo)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Hecho", action: alCerrar)
                    }
                    ToolbarItem(placement: .primaryAction) {
                        ShareLink(item: abierto.url) {
                            Label("Compartir el archivo", systemImage: "square.and.arrow.up")
                        }
                    }
                    if abierto.desdeLaCopia {
                        ToolbarItem(placement: .status) {
                            Label("Copia del aparato", systemImage: "arrow.down.circle")
                                .labelStyle(.titleAndIcon)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
        }
    }
}

/// `QLPreviewController` dentro de SwiftUI, con un solo documento.
struct PrevisualizadorQL: UIViewControllerRepresentable {
    var url: URL

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controlador = QLPreviewController()
        controlador.dataSource = context.coordinator
        return controlador
    }

    func updateUIViewController(_ controlador: QLPreviewController, context: Context) {
        if context.coordinator.url != url {
            context.coordinator.url = url
            controlador.reloadData()
        }
    }

    func makeCoordinator() -> Fuente { Fuente(url: url) }

    final class Fuente: NSObject, QLPreviewControllerDataSource {
        var url: URL

        init(url: URL) { self.url = url }

        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
            url as NSURL
        }
    }
}
#endif
