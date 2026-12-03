// SPDX-License-Identifier: AGPL-3.0
// El cliente del correo: las acciones del prototipo, por la puerta y con la clave del dispositivo.

import AteneaKit
import Foundation

/// Habla con el servidor del correo a través de la puerta.
///
/// Cada acción va a `POST /api/v1/correo/acciones/<accion>`, con los argumentos del prototipo en el cuerpo y su resultado en la
/// respuesta. Es la única pieza que hay que tocar si el servidor decide montar las acciones de otra manera: el resto de la app no
/// sabe de rutas.
public struct ClienteCorreo: Sendable {
    /// El prefijo de la app en la puerta (§3).
    public static let app = "correo"

    public let cliente: ClienteAtenea

    public init(cliente: ClienteAtenea) {
        self.cliente = cliente
    }

    public init(credencial: CredencialDispositivo, transporte: (any Transporte)? = nil) {
        cliente = credencial.cliente(transporte: transporte)
    }

    // MARK: - Lectura

    /// `cuentas`: todas las cuentas, con su estado.
    public func cuentas() async throws -> [Cuenta] {
        try await accion("cuentas")
    }

    /// `carpetas`: las de una cuenta o las de todas.
    public func carpetas(cuenta: String? = nil) async throws -> [CarpetasDeCuenta] {
        try await accion("carpetas", argumentos(cuenta: cuenta))
    }

    /// `buscar`: la copia local del servidor, con la sintaxis de siempre.
    public func buscar(
        consulta: String? = nil,
        cuenta: String? = nil,
        carpeta: String? = nil,
        limite: Int = 50,
        noLeidos: Bool = false,
        destacados: Bool = false
    ) async throws -> (mensajes: [MensajeResumen], total: Int) {
        var argumentos = argumentos(cuenta: cuenta)
        argumentos["consulta"] = consulta.map(ValorJSON.texto)
        argumentos["carpeta"] = carpeta.map(ValorJSON.texto)
        argumentos["limite"] = .numero(Double(limite))
        argumentos["con_total"] = .booleano(true)
        if noLeidos { argumentos["no_leidos"] = .booleano(true) }
        if destacados { argumentos["destacados"] = .booleano(true) }
        return try await accionQuePuedeSerLista("buscar", argumentos)
    }

    /// `leer`: el mensaje entero. `marcarLeido` lo marca como leído de paso, y eso **escribe** en el buzón: el servidor pide
    /// `gestionar`, no `leer` (es la única acción de lectura que cambia algo). La app solo lo pide si tiene ese permiso.
    public func leer(id: String, marcarLeido: Bool = false) async throws -> MensajeCompleto {
        var argumentos: [String: ValorJSON] = ["id": .texto(id)]
        argumentos["marcar_leido"] = .booleano(marcarLeido)
        return try await accion("leer", argumentos)
    }

    /// `GET /api/v1/correo/correos`: la lista paginada del contrato (§5), con el cursor **opaco** de la puerta.
    ///
    /// Es la ruta con la que se pasa de página: devuelve `siguiente` (una cadena) y se le devuelve tal cual en `despues`. La acción
    /// `buscar` no sirve para eso: su cursor es un objeto de la copia, no el del contrato, y la app no tiene por qué saberlo.
    ///
    /// Pide `hilos=true`: un servidor que lo sabe hacer pone en cada correo su conversación (`hilo`, `mensajes_en_hilo` y
    /// `sin_leer_en_hilo`) y la bandeja enseña una fila por conversación; uno que no, lo ignora y la lista es la de siempre.
    public func correos(
        cuenta: String? = nil,
        carpeta: String? = nil,
        consulta: String? = nil,
        limite: Int = 50,
        despues: String? = nil
    ) async throws -> PaginaDeCorreos {
        let parametros: [String: String?] = [
            "limite": String(min(max(limite, 1), 200)),
            "despues": despues,
            "carpeta": carpeta,
            "cuenta": cuenta,
            "q": consulta,
            "hilos": "true",
        ]
        return try await cliente.pedir(en: Self.app, metodo: "GET", ruta: "/correos", consulta: parametros)
    }

    /// `hilo`: la conversación entera, del más viejo al más nuevo.
    public func hilo(id: String) async throws -> [MensajeDeHilo] {
        try await accion("hilo", ["id": .texto(id)])
    }

    /// `preparar`: lo que hace falta para responder o reenviar. No manda nada.
    public func preparar(id: String, modo: ModoRespuesta, aTodos: Bool = false) async throws -> Preparado {
        try await accion(
            "preparar",
            ["id": .texto(id), "modo": .texto(modo.rawValue), "a_todos": .booleano(aTodos)]
        )
    }

    /// `adjunto`: los bytes de un adjunto, en texto o en base64.
    public func adjunto(id: String, indice: Int) async throws -> ContenidoAdjunto {
        try await accion("adjunto", ["id": .texto(id), "indice": .numero(Double(indice))])
    }

    /// `borradores`: los que hay en la carpeta de borradores.
    public func borradores(cuenta: String? = nil, limite: Int = 20) async throws -> [MensajeResumen] {
        var argumentos = argumentos(cuenta: cuenta)
        argumentos["limite"] = .numero(Double(limite))
        return try await accion("borradores", argumentos)
    }

    // MARK: - Escritura

    /// `enviar`: el mensaje sale por el proveedor de la cuenta. Lleva su clave de idempotencia.
    public func enviar(_ envio: Envio, idempotencia: String) async throws -> ResultadoEnvio {
        try await accion("enviar", envio.argumentos, idempotencia: idempotencia)
    }

    /// `marcar`: leído y destacado.
    ///
    /// Si **ninguno** se hizo, el servidor contesta con un error (`404 no_esta` o `422 no_se_hizo`) y llega aquí como tal. Si se
    /// hizo alguno, contesta `200` con `hechos`, `errores` y `pendientes`: quien llama mira el resultado y dice lo que no se hizo.
    public func marcar(ids: [String], leido: Bool? = nil, destacado: Bool? = nil) async throws -> ResultadoAccion {
        var argumentos: [String: ValorJSON] = ["ids": .lista(ids.map(ValorJSON.texto))]
        argumentos["leido"] = leido.map(ValorJSON.booleano)
        argumentos["destacado"] = destacado.map(ValorJSON.booleano)
        let resultado: ResultadoAccion = try await accion("marcar", argumentos)
        try resultado.exigirQueSeHizoAlgo()
        return resultado
    }

    /// `mover`: a una carpeta, o a uno de los usos de siempre (`archivar`, `papelera`, `entrada`, `spam`).
    ///
    /// «Archivar» se manda como `archivo`: el servidor resuelve los usos `archivo`/`archive` a la carpeta de Archivo de la cuenta
    /// (su `USOS_MOVER`), y con `archivar` a secas lo trataba como el nombre literal de una carpeta y el proveedor contestaba
    /// «no existe la carpeta de destino». La app sigue diciendo «archivar» por dentro, que es el nombre del prototipo.
    public func mover(ids: [String], destino: String) async throws -> ResultadoAccion {
        let resultado: ResultadoAccion = try await accion(
            "mover",
            ["ids": .lista(ids.map(ValorJSON.texto)), "destino": .texto(Self.destinoParaElServidor(destino))]
        )
        try resultado.exigirQueSeHizoAlgo()
        return resultado
    }

    /// El nombre que entiende el servidor de un uso de los de siempre.
    public static func destinoParaElServidor(_ destino: String) -> String {
        switch destino.lowercased() {
        case "archivar": return "archivo"
        default: return destino
        }
    }

    /// `etiquetar`: poner o quitar una carpeta o etiqueta.
    public func etiquetar(ids: [String], carpeta: String, quitar: Bool = false) async throws -> ResultadoAccion {
        try await accion(
            "etiquetar",
            ["ids": .lista(ids.map(ValorJSON.texto)), "carpeta": .texto(carpeta), "quitar": .booleano(quitar)]
        )
    }

    /// `guardar_borrador`: dejar el mensaje en Borradores sin enviarlo.
    public func guardarBorrador(_ envio: Envio) async throws -> ResultadoEnvio {
        try await accion("guardar_borrador", envio.argumentos)
    }

    /// `enviar_borrador`.
    public func enviarBorrador(id: String) async throws -> ResultadoEnvio {
        try await accion("enviar_borrador", ["id": .texto(id)])
    }

    /// `borrar_borrador`.
    public func borrarBorrador(id: String) async throws -> ResultadoAccion {
        try await accion("borrar_borrador", ["id": .texto(id)])
    }

    /// `deshacer_envio`: lo que hace el «deshacer» de unos segundos, cuando el servidor guarda el envío.
    ///
    /// El `id` que pide es el **`envio`** que devolvió `enviar`, no el `c_…` del correo: son dos identificadores distintos. Si el
    /// envío ya salió, el servidor contesta `409 no_se_puede_deshacer`.
    public func deshacerEnvio(id: String) async throws {
        let _: ValorJSON = try await accion("deshacer_envio", ["id": .texto(id)])
    }

    /// El resumen de salud del servidor del correo (lo usa la pantalla de Ajustes).
    public func salud() async throws -> ValorJSON {
        try await accion("salud")
    }

    // MARK: - Los bajos

    /// Una acción cualquiera, con sus argumentos. Devuelve el resultado tal cual (JSON).
    ///
    /// Va a `POST /api/v1/correo/acciones/<accion>`, que el servidor acepta igual que `POST /api/v1/correo/<accion>`; la respuesta
    /// es el resultado de la acción sin envoltorio, como manda su `docs/API.md`.
    public func accionJSON(
        _ nombre: String,
        _ argumentos: [String: ValorJSON] = [:],
        idempotencia: String? = nil
    ) async throws -> ValorJSON {
        try await cliente.pedir(
            en: Self.app,
            metodo: "POST",
            ruta: "/acciones/\(Ruta.escapes(nombre))",
            cuerpo: argumentos,
            idempotencia: idempotencia
        )
    }

    /// Una acción cuyo resultado se lee como un tipo concreto.
    public func accion<T: Decodable>(
        _ nombre: String,
        _ argumentos: [String: ValorJSON] = [:],
        idempotencia: String? = nil
    ) async throws -> T {
        let bruto = try await accionJSON(nombre, argumentos, idempotencia: idempotencia)
        return try DecodificadorCorreo.leer(T.self, de: bruto)
    }

    private func accionQuePuedeSerLista(
        _ nombre: String,
        _ argumentos: [String: ValorJSON]
    ) async throws -> (mensajes: [MensajeResumen], total: Int) {
        let bruto = try await accionJSON(nombre, argumentos)
        if let correos = bruto["correos"], case .lista = correos, let total = bruto["total"]?.entero {
            return (try DecodificadorCorreo.leer([MensajeResumen].self, de: correos), total)
        }
        if case .lista = bruto {
            let mensajes = try DecodificadorCorreo.leer([MensajeResumen].self, de: bruto)
            return (mensajes, mensajes.count)
        }
        let mensajes: [MensajeResumen] = try DecodificadorCorreo.leer([MensajeResumen].self, de: bruto)
        return (mensajes, mensajes.count)
    }

    private func argumentos(cuenta: String?) -> [String: ValorJSON] {
        var argumentos: [String: ValorJSON] = [:]
        argumentos["cuenta"] = cuenta.map(ValorJSON.texto)
        return argumentos
    }
}

/// Una página de la lista del correo (`GET /correos`): lo que trae y el cursor para la siguiente, tal cual lo dio el servidor.
public struct PaginaDeCorreos: Hashable, Sendable, Decodable {
    public var mensajes: [MensajeResumen]
    /// El cursor opaco de la página siguiente (`null` en la última).
    public var siguiente: String?

    public init(mensajes: [MensajeResumen] = [], siguiente: String? = nil) {
        self.mensajes = mensajes
        self.siguiente = siguiente
    }

    enum CodingKeys: String, CodingKey {
        case correos, siguiente
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        mensajes = try contenedor.decodeIfPresent([MensajeResumen].self, forKey: .correos) ?? []
        // El contrato (§5) dice que el cursor es **siempre una cadena**; si algún servidor lo mandara como objeto, se descarta en
        // vez de romper la lista entera (la primera página se ve igual y se puede volver a pedir sin cursor).
        siguiente = try? contenedor.decodeIfPresent(String.self, forKey: .siguiente)
    }
}

extension ResultadoAccion {
    /// Un `{ "hechos": [], "errores": [{ "id", "error" }] }` **no** es un éxito: el servidor no pudo con lo que se le pidió
    /// (una carpeta que no existe, un permiso, un correo que ya no está) y la app tiene que decirlo, no dar el cambio por hecho.
    ///
    /// El servidor de ahora ya no lo contesta así (es un `404 no_esta` o un `422 no_se_hizo`), pero uno de antes sí. Lo que quedó
    /// en la cola del servidor (`pendientes`) no es un fallo: se hará.
    func exigirQueSeHizoAlgo() throws {
        guard hechos.isEmpty, pendientes.isEmpty, let primero = errores.first else { return }
        throw ErrorAtenea(codigo: primero.codigo ?? "no_se_hizo", mensaje: primero.error, estado: 200)
    }

    /// Los ids que el servidor dice que **no** se hicieron.
    public var noHechos: [String] { errores.map(\.id) }

    /// Si se hizo todo lo pedido, sin errores ni pendientes.
    public var completo: Bool { errores.isEmpty && pendientes.isEmpty }
}

/// Lee las respuestas del correo sin pelearse con las formas: acepta el resultado suelto o dentro de `resultado`.
enum DecodificadorCorreo {
    static func leer<T: Decodable>(_ tipo: T.Type, de valor: ValorJSON) throws -> T {
        let datos = try JSONEncoder().encode(valor)
        if let sobre = try? JSONDecoder().decode(Sobre<T>.self, from: datos) {
            return sobre.resultado
        }
        return try JSONDecoder().decode(T.self, from: datos)
    }

    private struct Sobre<T: Decodable>: Decodable {
        let resultado: T
    }
}

/// Qué se quiere hacer con un mensaje.
public enum ModoRespuesta: String, Sendable, CaseIterable {
    case responder
    case reenviar
}

/// Lo que se manda al enviar: lo justo, con los nombres del prototipo.
public struct Envio: Hashable, Sendable {
    public var cuenta: String
    public var de: String?
    public var para: [String]
    public var cc: [String]
    public var cco: [String]
    public var asunto: String
    public var texto: String
    /// La firma del original, ya citada, si es una respuesta.
    public var enRespuestaA: String?
    public var referencias: [String]
    public var hilo: String?
    /// Los adjuntos de otro correo que se mandan con este (el reenvío): `{ de, indice }`, que el servidor lee él mismo.
    public var adjuntos: [AdjuntoReferido]

    public init(
        cuenta: String,
        de: String? = nil,
        para: [String] = [],
        cc: [String] = [],
        cco: [String] = [],
        asunto: String = "",
        texto: String = "",
        enRespuestaA: String? = nil,
        referencias: [String] = [],
        hilo: String? = nil,
        adjuntos: [AdjuntoReferido] = []
    ) {
        self.cuenta = cuenta
        self.de = de
        self.para = para
        self.cc = cc
        self.cco = cco
        self.asunto = asunto
        self.texto = texto
        self.enRespuestaA = enRespuestaA
        self.referencias = referencias
        self.hilo = hilo
        self.adjuntos = adjuntos
    }

    /// Los argumentos, con los nombres que entiende el servidor.
    public var argumentos: [String: ValorJSON] {
        var argumentos: [String: ValorJSON] = [
            "cuenta": .texto(cuenta),
            "para": .lista(para.map(ValorJSON.texto)),
            "cc": .lista(cc.map(ValorJSON.texto)),
            "cco": .lista(cco.map(ValorJSON.texto)),
            "asunto": .texto(asunto),
            "texto": .texto(texto)
        ]
        argumentos["de"] = de.map(ValorJSON.texto)
        argumentos["en_respuesta_a"] = enRespuestaA.map(ValorJSON.texto)
        argumentos["referencias"] = .lista(referencias.map(ValorJSON.texto))
        argumentos["hilo"] = hilo.map(ValorJSON.texto)
        if !adjuntos.isEmpty {
            argumentos["adjuntos"] = .lista(adjuntos.map { referido in
                .objeto(["de": .texto(referido.de), "indice": .numero(Double(referido.indice))])
            })
        }
        return argumentos
    }

    /// Si se puede mandar: una cuenta, a quién y asunto (el servidor no acepta un envío sin asunto: `OBLIGATORIO.enviar`).
    public var estaListo: Bool {
        !cuenta.isEmpty && !para.isEmpty && !asunto.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// Un adjunto de otro correo, por referencia: el servidor lo lee de su copia (`{ de, indice }` en `adjuntos`, su `docs/API.md`).
/// Así el reenvío lleva los adjuntos del original sin bajarlos al aparato y volverlos a subir.
public struct AdjuntoReferido: Hashable, Sendable {
    public var de: String
    public var indice: Int

    public init(de: String, indice: Int) {
        self.de = de
        self.indice = indice
    }
}
