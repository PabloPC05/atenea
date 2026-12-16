// SPDX-License-Identifier: AGPL-3.0
// Pruebas de los identificadores, las citas y los permisos del contrato (§4.4, §6).

import Foundation
import Testing

@testable import AteneaKit

@Suite("Identificadores y citas")
struct PruebasIdentificadores {
    @Test("Un documento se lee con prefijo y ocho caracteres")
    func documentoValido() throws {
        let documento = try #require(IdentificadorDocumento("f_7k2m9xqa"))
        #expect(documento.valor == "7k2m9xqa")
        #expect(documento.description == "f_7k2m9xqa")
        #expect(IdentificadorDocumento("F_7K2M9XQA")?.description == "f_7k2m9xqa")
    }

    @Test("Un correo lleva doce caracteres y admite los parecidos de Crockford")
    func correoValido() throws {
        let correo = try #require(IdentificadorCorreo("c_3hq8z0v2k1ma"))
        #expect(correo.valor == "3hq8z0v2k1ma")
        // Una `O` escrita donde va un cero, y una `I` donde va un uno.
        #expect(IdentificadorCorreo("c_3hq8zOv2kIma")?.valor == "3hq8z0v2k1ma")
        #expect(IdentificadorCorreo("c_3hq8z0v2k1m") == nil)
        #expect(IdentificadorCorreo("c_3hq8z0v2k1maa") == nil)
        #expect(IdentificadorCorreo("f_3hq8z0v2k1ma") == nil)
        #expect(IdentificadorCorreo("c_3hq8z0v2k1mA") != nil)
        #expect(IdentificadorCorreo("c_3hq8z0v2k1m!") == nil)
    }

    @Test("Las citas se escriben como manda el contrato")
    func citas() throws {
        let documento = try #require(IdentificadorDocumento("f_7k2m9xqa"))
        #expect(Referencia.documento(documento, ruta: "Carpeta/archivo.pdf").cita == "[doc: f_7k2m9xqa · Carpeta/archivo.pdf]")

        let correo = try #require(IdentificadorCorreo("c_3hq8z0v2k1ma"))
        let fecha = try #require(FormatoFecha.leerDia("2026-11-26"))
        #expect(Referencia.correo(correo, fecha: fecha, asunto: "Asunto").cita == "[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Asunto»]")

        let nota = try #require(IdentificadorNota("Diario/2026-11-26.md"))
        #expect(Referencia.nota(nota).cita == "[[Diario/2026-11-26.md]]")
    }

    @Test("Una cita escrita a mano se vuelve a leer igual")
    func citasDeIdaYVuelta() throws {
        let originales = [
            "[doc: f_7k2m9xqa · Carpeta/archivo.pdf]",
            "[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Asunto con · dentro»]",
            "[[Diario/2026-11-26.md]]"
        ]
        for texto in originales {
            let referencia = try #require(Referencia(cita: texto), "no supe leer «\(texto)»")
            #expect(referencia.cita == texto)
        }
        #expect(Referencia(cita: "[doc: f_7k2m9xqa]") == nil)
        #expect(Referencia(cita: "hola") == nil)
        #expect(Referencia(cita: "[[]]") == nil)
    }

    @Test("Los IDs van y vienen de JSON como texto")
    func codificacionJSON() throws {
        struct Sobre: Codable, Equatable {
            let id: IdentificadorCorreo
        }
        let sobre = Sobre(id: try #require(IdentificadorCorreo("c_3hq8z0v2k1ma")))
        let datos = try JSONEncoder().encode(sobre)
        #expect(String(decoding: datos, as: UTF8.self) == #"{"id":"c_3hq8z0v2k1ma"}"#)
        #expect(try JSONDecoder().decode(Sobre.self, from: datos) == sobre)
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(Sobre.self, from: Data(#"{"id":"c_malo"}"#.utf8))
        }
    }
}

@Suite("Permisos del contrato")
struct PruebasPermisos {
    @Test("Gestionar incluye enviar, y enviar incluye leer")
    func jerarquia() {
        let gestionar = Permisos(cadena: "gestionar")
        #expect(gestionar.contains(.leer))
        #expect(gestionar.contains(.enviar))
        #expect(gestionar.cadena == "leer,enviar,gestionar")

        let enviar = Permisos(cadena: "enviar")
        #expect(enviar.contains(.leer))
        #expect(!enviar.contains(.gestionar))
        #expect(enviar.cadena == "leer,enviar")

        let leer = Permisos(cadena: "leer")
        #expect(!leer.contains(.enviar))
        #expect(leer.cadena == "leer")
    }

    @Test("Se leen como la puerta los manda: cadena o lista")
    func desdeJSON() throws {
        struct Sobre: Codable {
            let permisos: Permisos
        }
        let deCadena = try JSONDecoder().decode(Sobre.self, from: Data(#"{"permisos":"leer,enviar"}"#.utf8))
        #expect(deCadena.permisos.cadena == "leer,enviar")
        let deLista = try JSONDecoder().decode(Sobre.self, from: Data(#"{"permisos":["gestionar"]}"#.utf8))
        #expect(deLista.permisos.cadena == "leer,enviar,gestionar")
        let vacio = try JSONDecoder().decode(Sobre.self, from: Data(#"{"permisos":[]}"#.utf8))
        #expect(vacio.permisos.isEmpty)
    }

    @Test("El sujeto se lee de la cabecera de la puerta")
    func sujetos() {
        #expect(Sujeto(cadena: "sesion:abc").cadena == "sesion:abc")
        #expect(Sujeto(cadena: "dispositivo:d_1").cadena == "dispositivo:d_1")
        #expect(Sujeto(cadena: "agente:a_9").cadena == "agente:a_9")
        #expect(Sujeto(cadena: "anonimo") == .anonimo)
        #expect(Sujeto(cadena: "lo que sea") == .anonimo)
    }
}

@Suite("Errores de la API")
struct PruebasErrores {
    @Test("Un error del contrato se lee con su código y su frase")
    func errorDelContrato() {
        let cuerpo = Data(#"{"error":{"codigo":"sin_permiso","mensaje":"no puedes borrar"}}"#.utf8)
        let error = ErrorAtenea.leer(estado: 403, cuerpo: cuerpo)
        #expect(error.codigo == "sin_permiso")
        #expect(error.mensaje == "no puedes borrar")
        #expect(error.estado == 403)
        #expect(error.esDePermiso)
        #expect(!error.convieneReintentar)
    }

    @Test("Si el cuerpo no sigue el contrato, queda el código HTTP")
    func errorRaro() {
        let error = ErrorAtenea.leer(estado: 503, cuerpo: Data("<html>vuelve luego</html>".utf8))
        #expect(error.codigo == "http_503")
        #expect(error.mensaje.contains("vuelve luego"))
        #expect(error.convieneReintentar)
        #expect(!error.esDeSesion)
    }

    @Test("Un 401 es de sesión y un 429 se reintenta")
    func clasificacion() {
        #expect(ErrorAtenea.leer(estado: 401, cuerpo: Data()).esDeSesion)
        #expect(ErrorAtenea.leer(estado: 429, cuerpo: Data()).convieneReintentar)
        #expect(ErrorAtenea.leer(estado: 500, cuerpo: Data()).convieneReintentar)
        #expect(!ErrorAtenea.leer(estado: 404, cuerpo: Data()).convieneReintentar)
    }

    @Test("La clave de idempotencia es nueva o la que da quien llama")
    func idempotencia() {
        let nueva = Idempotencia.nueva()
        #expect(nueva.count == 36)
        #expect(nueva == nueva.lowercased())
        #expect(Idempotencia.nueva() != nueva)
        #expect(Idempotencia.elegir("mia") == "mia")
        #expect(Idempotencia.elegir("  ") != "  ")
        #expect(Idempotencia.elegir(nil).count == 36)
    }
}
