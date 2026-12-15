// SPDX-License-Identifier: AGPL-3.0
// El aspecto de la app: el símbolo, el color y la clase de cada tipo de archivo, las filas de la lista, las tarjetas de la cuadrícula
// (con su miniatura) y piezas pequeñas que se repiten (el avatar de la cuenta, los avisos de abajo, la tarjeta de subidas).
//
// La organización es la de un Drive (filas de una línea con «⋯», cuadrícula de fichas y tarjetas, avisos abajo); los materiales, la
// letra, el color y los espacios son los del sistema: se adapta solo al modo claro y oscuro, al aumento de contraste, a reducir la
// transparencia y a los tamaños de letra.

import AteneaKit
import SwiftUI

/// Cómo se ve cada tipo de archivo: un símbolo de SF Symbols y un color que no es lo único que lo distingue (el símbolo cambia).
public enum TipoVisual {
    /// La clase de un archivo, para los filtros de la búsqueda.
    public enum Clase: String, CaseIterable, Identifiable, Sendable {
        case carpeta, pdf, documento, hoja, presentacion, imagen, video, audio, comprimido, codigo, otro

        public var id: String { rawValue }

        public var titulo: String {
            switch self {
            case .carpeta: return "Carpetas"
            case .pdf: return "PDF"
            case .documento: return "Documentos"
            case .hoja: return "Hojas de cálculo"
            case .presentacion: return "Presentaciones"
            case .imagen: return "Fotos e imágenes"
            case .video: return "Vídeos"
            case .audio: return "Audio"
            case .comprimido: return "Comprimidos"
            case .codigo: return "Código"
            case .otro: return "Otros"
            }
        }

        public var simbolo: String {
            switch self {
            case .carpeta: return "folder.fill"
            case .pdf: return "doc.richtext.fill"
            case .documento: return "doc.text.fill"
            case .hoja: return "tablecells.fill"
            case .presentacion: return "rectangle.on.rectangle.angled.fill"
            case .imagen: return "photo.fill"
            case .video: return "film.fill"
            case .audio: return "waveform"
            case .comprimido: return "doc.zipper"
            case .codigo: return "chevron.left.forwardslash.chevron.right"
            case .otro: return "doc.fill"
            }
        }

        public var color: Color {
            switch self {
            case .carpeta: return .accentColor
            case .pdf: return .red
            case .documento: return .blue
            case .hoja: return .green
            case .presentacion: return .orange
            case .imagen: return .pink
            case .video: return .purple
            case .audio: return .indigo
            case .comprimido: return .brown
            case .codigo: return .teal
            case .otro: return .gray
            }
        }
    }

    public static func clase(_ elemento: Elemento) -> Clase {
        elemento.esCarpeta ? .carpeta : clase(extension: elemento.extensionDelNombre)
    }

    public static func clase(extension ext: String) -> Clase {
        switch ext {
        case "pdf": return .pdf
        case "jpg", "jpeg", "png", "heic", "heif", "gif", "webp", "tiff", "bmp", "svg": return .imagen
        case "mov", "mp4", "m4v", "avi", "mkv", "webm": return .video
        case "mp3", "m4a", "wav", "aac", "flac", "ogg", "opus": return .audio
        case "zip", "gz", "tar", "7z", "rar": return .comprimido
        case "txt", "md", "rtf", "doc", "docx", "odt", "pages", "log": return .documento
        case "xls", "xlsx", "ods", "numbers", "csv": return .hoja
        case "ppt", "pptx", "odp", "key": return .presentacion
        case "swift", "js", "mjs", "ts", "py", "json", "html", "css", "sh", "c", "h", "rs", "go": return .codigo
        default: return .otro
        }
    }

    public static func simbolo(_ elemento: Elemento) -> String {
        if elemento.esCarpeta { return "folder.fill" }
        return simbolo(extension: elemento.extensionDelNombre)
    }

    public static func simbolo(extension ext: String) -> String {
        switch ext {
        case "txt", "md", "rtf", "log": return "doc.plaintext.fill"
        case "csv": return "tablecells.fill"
        default: return clase(extension: ext).simbolo
        }
    }

    public static func color(_ elemento: Elemento) -> Color {
        clase(elemento).color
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

/// El icono de un elemento con su color, y el sello de «sin conexión» si está guardado en el aparato.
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
            .font(.system(size: tamano * 0.78))
            .symbolRenderingMode(.hierarchical)
            .foregroundStyle(TipoVisual.color(elemento))
            .frame(width: tamano, height: tamano)
            .overlay(alignment: .bottomTrailing) {
                if marcado {
                    Image(systemName: "arrow.down.circle.fill")
                        .font(.system(size: tamano * 0.4))
                        .foregroundStyle(.white, Color.green)
                        .background(Circle().fill(Color(.systemBackground)).padding(-1.5))
                        .offset(x: tamano * 0.12, y: tamano * 0.08)
                        .accessibilityHidden(true)
                }
            }
            .accessibilityHidden(true)
    }
}

/// Lo que se dice debajo del nombre: «2 dic · 30 MB» (o dónde está, en las búsquedas y los recientes).
enum DetalleDeElemento {
    static func texto(_ elemento: Elemento, mostrarCarpeta: Bool) -> String {
        var partes: [String] = []
        if mostrarCarpeta { partes.append(RutaArchivos.titulo(elemento.carpeta)) }
        if let fecha = elemento.fecha { partes.append(FechaCorta.texto(fecha)) }
        if !elemento.esCarpeta, let tamano = elemento.tamano { partes.append(Tamano.texto(tamano)) }
        return partes.joined(separator: " · ")
    }
}

/// Una fila de la lista: el icono, el nombre y debajo «2 dic · 30 MB», con una estrella si está destacado y una flecha si se guarda
/// sin conexión. El «⋯» va fuera, al lado (`BotonDeMasAcciones`), para que sea su propio botón.
public struct FilaDeElemento: View {
    public var elemento: Elemento
    public var marcado: Bool
    public var favorito: Bool
    public var cargando: Bool
    /// En las búsquedas y en recientes se dice dónde está, que no es la carpeta que se mira.
    public var mostrarCarpeta: Bool

    @ScaledMetric(relativeTo: .body) private var lado: CGFloat = 30
    @Environment(\.dynamicTypeSize) private var tipoGrande

    public init(elemento: Elemento, marcado: Bool = false, favorito: Bool = false, cargando: Bool = false, mostrarCarpeta: Bool = false) {
        self.elemento = elemento
        self.marcado = marcado
        self.favorito = favorito
        self.cargando = cargando
        self.mostrarCarpeta = mostrarCarpeta
    }

    public var body: some View {
        HStack(spacing: 14) {
            IconoDeElemento(elemento: elemento, marcado: marcado, tamano: lado)
            VStack(alignment: .leading, spacing: 3) {
                Text(elemento.titulo)
                    .font(.body)
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                    .truncationMode(.middle)
                HStack(spacing: 5) {
                    if favorito {
                        Image(systemName: "star.fill")
                            .foregroundStyle(.orange)
                            .imageScale(.small)
                    }
                    if !detalle.isEmpty {
                        Text(detalle)
                            .monospacedDigit()
                            .lineLimit(tipoGrande.isAccessibilitySize ? 3 : 1)
                    }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                if let resumen = elemento.resumen, !resumen.isEmpty {
                    Text(resumen)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            if cargando {
                ProgressView()
                    .accessibilityLabel("Abriendo")
            }
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(etiqueta)
        .accessibilityAddTraits(.isButton)
    }

    private var detalle: String { DetalleDeElemento.texto(elemento, mostrarCarpeta: mostrarCarpeta) }

    var etiqueta: String {
        var partes = [elemento.titulo, TipoVisual.descripcion(elemento)]
        if !detalle.isEmpty { partes.append(detalle) }
        if marcado { partes.append("disponible sin conexión") }
        if favorito { partes.append("destacado") }
        return partes.joined(separator: ", ")
    }
}

/// El «⋯» de una fila o de una tarjeta: abre la hoja con todo lo que se puede hacer con el elemento.
public struct BotonDeMasAcciones: View {
    public var titulo: String
    public var accion: () -> Void

    public init(titulo: String, accion: @escaping () -> Void) {
        self.titulo = titulo
        self.accion = accion
    }

    public var body: some View {
        Button(action: accion) {
            Image(systemName: "ellipsis")
                .font(.body.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .tint(.secondary)
        .accessibilityLabel("Más acciones de \(titulo)")
        .help("Más acciones")
    }
}

/// Una ficha o una tarjeta de la cuadrícula: las carpetas, en una ficha de una línea; los archivos, en una tarjeta con su miniatura
/// (de verdad si el archivo está en el aparato) y el nombre debajo. El «⋯» lo pone quien la usa, encima, en la esquina de abajo.
public struct CeldaDeElemento: View {
    public var elemento: Elemento
    public var marcado: Bool
    public var favorito: Bool
    public var cargando: Bool
    public var seleccionado: Bool?
    /// Dónde está el archivo en el aparato, si está (lo marcado sin conexión o lo abierto): de ahí sale la miniatura.
    public var local: (@MainActor () async -> URL?)?

    @ScaledMetric(relativeTo: .body) private var altoDeMiniatura: CGFloat = 112
    @ScaledMetric(relativeTo: .body) private var lado: CGFloat = 22
    @Environment(\.colorSchemeContrast) private var contraste

    public init(
        elemento: Elemento, marcado: Bool = false, favorito: Bool = false, cargando: Bool = false, seleccionado: Bool? = nil,
        local: (@MainActor () async -> URL?)? = nil
    ) {
        self.elemento = elemento
        self.marcado = marcado
        self.favorito = favorito
        self.cargando = cargando
        self.seleccionado = seleccionado
        self.local = local
    }

    public var body: some View {
        Group {
            if elemento.esCarpeta { ficha } else { tarjeta }
        }
        .overlay {
            RoundedRectangle(cornerRadius: elemento.esCarpeta ? 12 : 16, style: .continuous)
                .strokeBorder(seleccionado == true ? Color.accentColor : Color(.separator).opacity(contraste == .increased ? 1 : 0.6),
                              lineWidth: seleccionado == true ? 2.5 : 1)
        }
        .overlay(alignment: elemento.esCarpeta ? .trailing : .topLeading) {
            if let seleccionado {
                Image(systemName: seleccionado ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(seleccionado ? Color.white : Color.secondary, seleccionado ? Color.accentColor : Color.clear)
                    .background(Circle().fill(.regularMaterial))
                    .padding(8)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(FilaDeElemento(elemento: elemento, marcado: marcado, favorito: favorito).etiqueta)
        .accessibilityAddTraits(seleccionado == true ? [.isButton, .isSelected] : .isButton)
    }

    private var ficha: some View {
        HStack(spacing: 10) {
            IconoDeElemento(elemento: elemento, tamano: lado)
            Text(elemento.titulo)
                .font(.subheadline.weight(.medium))
                .lineLimit(2)
                .truncationMode(.middle)
            Spacer(minLength: 0)
        }
        .padding(.leading, 12)
        .padding(.trailing, 34)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var tarjeta: some View {
        VStack(spacing: 0) {
            MiniaturaDeArchivo(elemento: elemento, local: local)
                .frame(height: altoDeMiniatura)
                .frame(maxWidth: .infinity)
                .clipShape(UnevenRoundedRectangle(topLeadingRadius: 12, bottomLeadingRadius: 6, bottomTrailingRadius: 6,
                                                  topTrailingRadius: 12, style: .continuous))
                .padding([.horizontal, .top], 6)
                .overlay {
                    if cargando { ProgressView().padding(10).background(.regularMaterial, in: Circle()) }
                }
                .overlay(alignment: .topTrailing) {
                    HStack(spacing: 4) {
                        if favorito { Image(systemName: "star.fill").foregroundStyle(.orange) }
                        if marcado { Image(systemName: "arrow.down.circle.fill").foregroundStyle(.green) }
                    }
                    .font(.caption)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 4)
                    .background(.regularMaterial, in: Capsule())
                    .padding(12)
                    .opacity(favorito || marcado ? 1 : 0)
                }
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(elemento.titulo)
                        .font(.subheadline.weight(.medium))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(DetalleDeElemento.texto(elemento, mostrarCarpeta: false))
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, 12)
            .padding(.trailing, 38)
            .frame(minHeight: 52)
        }
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}

/// El avatar de la cuenta: la inicial de la instalación en un círculo de un color que no cambia para la misma dirección.
public struct AvatarDeCuenta: View {
    public var texto: String
    public var tamano: CGFloat

    public init(texto: String, tamano: CGFloat = 32) {
        self.texto = texto
        self.tamano = tamano
    }

    private static let colores: [Color] = [.blue, .indigo, .purple, .teal, .green, .orange, .pink, .cyan]

    public var body: some View {
        Text(inicial)
            .font(.system(size: tamano * 0.46, weight: .semibold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: tamano, height: tamano)
            .background(color.gradient, in: Circle())
            .accessibilityHidden(true)
    }

    private var inicial: String {
        let limpio = texto.replacingOccurrences(of: "www.", with: "")
        return limpio.first.map { String($0).uppercased() } ?? "?"
    }

    private var color: Color {
        let suma = texto.unicodeScalars.reduce(UInt32(5381)) { ($0 &* 33) &+ $1.value }
        return Self.colores[Int(suma % UInt32(Self.colores.count))]
    }
}

/// Un aviso corto abajo (un error, una confirmación), en una cápsula de cristal.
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
        HStack(spacing: 10) {
            Image(systemName: esError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(esError ? Color.orange : Color.green)
                .accessibilityHidden(true)
            Text(texto)
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button(action: alCerrar) {
                Image(systemName: "xmark")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Cerrar el aviso")
        }
        .padding(.leading, 16)
        .padding(.vertical, 2)
        .glassEffect(.regular, in: .rect(cornerRadius: 22))
        .padding(.horizontal, 12)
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
        Label(texto, systemImage: "wifi.slash")
            .font(.footnote.weight(.medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .glassEffect(.regular, in: .capsule)
            .accessibilityElement(children: .combine)
    }

    private var texto: String {
        var partes = ["Sin conexión"]
        if let ultima { partes.append("copia de \(FechaCorta.texto(ultima))") }
        if pendientes > 0 { partes.append(pendientes == 1 ? "1 cambio por mandar" : "\(pendientes) cambios por mandar") }
        return partes.joined(separator: " · ")
    }
}

/// Una subida en la tarjeta de subidas: el icono del tipo, el nombre, la barra y lo que va.
public struct FilaDeSubida: View {
    public var subida: EstadoApp.SubidaEnCurso
    public var alCancelar: (() -> Void)?

    public init(subida: EstadoApp.SubidaEnCurso, alCancelar: (() -> Void)? = nil) {
        self.subida = subida
        self.alCancelar = alCancelar
    }

    public var body: some View {
        HStack(spacing: 12) {
            Image(systemName: simbolo)
                .font(.title3)
                .foregroundStyle(color)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(subida.nombre)
                    .font(.subheadline.weight(.medium))
                    .lineLimit(1)
                    .truncationMode(.middle)
                if subida.fase != .hecha {
                    ProgressView(value: subida.fraccion)
                        .tint(color)
                        .accessibilityHidden(true)
                }
                Text(detalle)
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            if let alCancelar, subida.fase != .hecha {
                Button(action: alCancelar) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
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

/// Un hueco vacío: el símbolo, una frase y, si la hay, la acción que lo llena.
public struct VistaVacia: View {
    public var simbolo: String
    public var titulo: String
    public var detalle: String
    public var accion: (titulo: String, simbolo: String, hacer: () -> Void)?

    public init(simbolo: String, titulo: String, detalle: String, accion: (titulo: String, simbolo: String, hacer: () -> Void)? = nil) {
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
                Button(action: accion.hacer) {
                    Label(accion.titulo, systemImage: accion.simbolo)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
            }
        }
    }
}
