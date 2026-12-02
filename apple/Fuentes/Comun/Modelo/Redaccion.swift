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
    public static func contestar(_ preparado: Preparado, cuenta: String) -> Borrador {
        let borrador = Borrador(
            cuenta: cuenta,
            para: preparado.para.joined(separator: ", "),
            cc: preparado.cc.joined(separator: ", "),
            asunto: preparado.asunto
        )
        borrador.enRespuestaA = preparado.enRespuestaA
        borrador.referencias = preparado.referencias
        borrador.hilo = preparado.hilo
        borrador.citado = preparado.citado
        if !preparado.cc.isEmpty { borrador.mostrarCco = false }
        return borrador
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
            hilo: hilo
        )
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
        let principal = lineas.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let cita = citadas.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return (principal, cita)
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
