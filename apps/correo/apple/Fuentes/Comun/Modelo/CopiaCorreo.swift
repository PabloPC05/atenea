// SPDX-License-Identifier: AGPL-3.0
// La copia del correo en el aparato: la bandeja, los hilos y los mensajes que ya se han abierto, para poder leer sin conexión.

import AteneaKit
import Foundation

/// Lo que el correo guarda en la copia local (la de AteneaKit): la bandeja, las cuentas, los hilos y los mensajes abiertos.
///
/// El `c_` del contrato sale del `Message-ID`, así que el mismo correo puede estar en dos cuentas con el mismo ID. Las claves de
/// esta copia llevan la cuenta delante (`cuenta|id`) para que una no pise ni mezcle lo de la otra; al leer se sigue aceptando
/// una fila antigua guardada solo con el ID.
public struct CopiaCorreo: Sendable {
    /// Las colecciones, en un solo sitio para no equivocarse con los nombres.
    public enum Coleccion {
        public static let mensajes = "correo.mensajes"
        public static let completos = "correo.completos"
        public static let cuentas = "correo.cuentas"
        public static let hilos = "correo.hilos"
    }

    public let copia: CopiaLocal

    public init(copia: CopiaLocal) {
        self.copia = copia
    }

    /// Abre la copia del correo en una carpeta (la que da la app: `Application Support`).
    public static func abrir(en carpeta: URL) throws -> CopiaCorreo {
        try FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        return CopiaCorreo(copia: try CopiaLocal(ruta: carpeta.appendingPathComponent("correo.sqlite").path))
    }

    /// Lo mismo, pero sin que la app se caiga si no se puede escribir en la carpeta: se usa una temporal.
    public static func abrirOtraVez(en carpeta: URL) -> CopiaCorreo {
        if let copia = try? abrir(en: carpeta).copia {
            return CopiaCorreo(copia: copia)
        }
        let temporal = (try? CopiaLocal(temporal: "correo")) ?? (try! CopiaLocal(temporal: "correo"))
        return CopiaCorreo(copia: temporal)
    }

    // MARK: - Claves de la copia

    static func cuentaNormalizada(_ cuenta: String) -> String {
        cuenta.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// La clave con la que se guarda algo de una cuenta. El ID del modelo sigue siendo el `c_…` del servidor.
    static func clave(cuenta: String, id: String) -> String {
        let normalizada = cuentaNormalizada(cuenta)
        return normalizada.isEmpty ? id : "\(normalizada)|\(id)"
    }

    static func mismaCuenta(_ una: String, _ otra: String) -> Bool {
        cuentaNormalizada(una) == cuentaNormalizada(otra)
    }

    static func normalizarHilo(_ hilo: [MensajeDeHilo], cuenta: String) -> [MensajeDeHilo] {
        var vistos: Set<String> = []
        var salida: [MensajeDeHilo] = []
        for original in hilo {
            var mensaje = original
            if mensaje.cuenta.isEmpty, !cuenta.isEmpty {
                mensaje.cuenta = cuenta
            }
            if !cuenta.isEmpty, !mensaje.cuenta.isEmpty, !mismaCuenta(mensaje.cuenta, cuenta) {
                continue
            }
            let clave = Self.clave(cuenta: mensaje.cuenta, id: mensaje.id)
            if vistos.insert(clave).inserted {
                salida.append(mensaje)
            }
        }
        return salida
    }

    private static var decodificador: JSONDecoder {
        let decodificador = JSONDecoder()
        decodificador.dateDecodingStrategy = .custom { decodificador in
            let contenedor = try decodificador.singleValueContainer()
            if let texto = try? contenedor.decode(String.self) {
                guard let fecha = FormatoFecha.leerIso(texto) else {
                    throw DecodingError.dataCorruptedError(in: contenedor, debugDescription: "no es una fecha ISO 8601: \(texto)")
                }
                return fecha
            }
            return Date(timeIntervalSinceReferenceDate: try contenedor.decode(Double.self))
        }
        return decodificador
    }

    private func leerElementos<T: Decodable>(
        _ tipo: T.Type,
        coleccion: String,
        limite: Int = 100_000
    ) async throws -> [(clave: String, valor: T)] {
        let elementos = try await copia.elementos(coleccion, limite: limite)
        return try elementos.enumerated().map { indice, elemento in
            do {
                return (elemento.id, try Self.decodificador.decode(T.self, from: elemento.datos))
            } catch {
                throw ErrorCopiaLocal.ilegible(
                    coleccion: coleccion,
                    indice: indice,
                    detalle: "«\(elemento.id)»: \(String(describing: error))"
                )
            }
        }
    }

    // MARK: - La bandeja

    /// Guarda la bandeja tal como la dio el servidor.
    public func guardarBandeja(_ mensajes: [MensajeResumen]) async throws {
        for mensaje in mensajes {
            try await copia.guardar(
                mensaje,
                coleccion: Coleccion.mensajes,
                id: Self.clave(cuenta: mensaje.cuenta, id: mensaje.id),
                fecha: mensaje.fecha
            )
        }
        try await copia.ponerEstado("correo.bandeja", FormatoFecha.iso(Date()))
    }

    /// La bandeja guardada, del más nuevo al más viejo, sin repetir el mismo correo de la misma cuenta.
    public func bandeja(limite: Int = 200) async throws -> [MensajeResumen] {
        let leidos = try await leerElementos(MensajeResumen.self, coleccion: Coleccion.mensajes)
        var orden: [String] = []
        var mejores: [String: (clave: String, mensaje: MensajeResumen)] = [:]
        for (clave, mensaje) in leidos {
            let compuesta = Self.clave(cuenta: mensaje.cuenta, id: mensaje.id)
            if let actual = mejores[compuesta] {
                // Si conviven una fila antigua (solo el ID) y la nueva (`cuenta|id`), manda la nueva.
                if actual.clave == mensaje.id, clave != mensaje.id {
                    mejores[compuesta] = (clave, mensaje)
                }
            } else {
                orden.append(compuesta)
                mejores[compuesta] = (clave, mensaje)
            }
        }
        return orden.prefix(limite).compactMap { mejores[$0]?.mensaje }
    }

    /// La bandeja guardada de una cuenta concreta.
    public func bandeja(cuenta: String, limite: Int = 200) async throws -> [MensajeResumen] {
        let todas = try await bandeja(limite: Int.max)
        return Array(todas.filter { Self.mismaCuenta($0.cuenta, cuenta) }.prefix(limite))
    }

    // MARK: - Los mensajes abiertos y sus hilos

    /// Guarda un mensaje abierto, con su cuerpo, para poder leerlo otra vez sin conexión.
    public func guardarCompleto(_ mensaje: MensajeCompleto) async throws {
        let clave = Self.clave(cuenta: mensaje.cuenta, id: mensaje.id)
        try await copia.guardar(
            mensaje,
            coleccion: Coleccion.completos,
            id: clave,
            fecha: mensaje.fecha
        )
        // El abierto ya está leído: la bandeja guardada se apunta igual, pero solo si sigue en la bandeja. Si se archivó sin
        // conexión (la fila está marcada como borrada), escribirla otra vez la resucitaría al reabrir la app.
        if let elemento = try await copia.elemento(Coleccion.mensajes, id: clave), !elemento.borrado,
           var resumen = try? Self.decodificador.decode(MensajeResumen.self, from: elemento.datos) {
            resumen.leido = true
            try await copia.guardar(resumen, coleccion: Coleccion.mensajes, id: clave, fecha: resumen.fecha)
        }
    }

    /// Un mensaje abierto de antes. Con `cuenta`, busca el de esa cuenta (el mismo `c_` puede estar en dos buzones).
    public func completo(_ id: String, cuenta: String? = nil) async throws -> MensajeCompleto? {
        let filtro = cuenta?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !filtro.isEmpty {
            let clave = Self.clave(cuenta: filtro, id: id)
            if let directo = try await copia.leer(MensajeCompleto.self, coleccion: Coleccion.completos, id: clave) {
                return directo
            }
            let leidos = try await leerElementos(MensajeCompleto.self, coleccion: Coleccion.completos)
            for (clave, mensaje) in leidos where mensaje.id == id {
                guard !mensaje.cuenta.isEmpty, Self.mismaCuenta(mensaje.cuenta, filtro) else { continue }
                if clave == Self.clave(cuenta: mensaje.cuenta, id: mensaje.id) {
                    return mensaje
                }
            }
            if let antiguo = try await copia.leer(MensajeCompleto.self, coleccion: Coleccion.completos, id: id),
               antiguo.cuenta.isEmpty || Self.mismaCuenta(antiguo.cuenta, filtro) {
                return antiguo
            }
            return nil
        }
        if let directo = try await copia.leer(MensajeCompleto.self, coleccion: Coleccion.completos, id: id) {
            return directo
        }
        let leidos = try await leerElementos(MensajeCompleto.self, coleccion: Coleccion.completos)
        return leidos.last { clave, mensaje in
            mensaje.id == id && clave == Self.clave(cuenta: mensaje.cuenta, id: mensaje.id)
        }?.valor ?? leidos.first { $0.valor.id == id }?.valor
    }

    /// Guarda el hilo entero de un mensaje de una cuenta (y lo deja también bajo cada mensaje del hilo, para poder abrir
    /// cualquiera de ellos sin conexión). Se limpian repetidos y los de otra cuenta antes de escribir.
    public func guardarHilo(_ hilo: [MensajeDeHilo], de cuenta: String, para id: String) async throws {
        let normalizado = Self.normalizarHilo(hilo, cuenta: cuenta)
        let fecha = normalizado.map(\.fecha).max() ?? Date(timeIntervalSince1970: 0)
        var ids: Set<String> = [id]
        for mensaje in normalizado where !mensaje.id.isEmpty {
            ids.insert(mensaje.id)
        }
        for cada in ids {
            try await copia.guardar(
                normalizado,
                coleccion: Coleccion.hilos,
                id: Self.clave(cuenta: cuenta, id: cada),
                fecha: fecha
            )
        }
    }

    /// El hilo guardado de un mensaje, sin repetidos ni mensajes de otra cuenta.
    public func hilo(_ id: String, cuenta: String? = nil) async throws -> [MensajeDeHilo] {
        let filtro = cuenta?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !filtro.isEmpty {
            let clave = Self.clave(cuenta: filtro, id: id)
            if let directo = try await copia.leer([MensajeDeHilo].self, coleccion: Coleccion.hilos, id: clave) {
                return Self.normalizarHilo(directo, cuenta: filtro)
            }
        }
        let leidos = try await leerElementos([MensajeDeHilo].self, coleccion: Coleccion.hilos)
        for (clave, lista) in leidos {
            let normalizada = Self.normalizarHilo(lista, cuenta: filtro.isEmpty ? (lista.first?.cuenta ?? "") : filtro)
            let contiene = normalizada.contains { mensaje in
                mensaje.id == id && (filtro.isEmpty || Self.mismaCuenta(mensaje.cuenta, filtro))
            }
            guard contiene else { continue }
            if !filtro.isEmpty, clave == Self.clave(cuenta: filtro, id: id) {
                return normalizada
            }
            if filtro.isEmpty, clave == Self.clave(cuenta: normalizada.first?.cuenta ?? "", id: id) {
                return normalizada
            }
            return normalizada
        }
        return []
    }

    /// Guarda como mensajes abiertos los otros mensajes del hilo, para que se puedan leer desde la copia. No pisa uno que ya
    /// esté abierto (con su HTML y sus adjuntos), ni los marca como leídos en la bandeja.
    public func guardarMensajesDeHilo(_ hilo: [MensajeDeHilo], actual: MensajeCompleto) async throws {
        for mensaje in hilo {
            let cuenta = mensaje.cuenta.isEmpty ? actual.cuenta : mensaje.cuenta
            if mensaje.id == actual.id, Self.mismaCuenta(cuenta, actual.cuenta) { continue }
            let clave = Self.clave(cuenta: cuenta, id: mensaje.id)
            if let existente = try await copia.elemento(Coleccion.completos, id: clave), !existente.borrado {
                continue
            }
            let completo = MensajeCompleto(
                id: mensaje.id,
                cuenta: cuenta,
                fecha: mensaje.fecha,
                de: mensaje.de,
                para: mensaje.para.joined(separator: ", "),
                asunto: mensaje.asunto,
                texto: mensaje.texto,
                adjuntos: [],
                carpetas: [],
                mensajesEnHilo: max(hilo.count, actual.mensajesEnHilo),
                destacado: false,
                html: nil
            )
            try await copia.guardar(completo, coleccion: Coleccion.completos, id: clave, fecha: mensaje.fecha)
        }
    }

    // MARK: - Cambios sin conexión en la bandeja

    /// Quita de la copia los que se han archivado o borrado: al reabrir la app no vuelven a Recibidos. Con `cuenta`, solo los
    /// de esa cuenta; sin ella, los de cualquier cuenta con esos IDs (lo que se pidió al servidor).
    public func quitarDeLaBandeja(_ ids: [String], cuenta: String? = nil) async throws {
        guard !ids.isEmpty else { return }
        let buscados = Set(ids)
        let filtro = cuenta?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let leidos = try await leerElementos(MensajeResumen.self, coleccion: Coleccion.mensajes)
        var claves: Set<String> = []
        for (clave, mensaje) in leidos where buscados.contains(mensaje.id) {
            if !filtro.isEmpty, !Self.mismaCuenta(mensaje.cuenta, filtro) { continue }
            claves.insert(clave)
        }
        try await copia.marcarBorrado(Coleccion.mensajes, ids: Array(claves))
    }

    /// Apunta un leído, un destacado o ambos hecho sin conexión, para que la copia diga lo mismo que la pantalla. No toca filas
    /// ya borradas (un archivado sin conexión no vuelve a la bandeja por marcarlo después).
    public func marcarEnLaBandeja(
        _ ids: [String],
        leido: Bool?,
        destacado: Bool?,
        cuenta: String? = nil
    ) async throws {
        guard !ids.isEmpty, leido != nil || destacado != nil else { return }
        let buscados = Set(ids)
        let filtro = cuenta?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let resumenes = try await leerElementos(MensajeResumen.self, coleccion: Coleccion.mensajes)
        for (clave, original) in resumenes where buscados.contains(original.id) {
            if !filtro.isEmpty, !Self.mismaCuenta(original.cuenta, filtro) { continue }
            var resumen = original
            if let leido { resumen.leido = leido }
            if let destacado { resumen.destacado = destacado }
            try await copia.guardar(resumen, coleccion: Coleccion.mensajes, id: clave, fecha: resumen.fecha)
        }
        guard let destacado else { return }
        let completos = try await leerElementos(MensajeCompleto.self, coleccion: Coleccion.completos)
        for (clave, original) in completos where buscados.contains(original.id) {
            if !filtro.isEmpty, !Self.mismaCuenta(original.cuenta, filtro) { continue }
            var completo = original
            completo.destacado = destacado
            try await copia.guardar(completo, coleccion: Coleccion.completos, id: clave, fecha: completo.fecha)
        }
    }

    // MARK: - Cuentas y estado

    /// Las cuentas, para poder enseñar la bandeja sin conexión con sus colores.
    public func guardarCuentas(_ cuentas: [Cuenta]) async throws {
        for cuenta in cuentas {
            try await copia.guardar(
                cuenta,
                coleccion: Coleccion.cuentas,
                id: cuenta.id,
                fecha: Date(timeIntervalSince1970: 0)
            )
        }
    }

    public func cuentas() async throws -> [Cuenta] {
        try await copia.leerTodos(Cuenta.self, coleccion: Coleccion.cuentas)
    }

    /// Cuándo se guardó la bandeja por última vez.
    public func ultimaVez() async throws -> Date? {
        try await copia.estado("correo.bandeja").flatMap(FormatoFecha.leerIso)
    }
}
