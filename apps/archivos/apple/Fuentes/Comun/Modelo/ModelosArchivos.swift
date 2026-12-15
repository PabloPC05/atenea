// SPDX-License-Identifier: AGPL-3.0
// Lo que da la API de Archivos (`docs/API.md` del servidor), tal cual llega por la puerta.

import AteneaKit
import Foundation

/// Un archivo o una carpeta de un listado (`GET /archivos`), de una búsqueda (`GET /buscar`) o de `resolver`.
///
/// Las carpetas no tienen ID (lo dice el servidor: el contrato se lo da a los documentos). Un archivo recién llegado tampoco lo tiene
/// en el listado hasta que el escaneo lo ve: `id` es `nil` y, si hace falta (compartir, la cita, guardarlo sin conexión), se pide con
/// `GET /id?ruta=`, que lo registra.
public struct Elemento: Hashable, Sendable, Codable, Identifiable {
    public var idDocumento: String?
    public var tipo: String
    public var titulo: String
    public var ruta: String
    public var tamano: Int64?
    public var fecha: Date?
    public var rutaWeb: String?
    /// Lo que da la búsqueda: el trozo donde acertó (`""` si fue por el nombre) y en qué (`nombre` o `texto`).
    public var resumen: String?
    public var en: String?

    /// Para las listas: la ruta, que es única en la instalación (un archivo sin ID todavía también la tiene).
    public var id: String { ruta }

    public var esCarpeta: Bool { tipo == "carpeta" }

    /// La carpeta donde está (`""` es la raíz).
    public var carpeta: String { RutaArchivos.padre(ruta) }

    /// La extensión, en minúscula y sin el punto (`pdf`).
    public var extensionDelNombre: String { RutaArchivos.extensionDe(titulo) }

    public init(
        idDocumento: String? = nil,
        tipo: String = "archivo",
        titulo: String,
        ruta: String,
        tamano: Int64? = nil,
        fecha: Date? = nil,
        rutaWeb: String? = nil,
        resumen: String? = nil,
        en: String? = nil
    ) {
        self.idDocumento = idDocumento
        self.tipo = tipo
        self.titulo = titulo
        self.ruta = ruta
        self.tamano = tamano
        self.fecha = fecha
        self.rutaWeb = rutaWeb
        self.resumen = resumen
        self.en = en
    }

    enum CodingKeys: String, CodingKey {
        case idDocumento = "id"
        case tipo, titulo, ruta, tamano, fecha
        case rutaWeb = "ruta_web"
        case resumen, en
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        idDocumento = try c.decodeIfPresent(String.self, forKey: .idDocumento)
        tipo = try c.decodeIfPresent(String.self, forKey: .tipo) ?? "archivo"
        ruta = try c.decode(String.self, forKey: .ruta)
        titulo = try c.decodeIfPresent(String.self, forKey: .titulo) ?? RutaArchivos.nombre(ruta)
        tamano = try c.decodeIfPresent(Int64.self, forKey: .tamano)
        fecha = try? c.decodeIfPresent(Date.self, forKey: .fecha)
        rutaWeb = try c.decodeIfPresent(String.self, forKey: .rutaWeb)
        resumen = try c.decodeIfPresent(String.self, forKey: .resumen)
        en = try c.decodeIfPresent(String.self, forKey: .en)
    }

    /// La cita del contrato (§6) para pegarla en una nota de la memoria: `[doc: f_7k2m9xqa · Carpeta/archivo.pdf]`.
    public var cita: String? {
        guard let idDocumento, let id = IdentificadorDocumento(idDocumento) else { return nil }
        return Referencia.documento(id, ruta: ruta).cita
    }

    /// El mismo elemento en otro sitio (lo que se pinta al mover o renombrar sin esperar al servidor).
    public func movido(a carpeta: String, nombre: String? = nil) -> Elemento {
        var copia = self
        copia.titulo = nombre ?? titulo
        copia.ruta = RutaArchivos.unir(carpeta, copia.titulo)
        return copia
    }
}

/// Una página de una carpeta (`GET /archivos`).
public struct PaginaDeCarpeta: Hashable, Sendable, Codable {
    public var carpeta: String
    public var total: Int
    public var truncado: Bool
    public var elementos: [Elemento]
    /// El cursor opaco de la página siguiente (§5): se devuelve tal cual en `despues`.
    public var siguiente: String?

    public init(carpeta: String, total: Int? = nil, truncado: Bool = false, elementos: [Elemento], siguiente: String? = nil) {
        self.carpeta = carpeta
        self.total = total ?? elementos.count
        self.truncado = truncado
        self.elementos = elementos
        self.siguiente = siguiente
    }

    enum CodingKeys: String, CodingKey { case carpeta, total, truncado, elementos, siguiente }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        carpeta = try c.decodeIfPresent(String.self, forKey: .carpeta) ?? ""
        elementos = try c.decodeIfPresent([Elemento].self, forKey: .elementos) ?? []
        total = try c.decodeIfPresent(Int.self, forKey: .total) ?? elementos.count
        truncado = try c.decodeIfPresent(Bool.self, forKey: .truncado) ?? false
        siguiente = try c.decodeIfPresent(String.self, forKey: .siguiente)
    }
}

/// Lo que da la búsqueda de Archivos (§7, con los campos propios del servidor: `ruta`, `en`, `cita`).
public struct ResultadoDeBusqueda: Hashable, Sendable, Codable {
    public var total: Int
    public var resultados: [Elemento]
    public var siguiente: String?

    enum CodingKeys: String, CodingKey { case total, resultados, siguiente }

    public init(total: Int, resultados: [Elemento], siguiente: String? = nil) {
        self.total = total
        self.resultados = resultados
        self.siguiente = siguiente
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        resultados = try c.decodeIfPresent([Elemento].self, forKey: .resultados) ?? []
        total = try c.decodeIfPresent(Int.self, forKey: .total) ?? resultados.count
        siguiente = try c.decodeIfPresent(String.self, forKey: .siguiente)
    }
}

/// Un documento resuelto (`/resolver/<id>`, `/id?ruta=`, `/ruta?id=`), con su cita.
public struct Documento: Hashable, Sendable, Codable {
    public var id: String
    public var titulo: String
    public var ruta: String
    public var tamano: Int64?
    public var fecha: Date?
    public var sha256: String?
    public var enPapelera: Bool
    public var cita: String?

    enum CodingKeys: String, CodingKey {
        case id, titulo, ruta, tamano, fecha, sha256, cita
        case enPapelera = "en_papelera"
    }

    public init(id: String, titulo: String, ruta: String, tamano: Int64? = nil, fecha: Date? = nil, sha256: String? = nil, enPapelera: Bool = false, cita: String? = nil) {
        self.id = id
        self.titulo = titulo
        self.ruta = ruta
        self.tamano = tamano
        self.fecha = fecha
        self.sha256 = sha256
        self.enPapelera = enPapelera
        self.cita = cita
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        ruta = try c.decode(String.self, forKey: .ruta)
        titulo = try c.decodeIfPresent(String.self, forKey: .titulo) ?? RutaArchivos.nombre(ruta)
        tamano = try c.decodeIfPresent(Int64.self, forKey: .tamano)
        fecha = try? c.decodeIfPresent(Date.self, forKey: .fecha)
        sha256 = try c.decodeIfPresent(String.self, forKey: .sha256)
        enPapelera = try c.decodeIfPresent(Bool.self, forKey: .enPapelera) ?? false
        cita = try c.decodeIfPresent(String.self, forKey: .cita)
    }

    public var elemento: Elemento {
        Elemento(idDocumento: id, titulo: titulo, ruta: ruta, tamano: tamano, fecha: fecha)
    }
}

/// Un enlace para compartir (`/compartir`). El `token` y la `url` **solo** vienen al crearlo.
public struct Enlace: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var tipo: String
    public var documento: String?
    public var ruta: String?
    public var creado: Date?
    public var caduca: Date?
    public var usos: Int
    public var usosHechos: Int
    public var revocado: Date?
    public var vivo: Bool
    public var url: String?

    enum CodingKeys: String, CodingKey {
        case id, tipo, documento, ruta, creado, caduca, usos, revocado, vivo, url
        case usosHechos = "usos_hechos"
    }

    public init(id: String, tipo: String = "descarga", documento: String? = nil, ruta: String? = nil, creado: Date? = nil, caduca: Date? = nil, usos: Int = 1, usosHechos: Int = 0, revocado: Date? = nil, vivo: Bool = true, url: String? = nil) {
        self.id = id
        self.tipo = tipo
        self.documento = documento
        self.ruta = ruta
        self.creado = creado
        self.caduca = caduca
        self.usos = usos
        self.usosHechos = usosHechos
        self.revocado = revocado
        self.vivo = vivo
        self.url = url
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        tipo = try c.decodeIfPresent(String.self, forKey: .tipo) ?? "descarga"
        documento = try c.decodeIfPresent(String.self, forKey: .documento)
        ruta = try c.decodeIfPresent(String.self, forKey: .ruta)
        creado = try? c.decodeIfPresent(Date.self, forKey: .creado)
        caduca = try? c.decodeIfPresent(Date.self, forKey: .caduca)
        usos = try c.decodeIfPresent(Int.self, forKey: .usos) ?? 1
        usosHechos = try c.decodeIfPresent(Int.self, forKey: .usosHechos) ?? 0
        revocado = try? c.decodeIfPresent(Date.self, forKey: .revocado)
        vivo = try c.decodeIfPresent(Bool.self, forKey: .vivo) ?? true
        url = try c.decodeIfPresent(String.self, forKey: .url)
    }

    /// Lo que se le dice a la persona sobre el estado del enlace.
    public var estadoLegible: String {
        if revocado != nil { return "Revocado" }
        if usosHechos >= usos { return usos == 1 ? "Ya usado" : "Sin usos" }
        if let caduca, caduca <= Date() { return "Caducado" }
        return vivo ? "Activo" : "Sin validez"
    }
}

/// Lo que hay en la papelera (`GET /papelera`).
public struct ElementoDePapelera: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var ruta: String
    public var tipo: String
    public var nombre: String
    public var borrado: Date?
    public var caduca: Date?

    public init(id: String, ruta: String, tipo: String = "archivo", nombre: String? = nil, borrado: Date? = nil, caduca: Date? = nil) {
        self.id = id
        self.ruta = ruta
        self.tipo = tipo
        self.nombre = nombre ?? RutaArchivos.nombre(ruta)
        self.borrado = borrado
        self.caduca = caduca
    }

    enum CodingKeys: String, CodingKey { case id, ruta, tipo, nombre, borrado, caduca }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        ruta = try c.decode(String.self, forKey: .ruta)
        tipo = try c.decodeIfPresent(String.self, forKey: .tipo) ?? "archivo"
        nombre = try c.decodeIfPresent(String.self, forKey: .nombre) ?? RutaArchivos.nombre(ruta)
        borrado = try? c.decodeIfPresent(Date.self, forKey: .borrado)
        caduca = try? c.decodeIfPresent(Date.self, forKey: .caduca)
    }

    public var esCarpeta: Bool { tipo == "carpeta" }
}

/// Una página de una lista con cursor (`/papelera`, `/compartir`).
public struct PaginaDe<T: Codable & Sendable & Hashable>: Codable, Sendable, Hashable {
    public var total: Int
    public var elementos: [T]
    public var siguiente: String?

    enum CodingKeys: String, CodingKey { case total, elementos, siguiente }

    public init(total: Int, elementos: [T], siguiente: String? = nil) {
        self.total = total
        self.elementos = elementos
        self.siguiente = siguiente
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        elementos = try c.decodeIfPresent([T].self, forKey: .elementos) ?? []
        total = try c.decodeIfPresent(Int.self, forKey: .total) ?? elementos.count
        siguiente = try c.decodeIfPresent(String.self, forKey: .siguiente)
    }
}

/// Lo que contesta una operación que cambia algo (`/mover`, `/copiar`, `/papelera`, `/recuperar`, `/carpetas`, cerrar una subida).
public struct ResultadoDeOperacion: Hashable, Sendable, Codable {
    public var id: String?
    public var ruta: String
    public var de: String?
    public var tipo: String?
    public var tamano: Int64?

    public init(id: String? = nil, ruta: String, de: String? = nil, tipo: String? = nil, tamano: Int64? = nil) {
        self.id = id
        self.ruta = ruta
        self.de = de
        self.tipo = tipo
        self.tamano = tamano
    }
}

/// Una subida por trozos preparada (`POST /subidas`).
public struct SubidaPreparada: Hashable, Sendable, Codable {
    public var id: String
    public var carpeta: String
    public var nombre: String
    public var bytes: Int64?
    public var recibidos: Int64
}

/// Lo que contesta un trozo (`PUT /subidas/<id>/trozos`).
public struct TrozoRecibido: Hashable, Sendable, Codable {
    public var id: String
    public var recibidos: Int64
    public var bytes: Int64?
    public var completo: Bool?
}

/// Las rutas de los archivos, en un solo sitio: `Carpeta/sub/archivo.pdf`, sin barra al principio ni al final.
public enum RutaArchivos {
    public static func limpiar(_ ruta: String) -> String {
        ruta.split(separator: "/", omittingEmptySubsequences: true).joined(separator: "/")
    }

    public static func unir(_ carpeta: String, _ nombre: String) -> String {
        let limpia = limpiar(carpeta)
        return limpia.isEmpty ? nombre : "\(limpia)/\(nombre)"
    }

    public static func padre(_ ruta: String) -> String {
        let partes = limpiar(ruta).split(separator: "/")
        return partes.dropLast().joined(separator: "/")
    }

    public static func nombre(_ ruta: String) -> String {
        String(limpiar(ruta).split(separator: "/").last ?? "")
    }

    public static func extensionDe(_ nombre: String) -> String {
        guard let punto = nombre.lastIndex(of: "."), punto != nombre.startIndex else { return "" }
        return nombre[nombre.index(after: punto)...].lowercased()
    }

    /// Las carpetas desde la raíz hasta esta, para la barra de migas: `["", "A", "A/B"]`.
    public static func camino(_ carpeta: String) -> [String] {
        var salida = [""]
        var actual = ""
        for parte in limpiar(carpeta).split(separator: "/") {
            actual = actual.isEmpty ? String(parte) : "\(actual)/\(parte)"
            salida.append(actual)
        }
        return salida
    }

    /// Si `ruta` es `carpeta` o está dentro de ella.
    public static func estaDentro(_ ruta: String, de carpeta: String) -> Bool {
        let r = limpiar(ruta)
        let c = limpiar(carpeta)
        if c.isEmpty { return true }
        return r == c || r.hasPrefix(c + "/")
    }

    /// Un nombre vale si no está vacío, no es `.` ni `..` y no lleva barras (el servidor dice lo demás).
    public static func nombreValido(_ nombre: String) -> Bool {
        let limpio = nombre.trimmingCharacters(in: .whitespacesAndNewlines)
        return !limpio.isEmpty && limpio != "." && limpio != ".." && !limpio.contains("/") && !limpio.hasPrefix(".")
    }

    /// El nombre que se ve de una carpeta: la raíz es «Mi unidad» (como en un Drive; «Archivos» es el nombre de la app).
    public static func titulo(_ carpeta: String) -> String {
        let limpia = limpiar(carpeta)
        return limpia.isEmpty ? "Mi unidad" : nombre(limpia)
    }
}

/// Los tamaños como se leen: `18 KB`, `1,2 MB`.
public enum Tamano {
    public static func texto(_ bytes: Int64?) -> String {
        guard let bytes else { return "" }
        let formato = ByteCountFormatter()
        formato.countStyle = .file
        formato.allowedUnits = [.useBytes, .useKB, .useMB, .useGB, .useTB]
        return formato.string(fromByteCount: bytes)
    }
}
