// SPDX-License-Identifier: AGPL-3.0
// El estado de la app de Correo: la bandeja, el mensaje abierto, lo que se manda y lo que espera sin conexión.

import AteneaKit
import Foundation
import Observation

/// Todo lo que la app de Correo sabe y hace. Las vistas solo leen y llaman: nada de red ni de disco en las vistas.
@MainActor
@Observable
public final class EstadoApp {
    /// Las bandejas de la barra lateral, en el orden en que se ven.
    public enum Buzon: String, CaseIterable, Sendable, Identifiable {
        case entrada
        case noLeidos
        case destacados
        case enviados
        case archivo
        case papelera
        case borradores

        public var id: String { rawValue }

        public var titulo: String {
            switch self {
            case .entrada: return "Recibidos"
            case .noLeidos: return "No leídos"
            case .destacados: return "Destacados"
            case .enviados: return "Enviados"
            case .archivo: return "Archivo"
            case .papelera: return "Papelera"
            case .borradores: return "Borradores"
            }
        }

        public var simbolo: String {
            switch self {
            case .entrada: return "tray"
            case .noLeidos: return "envelope.badge"
            case .destacados: return "star"
            case .enviados: return "paperplane"
            case .archivo: return "archivebox"
            case .papelera: return "trash"
            case .borradores: return "square.and.pencil"
            }
        }

        /// La carpeta con la que se pide al servidor (`buscar` entiende los nombres de siempre).
        public var carpeta: String? {
            switch self {
            case .entrada: return "Recibidos"
            case .noLeidos: return "Recibidos"
            case .destacados: return nil
            case .enviados: return "Enviados"
            case .archivo: return "Archivo"
            case .papelera: return "Papelera"
            case .borradores: return "Borradores"
            }
        }
    }

    /// Un aviso corto en la pantalla (un error o una confirmación).
    public struct Aviso: Identifiable, Sendable {
        public var id = UUID()
        public var texto: String
        public var esError: Bool

        public init(texto: String, esError: Bool = false) {
            self.texto = texto
            self.esError = esError
        }
    }

    /// El envío que se acaba de hacer y todavía se puede deshacer.
    public struct EnvioReciente: Identifiable, Sendable {
        public var id: String
        public var para: [String]
        public var asunto: String
        /// Cuándo se acaba el plazo para deshacerlo.
        public var hasta: Date

        public var segundosQueQuedan: Int {
            max(0, Int(hasta.timeIntervalSinceNow.rounded()))
        }
    }

    // MARK: - Lo que hace falta para funcionar

    private let llavero: any AlmacenCredenciales
    /// La copia local del correo (la abre la app al arrancar).
    public private(set) var copia: CopiaCorreo?

    /// El aparato, con su clave. Sin esto no se habla con la puerta.
    public private(set) var credencial: CredencialDispositivo?
    /// El cliente del correo, montado con la credencial.
    public private(set) var cliente: ClienteCorreo?

    // MARK: - Lo que se ve

    public var cuentas: [Cuenta] = []
    public var carpetas: [CarpetasDeCuenta] = []
    public var mensajes: [MensajeResumen] = []
    public var total = 0
    public var buzon: Buzon = .entrada
    public var cuentaFiltrada: String?
    public var consulta = ""
    public var seleccionado: String?
    public var abierto: MensajeCompleto?
    public var conversacion: [MensajeDeHilo] = []
    public var cargando = false
    public var sinConexion = false
    public var aviso: Aviso?
    public var envioReciente: EnvioReciente?
    public var pendientes = 0
    public var ultimaActualizacion: Date?

    /// Si ya hay un aparato emparejado.
    public var emparejado: Bool { credencial != nil }
    /// Si se puede escribir (permiso `gestionar`).
    public var puedeGestionar: Bool { credencial?.permisos.contains(.gestionar) ?? false }
    /// Si se puede mandar correo (permiso `enviar`).
    public var puedeEnviar: Bool { credencial?.permisos.contains(.enviar) ?? false }

    private var tareaDelAviso: Task<Void, Never>?
    private var tareaDeDeshacer: Task<Void, Never>?

    /// Segundos que se guarda un envío para deshacerlo si el servidor no dice otra cosa.
    public var segundosParaDeshacer = 5

    public init(
        credencial: CredencialDispositivo? = nil,
        cliente: ClienteCorreo? = nil,
        copia: CopiaCorreo? = nil,
        llavero: any AlmacenCredenciales = Llavero()
    ) {
        self.credencial = credencial
        self.cliente = cliente ?? credencial.map { ClienteCorreo(credencial: $0) }
        self.copia = copia
        self.llavero = llavero
    }

    /// Abre la copia local en una carpeta (la app la pone en `Application Support`).
    public func abrirCopia(en carpeta: URL) {
        copia = CopiaCorreo(copia: (try? CopiaLocal(ruta: carpeta.appendingPathComponent("correo.sqlite").path)) ?? (try! CopiaLocal(temporal: "correo")))
    }

    /// La carpeta de la copia: `Application Support/Atenea/Correo`.
    public static var carpetaDeLaCopia: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Atenea/Correo", isDirectory: true)
    }

    /// Abre la copia local donde la app la tiene siempre.
    public func prepararCopia() {
        guard copia == nil else { return }
        copia = CopiaCorreo.abrirOtraVez(en: Self.carpetaDeLaCopia)
    }

    /// Arranca: busca el aparato en el Llavero y, si lo hay, trae la bandeja.
    public func arrancar() async {
        prepararCopia()
        if credencial == nil {
            credencial = (try? llavero.todas())?.first
            if let credencial {
                cliente = ClienteCorreo(credencial: credencial)
            }
        }
        guard emparejado else { return }
        await cargarTodo()
    }

    // MARK: - Emparejar

    /// Empareja con lo que se ha escaneado o escrito (el QR o el código de 8 caracteres).
    public func emparejar(_ texto: String, nombre: String, servidor: URL?) async -> Bool {
        guard let invitacion = Invitacion(texto: texto) else {
            avisar("Ese código no se entiende: son 8 caracteres, o el QR de la puerta.", esError: true)
            return false
        }
        let destino = invitacion.servidor ?? servidor
        guard let destino else {
            avisar("Falta la dirección de la instalación: escanea el QR o escríbela.", esError: true)
            return false
        }
        cargando = true
        defer { cargando = false }
        do {
            let nueva = try await Emparejador().emparejar(
                invitacion: Invitacion(codigo: invitacion.codigo, servidor: destino, nombre: invitacion.nombre),
                servidor: destino,
                nombre: nombre
            )
            try llavero.guardar(nueva)
            credencial = nueva
            cliente = ClienteCorreo(credencial: nueva)
            avisar("Aparato emparejado. Ya puedes leer tu correo.")
            await cargarTodo()
            return true
        } catch let error as ErrorAtenea {
            avisar(error.mensaje, esError: true)
            return false
        } catch {
            avisar("No he podido emparejar: \(error.localizedDescription)", esError: true)
            return false
        }
    }

    /// Deja de usar este aparato (borra su clave del Llavero).
    public func desemparejar() {
        if let credencial { try? llavero.borrar(servidor: credencial.servidor) }
        credencial = nil
        cliente = nil
        cuentas = []
        mensajes = []
        carpetas = []
        abierto = nil
        seleccionado = nil
    }

    // MARK: - Cargar

    /// Trae cuentas, carpetas y la bandeja.
    public func cargarTodo() async {
        await cargarCuentas()
        await cargarCarpetas()
        await cargarBandeja()
    }

    public func cargarCuentas() async {
        guard let cliente else { return }
        do {
            cuentas = try await cliente.cuentas()
            try await copia?.guardarCuentas(cuentas)
            sinConexion = false
        } catch {
            await caerEnLaCopia(error) { copia in
                self.cuentas = (try? await copia.cuentas()) ?? []
            }
        }
    }

    public func cargarCarpetas() async {
        guard let cliente else { return }
        do {
            carpetas = try await cliente.carpetas()
        } catch {
            // Las carpetas no son imprescindibles: si no están, la bandeja sigue.
            _ = error
        }
    }

    /// Trae la bandeja del buzón que se está mirando.
    public func cargarBandeja() async {
        guard let cliente else { return }
        cargando = true
        defer { cargando = false }
        do {
            let resultado: (mensajes: [MensajeResumen], total: Int)
            if !consulta.trimmingCharacters(in: .whitespaces).isEmpty {
                resultado = try await cliente.buscar(
                    consulta: consulta,
                    cuenta: cuentaFiltrada,
                    carpeta: buzon.carpeta,
                    limite: 100
                )
            } else if buzon == .borradores {
                let lista = try await cliente.borradores(cuenta: cuentaFiltrada, limite: 100)
                resultado = (lista, lista.count)
            } else {
                resultado = try await cliente.buscar(
                    cuenta: cuentaFiltrada,
                    carpeta: buzon.carpeta,
                    limite: 100,
                    noLeidos: buzon == .noLeidos,
                    destacados: buzon == .destacados
                )
            }
            mensajes = resultado.mensajes
            total = resultado.total
            sinConexion = false
            ultimaActualizacion = Date()
            try await copia?.guardarBandeja(mensajes)
        } catch {
            await caerEnLaCopia(error) { copia in
                self.mensajes = (try? await copia.bandeja()) ?? []
                self.total = self.mensajes.count
            }
        }
    }

    /// Abre un mensaje: el cuerpo, el hilo y, de paso, lo marca como leído.
    public func abrir(_ resumen: MensajeResumen) async {
        seleccionado = resumen.id
        guard let cliente else { return }
        cargando = true
        defer { cargando = false }
        do {
            let completo = try await cliente.leer(id: resumen.id, marcarLeido: !resumen.leido)
            abierto = completo
            try await copia?.guardarCompleto(completo)
            if completo.mensajesEnHilo > 1 {
                conversacion = (try? await cliente.hilo(id: resumen.id)) ?? []
            } else {
                conversacion = []
            }
            if !resumen.leido, let indice = mensajes.firstIndex(where: { $0.id == resumen.id }) {
                mensajes[indice].leido = true
            }
        } catch {
            await caerEnLaCopia(error) { copia in
                if let guardado = try? await copia.completo(resumen.id) {
                    self.abierto = guardado
                    self.conversacion = []
                } else {
                    // Sin copia del cuerpo, al menos se ve lo que traía la lista.
                    self.abierto = MensajeCompleto(
                        id: resumen.id,
                        cuenta: resumen.cuenta,
                        fecha: resumen.fecha,
                        de: resumen.de,
                        para: resumen.para,
                        cc: resumen.cc,
                        asunto: resumen.asunto,
                        texto: resumen.extracto
                    )
                    self.conversacion = []
                }
            }
        }
    }

    /// Cierra el mensaje abierto.
    public func cerrarMensaje() {
        abierto = nil
        conversacion = []
        seleccionado = nil
    }

    // MARK: - Escribir

    /// Archiva (o manda a la papelera, o a una carpeta) unos mensajes.
    public func mover(_ ids: [String], a destino: String) async {
        guard !ids.isEmpty else { return }
        let antes = mensajes
        // Se quitan de la lista al momento: si el servidor dice que no, vuelven.
        mensajes.removeAll { ids.contains($0.id) }
        do {
            _ = try await cliente?.mover(ids: ids, destino: destino)
        } catch {
            mensajes = antes
            await apuntarSinConexion(error, accion: "mover", datos: ["ids": .lista(ids.map(ValorJSON.texto)), "destino": .texto(destino)])
        }
    }

    /// Marca leído o destacado.
    public func marcar(_ ids: [String], leido: Bool? = nil, destacado: Bool? = nil) async {
        guard !ids.isEmpty else { return }
        let antes = mensajes
        for indice in mensajes.indices where ids.contains(mensajes[indice].id) {
            if let leido { mensajes[indice].leido = leido }
            if let destacado { mensajes[indice].destacado = destacado }
        }
        do {
            _ = try await cliente?.marcar(ids: ids, leido: leido, destacado: destacado)
        } catch {
            mensajes = antes
            var datos: [String: ValorJSON] = ["ids": .lista(ids.map(ValorJSON.texto))]
            datos["leido"] = leido.map(ValorJSON.booleano)
            datos["destacado"] = destacado.map(ValorJSON.booleano)
            await apuntarSinConexion(error, accion: "marcar", datos: datos)
        }
    }

    /// Manda un correo. Devuelve lo que ha dicho el servidor, o `nil` si no se ha podido.
    @discardableResult
    public func enviar(_ envio: Envio, idempotencia: String = Idempotencia.nueva()) async -> ResultadoEnvio? {
        guard puedeEnviar else {
            avisar("Este aparato no tiene permiso para enviar correo.", esError: true)
            return nil
        }
        cargando = true
        defer { cargando = false }
        do {
            let resultado = try await cliente?.enviar(envio, idempotencia: idempotencia)
            guard let resultado else { return nil }
            if resultado.pendiente {
                avisar("El servidor lo guardará y lo reintentará: ahora mismo el proveedor no contesta.")
            } else {
                avisar("Enviado a \(envio.para.joined(separator: ", ")).")
                programarDeshacer(resultado, envio: envio)
            }
            await cargarBandeja()
            return resultado
        } catch {
            let sinConexion = (error as? ErrorTransporte) != nil
            if sinConexion {
                await encolar(accion: "enviar", datos: envio.argumentos, coleccion: "correo.envios")
                avisar("Sin conexión: el correo se mandará en cuanto vuelva.")
            } else if let error = error as? ErrorAtenea {
                avisar(error.mensaje, esError: true)
            } else {
                avisar("No he podido enviar: \(error.localizedDescription)", esError: true)
            }
            return nil
        }
    }

    /// Guarda el mensaje en Borradores sin enviarlo.
    @discardableResult
    public func guardarBorrador(_ envio: Envio) async -> Bool {
        do {
            _ = try await cliente?.guardarBorrador(envio)
            avisar("Guardado en Borradores.")
            return true
        } catch {
            avisar("No he podido guardar el borrador: \(error.localizedDescription)", esError: true)
            return false
        }
    }

    /// Deshace el último envío, si el servidor lo guarda unos segundos.
    public func deshacerEnvio() async {
        guard let reciente = envioReciente else { return }
        tareaDeDeshacer?.cancel()
        envioReciente = nil
        do {
            try await cliente?.deshacerEnvio(id: reciente.id)
            avisar("Envío deshecho. El correo no ha salido.")
        } catch let error as ErrorAtenea {
            avisar("Ya no se puede deshacer: \(error.mensaje)", esError: true)
        } catch {
            avisar("No he podido deshacer el envío: \(error.localizedDescription)", esError: true)
        }
        await cargarBandeja()
    }

    private func programarDeshacer(_ resultado: ResultadoEnvio, envio: Envio) {
        // Sin el ID del envío no hay nada que deshacer.
        guard let id = resultado.id, !resultado.pendiente else { return }
        let segundos = max(0, resultado.retencion ?? segundosParaDeshacer)
        guard segundos > 0 else { return }
        envioReciente = EnvioReciente(
            id: id,
            para: envio.para,
            asunto: envio.asunto,
            hasta: Date().addingTimeInterval(TimeInterval(segundos))
        )
        tareaDeDeshacer?.cancel()
        tareaDeDeshacer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(segundos))
            guard !Task.isCancelled else { return }
            await MainActor.run {
                guard let self, self.envioReciente?.id == id else { return }
                self.envioReciente = nil
            }
        }
    }

    // MARK: - Eventos

    /// Aplica un evento de los que junta la puerta (§8).
    public func recibir(_ evento: Evento) async {
        switch evento.tipo {
        case "correo.nuevo", "correo.actualizado", "correo.recibido":
            await cargarBandeja()
        case "correo.enviado":
            await cargarBandeja()
        default:
            break
        }
    }

    /// Se queda escuchando los eventos hasta que se corta; al reconectar, sigue por donde iba.
    public func escucharEventos() async {
        guard let cliente else { return }
        var ultimo = try? await copia?.copia.estado("correo.eventos")
        while !Task.isCancelled {
            do {
                for try await evento in cliente.cliente.eventos(desde: ultimo) {
                    ultimo = evento.id.isEmpty ? ultimo : evento.id
                    if let ultimo { try? await copia?.copia.ponerEstado("correo.eventos", ultimo) }
                    await recibir(evento)
                }
            } catch {
                // Un corte no es un error de la app: se espera y se vuelve a probar.
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }

    // MARK: - Sin conexión

    /// Apunta un cambio para mandarlo cuando vuelva la red.
    private func apuntarSinConexion(_ error: any Error, accion: String, datos: [String: ValorJSON]) async {
        guard error is ErrorTransporte else {
            if let error = error as? ErrorAtenea { avisar(error.mensaje, esError: true) }
            return
        }
        await encolar(accion: accion, datos: datos)
        avisar("Sin conexión: se hará en cuanto vuelva.", esError: false)
    }

    private func encolar(accion: String, datos: [String: ValorJSON], coleccion: String = "correo.cambios") async {
        guard let copia else { return }
        let datosJSON = (try? JSONEncoder().encode(datos)) ?? Data()
        try? await copia.copia.encolar(
            CambioPendiente(coleccion: coleccion, accion: accion, datos: datosJSON)
        )
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? pendientes
        sinConexion = true
    }

    /// Manda lo que quedó esperando. Devuelve cuántos han salido.
    @discardableResult
    public func sincronizarPendientes() async -> Int {
        guard let copia, let cliente else { return 0 }
        let sincronizador = Sincronizador(copia: copia.copia)
        let resumen = try? await sincronizador.subir { cambio in
            switch cambio.accion {
            case "enviar":
                let envio = try JSONDecoder().decode([String: ValorJSON].self, from: cambio.datos)
                let resultado: ResultadoEnvio = try await cliente.accion("enviar", envio, idempotencia: cambio.id)
                if resultado.pendiente { throw ErrorTransporte.sinConexion("el proveedor no contesta") }
            case "mover":
                let datos = try JSONDecoder().decode([String: ValorJSON].self, from: cambio.datos)
                let ids = datos["ids"]?.lista?.compactMap(\.texto) ?? []
                let destino = datos["destino"]?.texto ?? ""
                _ = try await cliente.mover(ids: ids, destino: destino)
            case "marcar":
                let datos = try JSONDecoder().decode([String: ValorJSON].self, from: cambio.datos)
                let ids = datos["ids"]?.lista?.compactMap(\.texto) ?? []
                _ = try await cliente.marcar(ids: ids, leido: datos["leido"]?.booleano, destacado: datos["destacado"]?.booleano)
            default:
                throw ErrorAtenea(codigo: "accion_desconocida", mensaje: "«\(cambio.accion)» no se sabe mandar", estado: 400)
            }
        }
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? 0
        if (resumen?.enviados ?? 0) > 0 {
            sinConexion = false
            await cargarBandeja()
        }
        return resumen?.enviados ?? 0
    }

    // MARK: - Avisos

    /// Manda el token de los avisos de Apple a la puerta (que es quien habla con Apple, §8).
    public func registrarAvisos(token: String, entorno: String = "produccion") async -> Bool {
        guard let credencial, let cliente else { return false }
        struct Cuerpo: Encodable {
            let token: String
            let entorno: String
            let plataforma: String
        }
        do {
            let _: ValorJSON = try await cliente.cliente.pedirAbsoluta(
                "POST",
                "/api/v1/dispositivos/\(Ruta.escapes(credencial.dispositivoID))/apns",
                cuerpo: Cuerpo(token: token, entorno: entorno, plataforma: "apple")
            )
            return true
        } catch {
            return false
        }
    }

    // MARK: - Avisos en pantalla

    /// Enseña un aviso unos segundos.
    public func avisar(_ texto: String, esError: Bool = false) {
        aviso = Aviso(texto: texto, esError: esError)
        tareaDelAviso?.cancel()
        tareaDelAviso = Task { [weak self] in
            try? await Task.sleep(for: .seconds(esError ? 6 : 4))
            guard !Task.isCancelled else { return }
            await MainActor.run {
                guard let self, self.aviso?.texto == texto else { return }
                self.aviso = nil
            }
        }
    }

    /// Cierra el aviso a mano.
    public func cerrarAviso() {
        tareaDelAviso?.cancel()
        aviso = nil
    }

    // MARK: - Ayudas

    /// Cuando algo falla por la red, se usa lo guardado y se dice que estamos sin conexión.
    private func caerEnLaCopia(_ error: any Error, hacer: @escaping (CopiaCorreo) async -> Void) async {
        if error is ErrorTransporte {
            sinConexion = true
            if let copia {
                await hacer(copia)
                avisar("Sin conexión: estás viendo la copia del aparato.")
            }
            return
        }
        if let error = error as? ErrorAtenea {
            sinConexion = false
            avisar(error.mensaje, esError: true)
            return
        }
        avisar("Algo ha fallado: \(error.localizedDescription)", esError: true)
    }

    /// La cuenta de un mensaje, si se conoce.
    public func cuenta(de correo: String) -> Cuenta? {
        cuentas.first { $0.correo == correo || $0.id == correo }
    }

    /// El color que le toca a una cuenta (los mismos colores siempre, en todas las pantallas).
    public func colorDeCuenta(_ correo: String) -> Int {
        if let indice = cuentas.firstIndex(where: { $0.correo == correo || $0.id == correo }) {
            return indice
        }
        // Una cuenta que no está en la lista (un mensaje viejo) tiene su color por el nombre.
        return abs(correo.hashValue) % 8
    }
}
