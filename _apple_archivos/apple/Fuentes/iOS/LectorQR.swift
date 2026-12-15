// SPDX-License-Identifier: AGPL-3.0
// Leer el QR que da la puerta al añadir un dispositivo (contrato §4.2). Igual que en la app de Correo.

#if os(iOS)
import AVFoundation
import SwiftUI

/// La cámara, mirando un QR. Solo lee; no guarda nada ni manda nada.
///
/// En el simulador no hay cámara: la app siempre deja escribir el código a mano, así que esto solo se usa en un aparato de verdad.
public struct LectorQR: UIViewControllerRepresentable {
    /// Lo que se ha leído (el texto del QR).
    public var alLeer: (String) -> Void

    public init(alLeer: @escaping (String) -> Void) {
        self.alLeer = alLeer
    }

    public func makeUIViewController(context: Context) -> ControladorQR {
        let controlador = ControladorQR()
        controlador.alLeer = alLeer
        return controlador
    }

    public func updateUIViewController(_ controlador: ControladorQR, context: Context) {}
}

/// El controlador con la sesión de la cámara.
public final class ControladorQR: UIViewController, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
    public var alLeer: ((String) -> Void)?
    private let sesion = AVCaptureSession()
    private var capa: AVCaptureVideoPreviewLayer?

    public override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let camara = AVCaptureDevice.default(for: .video),
              let entrada = try? AVCaptureDeviceInput(device: camara),
              sesion.canAddInput(entrada)
        else {
            // Sin cámara (o sin permiso): se queda el fondo y se puede volver.
            return
        }
        sesion.addInput(entrada)
        let salida = AVCaptureMetadataOutput()
        if sesion.canAddOutput(salida) {
            sesion.addOutput(salida)
            salida.setMetadataObjectsDelegate(self, queue: .main)
            salida.metadataObjectTypes = [.qr]
        }
        let capa = AVCaptureVideoPreviewLayer(session: sesion)
        capa.videoGravity = .resizeAspectFill
        capa.frame = view.layer.bounds
        view.layer.addSublayer(capa)
        self.capa = capa
        nonisolated(unsafe) let paraArrancar = sesion
        DispatchQueue.global(qos: .userInitiated).async {
            paraArrancar.startRunning()
        }
    }

    public override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        capa?.frame = view.layer.bounds
    }

    public override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if sesion.isRunning { sesion.stopRunning() }
    }

    public func metadataOutput(
        _ salida: AVCaptureMetadataOutput,
        didOutput metadatos: [AVMetadataObject],
        from conexion: AVCaptureConnection
    ) {
        guard let objeto = metadatos.first as? AVMetadataMachineReadableCodeObject,
              let texto = objeto.stringValue
        else { return }
        if sesion.isRunning { sesion.stopRunning() }
        alLeer?(texto)
    }
}
#endif
