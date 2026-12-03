// SPDX-License-Identifier: AGPL-3.0
// Redactar, responder y reenviar: el borrador que se está escribiendo y lo que hay que mandar.

import AteneaKit
import Foundation
import Observation

/// El mensaje que se está escribiendo.
@MainActor
@Observable
public final class Borrador {
    public var cuenta: String
    public var para: String
    public var cc: String
    public var cco: String
    public var asunto: String
    public var texto: String
    /// Si es una respuesta o un reenvío: lo que hace falta para que el servidor lo ate al hilo.
    public var enRespuestaA: String?
    public var referencias: [String] = []
    public var hilo: String?
    public var mostrarCco = false
    /// El texto del original ya citado, que va debajo de lo que se escribe.
    public private(set) var citado = ""
    /// Si contesta o reenvía otro correo (y a cuál): lo que dice el título de la ventana y de dónde salen los adjuntos.
    public private(set) var modo: ModoRespuesta?
    public private(set) var aTodos = false
    public private(set) var original: String?
    /// **Tu** dirección con la que contestar (`deSugerido`), y la cuenta a la que pertenece. Si se cambia la cuenta, ya no vale.
    public private(set) var deSugerido: String?
    public private(set) var cuentaSugerida: String?
    /// Los adjuntos del original que se reenvían (por referencia: el servidor los lee de su copia). Se pueden quitar.
    public var adjuntosDelOriginal: [Adjunto] = []

    public init(
        cuenta: String = "",
        para: String = "",
        cc: String = "",
        cco: String = "",
        asunto: String = "",
        texto: String = ""
    ) {
        self.cuenta = cuenta
        self.para = para
        self.cc = cc
        self.cco = cco
        self.asunto = asunto
        self.texto = texto
    }

    /// Un mensaje nuevo.
    public static func nuevo(cuenta: String) -> Borrador {
        Borrador(cuenta: cuenta)
    }

    /// Una respuesta o un reenvío, con lo que ha preparado el servidor.
    ///
    /// Sale **desde la cuenta del correo** (`cuenta` de `preparar`; si no la dice, la que se pasa) y con **tu** dirección
    /// (`deSugerido`). A quién va lo ha decidido el servidor (responder, responder a todos, un correo que mandaste tú). Un reenvío
    /// lleva el original citado **una vez** (en `citado`, debajo de lo que se escribe) y sus adjuntos por referencia.
    public static func contestar(
        _ preparado: Preparado,
        cuenta: String,
        original: String? = nil,
        aTodos: Bool = false
    ) -> Borrador {
        let deLaCuenta = preparado.cuenta.flatMap { $0.isEmpty ? nil : $0 } ?? cuenta
        let borrador = Borrador(
            cuenta: deLaCuenta,
            para: preparado.para.map(\.linea).joined(separator: ", "),
            cc: preparado.cc.map(\.linea).joined(separator: ", "),
            cco: preparado.cco.map(\.linea).joined(separator: ", "),
            asunto: preparado.asunto
        )
        borrador.enRespuestaA = preparado.enRespuestaA
        borrador.referencias = preparado.referencias
        borrador.hilo = preparado.hilo
        borrador.citado = preparado.citado
        borrador.modo = preparado.modo == "reenviar" ? .reenviar : .responder
        borrador.aTodos = aTodos
        borrador.original = original
        borrador.deSugerido = preparado.deSugerido
        borrador.cuentaSugerida = deLaCuenta
        if borrador.modo == .reenviar, original != nil {
            borrador.adjuntosDelOriginal = preparado.adjuntos
        }
        borrador.mostrarCco = !preparado.cc.isEmpty || !preparado.cco.isEmpty
        return borrador
    }

    /// El remitente con el que sale: tu dirección sugerida si sigue siendo la cuenta de la respuesta; si se ha cambiado de
    /// cuenta, ninguna (el servidor pone la de esa cuenta).
    public var de: String? {
        guard let deSugerido, !deSugerido.isEmpty, cuenta == cuentaSugerida else { return nil }
        return deSugerido
    }

    /// El texto que se manda: lo escrito y, debajo, el original citado.
    public var textoCompleto: String {
        guard !citado.isEmpty else { return texto }
        return texto + "\n\n" + citado
    }

    /// Si hay algo que mandar.
    public var estaVacio: Bool {
        para.trimmingCharacters(in: .whitespaces).isEmpty
            && asunto.trimmingCharacters(in: .whitespaces).isEmpty
            && texto.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// Si se puede mandar: una cuenta, a quién y asunto (el servidor no deja sin asunto: `OBLIGATORIO.enviar` de `motor.mjs`).
    public var estaListo: Bool {
        !cuenta.isEmpty
            && !Direcciones.de(para).isEmpty
            && !asunto.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Lo que hay que mandar al servidor.
    public var envio: Envio {
        Envio(
            cuenta: cuenta,
            para: Direcciones.de(para),
            cc: Direcciones.de(cc),
            cco: Direcciones.de(cco),
            asunto: asunto,
            texto: textoCompleto,
            enRespuestaA: enRespuestaA,
            referencias: referencias,
            hilo: hilo,
            adjuntos: original.map { id in adjuntosDelOriginal.map { AdjuntoReferido(de: id, indice: $0.indice) } } ?? []
        ).conRemitente(de)
    }
}

extension Envio {
    fileprivate func conRemitente(_ de: String?) -> Envio {
        var copia = self
        copia.de = de
        return copia
    }
}

/// Las direcciones, escritas como las escribe la gente.
public enum Direcciones {
    /// Parte una lista de direcciones: comas, puntos y comas, o espacios.
    public static func de(_ texto: String) -> [String] {
        texto
            .split(whereSeparator: { $0 == "," || $0 == ";" || $0 == "\n" || $0 == " " })
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " \t\"'<>")) }
            .filter { $0.contains("@") && !$0.hasPrefix("@") && !$0.hasSuffix("@") }
    }

    /// Las direcciones con su nombre, para enseñarlas como fichas: parte por comas y puntos y comas que no estén entre comillas
    /// ni entre `< >` (`"Pérez, Luis" <luis@x>` es una sola).
    public static func fichas(_ texto: String) -> [Direccion] {
        var trozos: [String] = []
        var actual = ""
        var enComillas = false
        var enAngulos = false
        for caracter in texto {
            switch caracter {
            case "\"": enComillas.toggle(); actual.append(caracter)
            case "<": enAngulos = true; actual.append(caracter)
            case ">": enAngulos = false; actual.append(caracter)
            case ",", ";", "\n":
                if enComillas || enAngulos {
                    actual.append(caracter)
                } else {
                    trozos.append(actual)
                    actual = ""
                }
            default: actual.append(caracter)
            }
        }
        trozos.append(actual)
        return trozos
            .map { Direccion(texto: $0) }
            .filter { $0.direccion.contains("@") && !$0.direccion.hasPrefix("@") && !$0.direccion.hasSuffix("@") }
    }

    /// Si el texto es una dirección completa.
    public static func esValida(_ texto: String) -> Bool {
        de(texto).count == 1
    }

    /// Las direcciones, otra vez en una línea, para enseñarlas.
    public static func linea(_ direcciones: [String]) -> String {
        direcciones.joined(separator: ", ")
    }
}

/// Cómo se enseña una fecha en las listas: hoy a la hora, este año sin el año, y si no, el día.
public enum FechaCorta {
    public static func texto(_ fecha: Date, ahora: Date = Date()) -> String {
        var calendario = Calendar(identifier: .gregorian)
        calendario.timeZone = .current
        let formateador = DateFormatter()
        formateador.locale = Locale(identifier: "es_ES")
        formateador.timeZone = .current
        // «Hoy» es respecto al `ahora` que se pasa (no al reloj): si no, la misma fecha cambia de forma de un día para otro.
        if calendario.isDate(fecha, inSameDayAs: ahora) {
            formateador.dateFormat = "HH:mm"
            return formateador.string(from: fecha)
        }
        let años = calendario.dateComponents([.year], from: fecha, to: ahora).year ?? 0
        if años == 0 {
            formateador.dateFormat = "d MMM"
            return formateador.string(from: fecha)
        }
        formateador.dateFormat = "d MMM yyyy"
        return formateador.string(from: fecha)
    }

    /// La fecha entera, para la cabecera de un mensaje.
    public static func larga(_ fecha: Date) -> String {
        let formateador = DateFormatter()
        formateador.locale = Locale(identifier: "es_ES")
        formateador.timeZone = .current
        formateador.dateFormat = "d 'de' MMMM 'de' yyyy, HH:mm"
        return formateador.string(from: fecha)
    }
}

/// Quita las citas del correo anterior (`>` al principio) para que la conversación se lea sin ruido.
public enum Citas {
    public static func sinCitar(_ texto: String) -> (texto: String, citado: String) {
        var lineas: [Substring] = []
        var citadas: [Substring] = []
        var enCita = false
        for linea in texto.split(separator: "\n", omittingEmptySubsequences: false) {
            let limpia = linea.drop(while: { $0 == " " })
            if limpia.hasPrefix(">") {
                enCita = true
            }
            if enCita {
                citadas.append(linea)
            } else {
                lineas.append(linea)
            }
        }
        // La línea que presenta la cita («El mié, 25 nov 2026 a las 19:02, Marcos escribió:») va con la cita, no colgando
        // al final del texto.
        if !citadas.isEmpty {
            while let ultima = lineas.last, ultima.trimmingCharacters(in: .whitespaces).isEmpty { lineas.removeLast() }
            if let ultima = lineas.last, esAtribucion(String(ultima)) {
                citadas.insert(ultima, at: 0)
                lineas.removeLast()
            }
        }
        let principal = lineas.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let cita = citadas.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return (principal, cita)
    }

    /// Si una línea es la que presenta una cita: acaba en «:» y dice quién escribió (en español, inglés, francés…).
    static func esAtribucion(_ linea: String) -> Bool {
        let limpia = linea.trimmingCharacters(in: .whitespaces).lowercased()
        guard limpia.hasSuffix(":") else { return false }
        return ["escribió", "wrote", "a écrit", "schrieb", "ha scritto", "escreveu"].contains { limpia.contains($0) }
    }
}

/// Un borrador con su identidad, para poder enseñarlo como hoja (en las dos plataformas).
public struct EnvioEnCurso: Identifiable {
    public let id = UUID()
    public let borrador: Borrador

    public init(borrador: Borrador) {
        self.borrador = borrador
    }
}
