// SPDX-License-Identifier: AGPL-3.0
// Lo que necesitan las pruebas de la app contra los servidores de verdad: el control de las pruebas reales
// (`atenea-correo/apple/pruebas-reales/`) y un emparejamiento con un código que da la puerta.
//
// Si no están las variables, las pruebas se saltan: `guion/pruebas-reales.sh` las pone.

import AteneaKit
import Foundation

enum ServidoresReales {
    static func valor(_ nombre: String) -> String? {
        guard let texto = ProcessInfo.processInfo.environment[nombre], !texto.isEmpty else { return nil }
        return texto
    }

    static var servidor: URL? { valor("ATENEA_REAL_SERVIDOR").flatMap(URL.init(string:)) }
    static var control: URL? { valor("ATENEA_REAL_CONTROL").flatMap(URL.init(string:)) }
    static var testigo: String? { valor("ATENEA_REAL_TESTIGO") }

    static var hay: Bool { servidor != nil && control != nil && testigo != nil }

    static var motivo: String {
        "Faltan ATENEA_REAL_SERVIDOR, ATENEA_REAL_CONTROL o ATENEA_REAL_TESTIGO: pasa las pruebas con " +
            "atenea-correo/apple/guion/pruebas-reales.sh (que arranca la puerta y el correo de verdad y los pone)."
    }

    static func pedirControl(_ ruta: String, metodo: String = "POST", cuerpo: [String: Any] = [:]) async throws -> [String: Any] {
        guard let control, let testigo, let url = URL(string: control.absoluteString + "/" + ruta) else {
            throw ErrorAtenea(codigo: "sin_control", mensaje: motivo, estado: 0)
        }
        var peticion = URLRequest(url: url)
        peticion.httpMethod = metodo
        peticion.setValue("Bearer \(testigo)", forHTTPHeaderField: "Authorization")
        if metodo != "GET" {
            peticion.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            peticion.httpBody = try JSONSerialization.data(withJSONObject: cuerpo)
        }
        let (datos, respuesta) = try await URLSession.shared.data(for: peticion)
        guard let http = respuesta as? HTTPURLResponse, (200 ..< 300).contains(http.statusCode),
              let json = try JSONSerialization.jsonObject(with: datos) as? [String: Any]
        else {
            throw ErrorAtenea(codigo: "control_mal", mensaje: "el control contestó \(String(decoding: datos, as: UTF8.self))", estado: 0)
        }
        return json
    }

    /// Un aparato emparejado con la puerta de verdad, con sus permisos.
    static func emparejar(nombre: String) async throws -> CredencialDispositivo {
        guard let servidor else { throw ErrorAtenea(codigo: "sin_puerta", mensaje: motivo, estado: 0) }
        let respuesta = try await pedirControl("codigo", cuerpo: ["permisos": ["leer", "enviar", "gestionar"]])
        guard let codigo = respuesta["codigo"] as? String, let invitacion = Invitacion(texto: codigo) else {
            throw ErrorAtenea(codigo: "sin_codigo", mensaje: "el control no dio un código que se pueda leer", estado: 0)
        }
        return try await Emparejador().emparejar(invitacion: invitacion, servidor: servidor, nombre: nombre)
    }

    /// Mete un correo nuevo en el juguete de IMAP y sincroniza (lo que dispara el evento).
    @discardableResult
    static func nuevoCorreo(asunto: String) async throws -> Int {
        let respuesta = try await pedirControl("nuevo", cuerpo: ["asunto": asunto])
        return respuesta["total"] as? Int ?? 0
    }

    /// Los mensajes que han llegado al juguete de SMTP.
    static func enviados() async throws -> Int {
        let respuesta = try await pedirControl("enviados", metodo: "GET")
        return respuesta["total"] as? Int ?? 0
    }

    static func pararLaPuerta() async throws {
        _ = try await pedirControl("puerta/parar")
    }

    static func arrancarLaPuerta() async throws {
        _ = try await pedirControl("puerta/arrancar")
    }

    static func sincronizar() async throws {
        _ = try await pedirControl("sincronizar")
    }
}
