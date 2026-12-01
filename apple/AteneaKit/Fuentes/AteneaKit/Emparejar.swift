// SPDX-License-Identifier: AGPL-3.0
// AteneaKit · el emparejamiento de un aparato con la puerta (contrato §4.2).

import Foundation

/// El código que da la puerta: 8 caracteres, en el alfabeto de siempre y en mayúscula para leerlo en voz alta.
public struct CodigoEmparejamiento: Hashable, Sendable, CustomStringConvertible {
    public let valor: String

    public init?(_ texto: String) {
        let limpio = Base32.normalizar(texto).uppercased()
        guard limpio.count == 8, Base32.esValido(limpio.lowercased()) else { return nil }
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

/// Lo que trae el QR de la puerta.
///
/// La puerta manda en el QR la dirección y el código; aquí se aceptan las formas razonables (una URL con `codigo` y `servidor`,
/// el JSON con las mismas claves, o el código a secas) porque quien lo escribe es otra pieza y el contrato fija el contenido, no
/// la letra pequeña. Si el QR trae servidor, manda el del QR.
public struct Invitacion: Hashable, Sendable {
    public var codigo: CodigoEmparejamiento
    public var servidor: URL?
    public var nombre: String?

    public init(codigo: CodigoEmparejamiento, servidor: URL? = nil, nombre: String? = nil) {
        self.codigo = codigo
        self.servidor = servidor
        self.nombre = nombre
    }

    /// Lee lo que se ha escaneado o pegado.
    public init?(texto: String) {
        let limpio = texto.trimmingCharacters(in: .whitespacesAndNewlines)
        if limpio.isEmpty { return nil }

        if let sobre = try? JSONSerialization.jsonObject(with: Data(limpio.utf8)) as? [String: Any] {
            guard let codigo = Invitacion.codigoDe(sobre) else { return nil }
            self.init(
                codigo: codigo,
                servidor: Invitacion.servidorDe(sobre["servidor"] ?? sobre["url"] ?? sobre["instalacion"]),
                nombre: sobre["nombre"] as? String
            )
            return
        }

        if let componentes = URLComponents(string: limpio), componentes.scheme != nil {
            var parametros: [String: String] = [:]
            for elemento in componentes.queryItems ?? [] {
                if let valor = elemento.value { parametros[elemento.name.lowercased()] = valor }
            }
            if let codigo = Invitacion.codigoDe(parametros) {
                var servidor = Invitacion.servidorDe(parametros["servidor"] ?? parametros["url"])
                if servidor == nil, componentes.scheme == "https" || componentes.scheme == "http" {
                    // `https://ejemplo.com/emparejar?codigo=…`: el servidor es la propia dirección.
                    var copia = componentes
                    copia.query = nil
                    copia.path = ""
                    copia.fragment = nil
                    servidor = copia.url
                }
                self.init(codigo: codigo, servidor: servidor, nombre: parametros["nombre"])
                return
            }
            // Una URL `atenea://ABCD2345`.
            if let codigo = CodigoEmparejamiento(componentes.host ?? componentes.path) {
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

    private static func codigoDe(_ valores: [String: Any]) -> CodigoEmparejamiento? {
        for clave in ["codigo", "code", "emparejar", "emparejamiento"] {
            if let texto = valores[clave] as? String, let codigo = CodigoEmparejamiento(texto) {
                return codigo
            }
        }
        return nil
    }

    private static func servidorDe(_ valor: Any?) -> URL? {
        guard let texto = valor as? String, let url = URL(string: texto), url.host != nil else { return nil }
        return url
    }
}

/// La credencial que se guarda en el Llavero: una por instalación.
public struct CredencialDispositivo: Hashable, Sendable, Codable {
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

    /// La configuración para hablar con la puerta con esta credencial.
    public var configuracion: ConfiguracionAtenea {
        ConfiguracionAtenea(servidor: servidor, clave: clave, agente: "Atenea/\(nombre)")
    }

    public func cliente(transporte: (any Transporte)? = nil) -> ClienteAtenea {
        ClienteAtenea(configuracion: configuracion, transporte: transporte)
    }
}

/// Lo que contesta la puerta al emparejar.
public struct ResultadoEmparejamiento: Hashable, Sendable {
    public var credencial: CredencialDispositivo

    public init(credencial: CredencialDispositivo) { self.credencial = credencial }
}

/// Quien empareja: manda el código y el nombre del aparato y se queda con la clave (§4.2).
public struct Emparejador: Sendable {
    /// Lo que se manda en `tipo`; la puerta distingue `dispositivo` y `agente` (§4.3).
    public var tipo: String
    public var agente: String

    public init(tipo: String = "dispositivo", agente: String = "AteneaKit") {
        self.tipo = tipo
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
        let configuracion = ConfiguracionAtenea(servidor: destino, agente: agente)
        let cliente = ClienteAtenea(configuracion: configuracion, transporte: transporte)

        struct Peticion: Encodable {
            let codigo: String
            let nombre: String
            let tipo: String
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
            cuerpo: Peticion(codigo: invitacion.codigo.valor, nombre: nombre, tipo: tipo),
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
