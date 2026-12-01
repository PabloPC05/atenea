// SPDX-License-Identifier: AGPL-3.0
// Pruebas del emparejamiento (§4.2) y del Llavero.

import Foundation
import Testing

@testable import AteneaKit

@Suite("Emparejar")
struct PruebasEmparejar {
    @Test("El código son ocho caracteres y se lee de mil maneras")
    func codigos() throws {
        let codigo = try #require(CodigoEmparejamiento("abcd2345"))
        #expect(codigo.valor == "ABCD2345")
        #expect(codigo.legible == "ABCD-2345")
        #expect(CodigoEmparejamiento("ABCD-2345")?.valor == "ABCD2345")
        #expect(CodigoEmparejamiento(" ABCD 2345 ")?.valor == "ABCD2345")
        // Crockford: la O es un cero y la I es un uno.
        #expect(CodigoEmparejamiento("O123I456")?.valor == "01231456")
        #expect(CodigoEmparejamiento("ABC") == nil)
        #expect(CodigoEmparejamiento("ABCD23456") == nil)
        #expect(CodigoEmparejamiento("ABCD234!") == nil)
    }

    @Test("El QR puede traer la dirección y el código, en URL o en JSON")
    func invitaciones() throws {
        let porURL = try #require(Invitacion(texto: "https://ejemplo.com/emparejar?codigo=ABCD2345"))
        #expect(porURL.codigo.valor == "ABCD2345")
        #expect(porURL.servidor?.host == "ejemplo.com")

        let porEsquema = try #require(Invitacion(texto: "atenea://ABCD2345"))
        #expect(porEsquema.codigo.valor == "ABCD2345")
        #expect(porEsquema.servidor == nil)

        let porJSON = try #require(Invitacion(texto: #"{"codigo":"ABCD2345","servidor":"https://otro.ejemplo.com"}"#))
        #expect(porJSON.codigo.valor == "ABCD2345")
        #expect(porJSON.servidor?.host == "otro.ejemplo.com")

        let suelta = try #require(Invitacion(texto: "ABCD2345"))
        #expect(suelta.codigo.valor == "ABCD2345")

        #expect(Invitacion(texto: "") == nil)
        #expect(Invitacion(texto: "https://ejemplo.com/otra-cosa") == nil)
        #expect(Invitacion(texto: "zzzz") == nil)
    }

    @Test("Emparejar devuelve la clave y los permisos, y la clave se guarda")
    func emparejar() async throws {
        let puerta = try PuertaJuguete()
        let invitacion = try #require(Invitacion(texto: "\(puerta.base.absoluteString)/emparejar?codigo=ABCD2345"))
        let credencial = try await Emparejador().emparejar(
            invitacion: invitacion,
            servidor: puerta.base,
            nombre: "iPhone de ejemplo"
        )
        #expect(credencial.dispositivoID == "d_1")
        #expect(credencial.clave == puerta.clave)
        #expect(credencial.permisos.cadena == "leer,enviar,gestionar")
        #expect(credencial.servidor.host == "127.0.0.1")

        let llavero = LlaveroEnMemoria()
        try llavero.guardar(credencial)
        let guardada = try #require(try llavero.leer(servidor: puerta.base))
        #expect(guardada == credencial)

        // Con la credencial guardada se habla con la puerta sin volver a emparejar.
        let salud = try await guardada.cliente().salud()
        #expect(salud.ok)
    }

    @Test("Un código usado solo vale una vez")
    func codigoDeUnaSolaVez() async throws {
        let puerta = try PuertaJuguete()
        let invitacion = try #require(Invitacion(texto: "ABCD2345"))
        let emparejador = Emparejador()
        _ = try await emparejador.emparejar(invitacion: invitacion, servidor: puerta.base, nombre: "iPhone")
        do {
            _ = try await emparejador.emparejar(invitacion: invitacion, servidor: puerta.base, nombre: "Mac")
            Issue.record("el segundo aparato no tenía que entrar")
        } catch let error as ErrorAtenea {
            #expect(error.estado == 400)
            #expect(error.codigo == "codigo_usado")
            #expect(error.mensaje == "ese código ya se usó para otro aparato")
        }
    }

    @Test("Un código que no vale lo dice la puerta, no el cliente")
    func codigoInvalido() async throws {
        let puerta = try PuertaJuguete()
        let invitacion = try #require(Invitacion(texto: "ZZZZ2345"))
        do {
            _ = try await Emparejador().emparejar(invitacion: invitacion, servidor: puerta.base, nombre: "iPhone")
            Issue.record("ese código no tenía que valer")
        } catch let error as ErrorAtenea {
            #expect(error.estado == 400)
            #expect(error.codigo == "codigo_invalido")
        }
    }

    @Test("Sin nombre no se empareja")
    func sinNombre() async throws {
        let puerta = try PuertaJuguete()
        let invitacion = try #require(Invitacion(texto: "ABCD2345"))
        do {
            _ = try await Emparejador().emparejar(invitacion: invitacion, servidor: puerta.base, nombre: "")
            Issue.record("sin nombre no tenía que entrar")
        } catch let error as ErrorAtenea {
            #expect(error.estado == 422)
            #expect(error.codigo == "falta_nombre")
        }
    }
}

@Suite("Llavero")
struct PruebasLlavero {
    @Test("Cada instalación se apunta por su host y su puerto")
    func cuentas() {
        #expect(Llavero.cuenta(de: URL(string: "https://ejemplo.com")!) == "ejemplo.com")
        #expect(Llavero.cuenta(de: URL(string: "https://ejemplo.com:8443")!) == "ejemplo.com:8443")
        #expect(Llavero.cuenta(de: URL(string: "https://EJEMPLO.com")!) == "ejemplo.com")
        #expect(Llavero.cuenta(de: URL(string: "https://ejemplo.com:443")!) == "ejemplo.com")
    }

    @Test("Guardar, leer y borrar en el Llavero de pruebas")
    func altasYBajas() throws {
        let llavero = LlaveroEnMemoria()
        let servidor = URL(string: "https://ejemplo.com")!
        let credencial = CredencialDispositivo(
            dispositivoID: "d_1",
            clave: "clave",
            servidor: servidor,
            nombre: "iPhone",
            permisos: [.leer, .enviar]
        )
        #expect(try llavero.leer(servidor: servidor) == nil)
        try llavero.guardar(credencial)
        #expect(try llavero.leer(servidor: servidor) == credencial)
        #expect(try llavero.todas().count == 1)

        // Otra instalación, otra clave.
        let otro = URL(string: "https://otro.ejemplo.com")!
        try llavero.guardar(
            CredencialDispositivo(dispositivoID: "d_2", clave: "otra", servidor: otro, nombre: "Mac", permisos: .leer)
        )
        #expect(try llavero.todas().count == 2)
        try llavero.borrar(servidor: servidor)
        #expect(try llavero.leer(servidor: servidor) == nil)
        #expect(try llavero.leer(servidor: otro) != nil)
    }

    @Test("La credencial va y viene de JSON, que es lo que se guarda")
    func codificacion() throws {
        let credencial = CredencialDispositivo(
            dispositivoID: "d_1",
            clave: "clave-de-verdad",
            servidor: URL(string: "https://ejemplo.com")!,
            nombre: "iPhone",
            permisos: [.leer, .enviar, .gestionar],
            emparejado: Date(timeIntervalSince1970: 1_800_000_000)
        )
        let datos = try JSONEncoder().encode(credencial)
        let vuelta = try JSONDecoder().decode(CredencialDispositivo.self, from: datos)
        #expect(vuelta == credencial)
        #expect(vuelta.configuracion.clave == "clave-de-verdad")
        #expect(vuelta.configuracion.servidor == credencial.servidor)
    }
}
