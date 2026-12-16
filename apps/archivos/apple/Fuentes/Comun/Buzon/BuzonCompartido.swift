// SPDX-License-Identifier: AGPL-3.0
// El buzón entre la extensión de compartir y la app: lo que llega desde otra app se deja aquí y la app lo sube.
//
// La extensión no habla con la puerta: no tiene la clave del aparato (está en el Llavero de la app) ni tiempo para una subida larga.
// Deja una copia de cada archivo y una nota con su destino en la carpeta del grupo de apps; la app, al abrirse o al volver a primer
// plano, lo pasa a su cola de subidas (que sigue si se corta y no duplica). Este archivo lo compilan los dos destinos: no usa nada
// más de la app.

import Foundation

/// Lo que espera en el buzón: un archivo y dónde va.
public struct EntradaDelBuzon: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    /// El nombre con el que se subirá.
    public var nombre: String
    /// La carpeta de destino (`""` es la raíz).
    public var carpeta: String
    public var bytes: Int64
    public var creada: Date

    public init(id: String = UUID().uuidString.lowercased(), nombre: String, carpeta: String, bytes: Int64, creada: Date = Date()) {
        self.id = id
        self.nombre = nombre
        self.carpeta = carpeta
        self.bytes = bytes
        self.creada = creada
    }
}

/// El buzón: una carpeta con `<id>.json` (la nota) y `<id>.datos` (los bytes). La nota se escribe la última: una entrada sin nota
/// está a medias y no se recoge.
public struct BuzonCompartido: Sendable {
    /// El grupo de apps que comparten la app y la extensión.
    public static let grupo = "group.org.atenea.archivos"

    public let carpeta: URL

    public init(carpeta: URL) {
        self.carpeta = carpeta
    }

    /// El buzón del grupo de apps. Sin firma no hay grupo (`containerURL` da `nil`): entonces no hay buzón y la extensión lo dice.
    public static func delGrupo() -> BuzonCompartido? {
        guard let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: grupo) else { return nil }
        return BuzonCompartido(carpeta: base.appendingPathComponent("Buzon", isDirectory: true))
    }

    /// Deja un archivo en el buzón (lo **copia**: el original es de la otra app).
    @discardableResult
    public func dejar(_ origen: URL, nombre: String? = nil, carpeta destino: String) throws -> EntradaDelBuzon {
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        let valores = try? origen.resourceValues(forKeys: [.fileSizeKey])
        let nombreFinal = Self.limpiarNombre(nombre ?? origen.lastPathComponent)
        var entrada = EntradaDelBuzon(nombre: nombreFinal, carpeta: destino, bytes: Int64(valores?.fileSize ?? 0))
        let datos = carpeta.appendingPathComponent("\(entrada.id).datos")
        try? FileManager.default.removeItem(at: datos)
        try FileManager.default.copyItem(at: origen, to: datos)
        if entrada.bytes == 0 {
            entrada.bytes = Int64((try? datos.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        }
        try escribirNota(entrada)
        return entrada
    }

    /// Deja unos bytes en el buzón (un texto o una imagen que llegan sin archivo).
    @discardableResult
    public func dejar(datos: Data, nombre: String, carpeta destino: String) throws -> EntradaDelBuzon {
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        let entrada = EntradaDelBuzon(nombre: Self.limpiarNombre(nombre), carpeta: destino, bytes: Int64(datos.count))
        try datos.write(to: carpeta.appendingPathComponent("\(entrada.id).datos"), options: .atomic)
        try escribirNota(entrada)
        return entrada
    }

    /// Lo que hay esperando, del más viejo al más nuevo. Las entradas a medias (sin nota o sin bytes) no salen.
    public func pendientes() -> [EntradaDelBuzon] {
        guard let nombres = try? FileManager.default.contentsOfDirectory(atPath: carpeta.path) else { return [] }
        return nombres.filter { $0.hasSuffix(".json") }.compactMap { nombre in
            let nota = carpeta.appendingPathComponent(nombre)
            guard let datos = try? Data(contentsOf: nota),
                  let entrada = try? Self.decodificador.decode(EntradaDelBuzon.self, from: datos),
                  FileManager.default.fileExists(atPath: archivo(de: entrada).path)
            else { return nil }
            return entrada
        }
        .sorted { $0.creada < $1.creada }
    }

    /// Dónde están los bytes de una entrada.
    public func archivo(de entrada: EntradaDelBuzon) -> URL {
        carpeta.appendingPathComponent("\(entrada.id).datos")
    }

    /// La quita del buzón (ya está en la cola de la app).
    public func quitar(_ entrada: EntradaDelBuzon) {
        try? FileManager.default.removeItem(at: carpeta.appendingPathComponent("\(entrada.id).json"))
        try? FileManager.default.removeItem(at: archivo(de: entrada))
    }

    // MARK: - Las carpetas que la extensión ofrece

    /// La app apunta aquí las carpetas que conoce, para que la extensión pueda ofrecerlas sin hablar con la puerta.
    public func guardarCarpetasConocidas(_ carpetas: [String]) {
        try? FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        let unicas = Array(Set(carpetas)).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
        if let datos = try? JSONEncoder().encode(unicas) {
            try? datos.write(to: carpeta.appendingPathComponent("carpetas.lista"), options: .atomic)
        }
    }

    public func carpetasConocidas() -> [String] {
        guard let datos = try? Data(contentsOf: carpeta.appendingPathComponent("carpetas.lista")),
              let lista = try? JSONDecoder().decode([String].self, from: datos)
        else { return [] }
        return lista
    }

    // MARK: - Ayudas

    private func escribirNota(_ entrada: EntradaDelBuzon) throws {
        let datos = try Self.codificador.encode(entrada)
        try datos.write(to: carpeta.appendingPathComponent("\(entrada.id).json"), options: .atomic)
    }

    /// Un nombre que vale para el servidor: sin barras y sin empezar por punto (el servidor no lista los ocultos).
    public static func limpiarNombre(_ nombre: String) -> String {
        var limpio = nombre.replacingOccurrences(of: "/", with: "-").trimmingCharacters(in: .whitespacesAndNewlines)
        while limpio.hasPrefix(".") { limpio.removeFirst() }
        return limpio.isEmpty ? "Compartido" : limpio
    }

    static var codificador: JSONEncoder {
        let codificador = JSONEncoder()
        codificador.dateEncodingStrategy = .iso8601
        return codificador
    }

    static var decodificador: JSONDecoder {
        let decodificador = JSONDecoder()
        decodificador.dateDecodingStrategy = .iso8601
        return decodificador
    }
}
