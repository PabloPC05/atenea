// SPDX-License-Identifier: AGPL-3.0
// Hacer una foto y subirla: la cámara del sistema (`UIImagePickerController`), que ya trae su interfaz y sus permisos.

#if os(iOS)
import SwiftUI
import UIKit

/// La cámara. Devuelve la foto en JPEG y un nombre con la fecha, o `nil` si se cancela.
public struct Camara: UIViewControllerRepresentable {
    public var alTerminar: (Data?, String) -> Void

    public init(alTerminar: @escaping (Data?, String) -> Void) {
        self.alTerminar = alTerminar
    }

    /// En el simulador no hay cámara: entonces no se ofrece.
    @MainActor public static var hayCamara: Bool {
        UIImagePickerController.isSourceTypeAvailable(.camera)
    }

    public func makeUIViewController(context: Context) -> UIImagePickerController {
        let controlador = UIImagePickerController()
        controlador.sourceType = .camera
        controlador.delegate = context.coordinator
        return controlador
    }

    public func updateUIViewController(_ controlador: UIImagePickerController, context: Context) {}

    public func makeCoordinator() -> Coordinador {
        Coordinador(alTerminar: alTerminar)
    }

    public final class Coordinador: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let alTerminar: (Data?, String) -> Void

        init(alTerminar: @escaping (Data?, String) -> Void) {
            self.alTerminar = alTerminar
        }

        public func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let imagen = info[.originalImage] as? UIImage
            alTerminar(imagen?.jpegData(compressionQuality: 0.9), "\(ArchivoDeFotos.nombreBase(Date())).jpg")
        }

        public func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            alTerminar(nil, "")
        }
    }
}
#endif
