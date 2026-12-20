// SPDX-License-Identifier: AGPL-3.0
// El servidor de Archivos de juguete: una puerta y la API de `docs/API.md`, en memoria, para probar la app sin nada de fuera.
//
// Contesta en 127.0.0.1 (sobre el `ServidorJuguete` de AteneaKit), pide la clave del dispositivo en `Authorization` y guarda los
// archivos en memoria. Se puede **apagar y encender** en el mismo puerto (la app se queda sin conexión y vuelve), cortar las subidas a
// mitad y perder la respuesta de una escritura que sí se hizo (para ver que la idempotencia evita los duplicados).

import AteneaKit
import AteneaKitJuguete
#if os(iOS)
@testable import AteneaArchivos
#endif
import Foundation

public final class ArchivosJuguete: @unchecked Sendable {
    public let clave: String
    public let codigo: String

    private let bloqueo = NSLock()
    private var servidor: ServidorJuguete?
    public private(set) var puerto: UInt16 = 0

    struct Archivo {
        var id: String
        var datos: Data
        var fecha: String
    }

    struct Tirado {
        var id: String
        var ruta: String
        var tipo: String
        var archivos: [String: Archivo]
        var carpetas: Set<String>
    }

    struct Subida {
        var carpeta: String
        var nombre: String
        var bytes: Int
        var datos: Data
        var cerrada: Bool
    }

    private var archivos: [String: Archivo] = [:]
    private var carpetas: Set<String> = []
    private var papelera: [String: Tirado] = [:]
    private var enlaces: [[String: Any]] = []
    private var subidas: [String: Subida] = [:]
    private var idempotencia: [String: (estado: Int, cuerpo: Data)] = [:]
    private var siguienteID = 100
    private var revocado = false
    private var _peticiones: [(metodo: String, ruta: String, idempotencia: String?)] = []

    /// Cuántos trozos se aceptan antes de contestar 503 a los demás (`nil`: todos).
    public var trozosAntesDeCortar: Int?
    private var trozosAceptados = 0
    /// Rutas (`/carpetas`, `/subidas/…/cerrar`, `/mover`…) cuya **respuesta se pierde una vez**: se hace y se contesta 503.
    public var perderRespuestaDe: Set<String> = []
    /// Un estado HTTP con el que contestar siempre a una acción (para probar los rechazos).
    public var rechazar: [String: Int] = [:]

    public var base: URL { URL(string: "http://127.0.0.1:\(puerto)")! }

    public init(
        clave: String = "clave-de-juguete-0123456789",
        codigo: String = "ABCD2345",
        archivos iniciales: [String: String] = [
            "Documentos/presupuesto.pdf": "%PDF-1.4 juguete",
            "Documentos/notas.txt": "Notas de la reunión.",
            "Fotos/playa.png": "PNG de mentira",
            "Léeme.md": "# Hola"
        ]
    ) throws {
        self.clave = clave
        self.codigo = codigo
        for (ruta, texto) in iniciales {
            archivos[ruta] = Archivo(id: nuevoID(), datos: Data(texto.utf8), fecha: "2026-11-20T10:00:00Z")
            var padre = RutaArchivos.padre(ruta)
            while !padre.isEmpty {
                carpetas.insert(padre)
                padre = RutaArchivos.padre(padre)
            }
        }
        try encender()
    }

    deinit {
        servidor?.parar()
    }

    // MARK: - Mandos de la prueba

    /// Se apaga: las peticiones no llegan (conexión rechazada), como una puerta caída.
    public func apagar() {
        bloqueo.withLock {
            servidor?.parar()
            servidor = nil
        }
        // El sistema tarda un poco en soltar el puerto.
        usleep(50_000)
    }

    /// Se enciende en el mismo puerto (la primera vez, en uno libre).
    public func encender() throws {
        let manejador: ServidorJuguete.Manejador = { [weak self] solicitud in
            guard let self else { return .error(500, "sin_juguete", "el juguete no está") }
            return self.contestar(solicitud)
        }
        var ultimo: (any Error)?
        for _ in 0 ..< 40 {
            do {
                let nuevo = try ServidorJuguete(puerto: puerto, manejador: manejador)
                nuevo.arrancar()
                bloqueo.withLock {
                    servidor = nuevo
                    puerto = nuevo.puerto
                }
                return
            } catch {
                ultimo = error
                usleep(50_000)
            }
        }
        throw ultimo ?? ErrorAtenea(codigo: "sin_puerto", mensaje: "el juguete no ha podido encenderse", estado: 0)
    }

    public func revocar() { bloqueo.withLock { revocado = true } }

    public var peticiones: [(metodo: String, ruta: String, idempotencia: String?)] { bloqueo.withLock { _peticiones } }

    /// Lo que hay en una ruta (para comprobar que una subida llegó entera).
    public func datos(_ ruta: String) -> Data? { bloqueo.withLock { archivos[ruta]?.datos } }
    public func id(_ ruta: String) -> String? { bloqueo.withLock { archivos[ruta]?.id } }
    public func existeCarpeta(_ ruta: String) -> Bool { bloqueo.withLock { carpetas.contains(ruta) } }
    /// Las rutas de los archivos de una carpeta (directos).
    public func nombres(en carpeta: String) -> [String] {
        bloqueo.withLock {
            let hijos = archivos.keys.filter { RutaArchivos.padre($0) == carpeta }.map(RutaArchivos.nombre)
            let subcarpetas = carpetas.filter { RutaArchivos.padre($0) == carpeta && !$0.isEmpty }.map(RutaArchivos.nombre)
            return (hijos + subcarpetas).sorted()
        }
    }
    public func enPapelera() -> [String] { bloqueo.withLock { papelera.values.map(\.ruta).sorted() } }
    /// Cambia el contenido de un archivo en el servidor sin cambiar su ID (como editarlo en su sitio).
    public func reescribir(_ ruta: String, _ texto: String) {
        bloqueo.withLock {
            archivos[ruta]?.datos = Data(texto.utf8)
            archivos[ruta]?.fecha = "2026-12-02T12:00:00Z"
        }
    }

    public func sembrar(_ ruta: String, _ texto: String) {
        bloqueo.withLock { archivos[ruta] = Archivo(id: nuevoIDSinBloqueo(), datos: Data(texto.utf8), fecha: "2026-12-01T10:00:00Z") }
    }

    // MARK: - Contestar

    private func nuevoID() -> String { nuevoIDSinBloqueo() }

    private func nuevoIDSinBloqueo() -> String {
        siguienteID += 1
        // Ocho caracteres del alfabeto de Crockford (§6), sacados del contador: `f_00000035`.
        var resto = siguienteID
        var texto = ""
        for _ in 0 ..< 8 {
            texto = String(Base32.alfabeto[resto % 32]) + texto
            resto /= 32
        }
        return "f_" + texto
    }

    private func contestar(_ s: ServidorJuguete.Solicitud) -> ServidorJuguete.Respuesta {
        bloqueo.lock()
        defer { bloqueo.unlock() }
        _peticiones.append((s.metodo, s.ruta, s.cabecera("Idempotency-Key")))

        if s.camino == "/salud" { return .json(#"{"estado":"ok","version":"juguete","apps":["archivos"]}"#) }
        if s.camino == "/api/v1/dispositivos/emparejar", s.metodo == "POST" {
            guard (s.json["codigo"] as? String)?.uppercased() == codigo else {
                return .error(401, "codigo_invalido", "ese código no vale")
            }
            return ServidorJuguete.Respuesta(estado: 201, objeto: [
                "id": "d_1", "tipo": "dispositivo", "nombre": s.json["nombre"] as? String ?? "", "permisos": "leer,enviar,gestionar", "clave": clave
            ])
        }
        guard s.cabecera("Authorization") == "Bearer \(clave)", !revocado else {
            return .error(401, "sin_sesion", "hace falta la clave del dispositivo")
        }
        if s.camino == "/api/v1/eventos" { return .eventos("") }

        let prefijo = "/api/v1/archivos"
        guard s.camino.hasPrefix(prefijo) else { return .error(404, "no_encontrado", "el juguete no tiene «\(s.camino)»") }
        let ruta = String(s.camino.dropFirst(prefijo.count))

        if let estado = rechazar[ruta] { return .error(estado, "rechazado", "el juguete rechaza «\(ruta)»") }

        // La idempotencia del §5: la misma clave devuelve lo mismo sin repetir el efecto.
        let clave = s.metodo == "GET" ? nil : s.cabecera("Idempotency-Key")
        if let clave, let guardada = idempotencia[clave] {
            return ServidorJuguete.Respuesta(estado: guardada.estado, cabeceras: ["Content-Type": "application/json", "Idempotent-Replayed": "true"], cuerpo: guardada.cuerpo)
        }
        var respuesta = atender(s, ruta: ruta)
        if let clave, (200 ..< 300).contains(respuesta.estado) {
            idempotencia[clave] = (respuesta.estado, respuesta.cuerpo)
        }
        let rutaGeneral = ruta.hasPrefix("/subidas/") && ruta.hasSuffix("/cerrar") ? "/subidas/cerrar" : ruta
        if perderRespuestaDe.contains(rutaGeneral), (200 ..< 300).contains(respuesta.estado) {
            perderRespuestaDe.remove(rutaGeneral)
            respuesta = .error(503, "se_perdio", "la respuesta se ha perdido por el camino")
        }
        return respuesta
    }

    private func atender(_ s: ServidorJuguete.Solicitud, ruta: String) -> ServidorJuguete.Respuesta {
        let q = s.consulta
        let cuerpo = s.json
        switch (s.metodo, ruta) {
        case ("GET", "/archivos"):
            let carpeta = q["carpeta"] ?? ""
            guard carpeta.isEmpty || carpetas.contains(carpeta) else { return .error(404, "no_encontrado", "No existe esa carpeta.") }
            return .init(objeto: ["carpeta": carpeta, "total": listar(carpeta).count, "truncado": false, "elementos": listar(carpeta), "siguiente": NSNull()])
        case ("GET", "/buscar"):
            let texto = EstadoApp.normalizar(q["q"] ?? "")
            let resultados = archivos.keys.sorted().filter { EstadoApp.normalizar(RutaArchivos.nombre($0)).contains(texto) }.map { elemento($0) }
            return .init(objeto: ["total": resultados.count, "resultados": resultados, "siguiente": NSNull()])
        case ("GET", "/descargar"):
            guard let ruta = rutaDe(id: q["id"], ruta: q["ruta"]), let archivo = archivos[ruta] else {
                return .error(404, "no_encontrado", "No existe ese archivo.")
            }
            return .init(estado: 200, cabeceras: ["Content-Type": "application/octet-stream"], cuerpo: archivo.datos)
        case ("GET", "/id"):
            guard let r = q["ruta"], archivos[r] != nil else { return .error(404, "no_encontrado", "No existe.") }
            return .init(objeto: documento(r))
        case ("GET", "/ruta"):
            guard let r = rutaDe(id: q["id"], ruta: nil) else { return .error(404, "no_encontrado", "No existe.") }
            return .init(objeto: documento(r))
        case ("POST", "/carpetas"):
            let carpeta = cuerpo["carpeta"] as? String ?? ""
            let nombre = cuerpo["nombre"] as? String ?? ""
            guard carpeta.isEmpty || carpetas.contains(carpeta) else { return .error(404, "no_encontrado", "No existe esa carpeta.") }
            let nueva = libre(RutaArchivos.unir(carpeta, nombre))
            carpetas.insert(nueva)
            return .init(estado: 201, objeto: ["ruta": nueva])
        case ("POST", "/mover"), ("POST", "/copiar"):
            guard let origen = rutaDe(id: cuerpo["id"] as? String, ruta: cuerpo["ruta"] as? String) ?? carpetaDe(cuerpo["ruta"] as? String) else {
                return .error(404, "no_encontrado", "No existe.")
            }
            let carpeta = cuerpo["carpeta"] as? String ?? RutaArchivos.padre(origen)
            let nombre = cuerpo["nombre"] as? String ?? RutaArchivos.nombre(origen)
            guard carpeta.isEmpty || carpetas.contains(carpeta) else { return .error(404, "no_encontrado", "No existe la carpeta de destino.") }
            var destino = RutaArchivos.unir(carpeta, nombre)
            if ruta == "/mover" {
                guard archivos[destino] == nil, !carpetas.contains(destino) || destino == origen else { return .error(409, "ya_existe", "Ya hay algo con ese nombre.") }
                trasladar(de: origen, a: destino, copiar: false)
                return .init(objeto: ["ruta": destino, "de": origen, "id": archivos[destino].map { $0.id as Any } ?? NSNull()])
            }
            destino = libre(destino)
            trasladar(de: origen, a: destino, copiar: true)
            return .init(objeto: ["ruta": destino, "de": origen, "id": archivos[destino].map { $0.id as Any } ?? NSNull()])
        case ("POST", "/papelera"):
            guard let r = rutaDe(id: cuerpo["id"] as? String, ruta: cuerpo["ruta"] as? String) ?? carpetaDe(cuerpo["ruta"] as? String) else {
                return .error(404, "no_encontrado", "No existe.")
            }
            let esCarpeta = carpetas.contains(r)
            let id = esCarpeta ? nuevoIDSinBloqueo() : archivos[r]!.id
            var tirado = Tirado(id: id, ruta: r, tipo: esCarpeta ? "carpeta" : "archivo", archivos: [:], carpetas: [])
            for (clave, archivo) in archivos where RutaArchivos.estaDentro(clave, de: r) {
                tirado.archivos[clave] = archivo
                archivos[clave] = nil
            }
            for carpeta in carpetas where RutaArchivos.estaDentro(carpeta, de: r) {
                tirado.carpetas.insert(carpeta)
                carpetas.remove(carpeta)
            }
            papelera[id] = tirado
            return .init(objeto: ["id": id, "ruta": r, "tipo": tirado.tipo, "caduca": "2027-01-01T00:00:00Z"])
        case ("GET", "/papelera"):
            let lista = papelera.values.sorted { $0.ruta < $1.ruta }.map { t -> [String: Any] in
                ["id": t.id, "ruta": t.ruta, "tipo": t.tipo, "nombre": RutaArchivos.nombre(t.ruta), "borrado": "2026-12-01T10:00:00Z", "caduca": "2026-12-31T10:00:00Z"]
            }
            return .init(objeto: ["total": lista.count, "elementos": lista, "siguiente": NSNull()])
        case ("POST", "/recuperar"):
            guard let id = cuerpo["id"] as? String, let tirado = papelera.removeValue(forKey: id) else {
                return .error(404, "no_encontrado", "No está en la papelera.")
            }
            for (clave, archivo) in tirado.archivos { archivos[clave] = archivo }
            carpetas.formUnion(tirado.carpetas)
            return .init(objeto: ["id": id, "ruta": tirado.ruta, "tipo": tirado.tipo])
        case ("POST", "/subidas"):
            let carpeta = cuerpo["carpeta"] as? String ?? ""
            guard carpeta.isEmpty || carpetas.contains(carpeta) else { return .error(404, "no_encontrado", "No existe esa carpeta.") }
            let id = "s_\(UUID().uuidString.prefix(8).lowercased())"
            let bytes = (cuerpo["bytes"] as? NSNumber)?.intValue ?? 0
            subidas[id] = Subida(carpeta: carpeta, nombre: cuerpo["nombre"] as? String ?? "archivo", bytes: bytes, datos: Data(), cerrada: false)
            return .init(objeto: ["id": id, "carpeta": carpeta, "nombre": subidas[id]!.nombre, "bytes": bytes, "recibidos": 0, "caduca": "2026-12-03T10:00:00Z"])
        default:
            break
        }

        // Las de las subidas por trozos y los enlaces llevan un ID en la ruta.
        let partes = ruta.split(separator: "/").map(String.init)
        if s.metodo == "PUT", partes.count == 3, partes[0] == "subidas", partes[2] == "trozos" {
            guard var subida = subidas[partes[1]], !subida.cerrada else { return .error(404, "no_encontrado", "No existe esa subida.") }
            if let tope = trozosAntesDeCortar, trozosAceptados >= tope {
                return .error(503, "cortado", "el juguete corta las subidas")
            }
            let desde = Int(q["desde"] ?? "") ?? subida.datos.count
            guard desde <= subida.datos.count else {
                return .error(409, "conflicto", "Esta subida va por \(subida.datos.count) bytes: el trozo tiene que empezar ahí («desde=\(subida.datos.count)»).")
            }
            let solapado = min(subida.datos.count - desde, s.cuerpo.count)
            if solapado > 0, subida.datos.subdata(in: desde ..< desde + solapado) != s.cuerpo.prefix(solapado) {
                return .error(409, "conflicto", "Esos bytes ya estaban y no son los mismos.")
            }
            if desde + s.cuerpo.count > subida.datos.count {
                subida.datos.append(s.cuerpo.suffix(from: s.cuerpo.startIndex + solapado))
            }
            subidas[partes[1]] = subida
            trozosAceptados += 1
            return .init(objeto: ["id": partes[1], "recibidos": subida.datos.count, "bytes": subida.bytes, "completo": subida.datos.count >= subida.bytes])
        }
        if s.metodo == "POST", partes.count == 3, partes[0] == "subidas", partes[2] == "cerrar" {
            guard var subida = subidas[partes[1]], !subida.cerrada else { return .error(404, "no_encontrado", "No existe esa subida.") }
            guard subida.datos.count == subida.bytes else { return .error(409, "conflicto", "Faltan bytes.") }
            let destino = libre(RutaArchivos.unir(subida.carpeta, subida.nombre))
            archivos[destino] = Archivo(id: nuevoIDSinBloqueo(), datos: subida.datos, fecha: FormatoFecha.iso(Date()))
            subida.cerrada = true
            subidas[partes[1]] = subida
            return .init(objeto: ["id": archivos[destino]!.id, "ruta": destino, "tamano": subida.datos.count])
        }
        if s.metodo == "DELETE", partes.count == 2, partes[0] == "subidas" {
            subidas[partes[1]] = nil
            return .init(objeto: ["id": partes[1], "cancelada": true])
        }
        if ruta == "/compartir", s.metodo == "POST" {
            guard let id = cuerpo["id"] as? String, let r = rutaDe(id: id, ruta: nil) else { return .error(404, "no_encontrado", "No existe.") }
            let enlace: [String: Any] = [
                "id": "e_\(enlaces.count + 1)", "tipo": "descarga", "documento": id, "ruta": r,
                "creado": "2026-12-02T10:00:00Z", "caduca": FormatoFecha.iso(Date().addingTimeInterval(Double((cuerpo["caduca"] as? NSNumber)?.intValue ?? 604_800))),
                "usos": (cuerpo["usos"] as? NSNumber)?.intValue ?? 1, "usos_hechos": 0, "revocado": NSNull(), "vivo": true
            ]
            enlaces.append(enlace)
            var conToken = enlace
            conToken["token"] = "token-\(enlaces.count)"
            conToken["url"] = "\(base.absoluteString)/api/v1/archivos/compartido/token-\(enlaces.count)"
            return .init(estado: 201, objeto: conToken)
        }
        if ruta == "/compartir", s.metodo == "GET" {
            return .init(objeto: ["total": enlaces.count, "elementos": enlaces, "siguiente": NSNull()])
        }
        if s.metodo == "DELETE", partes.count == 2, partes[0] == "compartir" {
            guard let indice = enlaces.firstIndex(where: { $0["id"] as? String == partes[1] }) else { return .error(404, "no_encontrado", "No existe.") }
            enlaces[indice]["revocado"] = "2026-12-02T11:00:00Z"
            enlaces[indice]["vivo"] = false
            return .init(objeto: enlaces[indice])
        }
        return .error(404, "no_encontrado", "el juguete no tiene «\(s.metodo) \(ruta)»")
    }

    // MARK: - Ayudas (con el cerrojo puesto)

    private func listar(_ carpeta: String) -> [[String: Any]] {
        let subcarpetas = carpetas.filter { RutaArchivos.padre($0) == carpeta && !$0.isEmpty }.sorted().map { ruta -> [String: Any] in
            ["id": NSNull(), "tipo": "carpeta", "titulo": RutaArchivos.nombre(ruta), "ruta": ruta, "tamano": NSNull(), "fecha": "2026-11-20T10:00:00Z", "ruta_web": "/archivos/\(ruta)"]
        }
        let hijos = archivos.keys.filter { RutaArchivos.padre($0) == carpeta }.sorted().map { elemento($0) }
        return subcarpetas + hijos
    }

    private func elemento(_ ruta: String) -> [String: Any] {
        let archivo = archivos[ruta]!
        return ["id": archivo.id, "tipo": "archivo", "titulo": RutaArchivos.nombre(ruta), "ruta": ruta, "tamano": archivo.datos.count, "fecha": archivo.fecha, "ruta_web": "/archivos/\(ruta)", "resumen": "", "en": "nombre"]
    }

    private func documento(_ ruta: String) -> [String: Any] {
        let archivo = archivos[ruta]!
        return ["id": archivo.id, "tipo": "archivo", "titulo": RutaArchivos.nombre(ruta), "ruta": ruta, "tamano": archivo.datos.count, "fecha": archivo.fecha, "en_papelera": false, "cita": "[doc: \(archivo.id) · \(ruta)]"]
    }

    private func rutaDe(id: String?, ruta: String?) -> String? {
        if let id { return archivos.first { $0.value.id == id }?.key }
        if let ruta, archivos[ruta] != nil { return ruta }
        return nil
    }

    private func carpetaDe(_ ruta: String?) -> String? {
        guard let ruta, carpetas.contains(ruta) else { return nil }
        return ruta
    }

    /// Un nombre que no pisa: `nombre (1).ext`, como el servidor.
    private func libre(_ ruta: String) -> String {
        guard archivos[ruta] != nil || carpetas.contains(ruta) else { return ruta }
        let carpeta = RutaArchivos.padre(ruta)
        let nombre = RutaArchivos.nombre(ruta)
        let ext = RutaArchivos.extensionDe(nombre)
        let base = ext.isEmpty ? nombre : String(nombre.dropLast(ext.count + 1))
        var n = 1
        while true {
            let candidato = RutaArchivos.unir(carpeta, ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)")
            if archivos[candidato] == nil && !carpetas.contains(candidato) { return candidato }
            n += 1
        }
    }

    private func trasladar(de origen: String, a destino: String, copiar: Bool) {
        if let archivo = archivos[origen] {
            var nuevo = archivo
            if copiar { nuevo.id = nuevoIDSinBloqueo() } else { archivos[origen] = nil }
            archivos[destino] = nuevo
            return
        }
        // Una carpeta entera.
        for (clave, archivo) in archivos where RutaArchivos.estaDentro(clave, de: origen) {
            let nueva = destino + clave.dropFirst(origen.count)
            var copia = archivo
            if copiar { copia.id = nuevoIDSinBloqueo() } else { archivos[clave] = nil }
            archivos[nueva] = copia
        }
        for carpeta in carpetas where RutaArchivos.estaDentro(carpeta, de: origen) {
            if !copiar { carpetas.remove(carpeta) }
            carpetas.insert(destino + carpeta.dropFirst(origen.count))
        }
    }
}
