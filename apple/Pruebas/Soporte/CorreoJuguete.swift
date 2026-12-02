// SPDX-License-Identifier: AGPL-3.0
// El servidor del correo de juguete: una puerta y las acciones del prototipo, para probar la app sin nada de fuera.
//
// Contesta en 127.0.0.1, pide la clave del dispositivo en `Authorization` y guarda en memoria un correo de mentira. Las acciones y
// sus respuestas son las del prototipo (`buscar`, `leer`, `hilo`, `preparar`, `enviar`, `mover`, `marcar`, `carpetas`, `borradores`).

import AteneaKit
import AteneaKitJuguete
import Foundation

#if canImport(Darwin)
import Darwin
#endif

/// La puerta + el servidor del correo, en pequeño.
public final class CorreoJuguete: @unchecked Sendable {
    /// La clave que hay que mandar en `Authorization: Bearer`.
    public let clave: String
    /// El código de emparejamiento que vale.
    public let codigo: String
    public let identificadorDispositivo: String

    private let bloqueo = NSLock()
    private let servidor: ServidorJuguete
    private var mensajes: [Mensaje]
    private var enviados: [(id: String, para: [String], asunto: String, texto: String, idempotencia: String?)] = []
    private var deshechos: [String] = []
    private var peticiones: [ServidorJuguete.Solicitud] = []
    private var codigosUsados: Set<String> = []
    private var respuestasDeEnvio: [String: [String: Any]] = [:]
    private var envios: [String: Bool] = [:]
    private var numeroDeEnvio = 0
    private var revocado = false
    /// El estado con el que contesta `enviar`: `retenido` (lo normal), `enviado` o `dudoso`.
    public var estadoDelEnvio = "retenido"
    /// Los segundos que dice el servidor que retiene el envío.
    public var segundosDeRetencion = 5

    public var base: URL { servidor.base }

    /// Un mensaje del juguete.
    struct Mensaje {
        var id: String
        var cuenta: String
        var fecha: String
        var de: String
        var para: String
        var asunto: String
        var extracto: String
        var texto: String
        var leido: Bool
        var destacado: Bool
        var carpeta: String
        var hilo: String
        var messageID: String
        /// El cuerpo en HTML, como lo manda el servidor de verdad (`null` si solo hay texto).
        var html: String? = nil
    }

    public init(
        clave: String = "clave-de-juguete-0123456789",
        codigo: String = "ABCD2345",
        identificadorDispositivo: String = "d_1",
        mensajes: [(id: String, cuenta: String, fecha: String, de: String, asunto: String, texto: String)] = [
            ("c_000000000001", "ana@ejemplo.com", "2026-11-26T09:30:00Z", "Leo Ejemplo <leo@ejemplo.com>", "Presupuesto de noviembre", "Hola Ana:\n\nTe mando el presupuesto cerrado.\n\n> Lo de octubre quedó pendiente.\n"),
            ("c_000000000002", "leo@ejemplo.com", "2026-11-25T18:00:00Z", "Ana Ejemplo <ana@ejemplo.com>", "Re: presupuesto", "Perfecto, lo miro mañana.\n"),
            ("c_000000000003", "ana@ejemplo.com", "2026-11-20T12:00:00Z", "Boletín <boletin@ejemplo.com>", "Novedades del mes", "Esto es un boletín con enlaces.\n")
        ]
    ) throws {
        self.clave = clave
        self.codigo = codigo
        self.identificadorDispositivo = identificadorDispositivo
        self.mensajes = mensajes.enumerated().map { indice, fila in
            Mensaje(
                id: fila.id,
                cuenta: fila.cuenta,
                fecha: fila.fecha,
                de: fila.de,
                para: "ana@ejemplo.com",
                asunto: fila.asunto,
                extracto: String(fila.texto.prefix(60)),
                texto: fila.texto,
                leido: indice == 2,
                destacado: false,
                carpeta: "Recibidos",
                hilo: "hilo-\(indice)",
                messageID: "<\(fila.id)@ejemplo.com>",
                html: nil
            )
        }

        let caja = CajaDelJuguete()
        let servidor = try ServidorJuguete { solicitud in
            guard let juguete = caja.juguete else {
                return .error(500, "sin_juguete", "el juguete no está")
            }
            return juguete.contestar(solicitud)
        }
        self.servidor = servidor
        caja.juguete = self
        servidor.arrancar()
    }

    deinit {
        servidor.parar()
    }

    // MARK: - Lo que ha pasado

    /// Los correos que se han mandado, en orden.
    public var correosEnviados: [(id: String, para: [String], asunto: String, texto: String, idempotencia: String?)] {
        bloqueo.withLock { enviados }
    }

    /// Los envíos que se han deshecho (por su `envio`, que es lo que pide el servidor).
    public var enviosDeshechos: [String] {
        bloqueo.withLock { deshechos }
    }

    /// Simula que la instalación ya no reconoce la clave (el dueño revocó el aparato).
    public func revocar() {
        bloqueo.withLock { revocado = true }
    }

    /// Las peticiones recibidas.
    public var recibidas: [ServidorJuguete.Solicitud] {
        bloqueo.withLock { peticiones }
    }

    /// Le pone HTML a un mensaje del juguete (como el `html` que manda el servidor de verdad).
    public func ponerHTML(_ html: String, en id: String) {
        bloqueo.withLock {
            if let indice = mensajes.firstIndex(where: { $0.id == id }) { mensajes[indice].html = html }
        }
    }

    /// Cómo está un mensaje (para comprobar que se ha archivado o marcado).
    public func estadoDe(_ id: String) -> (leido: Bool, destacado: Bool, carpeta: String)? {
        bloqueo.withLock {
            guard let mensaje = mensajes.first(where: { $0.id == id }) else { return nil }
            return (mensaje.leido, mensaje.destacado, mensaje.carpeta)
        }
    }

    // MARK: - El despacho

    private func contestar(_ solicitud: ServidorJuguete.Solicitud) -> ServidorJuguete.Respuesta {
        bloqueo.withLock { peticiones.append(solicitud) }

        if solicitud.camino == "/salud" {
            // La puerta contesta `estado`, no `ok`.
            return .json(#"{"estado":"ok","version":"juguete-correo-1","apps":["correo"]}"#)
        }
        if solicitud.camino == "/api/v1/dispositivos/emparejar" {
            let cuerpo = solicitud.json
            guard (cuerpo["codigo"] as? String)?.uppercased() == codigo else {
                return .error(400, "codigo_invalido", "ese código no vale o ha caducado")
            }
            let repetido = bloqueo.withLock { () -> Bool in
                if codigosUsados.contains(codigo) { return true }
                codigosUsados.insert(codigo)
                return false
            }
            guard !repetido else {
                return .error(400, "codigo_usado", "ese código ya se usó para otro aparato")
            }
            // La forma de la puerta: `id`, `permisos` como cadena y 201.
            return ServidorJuguete.Respuesta(
                estado: 201,
                json: #"""
                {"id":"\#(identificadorDispositivo)","tipo":"dispositivo","nombre":"Juguete","sujeto":"dispositivo:\#(identificadorDispositivo)","permisos":"leer,enviar,gestionar","clave":"\#(clave)","creado":"2026-12-01T14:05:00Z"}
                """#
            )
        }
        if bloqueo.withLock({ revocado }) {
            return .error(401, "sin_sesion", "esa clave ya no vale: el aparato está revocado")
        }
        guard solicitud.cabecera("Authorization") == "Bearer \(clave)" else {
            return .error(401, "sin_sesion", "hace falta la clave del dispositivo")
        }
        // `GET /api/v1/correo/correos`: la lista paginada del contrato (§5), con su cursor opaco (`cursor-<n>`).
        if solicitud.metodo == "GET", solicitud.camino == "/api/v1/correo/correos" {
            return listaPaginada(solicitud.consulta)
        }
        if solicitud.camino.hasPrefix("/api/v1/correo/usos/") {
            return .json(#"{"id":"c_000000000001","cita":"[correo: c_000000000001 · 2026-11-26 · «Presupuesto de noviembre»]","usos":["Diario/2026-11-26.md"]}"#)
        }
        if solicitud.camino == "/api/v1/eventos" || solicitud.camino == "/api/v1/correo/eventos" {
            // El de la puerta es `/api/v1/eventos` (§8). Un flujo que contesta 200 y cierra: el caso que hay que saber
            // reconectar sin martillear.
            return .eventos("")
        }
        if solicitud.metodo == "POST", solicitud.camino == "/api/v1/dispositivos/avisos" {
            return ServidorJuguete.Respuesta(estado: 201, json: #"{"token":"\#(solicitud.json["token"] as? String ?? "")"}"#)
        }
        guard solicitud.camino.hasPrefix("/api/v1/correo/acciones/") else {
            return .error(404, "no_encontrado", "el juguete no tiene «\(solicitud.camino)»")
        }
        let accion = String(solicitud.camino.dropFirst("/api/v1/correo/acciones/".count))
        let argumentos = solicitud.json
        let idempotencia = solicitud.cabecera("Idempotency-Key")

        switch accion {
        case "cuentas":
            return .json("""
            [
              {"id":"ana","correo":"ana@ejemplo.com","tipo":"imap","estado":"al día","remitentes":["ana@ejemplo.com"],"carpetas":["Recibidos (entrada)","Enviados (enviados)"]},
              {"id":"leo","correo":"leo@ejemplo.com","tipo":"gmail","estado":"al día","remitentes":[],"carpetas":["Recibidos (entrada)"]}
            ]
            """)
        case "carpetas":
            return .json("""
            [
              {"cuenta":"ana@ejemplo.com","carpetas":[{"ruta":"Recibidos","nombre":"Recibidos","uso":"entrada","no_leidos":2},{"ruta":"Enviados","nombre":"Enviados","uso":"enviados"}]},
              {"cuenta":"leo@ejemplo.com","carpetas":[{"ruta":"Recibidos","nombre":"Recibidos","uso":"entrada"}]}
            ]
            """)
        case "buscar", "borradores":
            return buscar(argumentos, soloBorradores: accion == "borradores")
        case "leer":
            return leer(argumentos)
        case "hilo":
            return hilo(argumentos)
        case "preparar":
            return preparar(argumentos)
        case "enviar":
            return enviar(argumentos, idempotencia: idempotencia)
        case "deshacer_envio":
            // El servidor pide el `envio` (no el `c_…` del correo) y solo deja deshacer lo retenido.
            let id = argumentos["id"] as? String ?? argumentos["envio"] as? String ?? ""
            let retenido = bloqueo.withLock { envios[id] ?? false }
            guard retenido else {
                return .error(404, "no_esta", "no hay el envío \(id)")
            }
            bloqueo.withLock {
                deshechos.append(id)
                envios[id] = false
            }
            return .json(#"{"deshecho":true,"envio":"\#(id)","estado":"deshecho"}"#)
        case "mover":
            return mover(argumentos)
        case "marcar":
            return marcar(argumentos)
        case "guardar_borrador":
            return .json(#"{"id":null,"de":"ana@ejemplo.com","para":[]}"#)
        case "adjunto":
            return .json(#"{"nombre":"nota.txt","tipo":"text/plain","texto":"hola"}"#)
        case "salud":
            return .json(#"{"ok":true,"cuentas":2}"#)
        case "usos":
            return .json(#"{"id":"c_000000000001","cita":"[correo: c_000000000001 · 2026-11-26 · «Presupuesto de noviembre»]","usos":["Diario/2026-11-26.md"]}"#)
        default:
            return .error(404, "accion_desconocida", "el juguete no sabe «\(accion)»")
        }
    }

    /// Una página de la lista del contrato (§5): `limite`, `despues` (el cursor `cursor-<n>`) y `siguiente`.
    private func listaPaginada(_ consulta: [String: String]) -> ServidorJuguete.Respuesta {
        let limite = min(max(Int(consulta["limite"] ?? "") ?? 50, 1), 200)
        let carpeta = consulta["carpeta"] ?? "Recibidos"
        let cuenta = consulta["cuenta"]
        let desde = max(Int((consulta["despues"] ?? "").replacingOccurrences(of: "cursor-", with: "")) ?? 0, 0)
        let lista = bloqueo.withLock {
            mensajes.filter { mensaje in
                if Self.carpetaDeUso(carpeta) != mensaje.carpeta { return false }
                if let cuenta, mensaje.cuenta.lowercased() != cuenta.lowercased() { return false }
                return true
            }
        }
        let trozo = Array(lista.dropFirst(desde).prefix(limite))
        let siguiente = desde + trozo.count < lista.count ? "cursor-\(desde + trozo.count)" : nil
        let filas = trozo.map(fila).joined(separator: ",")
        let cursor = siguiente.map { "\"\($0)\"" } ?? "null"
        return .json(#"{"correos":[\#(filas)],"siguiente":\#(cursor)}"#)
    }

    private func fila(_ mensaje: Mensaje) -> String {
        return #"""
        {"id":"\#(mensaje.id)","cuenta":"\#(mensaje.cuenta)","fecha":"\#(mensaje.fecha)","de":"\#(mensaje.de)","para":"\#(mensaje.para)","asunto":"\#(escaparTexto(mensaje.asunto))","extracto":"\#(escaparTexto(mensaje.extracto))","leido":\#(mensaje.leido),"destacado":\#(mensaje.destacado),"carpetas":["\#(mensaje.carpeta)"]}
        """#
    }

    private func buscar(_ argumentos: [String: Any], soloBorradores: Bool) -> ServidorJuguete.Respuesta {
        let consulta = (argumentos["consulta"] as? String)?.lowercased() ?? ""
        let cuenta = argumentos["cuenta"] as? String
        let noLeidos = argumentos["no_leidos"] as? Bool ?? false
        let destacados = argumentos["destacados"] as? Bool ?? false
        let limite = min(max(argumentos["limite"] as? Int ?? 20, 1), 200)
        let carpeta = (argumentos["carpeta"] as? String) ?? "Recibidos"
        let lista = bloqueo.withLock { () -> [Mensaje] in
            mensajes.filter { mensaje in
                if soloBorradores { return mensaje.carpeta == "Borradores" }
                // Como `motor.mjs`: la carpeta se pide de verdad, y los usos de siempre («archivar», «papelera»…) valen.
                let pedida = Self.carpetaDeUso(carpeta)
                if mensaje.carpeta != pedida { return false }
                if let cuenta {
                    let buscada = cuenta.lowercased()
                    if mensaje.cuenta.lowercased() != buscada { return false }
                }
                if noLeidos, mensaje.leido { return false }
                if destacados, !mensaje.destacado { return false }
                if !consulta.isEmpty,
                   !mensaje.asunto.lowercased().contains(consulta),
                   !mensaje.texto.lowercased().contains(consulta),
                   !mensaje.de.lowercased().contains(consulta)
                {
                    return false
                }
                return true
            }
            .prefix(limite)
            .map { $0 }
        }
        let filas = lista.map(fila).joined(separator: ",")
        return .json(#"{"total":\#(lista.count),"mostrando":\#(lista.count),"correos":[\#(filas)]}"#)
    }

    /// El nombre de carpeta al que se refiere un uso de los de siempre.
    static func carpetaDeUso(_ uso: String) -> String {
        switch uso.lowercased() {
        case "recibidos", "entrada", "inbox": return "Recibidos"
        case "enviados", "sent": return "Enviados"
        case "archivo", "archivados", "archivar": return "Archivo"
        case "papelera", "trash": return "Papelera"
        case "borradores", "drafts": return "Borradores"
        default: return uso
        }
    }

    private func leer(_ argumentos: [String: Any]) -> ServidorJuguete.Respuesta {
        guard let id = argumentos["id"] as? String else {
            return .error(422, "falta_id", "falta el id del correo")
        }
        let mensaje = bloqueo.withLock { () -> Mensaje? in
            guard let indice = mensajes.firstIndex(where: { $0.id == id }) else { return nil }
            if argumentos["marcar_leido"] as? Bool == true {
                mensajes[indice].leido = true
            }
            return mensajes[indice]
        }
        guard let mensaje else {
            return .error(404, "no_encontrado", "ese correo no está")
        }
        return .json("""
        {"id":"\(mensaje.id)","cuenta":"\(mensaje.cuenta)","fecha":"\(mensaje.fecha)","de":"\(mensaje.de)","para":"\(mensaje.para)","asunto":"\(escapar(mensaje.asunto))","texto":"\(escaparTexto(mensaje.texto))","destacado":\(mensaje.destacado),"carpetas":["\(mensaje.carpeta)"],"mensajes_en_hilo":1,"html":\(mensaje.html.map { "\"\(escaparTexto($0))\"" } ?? "null")}
        """)
    }

    private func hilo(_ argumentos: [String: Any]) -> ServidorJuguete.Respuesta {
        guard let id = argumentos["id"] as? String else {
            return .error(422, "falta_id", "falta el id del correo")
        }
        let mensajes = bloqueo.withLock { self.mensajes }
        guard let mensaje = mensajes.first(where: { $0.id == id }) else {
            return .error(404, "no_encontrado", "ese correo no está")
        }
        let delHilo = mensajes.filter { $0.hilo == mensaje.hilo }
        let filas = delHilo.map { anterior in
            #"{"id":"\#(anterior.id)","cuenta":"\#(anterior.cuenta)","fecha":"\#(anterior.fecha)","de":"\#(anterior.de)","para":["\#(anterior.para)"],"asunto":"\#(escapar(anterior.asunto))","texto":"\#(escaparTexto(anterior.texto))"}"#
        }
        return .json("[\(filas.joined(separator: ","))]")
    }

    private func preparar(_ argumentos: [String: Any]) -> ServidorJuguete.Respuesta {
        guard let id = argumentos["id"] as? String else {
            return .error(422, "falta_id", "falta el id del correo")
        }
        let modo = argumentos["modo"] as? String ?? "responder"
        let mensajes = bloqueo.withLock { self.mensajes }
        guard let mensaje = mensajes.first(where: { $0.id == id }) else {
            return .error(404, "no_encontrado", "ese correo no está")
        }
        let de = mensaje.de.replacingOccurrences(of: "Leo Ejemplo", with: "Leo").trimmingCharacters(in: CharacterSet(charactersIn: "<>"))
        let asunto = modo == "reenviar" ? "RV: \(mensaje.asunto)" : "RE: \(mensaje.asunto)"
        let para = modo == "reenviar" ? "[]" : "[\"\(escapar(direccionDe(mensaje.de)))\"]"
        return .json("""
        {"modo":"\(modo)","para":\(para),"cc":[],"asunto":"\(escapar(asunto))","citado":"El original, citado:\\n> \(escaparTexto(mensaje.texto))","enRespuestaA":"\(mensaje.messageID)","referencias":["\(mensaje.messageID)"],"hilo":"\(mensaje.hilo)","deSugerido":"\(escapar(de))","adjuntos":[]}
        """)
    }

    private func enviar(_ argumentos: [String: Any], idempotencia: String?) -> ServidorJuguete.Respuesta {
        // La idempotencia del §5: la misma clave, la misma respuesta y ningún envío más.
        if let idempotencia, let antes = bloqueo.withLock({ respuestasDeEnvio[idempotencia] }) {
            return .init(objeto: antes)
        }
        let para = argumentos["para"] as? [String] ?? []
        guard !para.isEmpty else {
            return .error(400, "falta_para", "falta a quién enviarlo")
        }
        // `OBLIGATORIO.enviar` del motor: para y asunto.
        let asunto = argumentos["asunto"] as? String ?? ""
        guard !asunto.trimmingCharacters(in: .whitespaces).isEmpty else {
            return .error(400, "falta_asunto", "falta el asunto")
        }
        let numero = bloqueo.withLock { () -> Int in
            numeroDeEnvio += 1
            return numeroDeEnvio
        }
        let envio = "env_000\(numero)"
        let idCorreo = "c_0000000000\(90 + numero)"
        let cuerpo = argumentos["texto"] as? String ?? ""
        let estado = bloqueo.withLock { () -> String in
            envios[envio] = estadoDelEnvio == "retenido"
            return estadoDelEnvio
        }

        var sobre: [String: Any] = [
            "id": idCorreo,
            "id_c": idCorreo,
            "envio": envio,
            "estado": estado,
            "de": "ana@ejemplo.com",
            "para": para
        ]
        if estado == "retenido" {
            sobre["retiene_hasta"] = FormatoFecha.iso(Date().addingTimeInterval(TimeInterval(segundosDeRetencion)))
            sobre["deshacer"] = "/api/v1/correo/envios/\(envio)/deshacer"
            sobre["aviso"] = "se manda en \(segundosDeRetencion) s; hasta entonces se puede deshacer"
        }
        if estado == "dudoso" {
            sobre["aviso"] = "el proveedor no confirmó: se comprueba en Enviados por su Message-ID antes de reintentar, no se manda dos veces"
        }

        bloqueo.withLock {
            enviados.append(
                (
                    id: idCorreo,
                    para: para,
                    asunto: asunto,
                    texto: cuerpo,
                    idempotencia: idempotencia
                )
            )
            if let idempotencia { respuestasDeEnvio[idempotencia] = sobre }
        }
        return .init(objeto: sobre)
    }

    private func mover(_ argumentos: [String: Any]) -> ServidorJuguete.Respuesta {
        let ids = argumentos["ids"] as? [String] ?? []
        let destino = argumentos["destino"] as? String ?? "archivar"
        let pedido = destino.lowercased()
        let carpeta = (pedido == "archivar" || pedido == "archivo" || pedido == "archive") ? "Archivo"
            : pedido == "papelera" ? "Papelera" : destino
        var hechos: [String] = []
        bloqueo.withLock {
            for id in ids {
                guard let indice = mensajes.firstIndex(where: { $0.id == id }) else { continue }
                mensajes[indice].carpeta = carpeta
                hechos.append(id)
            }
        }
        let lista = hechos.map { "\"\($0)\"" }.joined(separator: ",")
        return .json(#"{"hechos":[\#(lista)],"errores":[]}"#)
    }

    private func marcar(_ argumentos: [String: Any]) -> ServidorJuguete.Respuesta {
        let ids = argumentos["ids"] as? [String] ?? []
        var hechos: [String] = []
        bloqueo.withLock {
            for id in ids {
                guard let indice = mensajes.firstIndex(where: { $0.id == id }) else { continue }
                if let leido = argumentos["leido"] as? Bool { mensajes[indice].leido = leido }
                if let destacado = argumentos["destacado"] as? Bool { mensajes[indice].destacado = destacado }
                hechos.append(id)
            }
        }
        let lista = hechos.map { "\"\($0)\"" }.joined(separator: ",")
        return .json(#"{"hechos":[\#(lista)],"errores":[]}"#)
    }

    // MARK: - Textos

    private func escapar(_ texto: String) -> String {
        texto
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
    }

    private func escaparTexto(_ texto: String) -> String {
        escapar(texto)
            .replacingOccurrences(of: "\n", with: "\\n")
            .replacingOccurrences(of: "\r", with: "")
    }

    private func direccionDe(_ de: String) -> String {
        guard let inicio = de.firstIndex(of: "<"), let fin = de.lastIndex(of: ">"), inicio < fin else { return de }
        return String(de[de.index(after: inicio) ..< fin])
    }
}

/// Una caja para que el cierre del servidor encuentre el juguete cuando ya está montado.
private final class CajaDelJuguete: @unchecked Sendable {
    var juguete: CorreoJuguete?
}
