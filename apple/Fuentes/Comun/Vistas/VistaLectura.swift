// SPDX-License-Identifier: AGPL-3.0
// Leer un correo: el mensaje y su conversación, con las citas recogidas.

import AteneaKit
import SwiftUI

/// La lectura de un mensaje, con el hilo entero si lo tiene.
public struct VistaLectura: View {
    @Bindable var estado: EstadoApp
    /// Contesta (o reenvía) el mensaje abierto.
    public var alContestar: (ModoRespuesta, MensajeCompleto) -> Void
    /// Archiva, destaca o borra; lo decide quien la usa (en el Mac hay atajos).
    public var alArchivar: (MensajeCompleto) -> Void

    @State private var citaAbierta = false

    public init(
        estado: EstadoApp,
        alContestar: @escaping (ModoRespuesta, MensajeCompleto) -> Void,
        alArchivar: @escaping (MensajeCompleto) -> Void
    ) {
        self.estado = estado
        self.alContestar = alContestar
        self.alArchivar = alArchivar
    }

    public var body: some View {
        Group {
            if let mensaje = estado.abierto {
                contenido(mensaje)
            } else {
                VistaVacia(
                    simbolo: "envelope.open",
                    titulo: "Ningún mensaje abierto",
                    detalle: "Elige un correo de la lista para leerlo."
                )
            }
        }
    }

    private func contenido(_ mensaje: MensajeCompleto) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                cabecera(mensaje)

                if !mensaje.adjuntos.isEmpty {
                    adjuntos(mensaje)
                }

                let partes = Citas.sinCitar(mensaje.texto)
                if let html = mensaje.html, !html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    // El HTML del correo va **aislado** en su web view: sin scripts, sin red y sin navegar. El texto de siempre se
                    // queda debajo, por si el HTML no se puede ver o no dice lo mismo.
                    VistaCuerpoHTML(html: html)
                        .frame(maxWidth: .infinity)
                        .background(.quaternary.opacity(0.15), in: RoundedRectangle(cornerRadius: 8))
                    if !partes.texto.isEmpty {
                        DisclosureGroup("Ver el texto del correo") {
                            Text(partes.texto)
                                .font(.callout)
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, 6)
                        }
                        .font(.callout)
                    }
                } else {
                    Text(partes.texto.isEmpty ? "(sin texto)" : partes.texto)
                        .font(.body)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                if !partes.citado.isEmpty {
                    DisclosureGroup(isExpanded: $citaAbierta) {
                        Text(partes.citado)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.top, 6)
                    } label: {
                        Text("Ver el mensaje citado")
                            .font(.callout)
                    }
                }

                if estado.conversacion.count > 1 {
                    Divider()
                    Text("La conversación (\(estado.conversacion.count) mensajes)")
                        .font(.headline)
                    ForEach(estado.conversacion) { anterior in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(anterior.de)
                                    .font(.subheadline.weight(.semibold))
                                    .lineLimit(1)
                                Spacer()
                                Text(FechaCorta.larga(anterior.fecha))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            let trozos = Citas.sinCitar(anterior.texto)
                            Text(trozos.texto)
                                .font(.callout)
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(10)
                        .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
                    }
                }

                if let cita = citaDelMensaje(mensaje) {
                    HStack(spacing: 6) {
                        Image(systemName: "text.quote")
                        Text(cita)
                            .font(.caption.monospaced())
                            .textSelection(.enabled)
                        Spacer()
                    }
                    .foregroundStyle(.secondary)
                    .padding(.top, 8)
                    .help("Así se cita este correo en la memoria")
                }
            }
            .padding(20)
            .frame(maxWidth: 760, alignment: .leading)
        }
        .safeAreaInset(edge: .bottom) {
            barra(mensaje)
        }
        .navigationTitle(mensaje.asunto.isEmpty ? "(sin asunto)" : mensaje.asunto)
    }

    private func cabecera(_ mensaje: MensajeCompleto) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(mensaje.asunto.isEmpty ? "(sin asunto)" : mensaje.asunto)
                .font(.title2.weight(.semibold))
                .textSelection(.enabled)
            HStack(spacing: 8) {
                PuntoDeCuenta(indice: estado.colorDeCuenta(mensaje.cuenta), tamano: 9)
                Text(mensaje.remitente)
                    .font(.subheadline.weight(.medium))
                Text("·")
                    .foregroundStyle(.secondary)
                Text(mensaje.para)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                Text(FechaCorta.larga(mensaje.fecha))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let cc = mensaje.cc, !cc.isEmpty {
                Text("CC: \(cc)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func adjuntos(_ mensaje: MensajeCompleto) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(mensaje.adjuntos) { adjunto in
                HStack(spacing: 8) {
                    Image(systemName: "doc")
                    Text(adjunto.nombre)
                        .font(.callout)
                    Text(bytes(adjunto.tamano))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.3), in: RoundedRectangle(cornerRadius: 8))
    }

    private func barra(_ mensaje: MensajeCompleto) -> some View {
        HStack(spacing: 16) {
            Button {
                alContestar(.responder, mensaje)
            } label: {
                Label("Responder", systemImage: "arrowshape.turn.up.left")
            }
            .keyboardShortcut("r", modifiers: .command)

            Button {
                alContestar(.reenviar, mensaje)
            } label: {
                Label("Reenviar", systemImage: "arrowshape.turn.up.right")
            }
            .keyboardShortcut("r", modifiers: [.command, .shift])

            Spacer()

            Button {
                Task { await estado.marcar([mensaje.id], destacado: !mensaje.destacado) }
            } label: {
                // `destacado` es lo que da la API; antes se miraba una carpeta `STARRED` de IMAP que la lista no usa.
                Label(mensaje.destacado ? "Quitar de destacados" : "Destacar", systemImage: mensaje.destacado ? "star.fill" : "star")
            }

            Button {
                alArchivar(mensaje)
            } label: {
                Label("Archivar", systemImage: "archivebox")
            }
            .keyboardShortcut(.delete, modifiers: [])
        }
        .labelStyle(.iconOnly)
        .font(.title3)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func citaDelMensaje(_ mensaje: MensajeCompleto) -> String? {
        guard let id = IdentificadorCorreo(mensaje.id) else { return nil }
        return Referencia.correo(id, fecha: mensaje.fecha, asunto: mensaje.asunto).cita
    }

    private func bytes(_ tamano: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(tamano), countStyle: .file)
    }
}
