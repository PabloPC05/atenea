// SPDX-License-Identifier: AGPL-3.0
// Leer un correo: el asunto con sus etiquetas, la conversación en tarjetas que se pliegan (con avatar y «para mí» desplegable),
// el HTML aislado y, al final, Responder · Responder a todos · Reenviar.

import AteneaKit
import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Lo que se puede hacer con el mensaje abierto: contestar (y cómo) o quitarlo de donde está.
public enum AccionDeLectura: Sendable {
    case responder
    case responderATodos
    case reenviar

    public var modo: ModoRespuesta { self == .reenviar ? .reenviar : .responder }
    public var aTodos: Bool { self == .responderATodos }
}

/// La lectura de un mensaje, con el hilo entero si lo tiene.
public struct VistaLectura: View {
    @Bindable var estado: EstadoApp
    /// Contesta (o reenvía) el mensaje abierto.
    public var alContestar: (AccionDeLectura, MensajeCompleto) -> Void
    /// Lo quita de la lista (archivar, papelera, spam) y cierra la lectura; lo decide quien la usa (en el iPhone, vuelve atrás).
    public var alMover: (MensajeCompleto, String) -> Void

    @State private var abiertas: Set<String> = []

    public init(
        estado: EstadoApp,
        alContestar: @escaping (AccionDeLectura, MensajeCompleto) -> Void,
        alMover: @escaping (MensajeCompleto, String) -> Void
    ) {
        self.estado = estado
        self.alContestar = alContestar
        self.alMover = alMover
    }

    public var body: some View {
        Group {
            if let mensaje = estado.abierto {
                contenido(mensaje)
                    .toolbar { barra(mensaje) }
            } else if estado.cargando, estado.seleccionado != nil {
                ProgressView()
            } else {
                VistaVacia(
                    simbolo: "envelope.open",
                    titulo: "Ningún mensaje abierto",
                    detalle: "Elige un correo de la lista para leerlo."
                )
            }
        }
    }

    // MARK: - El contenido

    private func contenido(_ mensaje: MensajeCompleto) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                cabecera(mensaje)
                let tarjetas = Self.tarjetas(de: mensaje, conversacion: estado.conversacion)
                VStack(spacing: 10) {
                    ForEach(tarjetas) { tarjeta in
                        TarjetaDeMensaje(
                            tarjeta: tarjeta,
                            abierta: tarjeta.esElAbierto || abiertas.contains(tarjeta.id),
                            cuentas: estado.cuentas.map(\.correo),
                            cargando: tarjeta.esElAbierto && estado.abriendo,
                            error: tarjeta.esElAbierto ? estado.errorAlAbrir : nil,
                            alPlegar: { plegar(tarjeta) },
                            alResponder: { alContestar(.responder, mensaje) },
                            alReintentar: { Task { await estado.reintentarAbrir() } }
                        )
                    }
                }
                botonesDeRespuesta(mensaje)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: 820, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        #if os(iOS)
        // El asunto ya va grande arriba del todo: la barra no lo repite.
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        #else
        .navigationTitle(Self.tituloCorto(mensaje.asunto))
        #endif
    }

    private func cabecera(_ mensaje: MensajeCompleto) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(mensaje.asunto.isEmpty ? "(sin asunto)" : mensaje.asunto)
                    .font(.title2.weight(.semibold))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                Button {
                    Task { await estado.marcar([mensaje.id], destacado: !mensaje.destacado) }
                } label: {
                    // `destacado` es lo que da la API; antes se miraba una carpeta `STARRED` de IMAP que la lista no usa.
                    Label(
                        mensaje.destacado ? "Quitar de destacados" : "Destacar",
                        systemImage: mensaje.destacado ? "star.fill" : "star"
                    )
                    .labelStyle(.iconOnly)
                    .foregroundStyle(mensaje.destacado ? Color.orange : Color.secondary)
                    .font(.title3)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .help(mensaje.destacado ? "Quitar de destacados" : "Destacar")
                .disabled(!estado.puedeGestionar)
            }
            EnFilas(espacio: 6) {
                EtiquetaDeCarpeta(texto: mensaje.cuenta, color: ColorDeCuenta.color(estado.colorDeCuenta(mensaje.cuenta)))
                ForEach(mensaje.carpetas.filter { !$0.isEmpty }, id: \.self) { carpeta in
                    EtiquetaDeCarpeta(texto: carpeta, color: .secondary)
                }
            }
        }
    }

    private func botonesDeRespuesta(_ mensaje: MensajeCompleto) -> some View {
        HStack(spacing: 8) {
            botonesSinEstilo(mensaje)
            #if os(macOS)
            Spacer(minLength: 0)
            #endif
        }
        .labelStyle(EtiquetaDeRespuesta())
        .buttonStyle(.bordered)
        .buttonBorderShape(.roundedRectangle(radius: 12))
        .padding(.top, 4)
        .disabled(!estado.puedeEnviar)
    }

    @ViewBuilder
    private func botonesSinEstilo(_ mensaje: MensajeCompleto) -> some View {
        Button {
            alContestar(.responder, mensaje)
        } label: {
            Label("Responder", systemImage: "arrowshape.turn.up.left")
        }
        .atajo("r", modifiers: .command)
        Button {
            alContestar(.responderATodos, mensaje)
        } label: {
            Label("Responder a todos", systemImage: "arrowshape.turn.up.left.2")
        }
        .atajo("r", modifiers: [.command, .option])
        Button {
            alContestar(.reenviar, mensaje)
        } label: {
            Label("Reenviar", systemImage: "arrowshape.turn.up.right")
        }
        .atajo("r", modifiers: [.command, .shift])
    }

    // MARK: - La barra

    @ToolbarContentBuilder
    private func barra(_ mensaje: MensajeCompleto) -> some ToolbarContent {
        #if os(macOS)
        ToolbarItemGroup(placement: .primaryAction) {
            Button {
                alContestar(.responder, mensaje)
            } label: {
                Label("Responder", systemImage: "arrowshape.turn.up.left")
            }
            .help("Responder (⌘R)")
            Button {
                alContestar(.responderATodos, mensaje)
            } label: {
                Label("Responder a todos", systemImage: "arrowshape.turn.up.left.2")
            }
            .help("Responder a todos (⌥⌘R)")
            Button {
                alContestar(.reenviar, mensaje)
            } label: {
                Label("Reenviar", systemImage: "arrowshape.turn.up.right")
            }
            .help("Reenviar (⇧⌘R)")
        }
        #endif
        ToolbarItemGroup(placement: .primaryAction) {
            Button {
                alMover(mensaje, "archivar")
            } label: {
                Label("Archivar", systemImage: "archivebox")
            }
            .help("Archivar (⌫)")
            .keyboardShortcut(.delete, modifiers: [])
            .disabled(!estado.puedeGestionar)

            Button {
                alMover(mensaje, "papelera")
            } label: {
                Label("Papelera", systemImage: "trash")
            }
            .help("Mover a la papelera")
            .disabled(!estado.puedeGestionar)

            Menu {
                Button {
                    Task { await estado.marcar([mensaje.id], leido: false) }
                } label: {
                    Label("Marcar como no leído", systemImage: "envelope.badge")
                }
                Button {
                    Task { await estado.marcar([mensaje.id], destacado: !mensaje.destacado) }
                } label: {
                    Label(mensaje.destacado ? "Quitar de destacados" : "Destacar", systemImage: mensaje.destacado ? "star.slash" : "star")
                }
                Divider()
                Button {
                    alMover(mensaje, "entrada")
                } label: {
                    Label("Mover a Recibidos", systemImage: "tray")
                }
                Button {
                    alMover(mensaje, "spam")
                } label: {
                    Label("Marcar como spam", systemImage: "xmark.bin")
                }
                Divider()
                Button {
                    alContestar(.reenviar, mensaje)
                } label: {
                    Label("Reenviar", systemImage: "arrowshape.turn.up.right")
                }
                if let cita = citaDelMensaje(mensaje) {
                    Button {
                        Portapapeles.copiar(cita)
                        estado.avisar("Cita copiada: pégala en una nota de la memoria.")
                    } label: {
                        Label("Copiar cita para la memoria", systemImage: "text.quote")
                    }
                }
            } label: {
                Label("Más", systemImage: "ellipsis")
            }
            .help("Más acciones")
            .disabled(!estado.puedeGestionar)
        }
    }

    // MARK: - Ayudas

    private func plegar(_ tarjeta: Tarjeta) {
        guard !tarjeta.esElAbierto else { return }
        if abiertas.contains(tarjeta.id) { abiertas.remove(tarjeta.id) } else { abiertas.insert(tarjeta.id) }
    }

    /// Las tarjetas del hilo, de la más vieja a la más nueva. El mensaje abierto lleva su cuerpo entero (con el HTML); los demás,
    /// el texto que da `hilo`.
    static func tarjetas(de mensaje: MensajeCompleto, conversacion: [MensajeDeHilo]) -> [Tarjeta] {
        let abierto = Tarjeta(
            id: mensaje.id,
            de: mensaje.de,
            para: mensaje.para,
            cc: mensaje.cc,
            fecha: mensaje.fecha,
            texto: mensaje.texto,
            html: mensaje.html,
            adjuntos: mensaje.adjuntos,
            esElAbierto: true
        )
        guard conversacion.count > 1 else { return [abierto] }
        var lista = conversacion
            .filter { $0.id != mensaje.id }
            .map { anterior in
                Tarjeta(
                    id: anterior.id,
                    de: anterior.de,
                    para: anterior.para.joined(separator: ", "),
                    cc: nil,
                    fecha: anterior.fecha,
                    texto: anterior.texto,
                    html: nil,
                    adjuntos: [],
                    esElAbierto: false
                )
            }
        lista.append(abierto)
        return lista.sorted { $0.fecha < $1.fecha }
    }

    static func tituloCorto(_ asunto: String) -> String {
        asunto.isEmpty ? "(sin asunto)" : asunto
    }

    private func citaDelMensaje(_ mensaje: MensajeCompleto) -> String? {
        guard let id = IdentificadorCorreo(mensaje.id) else { return nil }
        return Referencia.correo(id, fecha: mensaje.fecha, asunto: mensaje.asunto.isEmpty ? "(sin asunto)" : mensaje.asunto).cita
    }
}

/// Un mensaje del hilo, como se enseña en su tarjeta.
struct Tarjeta: Identifiable, Hashable {
    var id: String
    var de: String
    var para: String
    var cc: String?
    var fecha: Date
    var texto: String
    var html: String?
    var adjuntos: [Adjunto]
    var esElAbierto: Bool

    var remitente: Direccion { Direccion(texto: de) }
}

/// Una tarjeta de la conversación. Plegada: avatar, quien, cuándo y una línea. Abierta: «para mí» que se despliega, el cuerpo
/// (el HTML aislado, o el texto con la cita recogida) y los adjuntos.
struct TarjetaDeMensaje: View {
    var tarjeta: Tarjeta
    var abierta: Bool
    var cuentas: [String]
    var cargando = false
    var error: String?
    var alPlegar: () -> Void
    var alResponder: () -> Void
    var alReintentar: () -> Void = {}

    @State private var detalles = false
    @State private var citaAbierta = false
    @Environment(\.dynamicTypeSize) private var tamanoDeLetra

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            encabezado
            if abierta {
                if detalles { tablaDeDetalles }
                cuerpo
                if !tarjeta.adjuntos.isEmpty {
                    EnFilas(espacio: 8) {
                        ForEach(tarjeta.adjuntos) { adjunto in
                            FichaDeAdjunto(adjunto: adjunto, conTamano: true)
                        }
                    }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.fondoDeTarjeta, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(.separator.opacity(0.6)))
    }

    private var encabezado: some View {
        HStack(alignment: .top, spacing: 10) {
            Avatar(nombre: tarjeta.remitente.nombre, direccion: tarjeta.remitente.direccion, tamano: 36)
            VStack(alignment: .leading, spacing: 2) {
                if tamanoDeLetra.isAccessibilitySize {
                    // Con letra de accesibilidad, quien y cuándo van uno debajo del otro y sin cortarse.
                    Text(tarjeta.remitente.paraVer)
                        .font(.body.weight(.semibold))
                        .lineLimit(3)
                    Text(FechaCorta.texto(tarjeta.fecha))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(tarjeta.remitente.paraVer)
                        .font(.body.weight(.semibold))
                        .lineLimit(1)
                    if abierta, !tarjeta.remitente.nombre.isEmpty, Self.direccionAlLado {
                        Text(tarjeta.remitente.direccion)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Spacer(minLength: 6)
                    Text(FechaCorta.texto(tarjeta.fecha))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
                }
                if abierta {
                    Button {
                        withAnimation(.snappy(duration: 0.2)) { detalles.toggle() }
                    } label: {
                        HStack(spacing: 3) {
                            Text(paraQuien)
                                .lineLimit(1)
                            Image(systemName: "chevron.down")
                                .imageScale(.small)
                                .rotationEffect(.degrees(detalles ? 180 : 0))
                        }
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(minHeight: 28)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(detalles ? "Ocultar los detalles" : "Ver los detalles: \(paraQuien)")
                } else {
                    Text(FilaDeConversacion.extracto(Citas.sinCitar(tarjeta.texto).texto))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(tamanoDeLetra.isAccessibilitySize ? 3 : 1)
                }
            }
            if abierta {
                Button(action: alResponder) {
                    Image(systemName: "arrowshape.turn.up.left")
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
                .accessibilityLabel("Responder a este mensaje")
                .help("Responder")
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { alPlegar() }
        .accessibilityAction(named: abierta ? "Plegar" : "Desplegar") { alPlegar() }
    }

    /// En el Mac cabe la dirección al lado del nombre; en el iPhone va en los detalles («para mí ▾»).
    #if os(macOS)
    static let direccionAlLado = true
    #else
    static let direccionAlLado = false
    #endif

    /// «para mí», o «para Leo y 2 más».
    private var paraQuien: String {
        let destinatarios = Direcciones.fichas(tarjeta.para + (tarjeta.cc.map { ", " + $0 } ?? ""))
        guard !destinatarios.isEmpty else { return "sin destinatarios" }
        let propias = Set(cuentas.map { $0.lowercased() })
        let nombres = destinatarios.map { propias.contains($0.direccion.lowercased()) ? "mí" : $0.paraVer }
        if nombres.count == 1 { return "para \(nombres[0])" }
        return "para \(nombres[0]) y \(nombres.count - 1) más"
    }

    private var tablaDeDetalles: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 4) {
            fila("De", tarjeta.de)
            fila("Para", tarjeta.para)
            if let cc = tarjeta.cc, !cc.isEmpty { fila("Cc", cc) }
            fila("Fecha", FechaCorta.larga(tarjeta.fecha))
        }
        .font(.footnote)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .textSelection(.enabled)
    }

    private func fila(_ etiqueta: String, _ valor: String) -> some View {
        GridRow {
            Text(etiqueta)
                .foregroundStyle(.secondary)
                .gridColumnAlignment(.trailing)
            Text(valor)
        }
    }

    @ViewBuilder
    private var cuerpo: some View {
        if let error {
            VStack(alignment: .leading, spacing: 10) {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                    .font(.callout)
                Button("Reintentar", action: alReintentar)
                    .buttonStyle(.bordered)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if cargando {
            VStack(alignment: .leading, spacing: 10) {
                Text(FilaDeConversacion.extracto(tarjeta.texto))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                ProgressView()
                    .accessibilityLabel("Cargando el correo")
            }
        } else {
            cuerpoCargado
        }
    }

    @ViewBuilder
    private var cuerpoCargado: some View {
        let partes = Citas.sinCitar(tarjeta.texto)
        if let html = tarjeta.html, !html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // El HTML del correo va **aislado** en su web view: sin scripts, sin red y sin navegar. El texto de siempre se
            // queda debajo, por si el HTML no se puede ver o no dice lo mismo.
            VistaCuerpoHTML(html: html)
                .frame(maxWidth: .infinity)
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
                .fixedSize(horizontal: false, vertical: true)
        }
        if !partes.citado.isEmpty {
            Button {
                withAnimation(.snappy(duration: 0.2)) { citaAbierta.toggle() }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.footnote.weight(.bold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 2)
                    .background(.quaternary.opacity(0.7), in: Capsule())
                    .frame(minHeight: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .accessibilityLabel(citaAbierta ? "Ocultar el mensaje citado" : "Ver el mensaje citado")
            .help(citaAbierta ? "Ocultar el mensaje citado" : "Ver el mensaje citado")
            if citaAbierta {
                Text(partes.citado)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 10)
                    .overlay(alignment: .leading) {
                        Rectangle().fill(.separator).frame(width: 2)
                    }
            }
        }
    }
}

/// Una etiqueta pequeña (la cuenta, la carpeta) junto al asunto.
struct EtiquetaDeCarpeta: View {
    var texto: String
    var color: Color

    var body: some View {
        Text(texto)
            .font(.caption.weight(.medium))
            .foregroundStyle(color == .secondary ? Color.secondary : color)
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background((color == .secondary ? Color.secondary : color).opacity(0.12), in: Capsule())
    }
}

extension Color {
    /// El fondo de las tarjetas de la conversación: un escalón por encima del fondo, en claro y en oscuro.
    static var fondoDeTarjeta: Color {
        #if os(iOS)
        Color(uiColor: .secondarySystemGroupedBackground)
        #else
        Color(nsColor: .controlBackgroundColor)
        #endif
    }
}

extension View {
    /// Un atajo de teclado que en el Mac lo pone el menú «Mensaje» (y no dos veces): aquí solo en el iPhone y el iPad.
    @ViewBuilder
    func atajo(_ tecla: KeyEquivalent, modifiers: EventModifiers) -> some View {
        #if os(iOS)
        keyboardShortcut(tecla, modifiers: modifiers)
        #else
        self
        #endif
    }
}

/// Responder · Responder a todos · Reenviar: en el iPhone, tres botones iguales con el símbolo encima (caben los tres en una
/// fila); en el Mac, símbolo y nombre en línea.
struct EtiquetaDeRespuesta: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        #if os(iOS)
        VStack(spacing: 4) {
            configuration.icon
                .font(.body)
            configuration.title
                .font(.footnote.weight(.medium))
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, minHeight: 50)
        #else
        HStack(spacing: 6) {
            configuration.icon
            configuration.title
        }
        .padding(.horizontal, 4)
        .padding(.vertical, 2)
        #endif
    }
}

/// El portapapeles del sistema, en las dos plataformas.
enum Portapapeles {
    static func copiar(_ texto: String) {
        #if os(iOS)
        UIPasteboard.general.string = texto
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(texto, forType: .string)
        #endif
    }
}
