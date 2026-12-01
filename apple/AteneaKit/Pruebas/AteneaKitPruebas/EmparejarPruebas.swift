// SPDX-License-Identifier: AGPL-3.0
// Pruebas del emparejamiento (§4.2) y del Llavero.

import Foundation
import Testing
import AteneaKitJuguete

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

    @Test("El alfabeto del código es el del §4.2: 32 símbolos, sin I, L, O ni U")
    func alfabetoDelContrato() throws {
        #expect(Base32.alfabetoParaDictar == Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ"))
        #expect(Base32.alfabetoParaDictar.count == 32)
        for letra in ["I", "L", "O", "U"] {
            #expect(!Base32.alfabetoParaDictar.contains(Character(letra)), "la \(letra) no está en el alfabeto del §4.2")
        }
        // La I y la L se leen como un uno, y la O como un cero: se normalizan y no queda ninguna en el código.
        #expect(CodigoEmparejamiento("I234L678")?.valor == "12341678")
        #expect(CodigoEmparejamiento("O0O0O0O0")?.valor == "00000000")
        // La U no se lee como nada: un código con U no es un código del contrato.
        #expect(CodigoEmparejamiento("Z9U2KMNP") == nil)
        #expect(CodigoEmparejamiento("ABCU2345") == nil)
        // Ocho símbolos cualquiera del alfabeto, en minúscula y con un guion en medio, se leen igual.
        let ocho = String(Base32.alfabetoParaDictar.prefix(8))
        #expect(CodigoEmparejamiento(ocho.lowercased())?.valor == ocho)
        #expect(CodigoEmparejamiento(String(ocho.prefix(4)) + "-" + String(ocho.suffix(4)))?.valor == ocho)
    }

    @Test("El QR de la puerta lleva el código y nada más")
    func elQRTraeSoloElCodigo() throws {
        // §4.2: el QR es el código; la app ya sabe a qué puerta habla.
        let delQR = try #require(Invitacion(texto: "ABCD2345"))
        #expect(delQR.codigo.valor == "ABCD2345")
        #expect(delQR.servidor == nil, "el QR no lleva dirección: la pone la pantalla")
        let conGuion = try #require(Invitacion(texto: "ABCD-2345"))
        #expect(conGuion.codigo.valor == "ABCD2345")
        #expect(Invitacion(texto: "ABCU2345") == nil, "la U no es del alfabeto del §4.2")
    }

    @Test("El QR de la puerta trae el código y, si es de una puerta de antes, la dirección")
    func invitaciones() throws {
        // Lo que daba la puerta antes de la v0.4: `atenea://emparejar?codigo=…&servidor=…`. Sigue leyéndose.
        let delQR = try #require(
            Invitacion(texto: "atenea://emparejar?codigo=ABCD2345&servidor=https%3A%2F%2Fejemplo.com")
        )
        #expect(delQR.codigo.valor == "ABCD2345")
        #expect(delQR.servidor?.absoluteString == "https://ejemplo.com")

        let porURL = try #require(Invitacion(texto: "https://ejemplo.com/emparejar?codigo=ABCD2345"))
        #expect(porURL.codigo.valor == "ABCD2345")
        #expect(porURL.servidor?.host == "ejemplo.com")

        let porEsquema = try #require(Invitacion(texto: "atenea://ABCD2345"))
        #expect(porEsquema.codigo.valor == "ABCD2345")
        #expect(porEsquema.servidor == nil)

        let suelta = try #require(Invitacion(texto: "ABCD-2345"))
        #expect(suelta.codigo.valor == "ABCD2345")

        #expect(Invitacion(texto: "") == nil)
        #expect(Invitacion(texto: "https://ejemplo.com/otra-cosa") == nil)
        #expect(Invitacion(texto: "zzzz") == nil)
        #expect(Invitacion(texto: #"{"codigo":"ABCD2345"}"#) == nil)
    }

    @Test("Una dirección sin HTTPS solo vale en el propio aparato")
    func direccionSegura() async throws {
        #expect(SeguridadDeLaDireccion.vale(URL(string: "https://ejemplo.com")!))
        #expect(SeguridadDeLaDireccion.vale(URL(string: "http://127.0.0.1:8799")!))
        #expect(!SeguridadDeLaDireccion.vale(URL(string: "http://ejemplo.com")!))
        #expect(!SeguridadDeLaDireccion.vale(URL(string: "ftp://ejemplo.com")!))

        // Y el emparejamiento no manda una clave por texto claro a una instalación de fuera.
        let puerta = try PuertaJuguete()
        let invitacion = try #require(Invitacion(texto: "ABCD2345"))
        do {
            _ = try await Emparejador().emparejar(
                invitacion: invitacion,
                servidor: URL(string: "http://ejemplo.com")!,
                nombre: "iPhone"
            )
            Issue.record("por HTTP a otro sitio no tenía que emparejar")
        } catch let error as ErrorTransporte {
            #expect(error.localizedDescription.contains("HTTPS"))
        }
    }

    @Test("Emparejar devuelve la clave y los permisos, y la clave se guarda")
    func emparejar() async throws {
        let puerta = try PuertaJuguete()
        let invitacion = try #require(
            Invitacion(texto: "atenea://emparejar?codigo=ABCD2345&servidor=\(puerta.base.absoluteString)")
        )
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
            #expect(error.estado == 401)
            #expect(error.codigo == "codigo_usado")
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
            #expect(error.estado == 401)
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
            #expect(error.estado == 400)
            #expect(error.codigo == "peticion_invalida")
        }
    }
}

@Suite("Llavero")
struct PruebasLlavero {
    @Test("Cada instalación se apunta por su esquema, su host, su puerto y su ruta")
    func cuentas() {
        #expect(Llavero.cuenta(de: URL(string: "https://ejemplo.com")!) == "https://ejemplo.com")
        #expect(Llavero.cuenta(de: URL(string: "https://ejemplo.com:8443")!) == "https://ejemplo.com:8443")
        #expect(Llavero.cuenta(de: URL(string: "https://EJEMPLO.com")!) == "https://ejemplo.com")
        #expect(Llavero.cuenta(de: URL(string: "https://ejemplo.com:443")!) == "https://ejemplo.com")
        // El esquema entra: por texto claro y por HTTPS son instalaciones distintas y no se pisan.
        #expect(Llavero.cuenta(de: URL(string: "http://ejemplo.com")!) == "http://ejemplo.com")
        #expect(Llavero.cuenta(de: URL(string: "https://ejemplo.com/atenea")!) == "https://ejemplo.com/atenea")
    }

    @Test("Emparejar por texto claro no pisa la credencial de HTTPS")
    func elEsquemaSepara() throws {
        let llavero = LlaveroEnMemoria()
        let seguro = URL(string: "https://ejemplo.com")!
        let claro = URL(string: "http://ejemplo.com")!
        try llavero.guardar(
            CredencialDispositivo(dispositivoID: "d_1", clave: "la-buena", servidor: seguro, nombre: "iPhone", permisos: .leer)
        )
        try llavero.guardar(
            CredencialDispositivo(dispositivoID: "d_2", clave: "la-otra", servidor: claro, nombre: "iPhone", permisos: .leer)
        )
        #expect(try llavero.leer(servidor: seguro)?.clave == "la-buena")
        #expect(try llavero.leer(servidor: claro)?.clave == "la-otra")
    }

    @Test("Una credencial que no se entiende se dice, no se esconde")
    func credencialIlegible() throws {
        let buena = try JSONEncoder().encode(
            CredencialDispositivo(dispositivoID: "d_1", clave: "k", servidor: URL(string: "https://ejemplo.com")!, nombre: "iPhone", permisos: .leer)
        )
        #expect(try Llavero.decodificar([buena]).count == 1)
        do {
            _ = try Llavero.decodificar([buena, Data("no es una credencial".utf8)])
            Issue.record("tenía que decir que no se entiende")
        } catch let error as ErrorCredencialIlegible {
            #expect(error.indice == 1)
        }
    }

    @Test("La clave no sale al imprimir la credencial")
    func laClaveNoSeImprime() {
        let credencial = CredencialDispositivo(
            dispositivoID: "d_1",
            clave: "SECRETO-QUE-NO-DEBE-SALIR",
            servidor: URL(string: "https://ejemplo.com")!,
            nombre: "iPhone",
            permisos: [.leer, .enviar]
        )
        for texto in ["\(credencial)", String(describing: credencial), String(reflecting: credencial), "\(String(describing: [credencial]))"] {
            #expect(!texto.contains("SECRETO-QUE-NO-DEBE-SALIR"))
            #expect(texto.contains("clave: \"…\""))
        }
        // La clave sigue estando donde tiene que estar.
        #expect(credencial.clave == "SECRETO-QUE-NO-DEBE-SALIR")
        #expect(credencial.configuracion.clave == "SECRETO-QUE-NO-DEBE-SALIR")
    }

    @Test("Un `dump` de la credencial tampoco enseña la clave")
    func laClaveNoSaleEnElDump() {
        let credencial = CredencialDispositivo(
            dispositivoID: "d_1",
            clave: "SECRETO-QUE-NO-DEBE-SALIR",
            servidor: URL(string: "https://ejemplo.com")!,
            nombre: "iPhone",
            permisos: [.leer, .enviar]
        )
        var salida = ""
        dump(credencial, to: &salida)
        #expect(!salida.isEmpty)
        #expect(!salida.contains("SECRETO-QUE-NO-DEBE-SALIR"), "el dump saca la clave: \(salida)")
        #expect(salida.contains("clave: \"…\""))
        #expect(salida.contains("d_1"))
        // Un `dump` de una lista tampoco.
        var lista = ""
        dump([credencial], to: &lista)
        #expect(!lista.contains("SECRETO-QUE-NO-DEBE-SALIR"))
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

    @Test("Sin derecho al Llavero se usa el de memoria, y se dice")
    func respaldoDelLlavero() throws {
        let credencial = CredencialDispositivo(
            dispositivoID: "d_1",
            clave: "k",
            servidor: URL(string: "https://ejemplo.com")!,
            nombre: "iPhone",
            permisos: .leer
        )
        let sinDerechos = LlaveroQueFalla(estado: -34018)
        let llavero = LlaveroConRespaldo(principal: sinDerechos, respaldo: LlaveroEnMemoria())
        #expect(!llavero.usandoRespaldo)
        try llavero.guardar(credencial)
        #expect(llavero.usandoRespaldo)
        #expect(try llavero.leer(servidor: credencial.servidor) == credencial)
        #expect(try llavero.todas() == [credencial])

        // Un error que no es de derechos se dice, no se tapa.
        let roto = LlaveroConRespaldo(principal: LlaveroQueFalla(estado: -1), respaldo: LlaveroEnMemoria())
        do {
            try roto.guardar(credencial)
            Issue.record("ese error tenía que salir")
        } catch let error as ErrorLlavero {
            #expect(error.estado == -1)
        }
    }
}

/// Un Llavero que siempre falla, para probar el repliegue.
private struct LlaveroQueFalla: AlmacenCredenciales {
    let estado: Int32

    func guardar(_ credencial: CredencialDispositivo) throws { throw ErrorLlavero(estado: estado) }
    func leer(servidor: URL) throws -> CredencialDispositivo? { throw ErrorLlavero(estado: estado) }
    func todas() throws -> [CredencialDispositivo] { throw ErrorLlavero(estado: estado) }
    func borrar(servidor: URL) throws { throw ErrorLlavero(estado: estado) }
}
