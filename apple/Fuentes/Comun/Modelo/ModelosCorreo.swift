// SPDX-License-Identifier: AGPL-3.0
// Los modelos del correo, tal y como los da la API (las acciones del prototipo, con los IDs `c_` del contrato).

import AteneaKit
import Foundation

/// Una cuenta de correo.
public struct Cuenta: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var correo: String
    public var tipo: String
    public var estado: String
    public var error: String?
    public var remitentes: [String]
    public var carpetas: [String]

    public init(
        id: String,
        correo: String,
        tipo: String = "imap",
        estado: String = "",
        error: String? = nil,
        remitentes: [String] = [],
        carpetas: [String] = []
    ) {
        self.id = id
        self.correo = correo
        self.tipo = tipo
        self.estado = estado
        self.error = error
        self.remitentes = remitentes
        self.carpetas = carpetas
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        id = try contenedor.decode(String.self, forKey: .id)
        correo = try contenedor.decode(String.self, forKey: .correo)
        tipo = try contenedor.decodeIfPresent(String.self, forKey: .tipo) ?? "imap"
        estado = try contenedor.decodeIfPresent(String.self, forKey: .estado) ?? ""
        error = try contenedor.decodeIfPresent(String.self, forKey: .error)
        remitentes = try contenedor.decodeIfPresent([String].self, forKey: .remitentes) ?? []
        carpetas = try contenedor.decodeIfPresent([String].self, forKey: .carpetas) ?? []
    }

    /// La parte con la que se reconoce una cuenta en la bandeja unificada.
    public var nombre: String {
        correo.split(separator: "@").first.map(String.init) ?? correo
    }

    /// El dominio, para el color de la cuenta.
    public var dominio: String {
        correo.split(separator: "@").last.map(String.init) ?? correo
    }
}

/// Una carpeta de una cuenta.
public struct Carpeta: Hashable, Sendable, Codable, Identifiable {
    public var ruta: String
    public var nombre: String
    public var uso: String?
    public var noLeidos: Int

    public var id: String { ruta }

    public init(ruta: String, nombre: String? = nil, uso: String? = nil, noLeidos: Int = 0) {
        self.ruta = ruta
        self.nombre = nombre ?? (ruta as NSString).lastPathComponent
        self.uso = uso
        self.noLeidos = noLeidos
    }

    enum CodingKeys: String, CodingKey {
        case ruta, nombre, uso
        case noLeidos = "no_leidos"
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        ruta = try contenedor.decode(String.self, forKey: .ruta)
        nombre = try contenedor.decodeIfPresent(String.self, forKey: .nombre) ?? (ruta as NSString).lastPathComponent
        uso = try contenedor.decodeIfPresent(String.self, forKey: .uso)
        noLeidos = try contenedor.decodeIfPresent(Int.self, forKey: .noLeidos) ?? 0
    }
}

/// Las carpetas de una cuenta, como las da la acción `carpetas`.
public struct CarpetasDeCuenta: Hashable, Sendable, Codable {
    public var cuenta: String
    public var carpetas: [Carpeta]

    public init(cuenta: String, carpetas: [Carpeta]) {
        self.cuenta = cuenta
        self.carpetas = carpetas
    }
}

/// Un adjunto, sin sus bytes.
public struct Adjunto: Hashable, Sendable, Codable, Identifiable {
    public var indice: Int
    public var nombre: String
    public var tipo: String
    public var tamano: Int

    public var id: Int { indice }

    public init(indice: Int, nombre: String, tipo: String = "application/octet-stream", tamano: Int = 0) {
        self.indice = indice
        self.nombre = nombre
        self.tipo = tipo
        self.tamano = tamano
    }
}

/// La fila de un mensaje en una lista (la que da `buscar`).
public struct MensajeResumen: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var cuenta: String
    public var fecha: Date
    public var de: String
    public var para: String
    public var cc: String?
    public var asunto: String
    public var extracto: String
    public var leido: Bool
    public var destacado: Bool
    public var adjuntos: [Adjunto]
    public var carpetas: [String]
    /// La conversación a la que pertenece, si el servidor la dice (`correos` con `hilos: true`); si no, `nil` y la bandeja
    /// enseña un correo por fila, como siempre.
    public var hilo: String?
    /// Cuántos mensajes tiene su conversación en su cuenta, y cuántos sin leer (solo con `hilos`).
    public var mensajesEnHilo: Int?
    public var sinLeerEnHilo: Int?

    public init(
        id: String,
        cuenta: String,
        fecha: Date,
        de: String,
        para: String = "",
        cc: String? = nil,
        asunto: String = "",
        extracto: String = "",
        leido: Bool = false,
        destacado: Bool = false,
        adjuntos: [Adjunto] = [],
        carpetas: [String] = [],
        hilo: String? = nil,
        mensajesEnHilo: Int? = nil,
        sinLeerEnHilo: Int? = nil
    ) {
        self.id = id
        self.cuenta = cuenta
        self.fecha = fecha
        self.de = de
        self.para = para
        self.cc = cc
        self.asunto = asunto
        self.extracto = extracto
        self.leido = leido
        self.destacado = destacado
        self.adjuntos = adjuntos
        self.carpetas = carpetas
        self.hilo = hilo
        self.mensajesEnHilo = mensajesEnHilo
        self.sinLeerEnHilo = sinLeerEnHilo
    }

    /// El `c_…` del contrato, si el servidor lo manda así (§6).
    public var identificador: IdentificadorCorreo? { IdentificadorCorreo(id) }

    /// La cita para la memoria (§6), cuando el ID es del contrato.
    public var cita: String? {
        guard let identificador else { return nil }
        return Referencia.correo(identificador, fecha: fecha, asunto: asunto).cita
    }

    /// Quien manda, sin la dirección: `Ana Ejemplo`.
    public var remitente: String {
        if let corte = de.firstIndex(of: "<") {
            let nombre = String(de[de.startIndex ..< corte]).trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
            if !nombre.isEmpty { return nombre }
        }
        return de.trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
    }

    /// La dirección de quien manda.
    public var direccionRemitente: String {
        if let inicio = de.firstIndex(of: "<"), let fin = de.lastIndex(of: ">"), inicio < fin {
            return String(de[de.index(after: inicio) ..< fin])
        }
        return de
    }

    public var tieneAdjuntos: Bool { !adjuntos.isEmpty }

    enum CodingKeys: String, CodingKey {
        case id, cuenta, fecha, de, para, cc, asunto, extracto, leido, destacado, adjuntos, carpetas, hilo
        case mensajesEnHilo = "mensajes_en_hilo"
        case sinLeerEnHilo = "sin_leer_en_hilo"
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        id = try contenedor.decode(String.self, forKey: .id)
        cuenta = try contenedor.decodeIfPresent(String.self, forKey: .cuenta) ?? ""
        fecha = Decodificadores.correo.fecha(contenedor, .fecha) ?? Date(timeIntervalSince1970: 0)
        de = CabeceraMIME.decodificar(try contenedor.decodeIfPresent(String.self, forKey: .de) ?? "")
        para = CabeceraMIME.decodificar(try contenedor.decodeIfPresent(String.self, forKey: .para) ?? "")
        cc = try contenedor.decodeIfPresent(String.self, forKey: .cc).map(CabeceraMIME.decodificar)
        asunto = CabeceraMIME.decodificar(try contenedor.decodeIfPresent(String.self, forKey: .asunto) ?? "")
        extracto = try contenedor.decodeIfPresent(String.self, forKey: .extracto) ?? ""
        leido = try contenedor.decodeIfPresent(Bool.self, forKey: .leido) ?? false
        destacado = try contenedor.decodeIfPresent(Bool.self, forKey: .destacado) ?? false
        adjuntos = try contenedor.decodeIfPresent([Adjunto].self, forKey: .adjuntos) ?? []
        carpetas = try contenedor.decodeIfPresent([String].self, forKey: .carpetas) ?? []
        hilo = try contenedor.decodeIfPresent(String.self, forKey: .hilo)
        mensajesEnHilo = try contenedor.decodeIfPresent(Int.self, forKey: .mensajesEnHilo)
        sinLeerEnHilo = try contenedor.decodeIfPresent(Int.self, forKey: .sinLeerEnHilo)
    }
}

/// El mensaje entero (lo que da `leer`).
public struct MensajeCompleto: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var cuenta: String
    public var fecha: Date
    public var de: String
    public var para: String
    public var cc: String?
    public var asunto: String
    public var texto: String
    public var adjuntos: [Adjunto]
    public var carpetas: [String]
    public var mensajesEnHilo: Int
    /// Si está destacado, como lo dice la API (`destacado`); no se deduce de las carpetas de IMAP.
    public var destacado: Bool
    /// El cuerpo en HTML, **tal cual lo manda el servidor** (`null` si el correo solo trae texto).
    ///
    /// El servidor no lo limpia a propósito (su `docs/API.md` lo dice): lo aísla quien lo pinta. Aquí eso es
    /// `VistaCuerpoHTML` (un `WKWebView` sin scripts, sin red y sin navegación) y nunca un `Text` con el HTML dentro.
    public var html: String?

    public init(
        id: String,
        cuenta: String = "",
        fecha: Date = Date(timeIntervalSince1970: 0),
        de: String = "",
        para: String = "",
        cc: String? = nil,
        asunto: String = "",
        texto: String = "",
        adjuntos: [Adjunto] = [],
        carpetas: [String] = [],
        mensajesEnHilo: Int = 1,
        destacado: Bool = false,
        html: String? = nil
    ) {
        self.id = id
        self.cuenta = cuenta
        self.fecha = fecha
        self.de = de
        self.para = para
        self.cc = cc
        self.asunto = asunto
        self.texto = texto
        self.adjuntos = adjuntos
        self.carpetas = carpetas
        self.mensajesEnHilo = mensajesEnHilo
        self.destacado = destacado
        self.html = html
    }

    public var remitente: String {
        if let corte = de.firstIndex(of: "<") {
            let nombre = String(de[de.startIndex ..< corte]).trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
            if !nombre.isEmpty { return nombre }
        }
        return de
    }

    enum CodingKeys: String, CodingKey {
        case id, cuenta, fecha, de, para, cc, asunto, texto, adjuntos, carpetas, destacado, html
        case mensajesEnHilo = "mensajes_en_hilo"
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        id = try contenedor.decode(String.self, forKey: .id)
        cuenta = try contenedor.decodeIfPresent(String.self, forKey: .cuenta) ?? ""
        fecha = Decodificadores.correo.fecha(contenedor, .fecha) ?? Date(timeIntervalSince1970: 0)
        de = CabeceraMIME.decodificar(try contenedor.decodeIfPresent(String.self, forKey: .de) ?? "")
        para = CabeceraMIME.decodificar(try contenedor.decodeIfPresent(String.self, forKey: .para) ?? "")
        cc = try contenedor.decodeIfPresent(String.self, forKey: .cc).map(CabeceraMIME.decodificar)
        asunto = CabeceraMIME.decodificar(try contenedor.decodeIfPresent(String.self, forKey: .asunto) ?? "")
        texto = try contenedor.decodeIfPresent(String.self, forKey: .texto) ?? ""
        adjuntos = try contenedor.decodeIfPresent([Adjunto].self, forKey: .adjuntos) ?? []
        carpetas = try contenedor.decodeIfPresent([String].self, forKey: .carpetas) ?? []
        mensajesEnHilo = try contenedor.decodeIfPresent(Int.self, forKey: .mensajesEnHilo) ?? 1
        destacado = try contenedor.decodeIfPresent(Bool.self, forKey: .destacado) ?? false
        // El servidor manda `html: null` cuando el correo solo trae texto.
        html = try contenedor.decodeIfPresent(String.self, forKey: .html)
    }
}

/// Un mensaje dentro de un hilo (lo que da `hilo`).
public struct MensajeDeHilo: Hashable, Sendable, Codable, Identifiable {
    public var id: String
    public var cuenta: String
    public var fecha: Date
    public var de: String
    public var para: [String]
    public var asunto: String
    public var texto: String

    public init(
        id: String,
        cuenta: String = "",
        fecha: Date = Date(timeIntervalSince1970: 0),
        de: String = "",
        para: [String] = [],
        asunto: String = "",
        texto: String = ""
    ) {
        self.id = id
        self.cuenta = cuenta
        self.fecha = fecha
        self.de = de
        self.para = para
        self.asunto = asunto
        self.texto = texto
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        id = try contenedor.decode(String.self, forKey: .id)
        cuenta = try contenedor.decodeIfPresent(String.self, forKey: .cuenta) ?? ""
        fecha = Decodificadores.correo.fecha(contenedor, .fecha) ?? Date(timeIntervalSince1970: 0)
        de = CabeceraMIME.decodificar(try contenedor.decodeIfPresent(String.self, forKey: .de) ?? "")
        para = (try contenedor.decodeIfPresent([String].self, forKey: .para) ?? []).map(CabeceraMIME.decodificar)
        asunto = CabeceraMIME.decodificar(try contenedor.decodeIfPresent(String.self, forKey: .asunto) ?? "")
        texto = try contenedor.decodeIfPresent(String.self, forKey: .texto) ?? ""
    }

    enum CodingKeys: String, CodingKey {
        case id, cuenta, fecha, de, para, asunto, texto
    }
}

/// Lo que contesta una escritura (`mover`, `marcar`, `etiquetar`): qué se hizo, qué no y qué quedó pendiente.
public struct ResultadoAccion: Hashable, Sendable, Codable {
    public struct Fallo: Hashable, Sendable, Codable {
        public var id: String
        public var error: String
        /// `no_esta` (el correo no está en la copia del servidor), `no_se_hizo` (el proveedor dijo que no) u otro.
        public var codigo: String?

        public init(id: String, error: String, codigo: String? = nil) {
            self.id = id
            self.error = error
            self.codigo = codigo
        }
    }

    public var hechos: [String]
    public var errores: [Fallo]
    public var pendientes: [String]

    public init(hechos: [String] = [], errores: [Fallo] = [], pendientes: [String] = []) {
        self.hechos = hechos
        self.errores = errores
        self.pendientes = pendientes
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        hechos = try contenedor.decodeIfPresent([String].self, forKey: .hechos) ?? []
        errores = try contenedor.decodeIfPresent([Fallo].self, forKey: .errores) ?? []
        pendientes = try contenedor.decodeIfPresent([String].self, forKey: .pendientes) ?? []
    }

    enum CodingKeys: String, CodingKey {
        case hechos, errores, pendientes
    }
}

/// Lo que contesta `enviar`.
///
/// El servidor del correo (PR #2 de `atenea-correo`) contesta
/// `{ id, id_c, envio, estado, de, para, retiene_hasta?, deshacer?, rechazados?, aviso? }` y el estado es `retenido`, `enviado` o
/// `dudoso`. El `id` es el `c_…` del contrato y **`envio` es el que se manda a `deshacer_envio`**: no son el mismo.
///
/// Se siguen leyendo las formas del prototipo (`pendiente`, `sin_confirmar`, `retencion_segundos`, `deshacer_hasta`) para no
/// romperse si algo de la suite las manda, pero lo que manda es `estado`.
public struct ResultadoEnvio: Hashable, Sendable, Decodable {
    /// El `c_…` del correo enviado (§6).
    public var id: String?
    /// El identificador del envío retenido, que es lo que pide `deshacer_envio`.
    public var envio: String?
    public var de: String
    public var para: [String]
    public var estado: String
    /// La ruta para deshacerlo, tal cual la da el servidor (`/api/v1/correo/envios/<id>/deshacer`).
    public var deshacer: String?
    /// Hasta cuándo se puede deshacer, si está retenido.
    public var retieneHasta: Date?
    /// El proveedor no contestó: el servidor lo reintenta solo.
    public var pendiente: Bool
    /// Pudo salir y no se reintenta solo (mejor mirar Enviados antes de mandarlo otra vez).
    public var sinConfirmar: Bool
    /// Cuántos segundos quedan para deshacer, si los dice.
    public var retencion: Int?
    /// Los destinatarios que el proveedor rechazó, si alguno.
    public var rechazados: [String]
    /// La frase del servidor, si la manda.
    public var aviso: String?

    public init(
        id: String? = nil,
        envio: String? = nil,
        de: String = "",
        para: [String] = [],
        estado: String = "enviado",
        deshacer: String? = nil,
        retieneHasta: Date? = nil,
        pendiente: Bool = false,
        sinConfirmar: Bool = false,
        retencion: Int? = nil,
        rechazados: [String] = [],
        aviso: String? = nil
    ) {
        self.id = id
        self.envio = envio
        self.de = de
        self.para = para
        self.estado = estado
        self.deshacer = deshacer
        self.retieneHasta = retieneHasta
        self.pendiente = pendiente
        self.sinConfirmar = sinConfirmar
        self.retencion = retencion
        self.rechazados = rechazados
        self.aviso = aviso
    }

    enum CodingKeys: String, CodingKey {
        case id, envio, de, para, estado, deshacer, pendiente, retencion, rechazados, aviso
        case sinConfirmar = "sin_confirmar"
        case retieneHasta = "retiene_hasta"
        case segundosRetencion = "retencion_segundos"
        case deshacerHasta = "deshacer_hasta"
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        id = try contenedor.decodeIfPresent(String.self, forKey: .id)
        envio = try contenedor.decodeIfPresent(String.self, forKey: .envio)
        de = try contenedor.decodeIfPresent(String.self, forKey: .de) ?? ""
        para = try contenedor.decodeIfPresent([String].self, forKey: .para) ?? []
        deshacer = try contenedor.decodeIfPresent(String.self, forKey: .deshacer)
        rechazados = try contenedor.decodeIfPresent([String].self, forKey: .rechazados) ?? []
        aviso = try contenedor.decodeIfPresent(String.self, forKey: .aviso)

        let dicho = try contenedor.decodeIfPresent(String.self, forKey: .estado)
        let sinConfirmarDicho = try contenedor.decodeIfPresent(Bool.self, forKey: .sinConfirmar) ?? false
        let pendienteDicho = try contenedor.decodeIfPresent(Bool.self, forKey: .pendiente) ?? false
        estado = dicho ?? (sinConfirmarDicho ? "dudoso" : pendienteDicho ? "pendiente" : "enviado")
        sinConfirmar = sinConfirmarDicho || estado == "dudoso"
        pendiente = pendienteDicho || estado == "pendiente" || estado == "en_espera"

        if let texto = try contenedor.decodeIfPresent(String.self, forKey: .retieneHasta) {
            retieneHasta = FormatoFecha.leerIso(texto)
        } else if let texto = try contenedor.decodeIfPresent(String.self, forKey: .deshacerHasta) {
            retieneHasta = FormatoFecha.leerIso(texto)
        }
        if let segundos = try contenedor.decodeIfPresent(Int.self, forKey: .segundosRetencion) {
            retencion = segundos
        } else if let hasta = retieneHasta {
            // Hacia arriba: si quedan 4,6 s, se pueden decir 5.
            retencion = max(0, Int(hasta.timeIntervalSinceNow.rounded(.up)))
        } else {
            retencion = try contenedor.decodeIfPresent(Int.self, forKey: .retencion)
        }
    }

    /// Si todavía se puede deshacer (retenido y con `envio` para pedirlo).
    public var sePuedeDeshacer: Bool {
        estado == "retenido" && envio != nil && !sinConfirmar
    }
}

/// Una dirección con su nombre, como la da `preparar`: `{ name, address }`.
///
/// El servidor manda `para`, `cc` y `cco` **siempre** como listas de estas (también vacías). Se acepta también una cadena suelta
/// (`Ana <ana@x>` o `ana@x`) o `{ nombre, correo }`, que es lo que mandaban las versiones de antes.
public struct Direccion: Hashable, Sendable, Codable, ExpressibleByStringLiteral {
    public var nombre: String
    public var direccion: String

    public init(nombre: String = "", direccion: String) {
        self.nombre = nombre
        self.direccion = direccion
    }

    public init(stringLiteral texto: String) {
        self.init(texto: texto)
    }

    /// Lee `Ana Ejemplo <ana@ejemplo.com>`, `"Pérez, Luis" <luis@x>` o `ana@ejemplo.com`.
    public init(texto: String) {
        let limpio = texto.trimmingCharacters(in: .whitespacesAndNewlines)
        if let inicio = limpio.lastIndex(of: "<"), let fin = limpio.lastIndex(of: ">"), inicio < fin {
            direccion = String(limpio[limpio.index(after: inicio) ..< fin]).trimmingCharacters(in: .whitespaces)
            nombre = String(limpio[..<inicio]).trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
        } else {
            direccion = limpio
            nombre = ""
        }
    }

    /// Como se escribe en un campo «Para»: `Ana Ejemplo <ana@ejemplo.com>`, o solo la dirección si no hay nombre. Un nombre con
    /// coma va entre comillas, para que no se parta en dos al leerlo.
    public var linea: String {
        guard !nombre.isEmpty else { return direccion }
        let nombreSeguro = nombre.contains(",") || nombre.contains(";") ? "\"\(nombre)\"" : nombre
        return "\(nombreSeguro) <\(direccion)>"
    }

    /// El nombre, o la dirección si no lo tiene.
    public var paraVer: String { nombre.isEmpty ? direccion : nombre }

    enum CodingKeys: String, CodingKey {
        case name, address, nombre, correo
    }

    public init(from decoder: any Decoder) throws {
        if let unico = try? decoder.singleValueContainer(), let texto = try? unico.decode(String.self) {
            self.init(texto: texto)
            return
        }
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        let direccion = try contenedor.decodeIfPresent(String.self, forKey: .address)
            ?? contenedor.decodeIfPresent(String.self, forKey: .correo) ?? ""
        let nombre = try contenedor.decodeIfPresent(String.self, forKey: .name)
            ?? contenedor.decodeIfPresent(String.self, forKey: .nombre) ?? ""
        self.init(nombre: nombre, direccion: direccion)
    }

    public func encode(to encoder: any Encoder) throws {
        var contenedor = encoder.container(keyedBy: CodingKeys.self)
        try contenedor.encode(nombre, forKey: .name)
        try contenedor.encode(direccion, forKey: .address)
    }
}

/// Lo que hace falta para contestar o reenviar (`preparar`): a quién, desde dónde, con qué asunto y el original citado.
///
/// A quién va lo decide el servidor (su `docs/API.md`, «Responder y reenviar»): responder va al `Reply-To` o al `From`; responder
/// a todos, además, a los demás de `Para` y a los de `Cc`; un correo que mandaste tú, a quien se lo mandaste; reenviar, a nadie
/// (lo pone quien reenvía). `deSugerido` es **tu** dirección con la que contestar y `cuenta`, la cuenta del correo: se contesta
/// desde ahí. `adjuntos` son los del original, que el reenvío lleva.
public struct Preparado: Hashable, Sendable, Codable {
    public var modo: String
    public var para: [Direccion]
    public var cc: [Direccion]
    public var cco: [Direccion]
    public var asunto: String
    public var citado: String
    public var enRespuestaA: String?
    public var referencias: [String]
    public var hilo: String?
    public var deSugerido: String?
    public var cuenta: String?
    public var adjuntos: [Adjunto]

    public init(
        modo: String = "responder",
        para: [Direccion] = [],
        cc: [Direccion] = [],
        cco: [Direccion] = [],
        asunto: String = "",
        citado: String = "",
        enRespuestaA: String? = nil,
        referencias: [String] = [],
        hilo: String? = nil,
        deSugerido: String? = nil,
        cuenta: String? = nil,
        adjuntos: [Adjunto] = []
    ) {
        self.modo = modo
        self.para = para
        self.cc = cc
        self.cco = cco
        self.asunto = asunto
        self.citado = citado
        self.enRespuestaA = enRespuestaA
        self.referencias = referencias
        self.hilo = hilo
        self.deSugerido = deSugerido
        self.cuenta = cuenta
        self.adjuntos = adjuntos
    }

    enum CodingKeys: String, CodingKey {
        case modo, para, cc, cco, asunto, citado, referencias, hilo, adjuntos, cuenta
        case enRespuestaA = "enRespuestaA"
        case deSugerido
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        modo = try contenedor.decodeIfPresent(String.self, forKey: .modo) ?? "responder"
        para = try contenedor.decodeIfPresent([Direccion].self, forKey: .para) ?? []
        cc = try contenedor.decodeIfPresent([Direccion].self, forKey: .cc) ?? []
        cco = try contenedor.decodeIfPresent([Direccion].self, forKey: .cco) ?? []
        asunto = try contenedor.decodeIfPresent(String.self, forKey: .asunto) ?? ""
        citado = try contenedor.decodeIfPresent(String.self, forKey: .citado) ?? ""
        enRespuestaA = try contenedor.decodeIfPresent(String.self, forKey: .enRespuestaA)
        referencias = try contenedor.decodeIfPresent([String].self, forKey: .referencias) ?? []
        hilo = try contenedor.decodeIfPresent(String.self, forKey: .hilo)
        deSugerido = try contenedor.decodeIfPresent(String.self, forKey: .deSugerido)
        cuenta = try contenedor.decodeIfPresent(String.self, forKey: .cuenta)
        adjuntos = try contenedor.decodeIfPresent([Adjunto].self, forKey: .adjuntos) ?? []
    }
}

/// Un adjunto pedido por la API: texto o base64, como lo da `adjunto`.
public struct ContenidoAdjunto: Hashable, Sendable, Decodable {
    public var nombre: String
    public var tipo: String
    public var texto: String?
    public var base64: String?
    public var tamano: Int

    enum CodingKeys: String, CodingKey {
        case nombre, tipo, texto, base64, tamano
    }

    public init(from decoder: any Decoder) throws {
        let contenedor = try decoder.container(keyedBy: CodingKeys.self)
        nombre = try contenedor.decodeIfPresent(String.self, forKey: .nombre) ?? "adjunto"
        tipo = try contenedor.decodeIfPresent(String.self, forKey: .tipo) ?? "application/octet-stream"
        texto = try contenedor.decodeIfPresent(String.self, forKey: .texto)
        base64 = try contenedor.decodeIfPresent(String.self, forKey: .base64)
        tamano = try contenedor.decodeIfPresent(Int.self, forKey: .tamano) ?? texto?.utf8.count ?? 0
    }

    public init(nombre: String, tipo: String, texto: String? = nil, base64: String? = nil, tamano: Int = 0) {
        self.nombre = nombre
        self.tipo = tipo
        self.texto = texto
        self.base64 = base64
        self.tamano = tamano
    }

    /// Los bytes, si vienen en base64.
    public var datos: Data? {
        if let texto { return Data(texto.utf8) }
        guard let base64 else { return nil }
        return Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
    }
}

/// Los decodificadores del correo: fechas ISO 8601, como manda el contrato (§5).
public enum Decodificadores {
    /// Un decodificador nuevo cada vez, que es lo que quiere la concurrencia.
    public static var correo: LectorCorreo { LectorCorreo() }
}

/// Un lector de fechas del contrato.
public struct LectorCorreo: Sendable {
    public init() {}

    /// Lee la fecha de un campo; si no está o no se entiende, `nil`.
    public func fecha<K: CodingKey>(_ contenedor: KeyedDecodingContainer<K>, _ clave: K) -> Date? {
        guard let texto = try? contenedor.decodeIfPresent(String.self, forKey: clave) else { return nil }
        return FormatoFecha.leerIso(texto)
    }
}

/// Lo que se saca de un `ValorJSON` sin pelearse con los casos.
public extension ValorJSON {
    /// El booleano, si lo es.
    var booleano: Bool? {
        if case let .booleano(valor) = self { return valor }
        return nil
    }
}

/// Las cabeceras codificadas de RFC 2047 (`=?UTF-8?B?TWFtw6E=?=`), que es como manda cualquier cliente un nombre o un asunto con
/// acentos. El servidor debería mandarlas ya decodificadas (en `buscar` y `leer` no siempre lo hace); mientras, la app las
/// decodifica al leerlas, para no enseñar nunca `=?UTF-8?B?…?=`. Lo que no es una palabra codificada válida se deja tal cual.
public enum CabeceraMIME {
    public static func decodificar(_ texto: String) -> String {
        guard texto.contains("=?") else { return texto }
        let patron = #"=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?="#
        guard let expresion = try? NSRegularExpression(pattern: patron) else { return texto }
        let fuente = texto as NSString
        var resultado = ""
        var posicion = 0
        var ultimaFueCodificada = false
        for coincidencia in expresion.matches(in: texto, range: NSRange(location: 0, length: fuente.length)) {
            let entre = fuente.substring(with: NSRange(location: posicion, length: coincidencia.range.location - posicion))
            // Entre dos palabras codificadas seguidas, el espacio no cuenta (RFC 2047, §6.2).
            if !(ultimaFueCodificada && entre.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
                resultado += entre
            }
            let juego = fuente.substring(with: coincidencia.range(at: 1))
            let modo = fuente.substring(with: coincidencia.range(at: 2)).uppercased()
            let datos = fuente.substring(with: coincidencia.range(at: 3))
            if let palabra = palabra(datos, modo: modo, juego: juego) {
                resultado += palabra
                ultimaFueCodificada = true
            } else {
                resultado += fuente.substring(with: coincidencia.range)
                ultimaFueCodificada = false
            }
            posicion = coincidencia.range.location + coincidencia.range.length
        }
        resultado += fuente.substring(from: posicion)
        return resultado
    }

    private static func palabra(_ datos: String, modo: String, juego: String) -> String? {
        let bytes: Data?
        if modo == "B" {
            var relleno = datos
            while relleno.count % 4 != 0 { relleno += "=" }
            bytes = Data(base64Encoded: relleno)
        } else {
            var salida = Data()
            var indice = datos.startIndex
            while indice < datos.endIndex {
                let caracter = datos[indice]
                if caracter == "_" {
                    salida.append(0x20)
                } else if caracter == "=", let fin = datos.index(indice, offsetBy: 3, limitedBy: datos.endIndex),
                          let byte = UInt8(datos[datos.index(after: indice) ..< fin], radix: 16) {
                    salida.append(byte)
                    indice = fin
                    continue
                } else {
                    salida.append(contentsOf: Array(String(caracter).utf8))
                }
                indice = datos.index(after: indice)
            }
            bytes = salida
        }
        guard let bytes else { return nil }
        let nombre = juego.split(separator: "*").first.map(String.init) ?? juego
        let codigo = CFStringConvertIANACharSetNameToEncoding(nombre as CFString)
        let codificacion = codigo == kCFStringEncodingInvalidId
            ? String.Encoding.utf8
            : String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(codigo))
        return String(data: bytes, encoding: codificacion)
    }
}
