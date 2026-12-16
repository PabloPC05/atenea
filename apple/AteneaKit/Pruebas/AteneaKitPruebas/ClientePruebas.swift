// SPDX-License-Identifier: AGPL-3.0
// Pruebas del cliente de la puerta contra la puerta de juguete (HTTP de verdad, en 127.0.0.1).

import Foundation
import Testing
import AteneaKitJuguete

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

    @Test("La clave de idempotencia no ensucia las lecturas")
    func sinIdempotenciaEnLasLecturas() async throws {
        let puerta = try PuertaJuguete()
        _ = try await cliente(puerta).buscar("hola")
        let recibida = try #require(puerta.recibidas.last)
        #expect(recibida.metodo == "GET")
        #expect(recibida.cabecera("Idempotency-Key") == nil)
    }

    @Test("El estado de salud se entiende con «estado: ok», que es lo que manda la puerta")
    func saludComoLaPuerta() async throws {
        let puerta = try PuertaJuguete()
        let salud = try await ClienteAtenea(configuracion: ConfiguracionAtenea(servidor: puerta.base)).salud()
        #expect(salud.ok)
        #expect(salud.estado == "ok")
        #expect(salud.version == "juguete-1")
        #expect(salud.apps == ["correo"])

        // Y con `ok: true`, que es lo que contestan otros servidores de la suite.
        let falso = TransporteFalso { _ in Respuesta(estado: 200, cuerpo: Data(#"{"ok":true,"version":"2"}"#.utf8)) }
        let otro = try await ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!),
            transporte: falso
        ).salud()
        #expect(otro.ok)
        #expect(otro.version == "2")
    }

    @Test("Los usos se leen con «usos» o con «notas», que es lo que manda cada app")
    func usosDeLasDosFormas() async throws {
        let puerta = try PuertaJuguete()
        #expect(try await cliente(puerta).usos(en: "correo", id: "c_3hq8z0v2k1ma") == ["Diario/2026-11-26.md"])
        #expect(try await cliente(puerta).usos(en: "archivos", id: "f_7k2m9xqa") == ["Carpeta/nota.md"])

        // Y una lista suelta, por si la app contesta así.
        let falso = TransporteFalso { _ in Respuesta(estado: 200, cuerpo: Data(#"["Nota/una.md"]"#.utf8)) }
        let otro = try await ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        ).usos(en: "correo", id: "c_3hq8z0v2k1ma")
        #expect(otro == ["Nota/una.md"])
    }

    @Test("Un ID del servidor no puede cambiar de ruta")
    func escapesDeSegmentos() async throws {
        #expect(Ruta.segmento("c_3hq8z0v2k1ma") == "c_3hq8z0v2k1ma")
        #expect(!Ruta.segmento("c_1/../../dispositivos").contains("/"))
        #expect(Ruta.segmento("a b") == "a%20b")

        let falso = TransporteFalso { _ in Respuesta(estado: 200, cuerpo: Data(#"{"id":"x"}"#.utf8)) }
        let cliente = ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        )
        _ = try await cliente.resolver(en: "correo", id: "c_1/../../dispositivos")
        let ruta = try #require(falso.peticiones.first?.ruta)
        #expect(ruta.hasPrefix("/api/v1/correo/resolver/"))
        #expect(!ruta.contains("/../"))
        #expect(ruta == "/api/v1/correo/resolver/c_1%2F..%2F..%2Fdispositivos")
    }

    @Test("El tiempo límite de la configuración es el que se espera")
    func tiempoLimite() async throws {
        let servidor = try ServidorJuguete { _ in
            Thread.sleep(forTimeInterval: 1.5)
            return .json(#"{"estado":"ok"}"#)
        }
        servidor.arrancar()
        defer { servidor.parar() }

        let cliente = ClienteAtenea(configuracion: ConfiguracionAtenea(servidor: servidor.base, tiempoLimite: 0.2))
        let principio = Date()
        do {
            _ = try await cliente.salud()
            Issue.record("con 0,2 s de plazo no tenía que llegar la respuesta")
        } catch {
            // Da igual el error exacto: lo que se comprueba es que no espera los 30 s de antes.
        }
        #expect(Date().timeIntervalSince(principio) < 1.0)
    }

    @Test("La búsqueda de la puerta trae la app de cada resultado y las que se cayeron")
    func busquedaDeLaPuerta() async throws {
        let falso = TransporteFalso { _ in
            Respuesta(estado: 200, cuerpo: Data(#"""
            {"total":2,"resultados":[
              {"id":"c_3hq8z0v2k1ma","tipo":"correo","titulo":"Uno","resumen":"","fecha":"2026-12-01T10:00:00Z","ruta_web":"/correo/1","app":"correo"},
              {"id":"f_7k2m9xqa","tipo":"documento","titulo":"Dos","resumen":"","fecha":"2026-12-02T10:00:00Z","ruta_web":"/archivos/2","app":"archivos"}
            ],"caidas":["memoria"],"siguiente":"correo:2026-12-01:2"}
            """#.utf8))
        }
        let resultado = try await ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        ).buscar("x")
        #expect(resultado.total == 2)
        #expect(resultado.resultados.map(\.app) == ["correo", "archivos"])
        #expect(resultado.caidas == ["memoria"])
        // §5: el cursor es una cadena y se devuelve tal cual en la página siguiente.
        #expect(resultado.siguiente == "correo:2026-12-01:2")
    }

    @Test("La puerta de antes solo decía el detalle de las que se cayeron: se leen igual")
    func busquedaConParciales() async throws {
        let falso = TransporteFalso { _ in
            Respuesta(estado: 200, cuerpo: Data(#"""
            {"total":0,"resultados":[],"parciales":[{"app":"memoria","motivo":"caida","detalle":"contesta 502"}]}
            """#.utf8))
        }
        let resultado = try await ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        ).buscar("x")
        #expect(resultado.caidas == ["memoria"])
        #expect(resultado.parciales.first?.detalle == "contesta 502")
    }

    @Test("El cursor de la búsqueda juntada siempre es una cadena, también si la puerta lo da por app")
    func elCursorSiempreEsUnaCadena() async throws {
        // La puerta de antes de la v0.4 devolvía `siguiente` como objeto, uno por app: la búsqueda entera fallaba con
        // `typeMismatch`. Ahora se lee y se guarda como una sola cadena opaca (§5).
        let falso = TransporteFalso { _ in
            Respuesta(estado: 200, cuerpo: Data(#"""
            {"total":1,"resultados":[
              {"id":"c_3hq8z0v2k1ma","tipo":"correo","titulo":"Uno","app":"correo"}
            ],"siguiente":{"correo":"2026-12-01:2","archivos":"f_7k2m9xqa"}}
            """#.utf8))
        }
        let resultado = try await ClienteAtenea(
            configuracion: ConfiguracionAtenea(servidor: URL(string: "https://ejemplo.com")!, clave: "k"),
            transporte: falso
        ).buscar("x")
        let cursor = try #require(resultado.siguiente)
        // Una sola cadena, con los dos cursores dentro y sin depender del orden en que llegaron.
        #expect(cursor == #"{"archivos":"f_7k2m9xqa","correo":"2026-12-01:2"}"#)
        #expect(resultado.resultados.first?.app == "correo")
    }
}
