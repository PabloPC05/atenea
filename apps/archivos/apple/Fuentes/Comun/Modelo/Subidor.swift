// SPDX-License-Identifier: AGPL-3.0
// Subir por trozos (API §5.2): que siga donde se quedó si se corta, con su progreso, y que un reintento no suba el archivo dos veces.

import AteneaKit
import Foundation

/// Lo que se apunta en la cola para una subida: dónde va y cómo se llama. Los bytes esperan en `CopiaArchivos.archivoDeSubida`.
public struct PeticionDeSubida: Hashable, Sendable, Codable {
    public var carpeta: String
    public var nombre: String
    public var bytes: Int64

    public init(carpeta: String, nombre: String, bytes: Int64) {
        self.carpeta = carpeta
        self.nombre = nombre
        self.bytes = bytes
    }
}

/// Sube un archivo encolado, por trozos de 8 MiB (el contrato §5 los pide por debajo del tope de la puerta).
///
/// Las claves de idempotencia salen del ID del cambio, siempre las mismas: si la respuesta de preparar o de cerrar se pierde, el
/// reintento recibe la misma subida o el mismo documento en vez de abrir otra o dejar dos archivos (`nombre (1).ext`). Lo que el
/// servidor ha confirmado (`recibidos`) se apunta en la copia después de cada trozo, así que cerrar la app a mitad no empieza de
/// cero. Un trozo que se reenvía porque se perdió su respuesta no rompe nada: el servidor compara los bytes que ya tenía.
public struct Subidor: Sendable {
    /// 8 MiB: lo que pide el contrato (§5, v0.6).
    public static let trozoPorDefecto = 8 * 1024 * 1024

    public let cliente: ClienteArchivos
    public let copia: CopiaArchivos
    public var tamanoDeTrozo: Int

    public init(cliente: ClienteArchivos, copia: CopiaArchivos, tamanoDeTrozo: Int = Subidor.trozoPorDefecto) {
        self.cliente = cliente
        self.copia = copia
        self.tamanoDeTrozo = max(1, tamanoDeTrozo)
    }

    /// Sube lo de un cambio encolado y devuelve el documento que ha quedado. `progreso` recibe los bytes que el servidor tiene (o
    /// van saliendo) sobre el total.
    public func subir(
        cambio: String,
        peticion: PeticionDeSubida,
        alConfirmar: (@Sendable (Int64) async -> Void)? = nil,
        progreso: @escaping @Sendable (Int64, Int64) -> Void
    ) async throws -> ResultadoDeOperacion {
        let archivo = copia.archivoDeSubida(cambio)
        guard FileManager.default.fileExists(atPath: archivo.path) else {
            throw ErrorAtenea(codigo: "sin_archivo", mensaje: "El archivo de esta subida ya no está en el aparato.", estado: 410)
        }
        let total = peticion.bytes
        var estado = try await copia.estadoDeSubida(cambio)

        while true {
            if estado == nil {
                let vuelta = (try await copia.estadoDeSubida(cambio + ":vuelta")).map(\.vuelta) ?? 0
                let preparada = try await cliente.prepararSubida(
                    carpeta: peticion.carpeta,
                    nombre: peticion.nombre,
                    bytes: total,
                    idempotencia: "\(cambio)-preparar-\(vuelta)"
                )
                estado = CopiaArchivos.EstadoDeSubida(subida: preparada.id, recibidos: preparada.recibidos, vuelta: vuelta)
                try await copia.ponerEstadoDeSubida(cambio, estado)
            }
            guard var actual = estado else { continue }
            progreso(actual.recibidos, total)
            do {
                try await mandarTrozos(desde: &actual, cambio: cambio, archivo: archivo, total: total, alConfirmar: alConfirmar, progreso: progreso)
                let fin = try await cliente.cerrarSubida(actual.subida, idempotencia: "\(cambio)-cerrar-\(actual.vuelta)")
                progreso(total, total)
                try await copia.ponerEstadoDeSubida(cambio, nil)
                try? FileManager.default.removeItem(at: archivo)
                return fin
            } catch let error as ErrorAtenea where error.estado == 404 && actual.recibidos < total {
                // La subida ya no está en el servidor (caducó a las 24 h, o se canceló): se empieza otra, con claves nuevas.
                let vuelta = actual.vuelta + 1
                try await copia.ponerEstadoDeSubida(cambio + ":vuelta", CopiaArchivos.EstadoDeSubida(subida: "", recibidos: 0, vuelta: vuelta))
                try await copia.ponerEstadoDeSubida(cambio, nil)
                estado = nil
                if vuelta > 3 { throw error }
            }
        }
    }

    private func mandarTrozos(
        desde estado: inout CopiaArchivos.EstadoDeSubida,
        cambio: String,
        archivo: URL,
        total: Int64,
        alConfirmar: (@Sendable (Int64) async -> Void)?,
        progreso: @escaping @Sendable (Int64, Int64) -> Void
    ) async throws {
        let manejador = try FileHandle(forReadingFrom: archivo)
        defer { try? manejador.close() }
        while estado.recibidos < total {
            try Task.checkCancellation()
            try manejador.seek(toOffset: UInt64(estado.recibidos))
            let cuantos = Int(min(Int64(tamanoDeTrozo), total - estado.recibidos))
            guard let datos = try manejador.read(upToCount: cuantos), !datos.isEmpty else {
                throw ErrorAtenea(codigo: "archivo_corto", mensaje: "El archivo de esta subida es más corto de lo que se anunció.", estado: 422)
            }
            let base = estado.recibidos
            let respuesta: TrozoRecibido
            do {
                respuesta = try await cliente.subirTrozo(
                    estado.subida,
                    desde: base,
                    datos: datos,
                    idempotencia: "\(cambio)-trozo-\(estado.vuelta)-\(base)",
                    progreso: { enviados in progreso(base + enviados, total) }
                )
            } catch let error as ErrorAtenea where error.estado == 409 {
                // El servidor va por otro sitio (un trozo que llegó y cuya respuesta se perdió, y luego otro cambio): lo dice en el
                // mensaje. Si va por delante, se sigue desde ahí; si no se entiende, el error sube.
                guard let va = Self.porDondeVa(error.mensaje), va > base, va <= total else { throw error }
                estado.recibidos = va
                try await copia.ponerEstadoDeSubida(cambio, estado)
                continue
            }
            estado.recibidos = max(estado.recibidos, respuesta.recibidos)
            try await copia.ponerEstadoDeSubida(cambio, estado)
            progreso(estado.recibidos, total)
            // Lo que el servidor ya tiene, para quien quiera saberlo antes del trozo siguiente (las pruebas cortan aquí).
            await alConfirmar?(estado.recibidos)
        }
    }

    /// Lee «va por N bytes» del mensaje de un 409 del servidor.
    static func porDondeVa(_ mensaje: String) -> Int64? {
        guard let rango = mensaje.range(of: #"va por (\d+)"#, options: .regularExpression) else { return nil }
        let numero = mensaje[rango].split(separator: " ").last.map(String.init) ?? ""
        return Int64(numero)
    }
}
