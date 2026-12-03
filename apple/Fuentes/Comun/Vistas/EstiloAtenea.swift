// SPDX-License-Identifier: AGPL-3.0
// El aspecto de la app: la organización de un cliente de correo de siempre (avatar, remitente, asunto, extracto y hora; avisos
// abajo con «Deshacer») con los materiales, la letra y los símbolos del sistema. Nada dibujado a mano que el sistema ya dé.

import AteneaKit
import SwiftUI

/// Los colores de las cuentas: los mismos en todas las pantallas, para reconocerlas de un vistazo.
public enum ColorDeCuenta {
    /// Ocho colores que se distinguen también en escala de grises y con poca luz.
    public static let paleta: [Color] = [
        Color(red: 0.16, green: 0.47, blue: 0.86),  // azul
        Color(red: 0.10, green: 0.60, blue: 0.45),  // verde
        Color(red: 0.82, green: 0.35, blue: 0.12),  // naranja
        Color(red: 0.55, green: 0.25, blue: 0.72),  // morado
        Color(red: 0.80, green: 0.18, blue: 0.35),  // granate
        Color(red: 0.35, green: 0.45, blue: 0.20),  // oliva
        Color(red: 0.12, green: 0.55, blue: 0.65),  // turquesa
        Color(red: 0.45, green: 0.45, blue: 0.55)   // gris
    ]

    public static func color(_ indice: Int) -> Color {
        paleta[abs(indice) % paleta.count]
    }
}

/// Un punto del color de la cuenta, para la bandeja unificada. Nunca va solo: al lado va el nombre de la cuenta, o su etiqueta
/// accesible lo dice.
public struct PuntoDeCuenta: View {
    public var indice: Int
    public var tamano: CGFloat

    public init(indice: Int, tamano: CGFloat = 8) {
        self.indice = indice
        self.tamano = tamano
    }

    public var body: some View {
        Circle()
            .fill(ColorDeCuenta.color(indice))
            .frame(width: tamano, height: tamano)
            .accessibilityLabel("cuenta \(indice + 1)")
    }
}

/// El avatar de una persona: sus iniciales sobre un color que es siempre el mismo para la misma dirección.
public struct Avatar: View {
    public var nombre: String
    public var direccion: String
    public var tamano: CGFloat

    /// Colores oscuros a propósito: las iniciales van en blanco y tienen que leerse (contraste de 4,5:1 o más).
    static let paleta: [Color] = [
        Color(red: 0.10, green: 0.37, blue: 0.71),
        Color(red: 0.15, green: 0.45, blue: 0.30),
        Color(red: 0.64, green: 0.24, blue: 0.00),
        Color(red: 0.42, green: 0.25, blue: 0.63),
        Color(red: 0.69, green: 0.14, blue: 0.30),
        Color(red: 0.18, green: 0.42, blue: 0.42),
        Color(red: 0.36, green: 0.37, blue: 0.07),
        Color(red: 0.37, green: 0.36, blue: 0.39)
    ]

    public init(nombre: String, direccion: String, tamano: CGFloat = 40) {
        self.nombre = nombre
        self.direccion = direccion
        self.tamano = tamano
    }

    public var body: some View {
        Circle()
            .fill(Self.color(para: direccion).gradient)
            .overlay {
                Text(Self.iniciales(nombre: nombre, direccion: direccion))
                    .font(.system(size: tamano * 0.4, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
                    .minimumScaleFactor(0.5)
            }
            .frame(width: tamano, height: tamano)
            .accessibilityHidden(true)
    }

    /// Las iniciales: la primera letra de las dos primeras palabras del nombre, o la de la dirección.
    public static func iniciales(nombre: String, direccion: String) -> String {
        let palabras = nombre
            .split(whereSeparator: { !$0.isLetter })
            .filter { !$0.isEmpty }
        let letras = palabras.prefix(2).compactMap(\.first)
        if !letras.isEmpty, !nombre.contains("@") {
            return String(letras).uppercased()
        }
        return direccion.first.map { String($0).uppercased() } ?? "?"
    }

    /// El color de una dirección: el mismo en todas las ejecuciones (un hash estable, no `hashValue`).
    public static func color(para direccion: String) -> Color {
        paleta[Int(EstadoApp.hashEstable(direccion.lowercased()) % UInt64(paleta.count))]
    }
}

/// La fila de la bandeja: avatar, quien manda (y cuántos mensajes tiene la conversación), la hora, el asunto, el principio del
/// texto, los adjuntos y la estrella. Lo no leído va en negrita (no solo de otro color).
public struct FilaDeConversacion: View {
    public var conversacion: EstadoApp.Conversacion
    public var colorDeCuenta: Int
    public var mostrarCuenta: Bool
    /// Si se pasa, la estrella es un botón (en el iPhone, para destacar sin abrir el correo).
    public var alDestacar: (() -> Void)?

    public init(
        conversacion: EstadoApp.Conversacion,
        colorDeCuenta: Int,
        mostrarCuenta: Bool = true,
        alDestacar: (() -> Void)? = nil
    ) {
        self.conversacion = conversacion
        self.colorDeCuenta = colorDeCuenta
        self.mostrarCuenta = mostrarCuenta
        self.alDestacar = alDestacar
    }

    /// Una fila de un correo suelto (lo que da la lista sin conversaciones).
    public init(mensaje: MensajeResumen, colorDeCuenta: Int, mostrarCuenta: Bool = true) {
        self.init(conversacion: EstadoApp.Conversacion(mensaje), colorDeCuenta: colorDeCuenta, mostrarCuenta: mostrarCuenta)
    }

    private var mensaje: MensajeResumen { conversacion.mensaje }
    private var leida: Bool { conversacion.leida }
    @Environment(\.dynamicTypeSize) private var tamanoDeLetra

    public var body: some View {
        if tamanoDeLetra.isAccessibilitySize {
            grande
        } else {
            normal
        }
    }

    /// Con la letra de accesibilidad todo va en columna y con las líneas que haga falta: nada se corta a media palabra.
    private var grande: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 8) {
                puntoDeSinLeer
                Avatar(nombre: mensaje.remitente, direccion: mensaje.direccionRemitente, tamano: Self.tamanoDelAvatar)
                Spacer(minLength: 0)
                estrella
            }
            Text(mensaje.remitente)
                .font(.body.weight(leida ? .regular : .semibold))
                .lineLimit(3)
            Text(conversacion.total > 1 ? "\(FechaCorta.texto(mensaje.fecha)) · \(conversacion.total) mensajes" : FechaCorta.texto(mensaje.fecha))
                .font(.subheadline.weight(leida ? .regular : .semibold))
                .foregroundStyle(leida ? Color.secondary : Color.accentColor)
            Text(mensaje.asunto.isEmpty ? "(sin asunto)" : mensaje.asunto)
                .font(.subheadline.weight(leida ? .regular : .semibold))
                .foregroundStyle(leida ? Color.secondary : Color.primary)
                .lineLimit(4)
            Text(Self.extracto(mensaje.extracto))
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(3)
            if conversacion.tieneAdjuntos, !mensaje.adjuntos.isEmpty {
                Label(mensaje.adjuntos.count == 1 ? "1 adjunto" : "\(mensaje.adjuntos.count) adjuntos", systemImage: "paperclip")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 8)
        .overlay(alignment: .topTrailing) { barritaDeCuenta.padding(.top, 50) }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(etiquetaAccesible)
    }

    private var normal: some View {
        HStack(alignment: .top, spacing: 12) {
            Avatar(nombre: mensaje.remitente, direccion: mensaje.direccionRemitente, tamano: Self.tamanoDelAvatar)
                .overlay(alignment: .topLeading) { puntoDeSinLeer.offset(x: -14, y: 14) }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(mensaje.remitente)
                        .font(.body.weight(leida ? .regular : .semibold))
                        .lineLimit(1)
                    if conversacion.total > 1 {
                        Text(conversacion.total.formatted())
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                            .accessibilityLabel("\(conversacion.total) mensajes")
                    }
                    Spacer(minLength: 8)
                    Text(FechaCorta.texto(mensaje.fecha))
                        .font(.subheadline.weight(leida ? .regular : .semibold))
                        .foregroundStyle(leida ? Color.secondary : Color.accentColor)
                        .monospacedDigit()
                        .lineLimit(1)
                }
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(mensaje.asunto.isEmpty ? "(sin asunto)" : mensaje.asunto)
                            .font(.subheadline.weight(leida ? .regular : .semibold))
                            .foregroundStyle(leida ? Color.secondary : Color.primary)
                            .lineLimit(1)
                        Text(Self.extracto(mensaje.extracto))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                    Spacer(minLength: 0)
                    estrella
                }
                if conversacion.tieneAdjuntos, !mensaje.adjuntos.isEmpty {
                    FichasDeAdjuntos(adjuntos: mensaje.adjuntos, maximo: 2)
                        .padding(.top, 4)
                }
            }
        }
        .padding(.vertical, 6)
        .overlay(alignment: .trailing) { barritaDeCuenta }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(etiquetaAccesible)
    }

    /// El punto de «sin leer», como en Mail (y además el remitente va en negrita: no se dice solo con color).
    @ViewBuilder
    private var puntoDeSinLeer: some View {
        if !leida {
            Circle()
                .fill(Color.accentColor)
                .frame(width: 9, height: 9)
                .accessibilityHidden(true)
        }
    }

    /// La cuenta, cuando hay más de una: una barrita de su color en el borde de la fila (su nombre lo dice VoiceOver y la lectura).
    @ViewBuilder
    private var barritaDeCuenta: some View {
        if mostrarCuenta {
            Capsule()
                .fill(ColorDeCuenta.color(colorDeCuenta))
                .frame(width: 3, height: 26)
                .offset(x: Self.margenDeLaBarrita)
                .accessibilityHidden(true)
        }
    }

    #if os(macOS)
    static let margenDeLaBarrita: CGFloat = 8
    #else
    static let margenDeLaBarrita: CGFloat = 14
    #endif

    @ViewBuilder
    private var estrella: some View {
        if let alDestacar {
            Button(action: alDestacar) {
                Image(systemName: conversacion.destacada ? "star.fill" : "star")
                    .foregroundStyle(conversacion.destacada ? Color.orange : Color.secondary)
                    .font(.body)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(conversacion.destacada ? "Quitar de destacados" : "Destacar")
        } else if conversacion.destacada {
            Image(systemName: "star.fill")
                .font(.subheadline)
                .foregroundStyle(.orange)
                .accessibilityLabel("destacado")
        }
    }

    private var etiquetaAccesible: String {
        var partes: [String] = []
        if !leida { partes.append("Sin leer") }
        partes.append(mensaje.remitente)
        partes.append(mensaje.asunto.isEmpty ? "sin asunto" : mensaje.asunto)
        partes.append(FechaCorta.texto(mensaje.fecha))
        if conversacion.total > 1 { partes.append("\(conversacion.total) mensajes") }
        if conversacion.destacada { partes.append("destacado") }
        if conversacion.tieneAdjuntos { partes.append("con adjuntos") }
        if mostrarCuenta { partes.append("en \(mensaje.cuenta)") }
        return partes.joined(separator: ", ")
    }

    /// El extracto en una línea limpia: sin saltos de línea seguidos ni espacios de más.
    static func extracto(_ texto: String) -> String {
        texto.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !$0.hasPrefix(">") }
            .joined(separator: " ")
    }

    #if os(macOS)
    static let tamanoDelAvatar: CGFloat = 32
    #else
    static let tamanoDelAvatar: CGFloat = 40
    #endif
}

/// La fila de antes, para quien la pinte con un correo suelto.
public typealias FilaDeMensaje = FilaDeConversacion

/// Los adjuntos como fichas: icono según el tipo, nombre y, si cabe, «+N».
public struct FichasDeAdjuntos: View {
    public var adjuntos: [Adjunto]
    public var maximo: Int
    public var conTamano: Bool

    public init(adjuntos: [Adjunto], maximo: Int = 2, conTamano: Bool = false) {
        self.adjuntos = adjuntos
        self.maximo = maximo
        self.conTamano = conTamano
    }

    public var body: some View {
        HStack(spacing: 6) {
            ForEach(adjuntos.prefix(maximo)) { adjunto in
                FichaDeAdjunto(adjunto: adjunto, conTamano: conTamano)
            }
            if adjuntos.count > maximo {
                Text("+\(adjuntos.count - maximo)")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(.quaternary.opacity(0.6), in: Capsule())
                    .accessibilityLabel("y \(adjuntos.count - maximo) adjuntos más")
            }
        }
    }
}

/// Un adjunto como ficha.
public struct FichaDeAdjunto: View {
    public var adjunto: Adjunto
    public var conTamano: Bool
    public var alQuitar: (() -> Void)?

    public init(adjunto: Adjunto, conTamano: Bool = false, alQuitar: (() -> Void)? = nil) {
        self.adjunto = adjunto
        self.conTamano = conTamano
        self.alQuitar = alQuitar
    }

    public var body: some View {
        HStack(spacing: 5) {
            Image(systemName: Self.simbolo(adjunto.tipo))
                .foregroundStyle(Self.color(adjunto.tipo))
                .imageScale(.small)
            Text(adjunto.nombre)
                .lineLimit(1)
                .truncationMode(.middle)
            if conTamano, adjunto.tamano > 0 {
                Text(ByteCountFormatter.string(fromByteCount: Int64(adjunto.tamano), countStyle: .file))
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            if let alQuitar {
                Button(action: alQuitar) {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Quitar \(adjunto.nombre)")
            }
        }
        .font(.caption)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .frame(maxWidth: 220, alignment: .leading)
        .background(.background, in: Capsule())
        .overlay(Capsule().strokeBorder(.separator))
        .accessibilityElement(children: alQuitar == nil ? .combine : .contain)
    }

    static func simbolo(_ tipo: String) -> String {
        if tipo.hasPrefix("image/") { return "photo" }
        if tipo == "application/pdf" { return "doc.richtext" }
        if tipo.hasPrefix("audio/") { return "waveform" }
        if tipo.hasPrefix("video/") { return "film" }
        if tipo.contains("zip") || tipo.contains("compressed") { return "doc.zipper" }
        if tipo.hasPrefix("text/") { return "doc.plaintext" }
        return "doc"
    }

    static func color(_ tipo: String) -> Color {
        if tipo.hasPrefix("image/") { return .orange }
        if tipo == "application/pdf" { return .red }
        if tipo.hasPrefix("audio/") || tipo.hasPrefix("video/") { return .purple }
        return .accentColor
    }
}

/// Un aviso abajo, en una cápsula de material (un error, una confirmación, que no hay conexión). Se cierra a mano.
public struct BandaDeAviso: View {
    public var texto: String
    public var esError: Bool
    public var alReintentar: (() -> Void)?
    public var alCerrar: () -> Void

    public init(texto: String, esError: Bool = false, alReintentar: (() -> Void)? = nil, alCerrar: @escaping () -> Void) {
        self.texto = texto
        self.esError = esError
        self.alReintentar = alReintentar
        self.alCerrar = alCerrar
    }

    public var body: some View {
        HStack(spacing: 10) {
            Image(systemName: esError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(esError ? Color.orange : Color.green)
                .accessibilityLabel(esError ? "Atención" : "Hecho")
            Text(texto)
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let alReintentar {
                Button("Reintentar", action: alReintentar)
                    .font(.callout.weight(.semibold))
                    .buttonStyle(.borderless)
                    .foregroundStyle(Color.accentColor)
            }
            Button(action: alCerrar) {
                Image(systemName: "xmark")
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Cerrar el aviso")
            .help("Cerrar el aviso")
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.vertical, 8)
        .modifier(Capsula())
        .padding(.horizontal, 12)
    }
}

/// El aviso de que se está usando la copia del aparato.
public struct BandaSinConexion: View {
    public var ultima: Date?

    public init(ultima: Date? = nil) {
        self.ultima = ultima
    }

    public var body: some View {
        Label(
            ultima.map { "Sin conexión · copia de \(FechaCorta.texto($0))" } ?? "Sin conexión · copia del aparato",
            systemImage: "wifi.slash"
        )
        .font(.footnote.weight(.medium))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .modifier(Capsula())
    }
}

/// «Enviado · Deshacer», con los segundos que quedan: el aviso de abajo de un envío que el servidor todavía retiene.
public struct BandaDeshacer: View {
    public var envio: EstadoApp.EnvioReciente
    public var alDeshacer: () -> Void

    public init(envio: EstadoApp.EnvioReciente, alDeshacer: @escaping () -> Void) {
        self.envio = envio
        self.alDeshacer = alDeshacer
    }

    public var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "paperplane.fill")
                .foregroundStyle(Color.accentColor)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("Enviando a \(Direcciones.linea(envio.para))")
                    .font(.callout.weight(.medium))
                    .lineLimit(1)
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    Text("Se puede deshacer durante \(envio.segundosQueQuedan) s")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Deshacer", action: alDeshacer)
                .font(.callout.weight(.semibold))
                .buttonStyle(.borderless)
                .foregroundStyle(Color.accentColor)
        }
        .padding(.leading, 16)
        .padding(.trailing, 16)
        .padding(.vertical, 10)
        .modifier(Capsula())
        .padding(.horizontal, 12)
    }
}

/// El fondo de lo que flota abajo (los avisos): una cápsula opaca y elevada, con sombra suave en dos capas y un borde fino. Va
/// encima de la lista, así que no se transparenta: el texto de debajo no puede mezclarse con el del aviso.
struct Capsula: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(Color.fondoElevado, in: Capsule())
            .overlay(Capsule().strokeBorder(.separator.opacity(0.7)))
            .shadow(color: .black.opacity(0.08), radius: 2, y: 1)
            .shadow(color: .black.opacity(0.14), radius: 14, y: 6)
    }
}

extension Color {
    /// El fondo de lo que va por encima (opaco, para cuando se pide menos transparencia).
    static var fondoElevado: Color {
        #if os(iOS)
        Color(uiColor: UIColor { rasgos in
            rasgos.userInterfaceStyle == .dark ? UIColor(white: 0.17, alpha: 1) : .systemBackground
        })
        #else
        Color(nsColor: .windowBackgroundColor)
        #endif
    }
}

/// Un hueco vacío con su símbolo, una frase y, si tiene sentido, qué hacer.
public struct VistaVacia: View {
    public var simbolo: String
    public var titulo: String
    public var detalle: String
    public var accion: (titulo: String, hacer: () -> Void)?

    public init(simbolo: String, titulo: String, detalle: String, accion: (titulo: String, hacer: () -> Void)? = nil) {
        self.simbolo = simbolo
        self.titulo = titulo
        self.detalle = detalle
        self.accion = accion
    }

    public var body: some View {
        ContentUnavailableView {
            Label(titulo, systemImage: simbolo)
        } description: {
            Text(detalle)
        } actions: {
            if let accion {
                Button(accion.titulo, action: accion.hacer)
                    .buttonStyle(.bordered)
            }
        }
    }
}

/// Fichas que se colocan en filas, como las palabras de un párrafo (las direcciones de «Para», las etiquetas).
public struct EnFilas: Layout {
    public var espacio: CGFloat

    public init(espacio: CGFloat = 6) {
        self.espacio = espacio
    }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ancho = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var altoDeLaFila: CGFloat = 0
        var maximo: CGFloat = 0
        for vista in subviews {
            let tamano = vista.sizeThatFits(.init(width: ancho, height: nil))
            if x > 0, x + tamano.width > ancho {
                y += altoDeLaFila + espacio
                x = 0
                altoDeLaFila = 0
            }
            x += tamano.width + espacio
            maximo = max(maximo, x - espacio)
            altoDeLaFila = max(altoDeLaFila, tamano.height)
        }
        return CGSize(width: proposal.width ?? maximo, height: y + altoDeLaFila)
    }

    public func placeSubviews(in limites: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = limites.minX
        var y = limites.minY
        var altoDeLaFila: CGFloat = 0
        for vista in subviews {
            let tamano = vista.sizeThatFits(.init(width: limites.width, height: nil))
            if x > limites.minX, x + tamano.width > limites.maxX {
                y += altoDeLaFila + espacio
                x = limites.minX
                altoDeLaFila = 0
            }
            vista.place(at: CGPoint(x: x, y: y), proposal: .init(width: min(tamano.width, limites.width), height: tamano.height))
            x += tamano.width + espacio
            altoDeLaFila = max(altoDeLaFila, tamano.height)
        }
    }
}
