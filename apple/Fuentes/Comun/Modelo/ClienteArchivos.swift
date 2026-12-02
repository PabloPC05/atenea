// SPDX-License-Identifier: AGPL-3.0
// El cliente de Archivos: la API del servidor (`docs/API.md`) por la puerta, con la clave del aparato.
//
// Es el único sitio de la app que sabe de rutas. Lo que es JSON va por `ClienteAtenea` (AteneaKit); los bytes, por `TransporteBytes`.

import AteneaKit
import Foundation

/// Las acciones de Archivos, en `async/await`.
public struct ClienteArchivos: Sendable {
    /// El prefijo de la app en la puerta (§3): `/api/v1/archivos`.
    public static let app = "archivos"

    public let cliente: ClienteAtenea
    public let credencial: CredencialDispositivo
    private let bytes: any TransporteBytes

    public init(credencial: CredencialDispositivo, transporte: (any Transporte)? = nil, bytes: (any TransporteBytes)? = nil) {
        self.credencial = credencial
        var configuracion = credencial.configuracion
        configuracion.agente = "Atenea Archivos/\(credencial.nombre)"
        cliente = ClienteAtenea(configuracion: configuracion, transporte: transporte)
        self.bytes = bytes ?? TransporteBytesURLSession(base: credencial.servidor)
    }

    // MARK: - Leer

    /// `GET /archivos?carpeta=`: lo que hay en una carpeta, carpetas primero.
    public func listar(carpeta: String, limite: Int = 200, despues: String? = nil) async throws -> PaginaDeCarpeta {
        try await json("GET", "/archivos", consulta: [
            "carpeta": RutaArchivos.limpiar(carpeta),
            "limite": String(min(max(limite, 1), 200)),
            "despues": despues
        ])
    }

    /// Una carpeta entera, página a página (con un tope, por si el servidor no para de dar páginas).
    public func listarEntera(carpeta: String) async throws -> PaginaDeCarpeta {
        var pagina = try await listar(carpeta: carpeta)
        var vistos: Set<String> = []
        while let siguiente = pagina.siguiente, vistos.insert(siguiente).inserted, vistos.count < 100 {
            let mas = try await listar(carpeta: carpeta, despues: siguiente)
            pagina.elementos.append(contentsOf: mas.elementos)
            pagina.siguiente = mas.siguiente
            pagina.truncado = pagina.truncado || mas.truncado
        }
        pagina.siguiente = nil
        return pagina
    }

    /// `GET /buscar?q=&en=`: por el nombre y dentro del texto (§7).
    public func buscar(_ consulta: String, en carpeta: String? = nil, limite: Int = 50) async throws -> ResultadoDeBusqueda {
        try await json("GET", "/buscar", consulta: [
            "q": consulta,
            "en": carpeta.map(RutaArchivos.limpiar),
            "limite": String(min(max(limite, 1), 200))
        ])
    }

    /// `GET /id?ruta=`: el ID de un archivo (lo registra si el escaneo no lo ha visto todavía).
    public func documento(ruta: String) async throws -> Documento {
        try await json("GET", "/id", consulta: ["ruta": RutaArchivos.limpiar(ruta)])
    }

    /// `GET /ruta?id=`: dónde está ahora un documento.
    public func documento(id: String) async throws -> Documento {
        try await json("GET", "/ruta", consulta: ["id": id])
    }

    /// `GET /resolver/<id>`: de un ID a su documento, con la cita (§6).
    public func resolver(_ id: String) async throws -> Documento {
        try await json("GET", "/resolver/\(Ruta.segmento(id))")
    }

    /// `GET /papelera`.
    public func papelera(limite: Int = 200, despues: String? = nil) async throws -> PaginaDe<ElementoDePapelera> {
        try await json("GET", "/papelera", consulta: ["limite": String(limite), "despues": despues])
    }

    /// `GET /compartir`: los enlaces creados (sin el token).
    public func enlaces(limite: Int = 200) async throws -> PaginaDe<Enlace> {
        try await json("GET", "/compartir", consulta: ["limite": String(limite)])
    }

    /// `GET /descargar?id=` (o `?ruta=`): los bytes, a un archivo temporal.
    public func descargar(id: String?, ruta: String) async throws -> URL {
        var consulta: [String: String?] = [:]
        if let id { consulta["id"] = id } else { consulta["ruta"] = RutaArchivos.limpiar(ruta) }
        return try await bytes.bajar(
            ruta: Ruta.app(Self.app) + "/descargar" + Ruta.consulta(consulta),
            cabeceras: cabeceras(idempotencia: nil)
        )
    }

    // MARK: - Escribir (permiso `gestionar`)

    /// `POST /carpetas`.
    public func crearCarpeta(en carpeta: String, nombre: String, idempotencia: String = Idempotencia.nueva()) async throws -> ResultadoDeOperacion {
        struct Cuerpo: Encodable { let carpeta: String; let nombre: String }
        return try await json("POST", "/carpetas", cuerpo: Cuerpo(carpeta: RutaArchivos.limpiar(carpeta), nombre: nombre), idempotencia: idempotencia)
    }

    /// `POST /mover`: mueve o renombra, un archivo o una carpeta entera. El ID no cambia.
    public func mover(_ objeto: Objetivo, a carpeta: String? = nil, nombre: String? = nil, idempotencia: String = Idempotencia.nueva()) async throws -> ResultadoDeOperacion {
        try await json("POST", "/mover", cuerpo: CuerpoDeMovimiento(objeto, carpeta: carpeta, nombre: nombre), idempotencia: idempotencia)
    }

    /// `POST /copiar`: una copia con su ID nuevo.
    public func copiar(_ objeto: Objetivo, a carpeta: String? = nil, nombre: String? = nil, idempotencia: String = Idempotencia.nueva()) async throws -> ResultadoDeOperacion {
        try await json("POST", "/copiar", cuerpo: CuerpoDeMovimiento(objeto, carpeta: carpeta, nombre: nombre), idempotencia: idempotencia)
    }

    /// `POST /papelera`: a la papelera, recuperable.
    public func tirar(_ objeto: Objetivo, idempotencia: String = Idempotencia.nueva()) async throws -> ResultadoDeOperacion {
        try await json("POST", "/papelera", cuerpo: CuerpoDeMovimiento(objeto, carpeta: nil, nombre: nil), idempotencia: idempotencia)
    }

    /// `POST /recuperar`: a su sitio, con su ID.
    public func recuperar(id: String, idempotencia: String = Idempotencia.nueva()) async throws -> ResultadoDeOperacion {
        struct Cuerpo: Encodable { let id: String }
        return try await json("POST", "/recuperar", cuerpo: Cuerpo(id: id), idempotencia: idempotencia)
    }

    // MARK: - Subir por trozos

    /// `POST /subidas`: prepara una subida. Con la misma clave, el servidor devuelve la misma subida (un reintento no abre otra).
    public func prepararSubida(carpeta: String, nombre: String, bytes total: Int64, idempotencia: String) async throws -> SubidaPreparada {
        struct Cuerpo: Encodable { let carpeta: String; let nombre: String; let bytes: Int64 }
        return try await json(
            "POST", "/subidas",
            cuerpo: Cuerpo(carpeta: RutaArchivos.limpiar(carpeta), nombre: nombre, bytes: total),
            idempotencia: idempotencia
        )
    }

    /// `PUT /subidas/<id>/trozos?desde=N`: un trozo en su sitio. Reenviar uno que ya estaba no rompe nada (el servidor compara).
    public func subirTrozo(
        _ subida: String,
        desde: Int64,
        datos: Data,
        idempotencia: String,
        progreso: (@Sendable (Int64) -> Void)? = nil
    ) async throws -> TrozoRecibido {
        var cabeceras = cabeceras(idempotencia: idempotencia)
        cabeceras["Content-Type"] = "application/octet-stream"
        let respuesta = try await bytes.subir(
            metodo: "PUT",
            ruta: Ruta.app(Self.app) + "/subidas/\(Ruta.segmento(subida))/trozos" + Ruta.consulta(["desde": String(desde)]),
            cabeceras: cabeceras,
            datos: datos,
            progreso: progreso
        )
        return try Self.decodificar(TrozoRecibido.self, respuesta)
    }

    /// `POST /subidas/<id>/cerrar`: ya está entera; el servidor le da su sitio y su ID.
    public func cerrarSubida(_ subida: String, idempotencia: String) async throws -> ResultadoDeOperacion {
        try await json("POST", "/subidas/\(Ruta.segmento(subida))/cerrar", idempotencia: idempotencia)
    }

    /// `DELETE /subidas/<id>`.
    public func cancelarSubida(_ subida: String) async throws {
        try await traducir {
            try await cliente.pedirSinRespuesta(
                en: Self.app, metodo: "DELETE", ruta: "/subidas/\(Ruta.segmento(subida))", idempotencia: Idempotencia.nueva()
            )
        }
    }

    // MARK: - Compartir (permiso `enviar`)

    /// `POST /compartir`: un enlace con caducidad (segundos) y usos. El `token` y la `url` solo salen aquí.
    public func compartir(id: String, caduca segundos: Int, usos: Int, idempotencia: String = Idempotencia.nueva()) async throws -> Enlace {
        struct Cuerpo: Encodable { let id: String; let caduca: Int; let usos: Int }
        return try await json("POST", "/compartir", cuerpo: Cuerpo(id: id, caduca: segundos, usos: usos), idempotencia: idempotencia)
    }

    /// `DELETE /compartir/<id>`: la siguiente petición con ese enlace ya no vale.
    public func revocar(enlace id: String) async throws {
        try await traducir {
            try await cliente.pedirSinRespuesta(
                en: Self.app, metodo: "DELETE", ruta: "/compartir/\(Ruta.segmento(id))", idempotencia: Idempotencia.nueva()
            )
        }
    }

    // MARK: - Lo de debajo

    /// A qué se refiere una operación: un documento por su ID (sigue valiendo aunque se mueva) o algo por su ruta (las carpetas).
    public enum Objetivo: Hashable, Sendable, Codable {
        case id(String)
        case ruta(String)

        /// El ID si lo hay; si no, la ruta.
        public static func de(_ elemento: Elemento) -> Objetivo {
            if !elemento.esCarpeta, let id = elemento.idDocumento { return .id(id) }
            return .ruta(elemento.ruta)
        }
    }

    struct CuerpoDeMovimiento: Encodable {
        let id: String?
        let ruta: String?
        let carpeta: String?
        let nombre: String?

        init(_ objeto: Objetivo, carpeta: String?, nombre: String?) {
            switch objeto {
            case let .id(id): self.id = id; ruta = nil
            case let .ruta(ruta): id = nil; self.ruta = RutaArchivos.limpiar(ruta)
            }
            self.carpeta = carpeta.map(RutaArchivos.limpiar)
            self.nombre = nombre
        }

        func encode(to encoder: any Encoder) throws {
            enum Claves: String, CodingKey { case id, ruta, carpeta, nombre }
            var c = encoder.container(keyedBy: Claves.self)
            try c.encodeIfPresent(id, forKey: .id)
            try c.encodeIfPresent(ruta, forKey: .ruta)
            try c.encodeIfPresent(carpeta, forKey: .carpeta)
            try c.encodeIfPresent(nombre, forKey: .nombre)
        }
    }

    private func json<T: Decodable>(
        _ metodo: String,
        _ ruta: String,
        consulta: [String: String?] = [:],
        cuerpo: (any Encodable)? = nil,
        idempotencia: String? = nil
    ) async throws -> T {
        try await traducir {
            try await cliente.pedir(en: Self.app, metodo: metodo, ruta: ruta, consulta: consulta, cuerpo: cuerpo, idempotencia: idempotencia)
        }
    }

    /// Lo que `ClienteAtenea` deja pasar como `URLError` (no encontrar el nombre, una conexión segura que falla…) también es «sin
    /// conexión»: así la cola y la copia lo tratan igual que un corte.
    private func traducir<T>(_ hacer: () async throws -> T) async throws -> T {
        do {
            return try await hacer()
        } catch let error as URLError {
            throw TransporteBytesURLSession.traducir(error)
        }
    }

    private func cabeceras(idempotencia: String?) -> [String: String] {
        var cabeceras: [String: String] = [
            "Accept": "application/json",
            "Accept-Language": "es",
            "User-Agent": cliente.configuracion.agente,
            "Authorization": "Bearer \(credencial.clave)"
        ]
        if let idempotencia { cabeceras["Idempotency-Key"] = idempotencia }
        return cabeceras
    }

    static func decodificar<T: Decodable>(_ tipo: T.Type, _ respuesta: Respuesta) throws -> T {
        guard (200 ..< 300).contains(respuesta.estado) else {
            throw ErrorAtenea.leer(estado: respuesta.estado, cuerpo: respuesta.cuerpo)
        }
        let decodificador = JSONDecoder()
        decodificador.dateDecodingStrategy = .custom { decoder in
            let c = try decoder.singleValueContainer()
            let texto = try c.decode(String.self)
            guard let fecha = FormatoFecha.leerIso(texto) else {
                throw DecodingError.dataCorruptedError(in: c, debugDescription: "no es una fecha ISO 8601: \(texto)")
            }
            return fecha
        }
        do {
            return try decodificador.decode(T.self, from: respuesta.cuerpo)
        } catch {
            throw ErrorTransporte.respuestaIlegible(String(describing: error))
        }
    }
}
