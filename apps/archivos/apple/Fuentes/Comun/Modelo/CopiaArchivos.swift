// SPDX-License-Identifier: AGPL-3.0
// La copia de Archivos en el aparato: lo que se ha visto de cada carpeta, lo marcado para usar sin conexión (con sus bytes), los
// recientes, los favoritos y por dónde va cada subida.

import AteneaKit
import Foundation

/// Lo que Archivos guarda en la copia local de AteneaKit y en su carpeta.
public struct CopiaArchivos: Sendable {
    /// Las colecciones, en un solo sitio para no equivocarse con los nombres.
    public enum Coleccion {
        /// Un listado por carpeta (el ID es la ruta de la carpeta; la raíz, `/`).
        public static let carpetas = "archivos.carpetas"
        /// Lo marcado para usar sin conexión (el ID es el `f_…`).
        public static let sinConexion = "archivos.sin-conexion"
        /// Lo abierto hace poco (el ID es el `f_…`; la fecha, cuándo se abrió).
        public static let recientes = "archivos.recientes"
        /// Los favoritos (`f:<id>` para un documento, `c:<ruta>` para una carpeta).
        public static let favoritos = "archivos.favoritos"
    }

    public let copia: CopiaLocal
    /// Dónde van los bytes: `SinConexion/<id>/<versión>/<nombre>`, `Abiertos/…` (caché) y `Subidas/<cambio>` (lo que espera para subir).
    public let carpeta: URL

    public init(copia: CopiaLocal, carpeta: URL) {
        self.copia = copia
        self.carpeta = carpeta
        for sub in ["SinConexion", "Abiertos", "Subidas"] {
            try? FileManager.default.createDirectory(at: carpeta.appendingPathComponent(sub, isDirectory: true), withIntermediateDirectories: true)
        }
    }

    /// Abre la copia en una carpeta (la de la app: `Application Support/Atenea/Archivos`).
    public static func abrir(en carpeta: URL) throws -> CopiaArchivos {
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        return CopiaArchivos(copia: try CopiaLocal(ruta: carpeta.appendingPathComponent("archivos.sqlite").path), carpeta: carpeta)
    }

    /// Lo mismo, sin que la app se caiga si no se puede escribir ahí: se usa una temporal.
    public static func abrirOtraVez(en carpeta: URL) -> CopiaArchivos {
        if let copia = try? abrir(en: carpeta) { return copia }
        return temporal()
    }

    /// Una copia en una carpeta temporal (las pruebas, las vistas previas).
    public static func temporal() -> CopiaArchivos {
        let carpeta = FileManager.default.temporaryDirectory.appendingPathComponent("atenea-archivos-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        let copia = (try? CopiaLocal(ruta: carpeta.appendingPathComponent("archivos.sqlite").path)) ?? (try! CopiaLocal(temporal: "archivos"))
        return CopiaArchivos(copia: copia, carpeta: carpeta)
    }

    // MARK: - Las carpetas

    static func claveDeCarpeta(_ carpeta: String) -> String {
        "/" + RutaArchivos.limpiar(carpeta)
    }

    /// Guarda el listado de una carpeta tal como lo dio el servidor (el servidor manda: lo nuevo pisa lo viejo).
    public func guardarCarpeta(_ pagina: PaginaDeCarpeta, fecha: Date = Date()) async throws {
        try await copia.guardar(pagina, coleccion: Coleccion.carpetas, id: Self.claveDeCarpeta(pagina.carpeta), fecha: fecha)
    }

    /// El listado guardado de una carpeta, si se ha visto alguna vez.
    public func carpetaGuardada(_ carpeta: String) async throws -> PaginaDeCarpeta? {
        try await copia.leer(PaginaDeCarpeta.self, coleccion: Coleccion.carpetas, id: Self.claveDeCarpeta(carpeta))
    }

    /// Cambia el listado guardado (lo que se hace sin conexión: que la copia diga lo mismo que la pantalla).
    public func cambiarCarpeta(_ carpeta: String, _ cambio: @Sendable (inout PaginaDeCarpeta) -> Void) async throws {
        var pagina = try await carpetaGuardada(carpeta) ?? PaginaDeCarpeta(carpeta: RutaArchivos.limpiar(carpeta), elementos: [])
        cambio(&pagina)
        pagina.total = pagina.elementos.count
        try await guardarCarpeta(pagina)
    }

    /// Todo lo que se ha visto, para buscar sin conexión.
    public func todasLasCarpetas() async throws -> [PaginaDeCarpeta] {
        try await copia.leerTodos(PaginaDeCarpeta.self, coleccion: Coleccion.carpetas, limite: 5000)
    }

    // MARK: - Sin conexión

    /// Lo que se guarda de un documento marcado: el elemento y dónde están sus bytes (relativo a la carpeta de la copia).
    public struct Guardado: Hashable, Sendable, Codable {
        public var elemento: Elemento
        public var archivo: String
        public var guardado: Date
    }

    /// Marca un documento para usarlo sin conexión: se queda con sus bytes (ya bajados a `temporal`).
    ///
    /// La versión nueva se guarda en su propia carpeta y no se borra la anterior hasta que la copia local la apunta: si falla
    /// la descarga, el movimiento o la escritura, lo que ya estaba guardado sigue abriéndose.
    public func guardarSinConexion(_ elemento: Elemento, id: String, desde temporal: URL) async throws -> URL {
        let idCarpeta = carpeta.appendingPathComponent("SinConexion/\(id)", isDirectory: true)
        let version = UUID().uuidString
        let versionCarpeta = idCarpeta.appendingPathComponent(version, isDirectory: true)
        let destino = versionCarpeta.appendingPathComponent(Self.nombreSeguro(elemento.titulo))
        do {
            try FileManager.default.createDirectory(at: versionCarpeta, withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: temporal, to: destino)
        } catch {
            try? FileManager.default.removeItem(at: versionCarpeta)
            throw error
        }
        var marcado = elemento
        marcado.idDocumento = id
        let relativo = "SinConexion/\(id)/\(version)/\(destino.lastPathComponent)"
        do {
            try await copia.guardar(Guardado(elemento: marcado, archivo: relativo, guardado: Date()), coleccion: Coleccion.sinConexion, id: id, fecha: Date())
        } catch {
            try? FileManager.default.removeItem(at: versionCarpeta)
            throw error
        }
        if let anteriores = try? FileManager.default.contentsOfDirectory(at: idCarpeta, includingPropertiesForKeys: nil) {
            for anterior in anteriores where anterior.lastPathComponent != version {
                try? FileManager.default.removeItem(at: anterior)
            }
        }
        return destino
    }

    /// El archivo local de un documento marcado, si está.
    public func archivoSinConexion(_ id: String) async throws -> URL? {
        guard let guardado = try await copia.leer(Guardado.self, coleccion: Coleccion.sinConexion, id: id),
              (try await copia.elemento(Coleccion.sinConexion, id: id))?.borrado == false
        else { return nil }
        let url = carpeta.appendingPathComponent(guardado.archivo)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    public func marcadosSinConexion() async throws -> [Guardado] {
        try await copia.leerTodos(Guardado.self, coleccion: Coleccion.sinConexion, limite: 5000)
    }

    /// Deja de guardar un documento sin conexión (y borra sus bytes).
    public func quitarSinConexion(_ id: String) async throws {
        try await copia.marcarBorrado(Coleccion.sinConexion, ids: [id])
        try? FileManager.default.removeItem(at: carpeta.appendingPathComponent("SinConexion/\(id)", isDirectory: true))
    }

    /// Apunta dónde está ahora un documento marcado (si se ha movido o renombrado), sin volver a bajarlo.
    public func actualizarSinConexion(_ id: String, elemento: Elemento) async throws {
        guard var guardado = try await copia.leer(Guardado.self, coleccion: Coleccion.sinConexion, id: id),
              (try await copia.elemento(Coleccion.sinConexion, id: id))?.borrado == false
        else { return }
        guardado.elemento.ruta = elemento.ruta
        guardado.elemento.titulo = elemento.titulo
        try await copia.guardar(guardado, coleccion: Coleccion.sinConexion, id: id, fecha: Date())
    }

    // MARK: - Lo abierto (caché)

    /// Dónde se deja un documento abierto (no marcado): una caché que el sistema puede vaciar.
    public func destinoDeAbierto(_ elemento: Elemento) -> URL {
        let clave = elemento.idDocumento ?? String(CopiaArchivos.hashEstable(elemento.ruta), radix: 36)
        return carpeta.appendingPathComponent("Abiertos/\(clave)", isDirectory: true)
            .appendingPathComponent(Self.nombreSeguro(elemento.titulo))
    }

    // MARK: - Recientes y favoritos

    public func apuntarReciente(_ elemento: Elemento, cuando: Date = Date()) async throws {
        let clave = elemento.idDocumento ?? "ruta:\(elemento.ruta)"
        try await copia.guardar(elemento, coleccion: Coleccion.recientes, id: clave, fecha: cuando)
    }

    public func recientes(limite: Int = 30) async throws -> [Elemento] {
        try await copia.leerTodos(Elemento.self, coleccion: Coleccion.recientes, limite: limite)
    }

    static func claveDeFavorito(_ elemento: Elemento) -> String {
        if !elemento.esCarpeta, let id = elemento.idDocumento { return "f:\(id)" }
        return "c:\(elemento.ruta)"
    }

    public func ponerFavorito(_ elemento: Elemento, _ favorito: Bool) async throws {
        let clave = Self.claveDeFavorito(elemento)
        if favorito {
            try await copia.guardar(elemento, coleccion: Coleccion.favoritos, id: clave, fecha: Date())
        } else {
            try await copia.marcarBorrado(Coleccion.favoritos, ids: [clave])
        }
    }

    public func favoritos() async throws -> [Elemento] {
        try await copia.leerTodos(Elemento.self, coleccion: Coleccion.favoritos, limite: 1000)
    }

    /// Cambia un elemento allí donde esté guardado (recientes y favoritos) cuando se mueve o se renombra.
    public func seHaMovido(de anterior: Elemento, a nuevo: Elemento) async throws {
        for coleccion in [Coleccion.recientes, Coleccion.favoritos] {
            let claves = coleccion == Coleccion.favoritos
                ? [Self.claveDeFavorito(anterior)]
                : [anterior.idDocumento ?? "ruta:\(anterior.ruta)"]
            for clave in claves {
                guard let guardado = try await copia.elemento(coleccion, id: clave), !guardado.borrado,
                      var viejo = try? CopiaLocal.decodificador.decode(Elemento.self, from: guardado.datos)
                else { continue }
                viejo.ruta = nuevo.ruta
                viejo.titulo = nuevo.titulo
                if coleccion == Coleccion.favoritos, viejo.esCarpeta {
                    try await copia.marcarBorrado(coleccion, ids: [clave])
                    try await copia.guardar(viejo, coleccion: coleccion, id: Self.claveDeFavorito(viejo), fecha: Date())
                } else {
                    try await copia.guardar(viejo, coleccion: coleccion, id: clave, fecha: guardado.fecha.addingTimeInterval(0.001))
                }
            }
        }
    }

    /// Quita de recientes y favoritos lo que se ha tirado a la papelera.
    public func seHaTirado(_ elemento: Elemento) async throws {
        try await copia.marcarBorrado(Coleccion.favoritos, ids: [Self.claveDeFavorito(elemento)])
        try await copia.marcarBorrado(Coleccion.recientes, ids: [elemento.idDocumento ?? "ruta:\(elemento.ruta)"])
    }

    // MARK: - Las subidas

    /// Dónde espera el archivo de una subida encolada.
    public func archivoDeSubida(_ cambio: String) -> URL {
        carpeta.appendingPathComponent("Subidas/\(cambio)")
    }

    /// Por dónde va una subida: la `s_…` del servidor y lo que ha confirmado que tiene.
    public struct EstadoDeSubida: Hashable, Sendable, Codable {
        public var subida: String
        public var recibidos: Int64
        /// Cuántas veces se ha empezado de cero (una subida caducada en el servidor): cambia las claves de idempotencia.
        public var vuelta: Int
    }

    public func estadoDeSubida(_ cambio: String) async throws -> EstadoDeSubida? {
        guard let texto = try await copia.estado("subida:\(cambio)") else { return nil }
        return try? JSONDecoder().decode(EstadoDeSubida.self, from: Data(texto.utf8))
    }

    public func ponerEstadoDeSubida(_ cambio: String, _ estado: EstadoDeSubida?) async throws {
        let texto = estado.flatMap { try? JSONEncoder().encode($0) }.map { String(decoding: $0, as: UTF8.self) } ?? ""
        try await copia.ponerEstado("subida:\(cambio)", texto)
    }

    // MARK: - Ayudas

    /// Un nombre que se puede usar en el disco del aparato (sin barras ni nada raro).
    static func nombreSeguro(_ nombre: String) -> String {
        let limpio = nombre.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        return limpio.isEmpty || limpio == "." || limpio == ".." ? "archivo" : limpio
    }

    /// FNV-1a de 64 bits: el mismo texto da el mismo número en todas las ejecuciones.
    static func hashEstable(_ texto: String) -> UInt64 {
        var valor: UInt64 = 14_695_981_039_346_656_037
        for byte in texto.utf8 {
            valor ^= UInt64(byte)
            valor = valor &* 1_099_511_628_211
        }
        return valor
    }
}
