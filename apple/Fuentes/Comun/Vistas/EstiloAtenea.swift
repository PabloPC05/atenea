// SPDX-License-Identifier: AGPL-3.0
// El aspecto de la app: colores por cuenta, tipografía y piezas pequeñas que se repiten.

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

/// Un punto del color de la cuenta, para la bandeja unificada.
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

/// La etiqueta de la cuenta, para cuando hay varias en la bandeja.
public struct EtiquetaDeCuenta: View {
    public var correo: String
    public var indice: Int

    public init(correo: String, indice: Int) {
        self.correo = correo
        self.indice = indice
    }

    public var body: some View {
        Text(correo)
            .font(.caption2.weight(.medium))
            .foregroundStyle(ColorDeCuenta.color(indice))
            .lineLimit(1)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(ColorDeCuenta.color(indice).opacity(0.12), in: Capsule())
    }
}

/// Un aviso corto encima de la lista (un error, una confirmación, que no hay conexión).
public struct BandaDeAviso: View {
    public var texto: String
    public var esError: Bool
    public var alCerrar: () -> Void

    public init(texto: String, esError: Bool = false, alCerrar: @escaping () -> Void) {
        self.texto = texto
        self.esError = esError
        self.alCerrar = alCerrar
    }

    public var body: some View {
        HStack(spacing: 8) {
            Image(systemName: esError ? "exclamationmark.triangle.fill" : "info.circle.fill")
                .foregroundStyle(esError ? Color.orange : Color.accentColor)
            Text(texto)
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button(action: alCerrar) {
                Image(systemName: "xmark")
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cerrar el aviso")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 10))
        .padding(.horizontal, 8)
    }
}

/// El aviso de que se está usando la copia del aparato.
public struct BandaSinConexion: View {
    public var ultima: Date?

    public init(ultima: Date? = nil) {
        self.ultima = ultima
    }

    public var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "wifi.slash")
            Text(ultima.map { "Sin conexión · copia de \(FechaCorta.texto($0))" } ?? "Sin conexión · copia del aparato")
                .font(.caption)
        }
        .foregroundStyle(.secondary)
        .padding(.vertical, 4)
    }
}

/// El botón de deshacer de un envío, con los segundos que quedan.
public struct BandaDeshacer: View {
    public var envio: EstadoApp.EnvioReciente
    public var alDeshacer: () -> Void

    public init(envio: EstadoApp.EnvioReciente, alDeshacer: @escaping () -> Void) {
        self.envio = envio
        self.alDeshacer = alDeshacer
    }

    public var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "paperplane.fill")
                .foregroundStyle(Color.accentColor)
            VStack(alignment: .leading, spacing: 1) {
                Text("Enviado a \(Direcciones.linea(envio.para))")
                    .font(.callout)
                    .lineLimit(1)
                Text("Se puede deshacer \(envio.segundosQueQuedan) s")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            Button("Deshacer", action: alDeshacer)
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
        .padding(.horizontal, 8)
    }
}

/// Una fila de la bandeja: quien manda, el asunto y el principio, con el color de su cuenta.
public struct FilaDeMensaje: View {
    public var mensaje: MensajeResumen
    public var colorDeCuenta: Int
    public var mostrarCuenta: Bool

    public init(mensaje: MensajeResumen, colorDeCuenta: Int, mostrarCuenta: Bool = true) {
        self.mensaje = mensaje
        self.colorDeCuenta = colorDeCuenta
        self.mostrarCuenta = mostrarCuenta
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 10) {
            PuntoDeCuenta(indice: colorDeCuenta, tamano: 9)
                .padding(.top, 5)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(mensaje.remitente)
                        .font(mensaje.leido ? .body : .body.weight(.semibold))
                        .lineLimit(1)
                    if mensaje.tieneAdjuntos {
                        Image(systemName: "paperclip")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .accessibilityLabel("con adjuntos")
                    }
                    Spacer(minLength: 4)
                    if mensaje.destacado {
                        Image(systemName: "star.fill")
                            .font(.caption2)
                            .foregroundStyle(.yellow)
                    }
                    Text(FechaCorta.texto(mensaje.fecha))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(mensaje.asunto.isEmpty ? "(sin asunto)" : mensaje.asunto)
                    .font(mensaje.leido ? .callout : .callout.weight(.semibold))
                    .lineLimit(1)
                Text(mensaje.extracto)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                if mostrarCuenta {
                    Text(mensaje.cuenta)
                        .font(.caption2)
                        .foregroundStyle(ColorDeCuenta.color(colorDeCuenta))
                        .lineLimit(1)
                }
            }
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(mensaje.remitente), \(mensaje.asunto), \(FechaCorta.texto(mensaje.fecha))")
    }
}

/// Una sección con su título, para la barra lateral.
public struct SeccionDeBuzones: View {
    public var titulo: String
    public var contenido: AnyView

    public init(titulo: String, contenido: AnyView) {
        self.titulo = titulo
        self.contenido = contenido
    }

    public var body: some View {
        Section(titulo) {
            contenido
        }
    }
}

/// Un hueco vacío con una frase: el correo no es una lista de números, pero a veces está vacío.
public struct VistaVacia: View {
    public var simbolo: String
    public var titulo: String
    public var detalle: String

    public init(simbolo: String, titulo: String, detalle: String) {
        self.simbolo = simbolo
        self.titulo = titulo
        self.detalle = detalle
    }

    public var body: some View {
        ContentUnavailableView {
            Label(titulo, systemImage: simbolo)
        } description: {
            Text(detalle)
        }
    }
}
