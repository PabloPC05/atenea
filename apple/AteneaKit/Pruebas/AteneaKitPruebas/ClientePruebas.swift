// SPDX-License-Identifier: AGPL-3.0
// Pruebas del cliente de la puerta contra la puerta de juguete (HTTP de verdad, en 127.0.0.1).

import Foundation
import Testing

@testable import AteneaKit

@Suite("Cliente de la puerta")
struct PruebasCliente {
    private func cliente(_ puerta: PuertaJuguete) -> ClienteAtenea {
        ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: puerta.base, clave: puerta.clave, agente: "AteneaKit/Pruebas")
        )
    }

    @Test("Salud no pide clave y dice si es una instalación de Atenea")
    func salud() async throws {
        let puerta = try PuertaJuguete()
        let salud = try await ClienteAtenea(configuracion: ConfiguracionAtenea(servidor: puerta.base)).salud()
        #expect(salud.ok)
        #expect(salud.version == "juguete-1")
    }

    @Test("Buscar manda la consulta, el límite y la clave del dispositivo")
    func buscar() async throws {
        let puerta = try PuertaJuguete()
        let resultado = try await cliente(puerta).buscar("hola", limite: 2)
        #expect(resultado.total == 3)
        #expect(resultado.resultados.count == 2)
        #expect(resultado.resultados.first?.titulo == "Resultado 1 para hola")
        #expect(resultado.resultados.first?.fecha != nil)

        let recibida = try #require(puerta.recibidas.last)
        #expect(recibida.metodo == "GET")
        #expect(recibida.ruta.hasPrefix("/api/v1/buscar?"))
        #expect(recibida.ruta.contains("q=hola"))
        #expect(recibida.autorizacion == "Bearer \(puerta.clave)")
    }

    @Test("Buscar en una app usa su prefijo y pasa la página siguiente")
    func buscarEnUnaApp() async throws {
        let puerta = try PuertaJuguete()
        let primera = try await cliente(puerta).buscar(en: "correo", consulta: "factura", limite: 2)
        #expect(primera.siguiente == "2")
        #expect(puerta.recibidas.last?.ruta.hasPrefix("/api/v1/correo/buscar?") == true)

        let segunda = try await cliente(puerta).buscar(en: "correo", consulta: "factura", limite: 2, despues: "2")
        #expect(segunda.resultados.count == 1)
        #expect(segunda.resultados.first?.id == "c_000000000003")
        #expect(puerta.recibidas.last?.ruta.contains("despues=2") == true)
    }

    @Test("Sin clave, la puerta contesta 401 y el error llega con su código")
    func sinClave() async throws {
        let puerta = try PuertaJuguete()
        let sinClave = ClienteAtenea(configuracion: ConfiguracionAtenea(servidor: puerta.base))
        do {
            _ = try await sinClave.buscar("hola")
            Issue.record("tenía que fallar")
        } catch let error as ErrorAtenea {
            #expect(error.estado == 401)
            #expect(error.codigo == "sin_sesion")
            #expect(error.esDeSesion)
            #expect(error.mensaje == "hace falta la clave del dispositivo")
        }
    }

    @Test("Una ruta que no existe no se confunde con un fallo de red")
    func noEncontrado() async throws {
        let puerta = try PuertaJuguete()
        do {
            _ = try await cliente(puerta).buscar(en: "archivos", consulta: "x")
            Issue.record("tenía que fallar")
        } catch let error as ErrorAtenea {
            #expect(error.estado == 404)
            #expect(error.codigo == "no_encontrado")
        }
    }

    @Test("Resolver un ID y saber qué notas lo citan")
    func resolverYUsos() async throws {
        let puerta = try PuertaJuguete()
        let sobre = try await cliente(puerta).resolver(en: "correo", id: "c_3hq8z0v2k1ma")
        #expect(sobre["tipo"]?.texto == "correo")
        let usos = try await cliente(puerta).usos(en: "correo", id: "c_3hq8z0v2k1ma")
        #expect(usos == ["Diario/2026-11-26.md"])
    }

    @Test("Los dispositivos llegan con sus permisos ya normalizados")
    func dispositivos() async throws {
        let puerta = try PuertaJuguete(permisos: "enviar")
        let dispositivos = try await cliente(puerta).dispositivos()
        #expect(dispositivos.count == 1)
        #expect(dispositivos.first?.permisos.cadena == "leer,enviar")
    }

    @Test("La clave de idempotencia va en la cabecera, y se repite la que da quien llama")
    func idempotencia() async throws {
        let falso = TransporteFalso { _ in
            Respuesta(estado: 200, cuerpo: Data(#"{"hechos":[],"errores":[]}"#.utf8))
        }
        let cliente = ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        )
        struct Sobre: Decodable {
            let hechos: [String]
        }
        _ = try await cliente.pedir(
            en: "correo",
            metodo: "POST",
            ruta: "/acciones/marcar",
            cuerpo: ["ids": ["c_3hq8z0v2k1ma"]],
            idempotencia: "clave-fija"
        ) as Sobre
        _ = try await cliente.pedir(
            en: "correo",
            metodo: "POST",
            ruta: "/acciones/marcar",
            cuerpo: ["ids": ["c_3hq8z0v2k1ma"]],
            idempotencia: "clave-fija"
        ) as Sobre
        #expect(falso.peticiones.count == 2)
        #expect(falso.peticiones[0].cabeceras["Idempotency-Key"] == "clave-fija")
        #expect(falso.peticiones[1].cabeceras["Idempotency-Key"] == "clave-fija")
        #expect(falso.peticiones[0].cabeceras["Content-Type"] == "application/json; charset=utf-8")
        #expect(falso.peticiones[0].ruta == "/api/v1/correo/acciones/marcar")
        #expect(falso.peticiones[0].metodo == "POST")
        #expect(falso.peticiones[0].cuerpo != nil)
    }

    @Test("Cada escritura lleva su propia clave si no la da quien llama")
    func idempotenciaSola() async throws {
        let falso = TransporteFalso { _ in Respuesta(estado: 204) }
        let cliente = ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        )
        try await cliente.pedirSinRespuesta(en: "correo", metodo: "POST", ruta: "/acciones/mover", cuerpo: ["ids": ["c_3hq8z0v2k1ma"]])
        try await cliente.pedirSinRespuesta(en: "correo", metodo: "POST", ruta: "/acciones/mover", cuerpo: ["ids": ["c_3hq8z0v2k1ma"]])
        let claves = falso.peticiones.compactMap { $0.cabeceras["Idempotency-Key"] }
        #expect(claves.count == 2)
        #expect(claves[0] != claves[1])
    }

    @Test("El transporte falso apunta lo que le piden y contesta lo que se le dice")
    func transporteFalso() async throws {
        let falso = TransporteFalso { _ in
            Respuesta(estado: 200, cuerpo: Data(#"{"ok":true,"sujeto":"dispositivo:d_1"}"#.utf8))
        }
        let cliente = ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        )
        let salud = try await cliente.salud()
        #expect(salud.sujeto == "dispositivo:d_1")
        #expect(falso.peticiones.first?.ruta == "/salud")
        #expect(falso.peticiones.first?.cabeceras["Authorization"] == nil)
    }
}
