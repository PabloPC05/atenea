// SPDX-License-Identifier: AGPL-3.0
// El aspecto de la app: el símbolo y el color de cada tipo de archivo, las filas y las celdas, y piezas pequeñas que se repiten.
//
// Todo con colores y fuentes del sistema: se adapta solo al modo claro y oscuro, al aumento de contraste y a los tamaños de letra.

import AteneaKit
import SwiftUI

/// Cómo se ve cada tipo de archivo: un símbolo de SF Symbols y un color que no es lo único que lo distingue (el símbolo cambia).
public enum TipoVisual {
    public static func simbolo(_ elemento: Elemento) -> String {
        if elemento.esCarpeta { return "folder.fill" }
        return simbolo(extension: elemento.extensionDelNombre)
    }

    public static func simbolo(extension ext: String) -> String {
        switch ext {
        case "pdf": return "doc.richtext.fill"
        case "jpg", "jpeg", "png", "heic", "heif", "gif", "webp", "tiff", "bmp", "svg": return "photo.fill"
        case "mov", "mp4", "m4v", "avi", "mkv", "webm": return "film.fill"
        case "mp3", "m4a", "wav", "aac", "flac", "ogg", "opus": return "waveform"
        case "zip", "gz", "tar", "7z", "rar": return "doc.zipper"
        case "txt", "md", "rtf", "csv", "log": return "doc.plaintext.fill"
        case "doc", "docx", "odt", "pages": return "doc.text.fill"
        case "xls", "xlsx", "ods", "numbers": return "tablecells.fill"
        case "ppt", "pptx", "odp", "key": return "rectangle.on.rectangle.angled.fill"
        case "swift", "js", "mjs", "ts", "py", "json", "html", "css", "sh", "c", "h", "rs", "go": return "chevron.left.forwardslash.chevron.right"
        default: return "doc.fill"
        }
    }

    public static func color(_ elemento: Elemento) -> Color {
        if elemento.esCarpeta { return .accentColor }
        switch elemento.extensionDelNombre {
        case "pdf": return .red
        case "jpg", "jpeg", "png", "heic", "heif", "gif", "webp", "tiff", "bmp", "svg": return .orange
        case "mov", "mp4", "m4v", "avi", "mkv", "webm": return .purple
        case "mp3", "m4a", "wav", "aac", "flac", "ogg", "opus": return .pink
        case "xls", "xlsx", "ods", "numbers", "csv": return .green
        case "doc", "docx", "odt", "pages": return .blue
        case "zip", "gz", "tar", "7z", "rar": return .brown
        default: return .secondary
        }
    }

    /// Lo que dice VoiceOver del tipo.
    public static func descripcion(_ elemento: Elemento) -> String {
        if elemento.esCarpeta { return "carpeta" }
        let ext = elemento.extensionDelNombre
        return ext.isEmpty ? "archivo" : "archivo \(ext.uppercased())"
    }
}

/// Las fechas como se leen en una lista: la hora si es de hoy, el día si es de este año y si no, la fecha entera.
public enum FechaCorta {
    public static func texto(_ fecha: Date?, ahora: Date = Date()) -> String {
        guard let fecha else { return "" }
        let calendario = Calendar.current
        if calendario.isDate(fecha, inSameDayAs: ahora) {
            return fecha.formatted(date: .omitted, time: .shortened)
        }
        if calendario.component(.year, from: fecha) == calendario.component(.year, from: ahora) {
            return fecha.formatted(.dateTime.day().month(.abbreviated))
        }
        return fecha.formatted(date: .numeric, time: .omitted)
    }

    public static func larga(_ fecha: Date?) -> String {
        guard let fecha else { return "" }
        return fecha.formatted(date: .long, time: .shortened)
    }
}

/// El icono de un elemento, con su color y el sello de «sin conexión» si está guardado en el aparato.
public struct IconoDeElemento: View {
    public var elemento: Elemento
    public var marcado: Bool
    public var tamano: CGFloat

    public init(elemento: Elemento, marcado: Bool = false, tamano: CGFloat = 28) {
        self.elemento = elemento
        self.marcado = marcado
        self.tamano = tamano
    }

    public var body: some View {
        Image(systemName: TipoVisual.simbolo(elemento))
            .font(.system(size: tamano * 0.8))
            .foregroundStyle(TipoVisual.color(elemento))
            .frame(width: tamano, height: tamano)
            .overlay(alignment: .bottomTrailing) {
                if marcado {
                    Image(systemName: "arrow.down.circle.fill")
                        .font(.system(size: tamano * 0.38))
                        .foregroundStyle(.white, Color.green)
                        .offset(x: tamano * 0.12, y: tamano * 0.08)
                        .accessibilityHidden(true)
                }
            }
            .accessibilityHidden(true)
    }
}

/// Una fila de la lista: el icono, el nombre y debajo el tamaño y la fecha (o la carpeta, en búsquedas y recientes).
public struct FilaDeElemento: View {
    public var elemento: Elemento
    public var marcado: Bool
    public var favorito: Bool
    public var cargando: Bool
    /// En las búsquedas y en recientes se dice dónde está, que no es la carpeta que se mira.
    public var mostrarCarpeta: Bool

    public init(elemento: Elemento, marcado: Bool = false, favorito: Bool = false, cargando: Bool = false, mostrarCarpeta: Bool = false) {
        self.elemento = elemento
        self.marcado = marcado
        self.favorito = favorito
        self.cargando = cargando
        self.mostrarCarpeta = mostrarCarpeta
    }

    public var body: some View {
        HStack(spacing: 12) {
            IconoDeElemento(elemento: elemento, marcado: marcado)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(elemento.titulo)
                        .font(.body)
                        .lineLimit(2)
                    if favorito {
                        Image(systemName: "star.fill")
                            .font(.caption)
                            .foregroundStyle(.yellow)
                            .accessibilityHidden(true)
                    }
                }
                Text(detalle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                if let resumen = elemento.resumen, !resumen.isEmpty {
                    Text(resumen)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 4)
            if cargando {
                ProgressView()
                    .accessibilityLabel("Abriendo")
            } else if elemento.esCarpeta {
                Image(systemName: "chevron.forward")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(etiqueta)
        .accessibilityAddTraits(.isButton)
    }

    private var detalle: String {
        var partes: [String] = []
        if mostrarCarpeta { partes.append(RutaArchivos.titulo(elemento.carpeta)) }
        if !elemento.esCarpeta, let tamano = elemento.tamano { partes.append(Tamano.texto(tamano)) }
        if let fecha = elemento.fecha { partes.append(FechaCorta.texto(fecha)) }
        return partes.joined(separator: " · ")
    }

    var etiqueta: String {
        var partes = [elemento.titulo, TipoVisual.descripcion(elemento)]
        if !detalle.isEmpty { partes.append(detalle) }
        if marcado { partes.append("disponible sin conexión") }
        if favorito { partes.append("favorito") }
        return partes.joined(separator: ", ")
    }
}

/// Una celda de la cuadrícula: el icono grande y el nombre debajo.
public struct CeldaDeElemento: View {
    public var elemento: Elemento
    public var marcado: Bool
    public var favorito: Bool
    public var cargando: Bool

    @ScaledMetric(relativeTo: .body) private var lado: CGFloat = 56

    public init(elemento: Elemento, marcado: Bool = false, favorito: Bool = false, cargando: Bool = false) {
        self.elemento = elemento
        self.marcado = marcado
        self.favorito = favorito
        self.cargando = cargando
    }

    public var body: some View {
        VStack(spacing: 6) {
            ZStack {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Color(.secondarySystemGroupedBackground))
                IconoDeElemento(elemento: elemento, marcado: marcado, tamano: lado)
                if cargando { ProgressView() }
            }
            .frame(height: lado * 1.5)
            .overlay(alignment: .topTrailing) {
                if favorito {
                    Image(systemName: "star.fill")
                        .font(.caption)
                        .foregroundStyle(.yellow)
                        .padding(6)
                }
            }
            Text(elemento.titulo)
                .font(.footnote)
                .multilineTextAlignment(.center)
                .lineLimit(2)
            if !elemento.esCarpeta {
                Text(Tamano.texto(elemento.tamano))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(FilaDeElemento(elemento: elemento, marcado: marcado, favorito: favorito).etiqueta)
        .accessibilityAddTraits(.isButton)
    }
}

/// Un aviso corto (un error, una confirmación).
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
                .accessibilityHidden(true)
            Text(texto)
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button(action: alCerrar) {
                Image(systemName: "xmark")
                    .frame(minWidth: 44, minHeight: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cerrar el aviso")
        }
        .padding(.leading, 12)
        .padding(.vertical, 2)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal, 8)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(esError ? "Aviso de error: \(texto)" : texto)
    }
}

/// El aviso de que se está usando la copia del aparato.
public struct BandaSinConexion: View {
    public var ultima: Date?
    public var pendientes: Int

    public init(ultima: Date? = nil, pendientes: Int = 0) {
        self.ultima = ultima
        self.pendientes = pendientes
    }

    public var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "wifi.slash")
                .accessibilityHidden(true)
            Text(texto)
                .font(.caption)
        }
        .foregroundStyle(.secondary)
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var texto: String {
        var partes = ["Sin conexión"]
        if let ultima { partes.append("copia de \(FechaCorta.texto(ultima))") }
        if pendientes > 0 { partes.append(pendientes == 1 ? "1 cambio por mandar" : "\(pendientes) cambios por mandar") }
        return partes.joined(separator: " · ")
    }
}

/// Una subida en la banda: el nombre, la barra y lo que va.
public struct FilaDeSubida: View {
    public var subida: EstadoApp.SubidaEnCurso
    public var alCancelar: (() -> Void)?

    public init(subida: EstadoApp.SubidaEnCurso, alCancelar: (() -> Void)? = nil) {
        self.subida = subida
        self.alCancelar = alCancelar
    }

    public var body: some View {
        HStack(spacing: 10) {
            Image(systemName: simbolo)
                .foregroundStyle(color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(subida.nombre)
                    .font(.callout)
                    .lineLimit(1)
                ProgressView(value: subida.fraccion)
                    .tint(color)
                    .accessibilityHidden(true)
                Text(detalle)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            if let alCancelar, subida.fase != .hecha {
                Button(action: alCancelar) {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.secondary)
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Cancelar la subida de \(subida.nombre)")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Subida de \(subida.nombre)")
        .accessibilityValue(detalle)
    }

    private var simbolo: String {
        switch subida.fase {
        case .hecha: return "checkmark.circle.fill"
        case .fallida: return "exclamationmark.triangle.fill"
        case .enPausa: return "pause.circle.fill"
        default: return "arrow.up.circle.fill"
        }
    }

    private var color: Color {
        switch subida.fase {
        case .hecha: return .green
        case .fallida: return .orange
        case .enPausa: return .secondary
        default: return .accentColor
        }
    }

    var detalle: String {
        let cuanto = "\(Tamano.texto(subida.enviados)) de \(Tamano.texto(subida.total))"
        switch subida.fase {
        case .esperando: return "En la cola · \(cuanto)"
        case .subiendo: return "Subiendo a \(RutaArchivos.titulo(subida.carpeta)) · \(cuanto)"
        case .enPausa: return "En pausa: sigue al volver la conexión · \(cuanto)"
        case .hecha: return "Subido a \(RutaArchivos.titulo(subida.carpeta))"
        case let .fallida(motivo): return "No se ha podido: \(motivo)"
        }
    }
}

/// Un hueco vacío con una frase.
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
