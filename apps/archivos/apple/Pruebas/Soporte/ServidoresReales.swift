// SPDX-License-Identifier: AGPL-3.0
// Lo que necesitan las pruebas contra los servidores de verdad: el control de `pruebas-reales/` y un emparejamiento con un código que
// da la puerta de verdad.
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
            "apps/archivos/apple/guion/pruebas-reales.sh (después de apps/archivos/apple/pruebas-reales/arrancar.sh, " +
            "que levanta la puerta y el servidor de Archivos de verdad)."
    }

    @discardableResult
    static func pedirControl(_ ruta: String, metodo: String = "POST", cuerpo: [String: Any] = [:]) async throws -> [String: Any] {
        guard let control, let testigo, let url = URL(string: control.absoluteString + "/" + ruta) else {
            throw ErrorAtenea(codigo: "sin_control", mensaje: motivo, estado: 0)
        }
        var peticion = URLRequest(url: url)
        peticion.httpMethod = metodo
        peticion.timeoutInterval = 60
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
    static func emparejar(nombre: String, permisos: [String] = ["leer", "enviar", "gestionar"]) async throws -> CredencialDispositivo {
        guard let servidor else { throw ErrorAtenea(codigo: "sin_puerta", mensaje: motivo, estado: 0) }
        let respuesta = try await pedirControl("codigo", cuerpo: ["permisos": permisos])
        guard let codigo = respuesta["codigo"] as? String, let invitacion = Invitacion(texto: codigo) else {
            throw ErrorAtenea(codigo: "sin_codigo", mensaje: "el control no dio un código que se pueda leer", estado: 0)
        }
        return try await Emparejador(agente: "Pruebas de Archivos").emparejar(invitacion: invitacion, servidor: servidor, nombre: nombre)
    }

    /// Un archivo nuevo en la carpeta del servidor, por fuera de la API (como si llegara por Syncthing).
    static func sembrar(_ ruta: String, texto: String) async throws {
        try await pedirControl("sembrar", cuerpo: ["ruta": ruta, "texto": texto])
    }

    /// Lo que hay en el disco del servidor: si existe, sus bytes y su sha256, o los nombres de una carpeta.
    static func disco(_ ruta: String) async throws -> [String: Any] {
        try await pedirControl("disco", cuerpo: ["ruta": ruta])
    }

    static func revocar(_ dispositivo: String) async throws {
        try await pedirControl("revocar", cuerpo: ["id": dispositivo])
    }

    static func pararLaPuerta() async throws { try await pedirControl("puerta/parar") }

    static func arrancarLaPuerta() async throws { try await pedirControl("puerta/arrancar") }
}
