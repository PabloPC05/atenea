// SPDX-License-Identifier: AGPL-3.0
// La navegación de la app de Archivos en el Mac: qué sección se ve, en qué carpeta de «Mi unidad» se está (con su historial) y
// qué elemento está elegido para el detalle. Es lógica sin vistas, para poder probarla sin abrir ventanas.

import AteneaKit
import Foundation
import Observation

/// Las secciones de la barra lateral.
public enum SeccionMac: String, CaseIterable, Identifiable, Hashable, Sendable {
    case miUnidad
    case recientes
    case destacados
    case compartidos
    case papelera

    public var id: String { rawValue }

    public var titulo: String {
        switch self {
        case .miUnidad: return "Mi unidad"
        case .recientes: return "Recientes"
        case .destacados: return "Destacados"
        case .compartidos: return "Compartidos"
        case .papelera: return "Papelera"
        }
    }

    public var simbolo: String {
        switch self {
        case .miUnidad: return "folder"
        case .recientes: return "clock"
        case .destacados: return "star"
        case .compartidos: return "link"
        case .papelera: return "trash"
        }
    }
}

/// Lo que hay que pintar en la columna del navegador: un estado vacío, cargando, un error del servidor o la lista.
public enum EstadoDeListaMac: Equatable, Sendable {
    case sinEmparejar
    case cargando
    case vacio
    case error(String)
    case conElementos
}

/// El navegador del Mac: sección, carpeta actual con historial (atrás, adelante y subir) y selección.
@MainActor
@Observable
public final class NavegadorMac {
    public var seccion: SeccionMac = .miUnidad
    public var ruta: String = ""
    public var seleccion: String?

    private var historial: [String] = [""]
    private var posicion = 0

    public init() {}

    /// Las carpetas desde la raíz hasta la actual, para las migas de pan: `["", "Documentos", "Documentos/2026"]`.
    public var camino: [String] { RutaArchivos.camino(ruta) }

    /// El nombre de la carpeta actual («Mi unidad» en la raíz).
    public var titulo: String { RutaArchivos.titulo(ruta) }

    public var puedeVolver: Bool { posicion > 0 }
    public var puedeAvanzar: Bool { posicion < historial.count - 1 }
    public var puedeSubir: Bool { !ruta.isEmpty }

    /// Va a una carpeta. Si es la misma, no toca el historial (salvo que se pida reiniciarlo).
    public func irA(_ carpeta: String, reiniciarSiIgual: Bool = false) {
        let limpia = RutaArchivos.limpiar(carpeta)
        if limpia == ruta {
            if reiniciarSiIgual {
                historial = [limpia]
                posicion = 0
            }
            return
        }
        if posicion + 1 < historial.count {
            historial.removeSubrange((posicion + 1)...)
        }
        historial.append(limpia)
        posicion = historial.count - 1
        ruta = limpia
        seleccion = nil
    }

    /// Entra en una subcarpeta (lo mismo que `irA`).
    public func entrar(_ carpeta: String) {
        irA(carpeta)
    }

    public func volver() {
        guard puedeVolver else { return }
        posicion -= 1
        ruta = historial[posicion]
        seleccion = nil
    }

    public func avanzar() {
        guard puedeAvanzar else { return }
        posicion += 1
        ruta = historial[posicion]
        seleccion = nil
    }

    /// Sube a la carpeta de la que cuelga la actual. En la raíz no hace nada.
    public func subir() {
        guard puedeSubir else { return }
        irA(RutaArchivos.padre(ruta))
    }

    /// Cambia de sección en la barra lateral y limpia la selección (el elemento elegido era de la lista anterior).
    public func mostrar(_ nueva: SeccionMac) {
        seccion = nueva
        seleccion = nil
    }

    /// «Abrir» un elemento: una carpeta lleva a «Mi unidad» y entra en ella; un archivo solo se queda elegido para el detalle.
    public func abrir(_ elemento: Elemento) {
        if elemento.esCarpeta {
            seleccion = nil
            if seccion != .miUnidad {
                seccion = .miUnidad
                irA(elemento.ruta, reiniciarSiIgual: true)
            } else {
                irA(elemento.ruta)
            }
        } else {
            seleccion = elemento.id
        }
    }

    /// Los elementos que se ven en la sección actual, en el orden de la app (carpetas primero y luego por nombre).
    public func elementos(en estado: EstadoApp) -> [Elemento] {
        switch seccion {
        case .miUnidad:
            return estado.contenido(de: ruta).sorted(by: EstadoApp.orden)
        case .recientes:
            return Self.unicos(estado.recientes)
        case .destacados:
            return Self.unicos(estado.favoritos)
        case .compartidos, .papelera:
            return []
        }
    }

    /// El elemento elegido, si sigue en la lista que se está viendo.
    public func seleccionado(en estado: EstadoApp) -> Elemento? {
        guard let seleccion else { return nil }
        return elementos(en: estado).first { $0.id == seleccion }
    }

    /// En qué estado está la lista de la sección (para los estados vacíos, de carga y de error de las vistas).
    public func estadoDeLista(en estado: EstadoApp) -> EstadoDeListaMac {
        guard estado.emparejado else { return .sinEmparejar }
        switch seccion {
        case .miUnidad:
            let elementos = estado.contenido(de: ruta)
            if elementos.isEmpty && estado.cargandoCarpetas.contains(ruta) { return .cargando }
            if elementos.isEmpty, let aviso = estado.aviso, aviso.esError { return .error(aviso.texto) }
            return elementos.isEmpty ? .vacio : .conElementos
        case .recientes, .destacados:
            if elementos(en: estado).isEmpty, let aviso = estado.aviso, aviso.esError { return .error(aviso.texto) }
            return elementos(en: estado).isEmpty ? .vacio : .conElementos
        case .compartidos:
            if estado.enlaces.isEmpty {
                guard estado.puedeCompartir else { return .vacio }
                if let aviso = estado.aviso, aviso.esError { return .error(aviso.texto) }
                return .vacio
            }
            return .conElementos
        case .papelera:
            if estado.papelera.isEmpty {
                if let aviso = estado.aviso, aviso.esError { return .error(aviso.texto) }
                return .vacio
            }
            return .conElementos
        }
    }

    /// Una vez cada ruta, en el mismo orden (lo más reciente primero, que es como llegan).
    static func unicos(_ lista: [Elemento]) -> [Elemento] {
        var vistos: Set<String> = []
        return lista.filter { vistos.insert($0.ruta).inserted }
    }
}

/// Los datos que enseña la vista de detalle de un elemento, sacados de los modelos de AteneaKit y de Archivos.
public enum DatosDeDetalleMac {
    /// «Archivo PDF», «Carpeta»…
    public static func tipo(_ elemento: Elemento) -> String {
        let texto = TipoVisual.descripcion(elemento)
        return texto.prefix(1).uppercased() + texto.dropFirst()
    }

    /// La carpeta donde está, con «Mi unidad» para la raíz.
    public static func ubicacion(_ elemento: Elemento) -> String {
        RutaArchivos.titulo(elemento.carpeta)
    }

    /// El tamaño en cristiano, solo para archivos que lo traen.
    public static func tamano(_ elemento: Elemento) -> String? {
        guard !elemento.esCarpeta, let tamano = elemento.tamano else { return nil }
        return Tamano.texto(tamano)
    }

    /// La fecha de modificación, si la trae.
    public static func modificado(_ elemento: Elemento) -> String? {
        elemento.fecha.map { FechaCorta.larga($0) }
    }

    /// La cita del contrato ([doc: f_… · ruta]), con el ID que traiga el elemento o el que se haya consultado.
    public static func cita(_ elemento: Elemento, id: String? = nil) -> String? {
        if let cita = elemento.cita { return cita }
        guard let id = id ?? elemento.idDocumento, let documento = IdentificadorDocumento(id) else { return nil }
        return Referencia.documento(documento, ruta: elemento.ruta).cita
    }
}
