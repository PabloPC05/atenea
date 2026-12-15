// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · el emparejamiento de un aparato con la puerta (contrato §4.2).

import Foundation

/// El código que da la puerta (§4.2): ocho caracteres del alfabeto de Crockford, en mayúscula para leerlo en voz alta.
///
/// Se lee como dice el contrato: da igual mayúsculas o minúsculas, `I` y `L` valen por `1`, `O` por `0`, y los espacios y los
/// guiones se ignoran. El alfabeto es de 32 símbolos (`Base32.alfabetoParaDictar`), sin `I`, `L`, `O` ni `U`: un código con `U`
/// no es un código del contrato y no se acepta.
public struct CodigoEmparejamiento: Hashable, Sendable, CustomStringConvertible {
    public let valor: String

    public init?(_ texto: String) {
        let limpio = Base32.normalizar(texto).uppercased()
        guard limpio.count == 8, limpio.allSatisfy(Base32.alfabetoParaDictar.contains) else { return nil }
        valor = limpio
    }

    public init?(valor: String) {
        self.init(valor)
    }

    /// `ABCD2345`, tal cual.
    public var description: String { valor }

    /// `ABCD-2345`, como se lee mejor.
    public var legible: String {
        let mitad = valor.index(valor.startIndex, offsetBy: 4)
        return "\(valor[valor.startIndex ..< mitad])-\(valor[mitad...])"
    }
}

/// Lo que trae el QR de la puerta: **el código y nada más** (§4.2).
///
/// La app ya sabe a qué puerta habla, así que el QR no lleva dirección: es el código de ocho caracteres, con o sin el guion. Se
/// acepta además lo que daba la puerta antes de la v0.4 (`atenea://emparejar?codigo=ABCD2345&servidor=…` y
/// `https://…/emparejar?codigo=…`), para que un QR viejo o escrito a mano siga valiendo; si trae servidor, manda el suyo sobre el
/// que se haya escrito en la pantalla.
public struct Invitacion: Hashable, Sendable {
    public var codigo: CodigoEmparejamiento
    public var servidor: URL?

    public init(codigo: CodigoEmparejamiento, servidor: URL? = nil) {
        self.codigo = codigo
        self.servidor = servidor
    }

    /// Lee lo que se ha escaneado o pegado. Devuelve `nil` si no hay ni un código que valga.
    public init?(texto: String) {
        let limpio = texto.trimmingCharacters(in: .whitespacesAndNewlines)
        if limpio.isEmpty { return nil }

        if let componentes = URLComponents(string: limpio), componentes.scheme != nil {
            var parametros: [String: String] = [:]
            for elemento in componentes.queryItems ?? [] {
                if let valor = elemento.value { parametros[elemento.name.lowercased()] = valor }
            }
            if let codigo = Invitacion.codigoDe(parametros) {
                var servidor = Invitacion.servidorDe(parametros["servidor"] ?? parametros["url"])
                if servidor == nil,
                   (componentes.scheme == "https" || componentes.scheme == "http"),
                   componentes.host != nil
                {
                    // `https://ejemplo.com/emparejar?codigo=…`: el servidor es la propia dirección.
                    var copia = componentes
                    copia.query = nil
                    copia.path = ""
                    copia.fragment = nil
                    servidor = copia.url
                }
                self.init(codigo: codigo, servidor: servidor)
                return
            }
            // Una URL `atenea://ABCD2345`.
            if let codigo = CodigoEmparejamiento(componentes.host ?? "") {
                self.init(codigo: codigo)
                return
            }
        }

        if let codigo = CodigoEmparejamiento(limpio) {
            self.init(codigo: codigo)
            return
        }
        return nil
    }

    private static func codigoDe(_ valores: [String: String]) -> CodigoEmparejamiento? {
        for clave in ["codigo", "code"] {
            if let texto = valores[clave], let codigo = CodigoEmparejamiento(texto) {
                return codigo
            }
        }
        return nil
    }

    private static func servidorDe(_ texto: String?) -> URL? {
        guard let texto, let url = URL(string: texto), url.host != nil else { return nil }
        return url
    }
}

/// La dirección de una instalación sirve para mandarle una clave de dispositivo.
///
/// El §3 pide HTTPS; por HTTP solo se admite el propio aparato (`127.0.0.1`, `::1`, `localhost`), que es lo que usan las pruebas y
/// los juguetes. Se comprueba al emparejar y al guardar la credencial, para no mandar una clave en claro sin querer.
public enum SeguridadDeLaDireccion {
    /// Si se puede hablar con esa instalación.
    public static func vale(_ url: URL) -> Bool {
        guard let esquema = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return false }
        switch esquema {
        case "https":
            return true
        case "http":
            return host == "127.0.0.1" || host == "::1" || host == "localhost"
        default:
            return false
        }
    }

    /// Lo que se le dice a quien puso una dirección que no vale.
    public static func motivo(_ url: URL) -> String {
        "La dirección tiene que ser HTTPS (o HTTP en 127.0.0.1, para las pruebas): «\(url.absoluteString)» no vale."
    }
}

/// La credencial que se guarda en el Llavero: una por instalación.
///
/// La clave no sale en `print`, ni en `String(describing:)`, ni en un `dump`: se tapa. Lo único que la enseña es `clave`, que hay
/// que pedir a propósito.
public struct CredencialDispositivo: Hashable, Sendable, Codable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public var dispositivoID: String
    /// La clave de 32 bytes en base64url; la puerta guarda solo su sha256.
    public var clave: String
    public var servidor: URL
    public var nombre: String
    public var permisos: Permisos
    public var emparejado: Date

    public init(
        dispositivoID: String,
        clave: String,
        servidor: URL,
        nombre: String,
        permisos: Permisos,
        emparejado: Date = Date()
    ) {
        self.dispositivoID = dispositivoID
        self.clave = clave
        self.servidor = servidor
        self.nombre = nombre
        self.permisos = permisos
        self.emparejado = emparejado
    }

    /// Lo que se puede contar de una credencial sin enseñar la clave.
    public var description: String {
        "CredencialDispositivo(dispositivoID: \"\(dispositivoID)\", servidor: \"\(servidor.absoluteString)\", nombre: \"\(nombre)\", permisos: \"\(permisos.cadena)\", clave: \"…\")"
    }

    public var debugDescription: String { description }

    /// Lo que enseña `dump`. Sin esto, `dump` va al reflejo del `struct` y saca la clave tal cual: no pasa por
    /// `debugDescription`.
    public var customMirror: Mirror {
        Mirror(
            self,
            children: [
                "dispositivoID": dispositivoID,
                "clave": "…",
                "servidor": servidor,
                "nombre": nombre,
                "permisos": permisos,
                "emparejado": emparejado
            ],
            displayStyle: .struct
        )
    }

    /// La configuración para hablar con la puerta con esta credencial.
    public var configuracion: ConfiguracionAtenea {
        ConfiguracionAtenea(servidor: servidor, clave: clave, agente: "Atenea/\(nombre)")
    }

    public func cliente(transporte: (any Transporte)? = nil) -> ClienteAtenea {
        ClienteAtenea(configuracion: configuracion, transporte: transporte)
    }
}

/// Quien empareja: manda el código y el nombre del aparato y se queda con la clave (§4.2).
///
/// El **tipo** (`dispositivo` o `agente`) no se manda aquí: lo elige el dueño cuando crea el código en la web
/// (`POST /api/v1/dispositivos/parejas`), y la puerta lo usa al canjearlo. Mandarlo en esta petición no cambiaría nada.
public struct Emparejador: Sendable {
    public var agente: String

    public init(agente: String = "AteneaKit") {
        self.agente = agente
    }

    /// `POST /api/v1/dispositivos/emparejar`. La clave que devuelve la puerta **solo se puede guardar aquí**: no vuelve a salir.
    public func emparejar(
        invitacion: Invitacion,
        servidor: URL,
        nombre: String,
        transporte: (any Transporte)? = nil
    ) async throws -> CredencialDispositivo {
        let destino = invitacion.servidor ?? servidor
        guard SeguridadDeLaDireccion.vale(destino) else {
            throw ErrorTransporte.direccionInvalida(SeguridadDeLaDireccion.motivo(destino))
        }
        let configuracion = ConfiguracionAtenea(servidor: destino, agente: agente)
        let cliente = ClienteAtenea(configuracion: configuracion, transporte: transporte)

        struct Peticion: Encodable {
            let codigo: String
            let nombre: String
        }
        struct Respuesta: Decodable {
            let dispositivoID: String
            let clave: String
            let permisos: Permisos

            enum CodingKeys: String, CodingKey {
                case dispositivoID = "dispositivo_id"
                case id
                case clave
                case permisos
            }

            init(from decoder: any Decoder) throws {
                let contenedor = try decoder.container(keyedBy: CodingKeys.self)
                dispositivoID = try contenedor.decodeIfPresent(String.self, forKey: .dispositivoID)
                    ?? contenedor.decode(String.self, forKey: .id)
                clave = try contenedor.decode(String.self, forKey: .clave)
                permisos = try contenedor.decodeIfPresent(Permisos.self, forKey: .permisos) ?? [.leer]
            }
        }

        let respuesta: Respuesta = try await cliente.pedirAbsoluta(
            "POST",
            "/api/v1/dispositivos/emparejar",
            cuerpo: Peticion(codigo: invitacion.codigo.valor, nombre: nombre),
            conClave: false
        )
        return CredencialDispositivo(
            dispositivoID: respuesta.dispositivoID,
            clave: respuesta.clave,
            servidor: destino,
            nombre: nombre,
            permisos: respuesta.permisos
        )
    }
}
