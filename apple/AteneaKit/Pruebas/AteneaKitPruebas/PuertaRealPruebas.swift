// SPDX-License-Identifier: AGPL-3.0
// AteneaKit contra la **puerta de verdad**: la del clon de `atenea` (rama fase-1) que arranca
// `atenea-correo/apple/pruebas-reales/arrancar.sh`, en 127.0.0.1.
//
// No hay juguete de por medio: el código de emparejamiento lo crea la puerta, la clave la da la puerta, la búsqueda junta las apps de
// la puerta y los eventos son los suyos. Lo único de software es el autenticador de WebAuthn con el que el guion de las pruebas abre
// la sesión del dueño (el mismo que usa la puerta en sus propias pruebas): sin él no habría forma de pedir un código sin una passkey
// de verdad en un navegador.
//
// Se saltan si no hay control: `guion/pruebas-reales.sh` de la app pasa ATENEA_REAL_SERVIDOR, ATENEA_REAL_CONTROL y ATENEA_REAL_TESTIGO.

import Foundation
import Testing

@testable import AteneaKit

/// Lo que hace falta para hablar con la puerta de verdad y con su control.
enum PuertaReal {
    static func valor(_ nombre: String) -> String? {
        guard let texto = ProcessInfo.processInfo.environment[nombre], !texto.isEmpty else { return nil }
        return texto
    }

    static var servidor: URL? { valor("ATENEA_REAL_SERVIDOR").flatMap(URL.init(string:)) }
    static var control: URL? { valor("ATENEA_REAL_CONTROL").flatMap(URL.init(string:)) }
    static var testigo: String? { valor("ATENEA_REAL_TESTIGO") }

    /// Si están las tres cosas: si no, las pruebas se saltan (el `swift test` de siempre sigue pasando sin servidores).
    static var hay: Bool { servidor != nil && control != nil && testigo != nil }

    static var motivo: String {
        "Faltan ATENEA_REAL_SERVIDOR, ATENEA_REAL_CONTROL o ATENEA_REAL_TESTIGO: arranca las pruebas reales con " +
            "atenea-correo/apple/guion/pruebas-reales.sh, que los pone."
    }

    /// Una petición al control de las pruebas (el que tiene la sesión del dueño).
    static func pedirControl(_ ruta: String, metodo: String = "POST", cuerpo: [String: Any] = [:]) async throws -> [String: Any] {
        guard let control, let testigo else { throw ErrorAtenea(codigo: "sin_control", mensaje: motivo, estado: 0) }
        guard let url = URL(string: control.absoluteString + "/" + ruta) else { throw ErrorAtenea(codigo: "control_mal", mensaje: "ruta del control mal: \(ruta)", estado: 0) }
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

    /// Un código de emparejamiento que da la puerta (lo pide el control con la sesión del dueño).
    static func codigo(permisos: [String] = ["leer", "enviar", "gestionar"]) async throws -> (codigo: String, id: String) {
        let respuesta = try await pedirControl("codigo", cuerpo: ["permisos": permisos])
        guard let codigo = respuesta["codigo"] as? String, let id = respuesta["id"] as? String else {
            throw ErrorAtenea(codigo: "sin_codigo", mensaje: "el control no dio código", estado: 0)
        }
        return (codigo, id)
    }

    static func revocar(_ id: String) async throws {
        _ = try await pedirControl("revocar", cuerpo: ["id": id])
    }

    /// Mete un correo nuevo en el juguete de IMAP y sincroniza: lo que dispara el evento `correo_nuevo`.
    static func nuevoCorreo(asunto: String) async throws -> Int {
        let respuesta = try await pedirControl("nuevo", cuerpo: ["asunto": asunto, "texto": "Esto acaba de llegar a la puerta de verdad."])
        return respuesta["total"] as? Int ?? 0
    }

    /// Cuántos mensajes han llegado al juguete de SMTP.
    static func enviados() async throws -> Int {
        let respuesta = try await pedirControl("enviados", metodo: "GET")
        return respuesta["total"] as? Int ?? 0
    }

    /// Para el escenario sin conexión: se para la puerta y luego se vuelve a arrancar.
    static func pararLaPuerta() async throws {
        _ = try await pedirControl("puerta/parar")
    }

    static func arrancarLaPuerta() async throws {
        _ = try await pedirControl("puerta/arrancar")
    }

    /// Empareja un aparato nuevo con un código que da la puerta y devuelve su credencial.
    static func emparejar(nombre: String = "AteneaKit de verdad") async throws -> CredencialDispositivo {
        guard let servidor else { throw ErrorAtenea(codigo: "sin_puerta", mensaje: motivo, estado: 0) }
        let dado = try await codigo()
        guard let invitacion = Invitacion(texto: dado.codigo) else {
            throw ErrorAtenea(codigo: "codigo_ilegible", mensaje: "la puerta dio «\(dado.codigo)», que no se lee", estado: 0)
        }
        return try await Emparejador().emparejar(invitacion: invitacion, servidor: servidor, nombre: nombre)
    }
}

/// Un `Evento` del flujo, o `nil` si no llegó ninguno en el plazo (el flujo sigue abierto: solo hay latidos, o nada).
func siguienteEvento(_ flujo: AsyncThrowingStream<Evento, any Error>, antesDe plazo: Duration) async -> Evento? {
    await withTaskGroup(of: Evento?.self) { grupo in
        grupo.addTask {
            do {
                for try await evento in flujo { return evento }
            } catch {
                return nil
            }
            return nil
        }
        grupo.addTask {
            try? await Task.sleep(for: plazo)
            return nil
        }
        let primero = await grupo.next() ?? nil
        grupo.cancelAll()
        return primero
    }
}

@Suite("Contra la puerta de verdad", .enabled(if: PuertaReal.hay, Comment(rawValue: PuertaReal.motivo)))
struct PuertaRealPruebas {
    @Test("La puerta de verdad dice que está viva")
    func salud() async throws {
        let cliente = ClienteAtenea(configuracion: ConfiguracionAtenea(servidor: try #require(PuertaReal.servidor)))
        let salud = try await cliente.salud()
        #expect(salud.estado == "ok")
        #expect(salud.ok)
    }

    @Test("Emparejar con un código que da la puerta, y saber quién soy")
    func emparejarYQuien() async throws {
        let credencial = try await PuertaReal.emparejar(nombre: "iPhone de las pruebas reales")
        #expect(credencial.dispositivoID.count > 3)
        #expect(credencial.clave.count >= 32)
        #expect(credencial.permisos.contains(.leer))
        #expect(credencial.permisos.contains(.enviar))
        #expect(credencial.permisos.contains(.gestionar))
        // La clave no se enseña ni con `dump` (lo que ya cuida AteneaKit).
        var salida = ""
        dump(credencial, to: &salida)
        #expect(!salida.contains(credencial.clave))
        #expect(!credencial.description.contains(credencial.clave))

        struct Quien: Decodable {
            let id: String
            let sujeto: String
            let tipo: String
            let nombre: String
            let permisos: Permisos
        }
        let quien: Quien = try await credencial.cliente().pedirAbsoluta("GET", "/api/v1/dispositivos/quien")
        #expect(quien.id == credencial.dispositivoID)
        #expect(quien.sujeto == "dispositivo:\(credencial.dispositivoID)")
        #expect(quien.tipo == "dispositivo")
        #expect(quien.nombre == "iPhone de las pruebas reales")
        #expect(quien.permisos.contains(.gestionar))
    }

    @Test("Una clave revocada deja de valer en la petición siguiente")
    func claveRevocada() async throws {
        let credencial = try await PuertaReal.emparejar(nombre: "Aparato que se revoca")
        let cliente = credencial.cliente()
        // Antes de revocar, la puerta lo reconoce.
        let antes: ValorJSON = try await cliente.pedirAbsoluta("GET", "/api/v1/dispositivos/quien")
        #expect(antes["sujeto"]?.texto == "dispositivo:\(credencial.dispositivoID)")

        try await PuertaReal.revocar(credencial.dispositivoID)

        do {
            let _: ValorJSON = try await cliente.pedirAbsoluta("GET", "/api/v1/dispositivos/quien")
            Issue.record("una clave revocada no puede seguir valiendo")
        } catch let error as ErrorAtenea {
            #expect(error.estado == 401)
            #expect(error.esDeSesion)
        }
    }

    @Test("La búsqueda juntada trae su app, sus caídas y un cursor que es una cadena")
    func busquedaJuntada() async throws {
        let credencial = try await PuertaReal.emparejar(nombre: "Buscador")
        let cliente = credencial.cliente()

        let primera = try await cliente.buscar("presupuesto", limite: 2)
        #expect(primera.total > 0)
        #expect(!primera.resultados.isEmpty)
        #expect(primera.resultados.allSatisfy { $0.app == "correo" })
        #expect(primera.caidas.isEmpty)
        let cursor = try #require(primera.siguiente)
        #expect(!cursor.isEmpty)

        let segunda = try await cliente.buscar("presupuesto", limite: 2, despues: cursor)
        let yaVistos = Set(primera.resultados.map(\.id))
        #expect(!segunda.resultados.contains { yaVistos.contains($0.id) })
    }

    @Test("Los eventos llegan con el id de la puerta y no se repiten al reconectar con Last-Event-ID")
    func eventosConLastEventID() async throws {
        let credencial = try await PuertaReal.emparejar(nombre: "Escucha de eventos")
        let cliente = credencial.cliente()

        // 1. Escuchar, y que llegue el de un correo nuevo de verdad: se mete en el juguete de IMAP y se sincroniza.
        let flujo = cliente.eventos()
        let tareaDelNuevo = Task { try await PuertaReal.nuevoCorreo(asunto: "Llegó mientras escuchaba la puerta") }
        var recibido: Evento?
        let limite = ContinuousClock.now + .seconds(20)
        while ContinuousClock.now < limite, recibido == nil {
            guard let evento = await siguienteEvento(flujo, antesDe: .seconds(3)) else { continue }
            let cuantos = evento.datos["cuantos"]?.entero
            if evento.tipo.hasPrefix("correo"), cuantos == 1 { recibido = evento }
        }
        _ = try await tareaDelNuevo.value
        let evento = try #require(recibido, "no llegó el evento del correo nuevo")
        #expect(evento.id.hasPrefix("correo:"))
        #expect(evento.datos["ids"]?.lista?.count == 1)

        // 2. Reconectar con el id tal cual se recibió: no vuelve a llegar ese mismo.
        let otraVez = cliente.eventos(desde: evento.id)
        var repetido: Evento?
        var mirados = 0
        while mirados < 3, repetido == nil {
            guard let siguiente = await siguienteEvento(otraVez, antesDe: .seconds(2)) else { break }
            mirados += 1
            if siguiente.id == evento.id { repetido = siguiente }
        }
        #expect(repetido == nil)
    }

    @Test("Los errores del emparejamiento son los del contrato")
    func erroresDelContrato() async throws {
        let servidor = try #require(PuertaReal.servidor)
        // Un código con la forma buena que la puerta no conoce: 401 `codigo_invalido`.
        do {
            _ = try await Emparejador().emparejar(
                invitacion: try #require(Invitacion(texto: "ZZZZ-ZZZZ")),
                servidor: servidor,
                nombre: "No vale"
            )
            Issue.record("un código que no existe no puede emparejar")
        } catch let error as ErrorAtenea {
            #expect(error.codigo == "codigo_invalido")
            #expect(error.esDeSesion)
        }
        // Uno que ni siquiera tiene la forma del §4.2 se para antes de molestar a la puerta.
        #expect(Invitacion(texto: "ABC") == nil)
        #expect(Invitacion(texto: "ABCD-2345")?.codigo.valor == "ABCD2345")

        // Un código gastado no vale dos veces: 401 `codigo_usado`.
        let dado = try await PuertaReal.codigo()
        let invitacion = try #require(Invitacion(texto: dado.codigo))
        _ = try await Emparejador().emparejar(invitacion: invitacion, servidor: servidor, nombre: "El primero")
        do {
            _ = try await Emparejador().emparejar(invitacion: invitacion, servidor: servidor, nombre: "El segundo")
            Issue.record("un código usado no vale dos veces")
        } catch let error as ErrorAtenea {
            #expect(error.codigo == "codigo_usado")
            #expect(error.estado == 401)
        }

        // Sin clave, la puerta no deja leer nada (§4.4).
        let sinClave = ClienteAtenea(configuracion: ConfiguracionAtenea(servidor: servidor))
        do {
            _ = try await sinClave.buscar("presupuesto", limite: 1)
            Issue.record("sin clave no se puede buscar")
        } catch let error as ErrorAtenea {
            #expect(error.estado == 401)
        }
    }

    @Test("El mismo envío con la misma clave sale una vez, y el «deshacer» lo deja sin salir")
    func idempotenciaYDeshacer() async throws {
        let credencial = try await PuertaReal.emparejar(nombre: "El que manda")
        let cliente = credencial.cliente()
        let antes = try await PuertaReal.enviados()

        let envio: [String: ValorJSON] = [
            "cuenta": .texto("ana@ejemplo.test"),
            "para": .lista([.texto("leo@ejemplo.test")]),
            "asunto": .texto("Idempotencia contra la puerta de verdad"),
            "texto": .texto("Este correo tiene que salir una sola vez."),
        ]
        let clave = "prueba-real-\(UUID().uuidString)"
        let uno: ValorJSON = try await cliente.pedir(
            en: "correo", metodo: "POST", ruta: "/acciones/enviar", cuerpo: envio, idempotencia: clave
        )
        let dos: ValorJSON = try await cliente.pedir(
            en: "correo", metodo: "POST", ruta: "/acciones/enviar", cuerpo: envio, idempotencia: clave
        )
        let idDelEnvio = try #require(uno["envio"]?.texto)
        #expect(dos["envio"]?.texto == idDelEnvio)
        if case let .booleano(repetido) = dos["idempotente"] { #expect(repetido) } else { Issue.record("no vino «idempotente»") }

        // El servidor lo retiene unos segundos (8 en las pruebas reales) y luego lo manda: una sola vez.
        var despues = antes
        for _ in 0 ..< 30 {
            try await Task.sleep(for: .milliseconds(500))
            despues = try await PuertaReal.enviados()
            if despues > antes { break }
        }
        #expect(despues == antes + 1, "el envío retenido tiene que salir una vez y solo una")

        // Otro envío, este deshecho antes de que salga: no sale.
        let deshacer: [String: ValorJSON] = [
            "cuenta": .texto("ana@ejemplo.test"),
            "para": .lista([.texto("leo@ejemplo.test")]),
            "asunto": .texto("Este se deshace contra la puerta de verdad"),
            "texto": .texto("No tiene que salir."),
        ]
        let otro: ValorJSON = try await cliente.pedir(
            en: "correo",
            metodo: "POST",
            ruta: "/acciones/enviar",
            cuerpo: deshacer,
            idempotencia: "deshacer-real-\(UUID().uuidString)"
        )
        let envioDeshecho = try #require(otro["envio"]?.texto)
        #expect(otro["estado"]?.texto == "retenido")
        let cuerpoDeshacer: [String: ValorJSON] = ["id": .texto(envioDeshecho)]
        let _: ValorJSON = try await cliente.pedir(
            en: "correo", metodo: "POST", ruta: "/acciones/deshacer_envio", cuerpo: cuerpoDeshacer
        )
        try await Task.sleep(for: .seconds(10))
        let alFinal = try await PuertaReal.enviados()
        #expect(alFinal == despues, "un envío deshecho no puede salir")
    }
}
