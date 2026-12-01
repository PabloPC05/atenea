// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · la copia local (SQLite) que sigue al servidor y deja usar la app sin conexión (contrato §10).

import Foundation
import SQLite3

/// Un valor que va o viene de la base.
public enum ValorSQL: Hashable, Sendable {
    case nulo
    case entero(Int64)
    case real(Double)
    case texto(String)
    case datos(Data)
}

/// Un pelo por encima de SQLite: lo justo para la copia local, sin dependencias.
final class BasedeDatos: @unchecked Sendable {
    private var conexion: OpaquePointer?

    /// El `SQLITE_TRANSIENT` de la API C: SQLite se queda una copia del texto que le pasamos.
    private static let transitorio = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    init(ruta: String) throws {
        let resultado = sqlite3_open_v2(
            ruta,
            &conexion,
            SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
            nil
        )
        guard resultado == SQLITE_OK, conexion != nil else {
            let mensaje = conexion.map { String(cString: sqlite3_errmsg($0)) } ?? "sin conexión"
            sqlite3_close(conexion)
            conexion = nil
            throw ErrorCopiaLocal.sqlite(mensaje)
        }
        sqlite3_busy_timeout(conexion, 2000)
        try ejecutar("PRAGMA journal_mode = WAL")
        try ejecutar("PRAGMA foreign_keys = ON")
    }

    deinit {
        sqlite3_close(conexion)
    }

    /// Una orden sin resultados.
    func ejecutar(_ sql: String, _ parametros: [ValorSQL] = []) throws {
        let sentencia = try preparar(sql, parametros)
        defer { sqlite3_finalize(sentencia) }
        let resultado = sqlite3_step(sentencia)
        guard resultado == SQLITE_DONE || resultado == SQLITE_ROW else {
            throw ErrorCopiaLocal.sqlite(mensaje())
        }
    }

    /// Una orden con resultados: las filas, por nombre de columna.
    func filas(_ sql: String, _ parametros: [ValorSQL] = []) throws -> [[String: ValorSQL]] {
        let sentencia = try preparar(sql, parametros)
        defer { sqlite3_finalize(sentencia) }
        var salida: [[String: ValorSQL]] = []
        while true {
            let resultado = sqlite3_step(sentencia)
            if resultado == SQLITE_DONE { break }
            guard resultado == SQLITE_ROW else { throw ErrorCopiaLocal.sqlite(mensaje()) }
            var fila: [String: ValorSQL] = [:]
            for indice in 0 ..< sqlite3_column_count(sentencia) {
                let nombre = String(cString: sqlite3_column_name(sentencia, indice))
                fila[nombre] = valor(sentencia, indice)
            }
            salida.append(fila)
        }
        return salida
    }

    /// En una sola transacción, que o entra todo o no entra nada.
    func enTransaccion(_ hacer: () throws -> Void) throws {
        try ejecutar("BEGIN IMMEDIATE")
        do {
            try hacer()
            try ejecutar("COMMIT")
        } catch {
            try? ejecutar("ROLLBACK")
            throw error
        }
    }

    private func valor(_ sentencia: OpaquePointer?, _ indice: Int32) -> ValorSQL {
        switch sqlite3_column_type(sentencia, indice) {
        case SQLITE_INTEGER: return .entero(sqlite3_column_int64(sentencia, indice))
        case SQLITE_FLOAT: return .real(sqlite3_column_double(sentencia, indice))
        case SQLITE_TEXT: return .texto(String(cString: sqlite3_column_text(sentencia, indice)))
        case SQLITE_BLOB:
            let tamano = Int(sqlite3_column_bytes(sentencia, indice))
            guard let puntero = sqlite3_column_blob(sentencia, indice) else { return .datos(Data()) }
            return .datos(Data(bytes: puntero, count: tamano))
        default: return .nulo
        }
    }

    private func preparar(_ sql: String, _ parametros: [ValorSQL]) throws -> OpaquePointer? {
        var sentencia: OpaquePointer?
        guard sqlite3_prepare_v2(conexion, sql, -1, &sentencia, nil) == SQLITE_OK else {
            throw ErrorCopiaLocal.sqlite(mensaje())
        }
        for (indice, parametro) in parametros.enumerated() {
            let posicion = Int32(indice + 1)
            let resultado: Int32
            switch parametro {
            case .nulo:
                resultado = sqlite3_bind_null(sentencia, posicion)
            case let .entero(valor):
                resultado = sqlite3_bind_int64(sentencia, posicion, valor)
            case let .real(valor):
                resultado = sqlite3_bind_double(sentencia, posicion, valor)
            case let .texto(valor):
                resultado = sqlite3_bind_text(sentencia, posicion, valor, -1, Self.transitorio)
            case let .datos(valor):
                resultado = valor.withUnsafeBytes { bytes in
                    sqlite3_bind_blob(sentencia, posicion, bytes.baseAddress, Int32(bytes.count), Self.transitorio)
                }
            }
            guard resultado == SQLITE_OK else {
                sqlite3_finalize(sentencia)
                throw ErrorCopiaLocal.sqlite(mensaje())
            }
        }
        return sentencia
    }

    private func mensaje() -> String {
        conexion.map { String(cString: sqlite3_errmsg($0)) } ?? "sin conexión"
    }
}

/// Los fallos de la copia local.
public enum ErrorCopiaLocal: Error, Hashable, Sendable, LocalizedError {
    case sqlite(String)
    case JSON(String)
    case sinEspacio(String)

    public var errorDescription: String? {
        switch self {
        case let .sqlite(texto): return "la copia local ha fallado: \(texto)"
        case let .JSON(texto): return "lo guardado no se entiende: \(texto)"
        case let .sinEspacio(texto): return "no queda sitio para «\(texto)»"
        }
    }
}

/// Una cosa del servidor guardada en la copia local.
public struct ElementoLocal: Hashable, Sendable {
    /// Qué es, para agrupar: `mensajes`, `cuentas`, `carpetas`…
    public var coleccion: String
    /// El ID del servidor: el `c_…` de un correo, el `id` de una cuenta.
    public var id: String
    /// La fecha que da el servidor; manda ella cuando hay diferencias.
    public var fecha: Date
    /// Los datos, en JSON, tal cual los dio el servidor.
    public var datos: Data
    /// Si el servidor dice que ya no está.
    public var borrado: Bool

    public init(coleccion: String, id: String, fecha: Date, datos: Data, borrado: Bool = false) {
        self.coleccion = coleccion
        self.id = id
        self.fecha = fecha
        self.datos = datos
        self.borrado = borrado
    }
}

/// Un cambio hecho sin conexión, esperando a poder mandarse.
public struct CambioPendiente: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var coleccion: String
    public var accion: String
    public var datos: Data
    public var creado: Date

    public init(id: String = Idempotencia.nueva(), coleccion: String, accion: String, datos: Data, creado: Date = Date()) {
        self.id = id
        self.coleccion = coleccion
        self.accion = accion
        self.datos = datos
        self.creado = creado
    }
}

/// La copia local: todo lo que el servidor ha dado, para poder usar la app sin conexión.
///
/// Dos ideas del contrato mandan el diseño: **el servidor manda** si hay diferencias entre lo guardado y lo que llega, y la copia
/// **sigue** al servidor (no al revés): lo que se escribe sin conexión se queda en la cola y se manda al volver.
public actor CopiaLocal {
    private let base: BasedeDatos
    /// Si el archivo es solo para esta ejecución (las pruebas), se borra al soltar la copia.
    private let temporal: String?

    /// Abre (o crea) la copia en un archivo.
    public init(ruta: String) throws {
        base = try BasedeDatos(ruta: ruta)
        temporal = nil
        try Self.crearTablas(base)
    }

    /// Una copia en un archivo temporal que se borra sola: para las pruebas y para las vistas previas.
    public init(temporal nombre: String = "atenea") throws {
        let carpeta = FileManager.default.temporaryDirectory.appendingPathComponent("atenea-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        let ruta = carpeta.appendingPathComponent("\(nombre).sqlite").path
        base = try BasedeDatos(ruta: ruta)
        temporal = carpeta.path
        try Self.crearTablas(base)
    }

    deinit {
        if let temporal {
            try? FileManager.default.removeItem(atPath: temporal)
        }
    }

    private static func crearTablas(_ base: BasedeDatos) throws {
        try base.ejecutar("""
        CREATE TABLE IF NOT EXISTS elementos (
            coleccion TEXT NOT NULL,
            id TEXT NOT NULL,
            fecha INTEGER NOT NULL,
            datos BLOB NOT NULL,
            borrado INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (coleccion, id)
        )
        """)
        try base.ejecutar("CREATE INDEX IF NOT EXISTS elementos_fecha ON elementos (coleccion, fecha DESC)")
        try base.ejecutar("""
        CREATE TABLE IF NOT EXISTS estado (
            clave TEXT PRIMARY KEY,
            valor TEXT NOT NULL
        )
        """)
        try base.ejecutar("""
        CREATE TABLE IF NOT EXISTS pendientes (
            id TEXT PRIMARY KEY,
            coleccion TEXT NOT NULL,
            accion TEXT NOT NULL,
            datos BLOB NOT NULL,
            creado INTEGER NOT NULL
        )
        """)
    }

    // MARK: - Lo que sigue al servidor

    /// Guarda lo que ha dado el servidor. Si lo que llega es más nuevo (o es el mismo), se queda lo suyo.
    ///
    /// Devuelve cuántos elementos se han escrito, que es lo que cambia la pantalla.
    @discardableResult
    public func aplicar(_ elementos: [ElementoLocal]) throws -> Int {
        guard !elementos.isEmpty else { return 0 }
        var escritos = 0
        try base.enTransaccion {
            for elemento in elementos {
                let fecha = Int64(elemento.fecha.timeIntervalSince1970 * 1000)
                try base.ejecutar(
                    """
                    INSERT INTO elementos (coleccion, id, fecha, datos, borrado) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (coleccion, id) DO UPDATE SET
                        fecha = excluded.fecha, datos = excluded.datos, borrado = excluded.borrado
                    WHERE excluded.fecha >= elementos.fecha
                    """,
                    [
                        .texto(elemento.coleccion), .texto(elemento.id), .entero(fecha),
                        .datos(elemento.datos), .entero(elemento.borrado ? 1 : 0)
                    ]
                )
                escritos += 1
            }
        }
        return escritos
    }

    /// Los elementos de una colección, del más nuevo al más viejo.
    public func elementos(
        _ coleccion: String,
        limite: Int = 50,
        incluirBorrados: Bool = false
    ) throws -> [ElementoLocal] {
        var sql = "SELECT id, fecha, datos, borrado FROM elementos WHERE coleccion = ?"
        if !incluirBorrados { sql += " AND borrado = 0" }
        sql += " ORDER BY fecha DESC LIMIT ?"
        return try base.filas(sql, [.texto(coleccion), .entero(Int64(limite))]).compactMap { fila in
            guard case let .texto(id) = fila["id"] ?? .nulo,
                  case let .entero(fecha) = fila["fecha"] ?? .nulo,
                  case let .datos(datos) = fila["datos"] ?? .nulo
            else { return nil }
            let borrado: Bool
            if case let .entero(valor) = fila["borrado"] ?? .nulo { borrado = valor != 0 } else { borrado = false }
            return ElementoLocal(
                coleccion: coleccion,
                id: id,
                fecha: Date(timeIntervalSince1970: Double(fecha) / 1000),
                datos: datos,
                borrado: borrado
            )
        }
    }

    /// Un elemento suelto (borrado o no: quien pregunta ya sabe qué busca).
    public func elemento(_ coleccion: String, id: String) throws -> ElementoLocal? {
        let filas = try base.filas(
            "SELECT id, fecha, datos, borrado FROM elementos WHERE coleccion = ? AND id = ?",
            [.texto(coleccion), .texto(id)]
        )
        guard let fila = filas.first,
              case let .entero(fecha) = fila["fecha"] ?? .nulo,
              case let .datos(datos) = fila["datos"] ?? .nulo
        else { return nil }
        let borrado: Bool
        if case let .entero(valor) = fila["borrado"] ?? .nulo { borrado = valor != 0 } else { borrado = false }
        return ElementoLocal(
            coleccion: coleccion,
            id: id,
            fecha: Date(timeIntervalSince1970: Double(fecha) / 1000),
            datos: datos,
            borrado: borrado
        )
    }

    /// Cuántos hay en una colección, sin traerlos.
    public func cuantos(_ coleccion: String) throws -> Int {
        let filas = try base.filas(
            "SELECT COUNT(*) AS cuantos FROM elementos WHERE coleccion = ? AND borrado = 0",
            [.texto(coleccion)]
        )
        if case let .entero(cuantos) = filas.first?["cuantos"] ?? .nulo { return Int(cuantos) }
        return 0
    }

    /// Vacía una colección (cuando el servidor dice que lo de antes ya no está).
    public func vaciar(_ coleccion: String) throws {
        try base.ejecutar("DELETE FROM elementos WHERE coleccion = ?", [.texto(coleccion)])
    }

    /// Marca como borrado lo que el servidor ya no tiene, sin perder la fila hasta la siguiente pasada.
    public func marcarBorrado(_ coleccion: String, ids: [String]) throws {
        guard !ids.isEmpty else { return }
        try base.enTransaccion {
            for id in ids {
                try base.ejecutar(
                    "UPDATE elementos SET borrado = 1 WHERE coleccion = ? AND id = ?",
                    [.texto(coleccion), .texto(id)]
                )
            }
        }
    }

    // MARK: - Por dónde va la copia

    /// Un valor del estado: el cursor de la búsqueda, el último evento visto…
    public func estado(_ clave: String) throws -> String? {
        let filas = try base.filas("SELECT valor FROM estado WHERE clave = ?", [.texto(clave)])
        if case let .texto(valor) = filas.first?["valor"] ?? .nulo { return valor }
        return nil
    }

    /// Apunta por dónde va la copia.
    public func ponerEstado(_ clave: String, _ valor: String) throws {
        try base.ejecutar(
            "INSERT INTO estado (clave, valor) VALUES (?, ?) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor",
            [.texto(clave), .texto(valor)]
        )
    }

    // MARK: - Lo escrito sin conexión

    /// Apunta un cambio para mandarlo cuando vuelva la conexión.
    public func encolar(_ cambio: CambioPendiente) throws {
        try base.ejecutar(
            "INSERT OR REPLACE INTO pendientes (id, coleccion, accion, datos, creado) VALUES (?, ?, ?, ?, ?)",
            [
                .texto(cambio.id), .texto(cambio.coleccion), .texto(cambio.accion), .datos(cambio.datos),
                .entero(Int64(cambio.creado.timeIntervalSince1970 * 1000))
            ]
        )
    }

    /// Los cambios que esperan, del más viejo al más nuevo.
    public func pendientes(limite: Int = 100) throws -> [CambioPendiente] {
        try base.filas("SELECT * FROM pendientes ORDER BY creado ASC LIMIT ?", [.entero(Int64(limite))])
            .compactMap { fila in
                guard case let .texto(id) = fila["id"] ?? .nulo,
                      case let .texto(coleccion) = fila["coleccion"] ?? .nulo,
                      case let .texto(accion) = fila["accion"] ?? .nulo,
                      case let .datos(datos) = fila["datos"] ?? .nulo,
                      case let .entero(creado) = fila["creado"] ?? .nulo
                else { return nil }
                return CambioPendiente(
                    id: id,
                    coleccion: coleccion,
                    accion: accion,
                    datos: datos,
                    creado: Date(timeIntervalSince1970: Double(creado) / 1000)
                )
            }
    }

    /// Quita un cambio de la cola, hecho o descartado.
    public func quitarPendiente(_ id: String) throws {
        try base.ejecutar("DELETE FROM pendientes WHERE id = ?", [.texto(id)])
    }

    /// Cuántos cambios esperan (para el aviso de la app).
    public func cuantosPendientes() throws -> Int {
        let filas = try base.filas("SELECT COUNT(*) AS cuantos FROM pendientes")
        if case let .entero(cuantos) = filas.first?["cuantos"] ?? .nulo { return Int(cuantos) }
        return 0
    }
}

/// Atajos para guardar y leer modelos `Codable` en la copia local, sin repetir el JSON en cada app.
public extension CopiaLocal {
    func guardar<T: Encodable>(
        _ valor: T,
        coleccion: String,
        id: String,
        fecha: Date,
        borrado: Bool = false
    ) throws {
        let datos = try JSONEncoder().encode(valor)
        try aplicar([ElementoLocal(coleccion: coleccion, id: id, fecha: fecha, datos: datos, borrado: borrado)])
    }

    func leer<T: Decodable>(_ tipo: T.Type, coleccion: String, id: String) throws -> T? {
        guard let elemento = try elemento(coleccion, id: id) else { return nil }
        return try JSONDecoder().decode(T.self, from: elemento.datos)
    }

    func leerTodos<T: Decodable>(_ tipo: T.Type, coleccion: String, limite: Int = 200) throws -> [T] {
        try elementos(coleccion, limite: limite).compactMap { elemento in
            try? JSONDecoder().decode(T.self, from: elemento.datos)
        }
    }
}
