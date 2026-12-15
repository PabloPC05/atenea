// SPDX-License-Identifier: AGPL-3.0
// La extensión «Compartir en Archivos»: lo que llega desde otra app (Fotos, Mail, Safari, Archivos…) se deja en el buzón del grupo de
// apps con su carpeta de destino, y la app de Archivos lo sube (por trozos, siguiendo si se corta) en cuanto se abre.
//
// La extensión no habla con la puerta: la clave del aparato está en el Llavero de la app y una subida larga no cabe en el tiempo que
// el sistema le da a una extensión. Ver `BuzonCompartido`.

import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// El controlador que abre el sistema desde la hoja de compartir.
@objc(ControladorCompartir)
final class ControladorCompartir: UIViewController {
    private let modelo = ModeloCompartir()

    override func viewDidLoad() {
        super.viewDidLoad()
        modelo.buzon = BuzonCompartido.delGrupo()
        modelo.carpetas = modelo.buzon?.carpetasConocidas() ?? []
        modelo.cargar(de: extensionContext?.inputItems as? [NSExtensionItem] ?? [])
        modelo.alTerminar = { [weak self] cancelado in
            if cancelado {
                self?.extensionContext?.cancelRequest(withError: NSError(domain: "org.atenea.archivos.compartir", code: NSUserCancelledError))
            } else {
                self?.extensionContext?.completeRequest(returningItems: nil)
            }
        }
        let anfitrion = UIHostingController(rootView: VistaCompartirDesdeOtraApp(modelo: modelo))
        addChild(anfitrion)
        anfitrion.view.frame = view.bounds
        anfitrion.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(anfitrion.view)
        anfitrion.didMove(toParent: self)
    }
}

/// Lo que se va a guardar: un archivo ya copiado a un temporal propio (el de la otra app se borra al volver del callback).
struct ElementoCompartido: Identifiable, Hashable {
    let id = UUID()
    var nombre: String
    var url: URL
}

/// El estado de la hoja.
@MainActor
@Observable
final class ModeloCompartir {
    var buzon: BuzonCompartido?
    var carpetas: [String] = []
    var carpeta = ""
    var elementos: [ElementoCompartido] = []
    var cargando = 0
    var fallo: String?
    var alTerminar: ((Bool) -> Void)?

    /// Saca de cada adjunto un archivo: lo que tenga representación de archivo, o un texto suelto como `.txt`.
    func cargar(de items: [NSExtensionItem]) {
        for item in items {
            for proveedor in item.attachments ?? [] {
                let esTexto = proveedor.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
                    && !proveedor.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
                if !esTexto, let tipo = proveedor.registeredTypeIdentifiers.first(where: {
                    UTType($0)?.conforms(to: .data) == true || UTType($0)?.conforms(to: .fileURL) == true
                }) {
                    cargando += 1
                    let sugerido = proveedor.suggestedName
                    _ = proveedor.loadFileRepresentation(forTypeIdentifier: tipo) { url, error in
                        // El archivo de `url` solo existe dentro de este callback: se copia ya.
                        var copiado: URL?
                        if let url {
                            let destino = FileManager.default.temporaryDirectory
                                .appendingPathComponent(UUID().uuidString, isDirectory: true)
                            try? FileManager.default.createDirectory(at: destino, withIntermediateDirectories: true)
                            let final = destino.appendingPathComponent(url.lastPathComponent)
                            if (try? FileManager.default.copyItem(at: url, to: final)) != nil { copiado = final }
                        }
                        let nombre = Self.nombre(sugerido: sugerido, url: copiado, tipo: tipo)
                        Task { @MainActor in
                            self.cargando -= 1
                            if let copiado {
                                self.elementos.append(ElementoCompartido(nombre: nombre, url: copiado))
                            } else {
                                self.fallo = "No he podido leer uno de los elementos: \(error?.localizedDescription ?? "sin motivo")."
                            }
                        }
                    }
                } else if esTexto {
                    cargando += 1
                    _ = proveedor.loadObject(ofClass: String.self) { texto, _ in
                        let destino = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).txt")
                        let escrito = texto.flatMap { try? Data($0.utf8).write(to: destino) } != nil
                        Task { @MainActor in
                            self.cargando -= 1
                            if escrito { self.elementos.append(ElementoCompartido(nombre: "Texto compartido.txt", url: destino)) }
                        }
                    }
                }
            }
        }
    }

    nonisolated static func nombre(sugerido: String?, url: URL?, tipo: String) -> String {
        let ext = url?.pathExtension.isEmpty == false ? url!.pathExtension : (UTType(tipo)?.preferredFilenameExtension ?? "")
        if let sugerido, !sugerido.isEmpty {
            return sugerido.hasSuffix(".\(ext)") || ext.isEmpty ? sugerido : "\(sugerido).\(ext)"
        }
        return url?.lastPathComponent ?? "Compartido.\(ext)"
    }

    func guardar() {
        guard let buzon else { return }
        do {
            for elemento in elementos {
                try buzon.dejar(elemento.url, nombre: elemento.nombre, carpeta: carpeta)
            }
            alTerminar?(false)
        } catch {
            fallo = "No he podido dejarlo para la app: \(error.localizedDescription)"
        }
    }
}

/// La hoja: qué se va a guardar y en qué carpeta.
struct VistaCompartirDesdeOtraApp: View {
    @Bindable var modelo: ModeloCompartir

    var body: some View {
        NavigationStack {
            Form {
                if modelo.buzon == nil {
                    Section {
                        Label("Esta copia de Archivos no puede recibir lo compartido: le falta el grupo de apps, que solo llega con la app firmada.", systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.orange)
                    }
                }
                Section("Se guardará") {
                    if modelo.elementos.isEmpty && modelo.cargando > 0 {
                        ProgressView("Preparando…")
                    }
                    ForEach($modelo.elementos) { $elemento in
                        TextField("Nombre", text: $elemento.nombre)
                            .autocorrectionDisabled()
                            .accessibilityLabel("Nombre de \(elemento.nombre)")
                    }
                }
                Section {
                    Picker("Carpeta", selection: $modelo.carpeta) {
                        Text("Archivos (la raíz)").tag("")
                        ForEach(modelo.carpetas.filter { !$0.isEmpty }, id: \.self) { carpeta in
                            Text(carpeta).tag(carpeta)
                        }
                    }
                } footer: {
                    Text("Se sube al abrir Archivos, por trozos y sin repetirse aunque se corte la conexión.")
                }
                if let fallo = modelo.fallo {
                    Section { Text(fallo).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Guardar en Archivos")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") { modelo.alTerminar?(true) }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") { modelo.guardar() }
                        .disabled(modelo.buzon == nil || modelo.elementos.isEmpty || modelo.cargando > 0)
                }
            }
        }
    }
}
