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

        /// El orden de la barra lateral: el de un cliente de correo de siempre (Recibidos, Destacados… y Papelera al final).
        public static let enOrden: [Buzon] = [.entrada, .destacados, .noLeidos, .enviados, .borradores, .archivo, .papelera]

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
            case .borradores: return "doc"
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
        /// Si no se va solo: se queda hasta que se cierre a mano. Es lo que pide un envío que pudo salir.
        public var persistente: Bool
        /// Si se ofrece «Reintentar» (traer la bandeja otra vez): un fallo al cargar no se va mientras siga fallando.
        public var reintentable: Bool

        public init(texto: String, esError: Bool = false, persistente: Bool = false, reintentable: Bool = false) {
            self.texto = texto
            self.esError = esError
            self.persistente = persistente
            self.reintentable = reintentable
        }
    }

    /// Un envío que pudo salir y el servidor no confirma: no se reintenta a ciegas.
    public struct EnvioDudoso: Identifiable, Sendable {
        /// El asunto del borrador que se mandó, para no volver a mandarlo sin mirar.
        public var id: String { asunto + "|" + para.joined(separator: ",") }
        public var para: [String]
        public var asunto: String
        public var aviso: String?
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
    /// El cursor de la página siguiente de la bandeja (`null` si ya está todo), tal cual lo dio el servidor (§5).
    public var siguiente: String?
    /// Cuántos correos se piden por página al pasar de página.
    public var tamanoDePagina = 50
    public var buzon: Buzon = .entrada
    public var cuentaFiltrada: String?
    public var consulta = ""
    /// El ámbito de la búsqueda: el buzón que se mira (por defecto) o todo el correo.
    public var buscarEnTodo = false
    public var seleccionado: String?
    public var abierto: MensajeCompleto?
    public var conversacion: [MensajeDeHilo] = []
    /// Si está llegando el cuerpo del correo que se abre (lo que se ve mientras es lo que traía la lista).
    public var abriendo = false
    /// Por qué no se ha podido abrir el correo (la lectura lo dice y ofrece reintentar).
    public var errorAlAbrir: String?
    private var ultimoAbierto: MensajeResumen?
    /// Cuál es la apertura que manda: una respuesta que llega tarde (de otro correo) no pisa la de ahora.
    private var aperturas = 0
    public var cargando = false
    public var sinConexion = false
    public var aviso: Aviso?
    public var envioReciente: EnvioReciente?
    public var pendientes = 0
    /// Los cambios que se han apartado por fallar siempre (se pueden mirar, no se reintentan solos).
    public var descartados = 0
    /// El envío que pudo salir y no se confirma; mientras esté, no se vuelve a mandar el mismo borrador.
    public var envioDudoso: EnvioDudoso?
    /// Si la instalación ya no reconoce este aparato (401): hay que volver a emparejar.
    public var necesitaEmparejar = false
    public var ultimaActualizacion: Date?

    // MARK: - Lo que solo es de la pantalla

    /// Alguien ha pedido emparejar desde un sitio que no es la ventana principal (los Ajustes del Mac).
    public var pidiendoEmparejar = false
    /// Los borradores abiertos en su propia ventana (el Mac redacta en una ventana aparte), por su identificador.
    public var redacciones: [UUID: Borrador] = [:]

    /// Una fila de la bandeja: un correo o, si el servidor dice las conversaciones, una conversación entera.
    public struct Conversacion: Identifiable, Hashable, Sendable {
        /// El correo que la representa: el más reciente de los que hay en la lista.
        public var mensaje: MensajeResumen
        /// Los correos de la conversación que están en la lista (lo que se archiva o se marca al tocar la fila).
        public var ids: [String]
        /// Cuántos mensajes tiene en total, y cuántos sin leer (lo que dice el servidor, o lo que hay en la lista).
        public var total: Int
        public var sinLeer: Int
        public var destacada: Bool
        public var tieneAdjuntos: Bool

        public var id: String { mensaje.id }
        public var leida: Bool { sinLeer == 0 }

        init(_ mensaje: MensajeResumen) {
            self.mensaje = mensaje
            ids = [mensaje.id]
            total = mensaje.mensajesEnHilo ?? 1
            sinLeer = mensaje.sinLeerEnHilo ?? (mensaje.leido ? 0 : 1)
            destacada = mensaje.destacado
            tieneAdjuntos = mensaje.tieneAdjuntos
        }
    }

    /// La bandeja por filas. Si el servidor pone a cada correo su conversación (`hilos`), una fila por conversación (la de su
    /// correo más reciente); si no, una por correo, como siempre. `mensajes` sigue siendo la lista entera, tal cual llegó.
    public var conversaciones: [Conversacion] {
        guard mensajes.contains(where: { $0.hilo != nil }) else { return mensajes.map(Conversacion.init) }
        var orden: [String] = []
        var grupos: [String: Conversacion] = [:]
        for mensaje in mensajes {
            let clave = mensaje.hilo.map { "\(mensaje.cuenta)|\($0)" } ?? "\(mensaje.cuenta)|\(mensaje.id)"
            if var grupo = grupos[clave] {
                grupo.ids.append(mensaje.id)
                grupo.destacada = grupo.destacada || mensaje.destacado
                grupo.tieneAdjuntos = grupo.tieneAdjuntos || mensaje.tieneAdjuntos
                grupo.total = max(grupo.total, grupo.ids.count)
                if mensaje.sinLeerEnHilo == nil, !mensaje.leido { grupo.sinLeer += 1 }
                grupos[clave] = grupo
            } else {
                orden.append(clave)
                grupos[clave] = Conversacion(mensaje)
            }
        }
        return orden.compactMap { grupos[$0] }
    }

    /// Cuánto se espera antes de volver a escuchar los eventos cuando el flujo se corta o se acaba (se dobla hasta 5 minutos).
    public var esperaDeEventos: Duration = .seconds(15)

    /// Si ya hay un aparato emparejado.
    public var emparejado: Bool { credencial != nil }
    /// Si se puede escribir (permiso `gestionar`).
    public var puedeGestionar: Bool { credencial?.permisos.contains(.gestionar) ?? false }
    /// Si se puede mandar correo (permiso `enviar`).
    public var puedeEnviar: Bool { credencial?.permisos.contains(.enviar) ?? false }

    /// Si hay una pasada de la cola en marcha.
    private var sincronizando = false
    private var tareaDelAviso: Task<Void, Never>?
    private var tareaDeDeshacer: Task<Void, Never>?
    private var tareaDeEventos: Task<Void, Never>?
    /// Cuál es la tarea de los eventos que manda: una que acaba no quita la que ha empezado después.
    private var generacionDeEventos = 0

    /// Segundos que se guarda un envío para deshacerlo si el servidor no dice otra cosa.
    public var segundosParaDeshacer = 5

    public init(
        credencial: CredencialDispositivo? = nil,
        cliente: ClienteCorreo? = nil,
        copia: CopiaCorreo? = nil,
        // El del sistema, con repliegue a uno en memoria cuando el binario no tiene derecho al Llavero (el simulador sin firmar).
        llavero: any AlmacenCredenciales = LlaveroConRespaldo()
    ) {
        self.credencial = credencial
        self.cliente = cliente ?? credencial.map { ClienteCorreo(credencial: $0) }
        self.copia = copia
        self.llavero = llavero
    }

    /// La carpeta de la copia: `Application Support/Atenea/Correo`.
    public static var carpetaDeLaCopia: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Atenea/Correo", isDirectory: true)
    }

    /// Abre la copia local donde la app la tiene siempre, y la protege: los cuerpos de los correos no van en claro ni entran en la
    /// copia de seguridad de iCloud (son datos del dueño, y se pueden volver a bajar del servidor).
    public func prepararCopia() {
        guard copia == nil else { return }
        let carpeta = Self.carpetaDeLaCopia
        try? FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        Self.proteger(carpeta)
        copia = CopiaCorreo.abrirOtraVez(en: carpeta)
    }

    /// Deja la carpeta de la copia fuera de las copias de seguridad y con protección de datos.
    ///
    /// En iOS el `.sqlite` se crea con `NSFileProtectionCompleteUnlessOpen`: con el aparato bloqueado no se lee. En macOS la
    /// protección de datos es del contenedor, así que solo se marca lo de la copia de seguridad.
    public static func proteger(_ carpeta: URL) {
        var valores = URLResourceValues()
        valores.isExcludedFromBackup = true
        var mutable = carpeta
        try? mutable.setResourceValues(valores)

        #if os(iOS)
        try? FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUnlessOpen],
            ofItemAtPath: carpeta.path
        )
        #endif
    }

    /// Arranca: busca el aparato en el Llavero y, si lo hay, trae la bandeja y manda lo que quedó esperando.
    public func arrancar() async {
        prepararCopia()
        if credencial == nil {
            credencial = (try? llavero.todas())?.first
            if let credencial {
                cliente = ClienteCorreo(credencial: credencial)
            }
        }
        await refrescarPendientes()
        guard emparejado else { return }
        // Lo escrito sin conexión la última vez se manda al arrancar (la bandeja, al llegar al servidor, vacía la cola).
        await cargarTodo()
        await mandarLaColaSiHay()
    }

    /// Si hay algo en la cola, se manda. Lo llaman el arranque y cada recarga de la bandeja que llega al servidor: es la señal de
    /// que la conexión ha vuelto, y así lo hecho sin conexión sale solo, sin que nadie tenga que pulsar «Mandar ahora».
    private func mandarLaColaSiHay() async {
        guard !sincronizando else { return }
        var esperando = pendientes
        if let copia, let enLaCola = try? await copia.copia.cuantosPendientes() {
            esperando = max(esperando, enLaCola)
        }
        if esperando > 0 {
            await sincronizarPendientes()
        }
    }

    // MARK: - Emparejar

    /// Empareja con lo que se ha escaneado o escrito (el QR o el código de 8 caracteres).
    public func emparejar(_ texto: String, nombre: String, servidor: URL?) async -> Bool {
        guard let invitacion = Invitacion(texto: texto) else {
            avisar("Ese código no se entiende: son los 8 caracteres que da tu instalación (sin I, L, O ni U), o su QR.", esError: true)
            return false
        }
        let destino = invitacion.servidor ?? servidor
        guard let destino else {
            avisar("Falta la dirección de la instalación: escanea el QR o escríbela.", esError: true)
            return false
        }
        cargando = true
        defer { cargando = false }
        guard SeguridadDeLaDireccion.vale(destino) else {
            avisar(SeguridadDeLaDireccion.motivo(destino), esError: true)
            return false
        }
        do {
            let nueva = try await Emparejador().emparejar(
                invitacion: Invitacion(codigo: invitacion.codigo, servidor: destino),
                servidor: destino,
                nombre: nombre
            )
            try llavero.guardar(nueva)
            credencial = nueva
            cliente = ClienteCorreo(credencial: nueva)
            necesitaEmparejar = false
            avisar("Aparato emparejado. Ya puedes leer tu correo.")
            // Los eventos se escuchan con la clave nueva (§8). La tarea de antes, si la había, se quedaba con la vieja: se para
            // y se arranca otra, que es lo que faltaba para que el flujo se abriera al emparejar por primera vez.
            pararEventos()
            empezarEventos()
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
        pararEventos()
        if let credencial { try? llavero.borrar(servidor: credencial.servidor) }
        credencial = nil
        cliente = nil
        cuentas = []
        mensajes = []
        carpetas = []
        abierto = nil
        seleccionado = nil
        envioReciente = nil
        necesitaEmparejar = false
    }

    // MARK: - Cargar

    /// Trae cuentas, carpetas y la bandeja.
    public func cargarTodo() async {
        await refrescarPendientes()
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
    ///
    /// Los buzones de una carpeta se piden a `GET /correos`, la lista paginada del contrato (§5): la primera página deja el cursor
    /// `siguiente` y `cargarMas()` pide la de después con él. La búsqueda, los no leídos, los destacados y los borradores van con la
    /// acción `buscar`, que no pagina (su total es exacto y no hay más páginas que pedir).
    public func cargarBandeja() async {
        guard let cliente else { return }
        cargando = true
        defer { cargando = false }
        await refrescarPendientes()
        do {
            var cursor: String?
            let resultado: (mensajes: [MensajeResumen], total: Int)
            if !consulta.trimmingCharacters(in: .whitespaces).isEmpty {
                resultado = try await cliente.buscar(
                    consulta: consulta,
                    cuenta: cuentaFiltrada,
                    carpeta: buscarEnTodo ? nil : buzon.carpeta,
                    limite: tamanoDePagina
                )
            } else if buzon == .borradores {
                let lista = try await cliente.borradores(cuenta: cuentaFiltrada, limite: tamanoDePagina)
                resultado = (lista, lista.count)
            } else if buzon == .noLeidos || buzon == .destacados {
                resultado = try await cliente.buscar(
                    cuenta: cuentaFiltrada,
                    carpeta: buzon.carpeta,
                    limite: tamanoDePagina,
                    noLeidos: buzon == .noLeidos,
                    destacados: buzon == .destacados
                )
            } else {
                let pagina = try await cliente.correos(
                    cuenta: cuentaFiltrada,
                    carpeta: buzon.carpeta,
                    limite: tamanoDePagina,
                    despues: nil
                )
                resultado = (pagina.mensajes, pagina.mensajes.count)
                cursor = pagina.siguiente
            }
            // Lo que se hizo sin conexión y aún espera en la cola manda sobre la foto vieja del servidor: si no se superpusiera
            // aquí, una recarga al volver la red resucitaría lo archivado o pisaría lo marcado hasta que saliera la cola.
            let efectos = await efectosPendientes()
            let recibidos = resultado.mensajes
            let visibles = aplicar(efectos, a: recibidos)
            let quitados = recibidos.count - visibles.count
            mensajes = visibles
            total = max(visibles.count, resultado.total - quitados)
            siguiente = cursor
            sinConexion = false
            // Ha vuelto a funcionar: el «no he podido traer el correo» ya no es verdad.
            if aviso?.reintentable == true { cerrarAviso() }
            ultimaActualizacion = Date()
            try await copia?.guardarBandeja(visibles)
            await aplicarEfectosPendientesEnLaCopia(efectos)
            // Se ha llegado al servidor: si quedó algo de cuando no había conexión, ahora sale (y la bandeja se vuelve a pedir).
            await mandarLaColaSiHay()
        } catch {
            siguiente = nil
            await caerEnLaCopia(error) { copia in
                let efectos = await self.efectosPendientes()
                let guardados = (try? await copia.bandeja()) ?? []
                self.mensajes = self.filtrarPorCuenta(self.aplicar(efectos, a: guardados))
                self.total = self.mensajes.count
            }
            await refrescarPendientes()
        }
    }

    /// Pide la página siguiente de la bandeja y la añade al final, sin repetir lo que ya está.
    ///
    /// El cursor lo da el servidor y se le devuelve tal cual (§5): la app no lo interpreta. Si el buzón que se mira ha cambiado
    /// desde que se cargó la primera página (o hay una búsqueda puesta), no se hace nada: se pide la bandeja entera otra vez.
    @discardableResult
    public func cargarMas() async -> Int {
        guard let cliente, let despues = siguiente, !cargando else { return 0 }
        cargando = true
        defer { cargando = false }
        do {
            let pagina = try await cliente.correos(
                cuenta: cuentaFiltrada,
                carpeta: buzon.carpeta,
                limite: tamanoDePagina,
                despues: despues
            )
            let efectos = await efectosPendientes()
            let recibidos = aplicar(efectos, a: pagina.mensajes)
            let conocidos = Set(mensajes.map { "\(CopiaCorreo.cuentaNormalizada($0.cuenta))|\($0.id)" })
            let nuevos = recibidos.filter { !conocidos.contains("\(CopiaCorreo.cuentaNormalizada($0.cuenta))|\($0.id)") }
            mensajes.append(contentsOf: nuevos)
            total = mensajes.count
            siguiente = pagina.siguiente
            sinConexion = false
            try await copia?.guardarBandeja(nuevos)
            await aplicarEfectosPendientesEnLaCopia(efectos)
            return nuevos.count
        } catch {
            if let error = error as? ErrorAtenea { avisar(error.mensaje, esError: true) } else { sinConexion = true }
            return 0
        }
    }

    /// Abre un mensaje: el cuerpo, el hilo y, de paso, lo marca como leído.
    ///
    /// Lo que trae la lista se enseña **al momento** (quién, asunto, extracto) y nunca el correo que estaba abierto antes. Mientras
    /// llega el cuerpo, `abriendo`; si falla (y no es falta de red, que tira de la copia), `errorAlAbrir` con su motivo y la lectura
    /// ofrece reintentar. Si se abre otro antes de que conteste el servidor, la respuesta del primero no pisa al segundo.
    public func abrir(_ resumen: MensajeResumen) async {
        seleccionado = resumen.id
        ultimoAbierto = resumen
        aperturas += 1
        let esta = aperturas
        // El mismo `c_` puede estar en dos cuentas: para saber si es otro correo no basta con mirar el ID.
        let otraCuenta = abierto.map { !CopiaCorreo.mismaCuenta($0.cuenta, resumen.cuenta) } ?? false
        if abierto?.id != resumen.id || otraCuenta {
            abierto = Self.provisional(resumen)
            conversacion = []
        }
        errorAlAbrir = nil
        guard self.cliente != nil else { return }
        cargando = true
        abriendo = true
        defer {
            cargando = false
            if esta == aperturas { abriendo = false }
        }
        let cuentaPedida = resumen.cuenta.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : resumen.cuenta
        do {
            // `marcar_leido` escribe en el buzón y el servidor pide `gestionar`: sin ese permiso no se pide (daría 403 al abrir).
            let marcarLeido = !resumen.leido && puedeGestionar
            let completo: MensajeCompleto
            do {
                completo = try await leerMensaje(id: resumen.id, cuenta: cuentaPedida, marcarLeido: marcarLeido)
            } catch where Self.esSinConexion(error) {
                // Una conexión que el servidor cerró justo cuando salía la petición (la que se reutiliza y estaba ociosa) se ve
                // como «sin conexión»: se prueba una vez más antes de darlo por perdido. Leer es idempotente.
                try await Task.sleep(for: .milliseconds(400))
                guard esta == aperturas else { return }
                completo = try await leerMensaje(id: resumen.id, cuenta: cuentaPedida, marcarLeido: marcarLeido)
            }
            guard esta == aperturas else { return }
            // Si el servidor contesta con el correo de otra cuenta (mismo `c_`, otro buzón), no se mezcla: se dice y se tira de la
            // copia de la cuenta pedida si la hay.
            if let cuentaPedida, !completo.cuenta.isEmpty, !CopiaCorreo.mismaCuenta(cuentaPedida, completo.cuenta) {
                if let guardado = try? await copia?.completo(resumen.id, cuenta: cuentaPedida) {
                    abierto = guardado
                    let cuentaHilo = guardado.cuenta.isEmpty ? cuentaPedida : guardado.cuenta
                    let deCopia = (try? await copia?.hilo(resumen.id, cuenta: cuentaHilo)) ?? []
                    let hilo = Self.normalizarHilo(deCopia, actual: guardado, cuenta: cuentaHilo)
                    conversacion = hilo.count > 1 ? hilo : []
                    return
                }
                throw ErrorAtenea(
                    codigo: "cuenta_no_coincide",
                    mensaje: "El servidor devolvió el correo de otra cuenta: no se mezcla con esta.",
                    estado: 409
                )
            }
            abierto = completo
            try await copia?.guardarCompleto(completo)
            if !resumen.leido, let indice = mensajes.firstIndex(where: {
                $0.id == resumen.id && (resumen.cuenta.isEmpty || CopiaCorreo.mismaCuenta($0.cuenta, resumen.cuenta))
            }) {
                mensajes[indice].leido = true
            }
            if completo.mensajesEnHilo > 1 {
                let cuentaHilo = cuentaPedida ?? (completo.cuenta.isEmpty ? nil : completo.cuenta)
                let crudo = (try? await pedirHilo(id: resumen.id, cuenta: cuentaHilo)) ?? []
                guard esta == aperturas else { return }
                var hilo = Self.normalizarHilo(crudo, actual: completo, cuenta: cuentaHilo)
                // Si el servidor no dio el hilo (corte justo después de `leer`, o una respuesta vacía), se tira del guardado.
                if hilo.count <= 1, let cuentaHilo, let guardado = try? await copia?.hilo(resumen.id, cuenta: cuentaHilo) {
                    let deCopia = Self.normalizarHilo(guardado, actual: completo, cuenta: cuentaHilo)
                    if deCopia.count > 1 { hilo = deCopia }
                }
                guard esta == aperturas else { return }
                conversacion = hilo.count > 1 ? hilo : []
                if hilo.count > 1, let cuentaHilo {
                    try? await copia?.guardarHilo(hilo, de: cuentaHilo, para: completo.id)
                    try? await copia?.guardarMensajesDeHilo(hilo, actual: completo)
                }
            } else {
                conversacion = []
            }
        } catch {
            guard esta == aperturas else { return }
            if Self.esSinConexion(error) {
                var enLaCopia = false
                await caerEnLaCopia(error) { copia in
                    if var guardado = try? await copia.completo(resumen.id, cuenta: cuentaPedida) {
                        // Las marcas que esperan en la cola también mandan al leer de la copia (p. ej. una estrella sin conexión).
                        let efectos = await self.efectosPendientes()
                        self.aplicar(efectos, a: &guardado)
                        self.abierto = guardado
                        let cuentaHilo = guardado.cuenta.isEmpty ? cuentaPedida : guardado.cuenta
                        let guardadoHilo = (try? await copia.hilo(resumen.id, cuenta: cuentaHilo)) ?? []
                        let hilo = Self.normalizarHilo(guardadoHilo, actual: guardado, cuenta: cuentaHilo)
                        self.conversacion = hilo.count > 1 ? hilo : []
                        enLaCopia = true
                    } else {
                        self.conversacion = []
                    }
                }
                // Sin copia del cuerpo, se queda lo que traía la lista, y se dice (con «Reintentar»): no es el correo entero.
                if !enLaCopia {
                    errorAlAbrir = "Sin conexión: este correo todavía no está entero en el aparato."
                }
            } else if await tratarSesion(error) {
                return
            } else if let error = error as? ErrorAtenea {
                errorAlAbrir = Self.frase(de: error)
            } else {
                errorAlAbrir = "No he podido abrir el correo: \(error.localizedDescription)"
            }
        }
    }

    /// Vuelve a pedir el correo que no se pudo abrir.
    public func reintentarAbrir() async {
        guard let ultimoAbierto else { return }
        await abrir(ultimoAbierto)
    }

    /// Lo que se enseña de un correo mientras llega entero: lo que dice la lista.
    static func provisional(_ resumen: MensajeResumen) -> MensajeCompleto {
        MensajeCompleto(
            id: resumen.id,
            cuenta: resumen.cuenta,
            fecha: resumen.fecha,
            de: resumen.de,
            para: resumen.para,
            cc: resumen.cc,
            asunto: resumen.asunto,
            texto: resumen.extracto,
            adjuntos: resumen.adjuntos,
            carpetas: resumen.carpetas,
            destacado: resumen.destacado
        )
    }

    /// Cierra el mensaje abierto.
    public func cerrarMensaje() {
        aperturas += 1
        abriendo = false
        errorAlAbrir = nil
        abierto = nil
        conversacion = []
        seleccionado = nil
    }

    // MARK: - La copia, los hilos y lo que espera en la cola

    private struct MarcaPendiente {
        var leido: Bool?
        var destacado: Bool?
    }

    private struct EfectosPendientes {
        var movidos: Set<String> = []
        var marcas: [String: MarcaPendiente] = [:]
    }

    /// Lee la cola sin enviarla y saca lo que todavía no se ha hecho en el servidor: qué correos se movieron y qué marcas
    /// esperan. Así una recarga de la bandeja (o una vuelta sin red) no pisa lo hecho sin conexión.
    private func efectosPendientes() async -> EfectosPendientes {
        var efectos = EfectosPendientes()
        guard let copia, let cola = try? await copia.copia.pendientes(limite: 1000) else { return efectos }
        for cambio in cola {
            guard let datos = try? JSONDecoder().decode([String: ValorJSON].self, from: cambio.datos) else { continue }
            let ids = datos["ids"]?.lista?.compactMap(\.texto) ?? []
            switch cambio.accion {
            case "mover":
                efectos.movidos.formUnion(ids)
            case "marcar":
                let leido = datos["leido"]?.booleano
                let destacado = datos["destacado"]?.booleano
                for id in ids {
                    var marca = efectos.marcas[id] ?? MarcaPendiente()
                    if let leido { marca.leido = leido }
                    if let destacado { marca.destacado = destacado }
                    efectos.marcas[id] = marca
                }
            default:
                break
            }
        }
        return efectos
    }

    private func aplicar(_ efectos: EfectosPendientes, a lista: [MensajeResumen]) -> [MensajeResumen] {
        var salida = lista.filter { !efectos.movidos.contains($0.id) }
        for indice in salida.indices {
            guard let marca = efectos.marcas[salida[indice].id] else { continue }
            if let leido = marca.leido { salida[indice].leido = leido }
            if let destacado = marca.destacado { salida[indice].destacado = destacado }
        }
        return salida
    }

    private func aplicar(_ efectos: EfectosPendientes, a mensaje: inout MensajeCompleto) {
        if let destacado = efectos.marcas[mensaje.id]?.destacado {
            mensaje.destacado = destacado
        }
    }

    /// Deja la copia como la pantalla: los movidos, fuera; las marcas pendientes, apuntadas (sin resucitar filas borradas).
    private func aplicarEfectosPendientesEnLaCopia(_ efectos: EfectosPendientes) async {
        guard let copia else { return }
        if !efectos.movidos.isEmpty {
            try? await copia.quitarDeLaBandeja(Array(efectos.movidos))
        }
        for (id, marca) in efectos.marcas where marca.leido != nil || marca.destacado != nil {
            try? await copia.marcarEnLaBandeja([id], leido: marca.leido, destacado: marca.destacado)
        }
    }

    /// Sin red, la bandeja de la copia se filtra por la cuenta elegida: una bandeja de Ana no enseña lo de Leo.
    private func filtrarPorCuenta(_ lista: [MensajeResumen]) -> [MensajeResumen] {
        guard let filtro = cuentaFiltrada, !filtro.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return lista }
        var aceptadas: Set<String> = [CopiaCorreo.cuentaNormalizada(filtro)]
        if let cuenta = cuentas.first(where: {
            CopiaCorreo.mismaCuenta($0.id, filtro) || CopiaCorreo.mismaCuenta($0.correo, filtro)
        }) {
            aceptadas.insert(CopiaCorreo.cuentaNormalizada(cuenta.correo))
            aceptadas.insert(CopiaCorreo.cuentaNormalizada(cuenta.id))
        }
        return lista.filter { aceptadas.contains(CopiaCorreo.cuentaNormalizada($0.cuenta)) }
    }

    private func refrescarPendientes() async {
        guard let copia else { return }
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? pendientes
        descartados = (try? await copia.copia.cuantosDescartados()) ?? descartados
    }

    /// `leer` con la cuenta cuando se conoce: si el mismo `c_` está en dos buzones, el servidor sabe cuál se pidió.
    private func leerMensaje(id: String, cuenta: String?, marcarLeido: Bool) async throws -> MensajeCompleto {
        guard let cliente else {
            throw ErrorAtenea(codigo: "sin_cliente", mensaje: "No hay cliente del correo.", estado: 500)
        }
        var argumentos: [String: ValorJSON] = ["id": .texto(id), "marcar_leido": .booleano(marcarLeido)]
        if let cuenta, !cuenta.isEmpty { argumentos["cuenta"] = .texto(cuenta) }
        return try await cliente.accion("leer", argumentos)
    }

    private func pedirHilo(id: String, cuenta: String?) async throws -> [MensajeDeHilo] {
        guard let cliente else { return [] }
        var argumentos: [String: ValorJSON] = ["id": .texto(id)]
        if let cuenta, !cuenta.isEmpty { argumentos["cuenta"] = .texto(cuenta) }
        return try await cliente.accion("hilo", argumentos)
    }

    /// Un hilo limpio: solo de esta cuenta, sin repetidos, con el mensaje abierto dentro y del más viejo al más nuevo.
    static func normalizarHilo(_ hilo: [MensajeDeHilo], actual: MensajeCompleto, cuenta: String? = nil) -> [MensajeDeHilo] {
        let esperada = (cuenta ?? actual.cuenta).trimmingCharacters(in: .whitespacesAndNewlines)
        var normalizado = CopiaCorreo.normalizarHilo(hilo, cuenta: esperada)
        if !actual.id.isEmpty {
            let deActual = esperada.isEmpty ? actual.cuenta : esperada
            let existe = normalizado.contains { mensaje in
                mensaje.id == actual.id
                    && (deActual.isEmpty || mensaje.cuenta.isEmpty || CopiaCorreo.mismaCuenta(mensaje.cuenta, deActual))
            }
            if !existe {
                normalizado.append(MensajeDeHilo(
                    id: actual.id,
                    cuenta: deActual,
                    fecha: actual.fecha,
                    de: actual.de,
                    para: actual.para.isEmpty ? [] : [actual.para],
                    asunto: actual.asunto,
                    texto: actual.texto
                ))
            }
        }
        return normalizado.enumerated().sorted { izquierda, derecha in
            if izquierda.element.fecha == derecha.element.fecha {
                return izquierda.offset < derecha.offset
            }
            return izquierda.element.fecha < derecha.element.fecha
        }.map(\.element)
    }

    // MARK: - Escribir

    /// Archiva (o manda a la papelera, o a una carpeta) unos mensajes.
    ///
    /// Se quitan de la lista al momento. Si el servidor dice que no porque no hay conexión, **se quedan fuera** (el cambio está
    /// encolado y se aplica a la copia): devolverlos haría que el correo reapareciera en la bandeja al archivarlo sin conexión.
    ///
    /// La app no da por hecho lo que no se hizo: si el servidor contesta que alguno no se movió (`errores`, en un `200` parcial),
    /// ese vuelve a la lista y se dice por qué; si no se movió ninguno (`404 no_esta`, `422 no_se_hizo`), se dice y se vuelve a
    /// pedir la bandeja; lo que quedó en la cola del servidor (`pendientes`) se dice como pendiente, no como hecho.
    public func mover(_ ids: [String], a destino: String) async {
        guard !ids.isEmpty else { return }
        let antes = mensajes
        mensajes.removeAll { ids.contains($0.id) }
        do {
            let resultado = try await cliente?.mover(ids: ids, destino: destino)
            let noHechos = Set(resultado?.noHechos ?? [])
            try await copia?.quitarDeLaBandeja(ids.filter { !noHechos.contains($0) })
            sinConexion = false
            if let resultado, !resultado.errores.isEmpty {
                // Lo que no se hizo vuelve a su sitio en la lista.
                mensajes = antes.filter { !ids.contains($0.id) || noHechos.contains($0.id) }
                avisar(Self.frase(de: resultado, pedidos: ids.count), esError: true)
            } else if let resultado, !resultado.pendientes.isEmpty {
                avisar(Self.frasePendientes(resultado.pendientes.count))
            }
        } catch {
            let encolado = await apuntarSinConexion(
                error,
                accion: "mover",
                datos: ["ids": .lista(ids.map(ValorJSON.texto)), "destino": .texto(destino)]
            )
            if encolado {
                try? await copia?.quitarDeLaBandeja(ids)
            } else {
                // Un rechazo del servidor (permisos, un ID que no está) sí se deshace a la vista.
                await recargarDesdeElServidor()
            }
        }
    }

    /// Marca leído o destacado.
    ///
    /// Como `mover`: lo que el servidor dice que no se hizo vuelve a como estaba, y se dice.
    public func marcar(_ ids: [String], leido: Bool? = nil, destacado: Bool? = nil) async {
        guard !ids.isEmpty else { return }
        func clave(_ mensaje: MensajeResumen) -> String {
            "\(CopiaCorreo.cuentaNormalizada(mensaje.cuenta))|\(mensaje.id)"
        }
        let antes = Dictionary(
            mensajes.map { (clave($0), (leido: $0.leido, destacado: $0.destacado)) },
            uniquingKeysWith: { a, _ in a }
        )
        let abiertoAntes = abierto
        aplicarMarca(ids, leido: leido, destacado: destacado)
        do {
            let resultado = try await cliente?.marcar(ids: ids, leido: leido, destacado: destacado)
            let noHechos = Set(resultado?.noHechos ?? [])
            try await copia?.marcarEnLaBandeja(ids.filter { !noHechos.contains($0) }, leido: leido, destacado: destacado)
            sinConexion = false
            if let resultado, !resultado.errores.isEmpty {
                for indice in mensajes.indices where noHechos.contains(mensajes[indice].id) {
                    if let previo = antes[clave(mensajes[indice])] {
                        mensajes[indice].leido = previo.leido
                        mensajes[indice].destacado = previo.destacado
                    }
                }
                if let abiertoAntes, noHechos.contains(abiertoAntes.id) { abierto = abiertoAntes }
                avisar(Self.frase(de: resultado, pedidos: ids.count), esError: true)
            } else if let resultado, !resultado.pendientes.isEmpty {
                avisar(Self.frasePendientes(resultado.pendientes.count))
            }
        } catch {
            var datos: [String: ValorJSON] = ["ids": .lista(ids.map(ValorJSON.texto))]
            datos["leido"] = leido.map(ValorJSON.booleano)
            datos["destacado"] = destacado.map(ValorJSON.booleano)
            let encolado = await apuntarSinConexion(error, accion: "marcar", datos: datos)
            if encolado {
                try? await copia?.marcarEnLaBandeja(ids, leido: leido, destacado: destacado)
            } else {
                if let abiertoAntes { abierto = abiertoAntes }
                await recargarDesdeElServidor()
            }
        }
    }

    /// Pone en la lista (y en el mensaje abierto) lo que se acaba de marcar, antes de que conteste el servidor.
    private func aplicarMarca(_ ids: [String], leido: Bool?, destacado: Bool?) {
        for indice in mensajes.indices where ids.contains(mensajes[indice].id) {
            if let leido { mensajes[indice].leido = leido }
            if let destacado { mensajes[indice].destacado = destacado }
        }
        if let destacado, let actual = abierto, ids.contains(actual.id) {
            abierto?.destacado = destacado
        }
    }

    /// Lo que se dice cuando el servidor hizo unos sí y otros no (un `200` con `errores`).
    static func frase(de resultado: ResultadoAccion, pedidos: Int) -> String {
        let motivo = resultado.errores.first.map(Self.motivo) ?? "el servidor no dijo por qué"
        if pedidos <= 1 || resultado.errores.count == pedidos {
            return "No se ha hecho: \(motivo)"
        }
        return "No se ha podido con \(resultado.errores.count) de \(pedidos): \(motivo)"
    }

    static func frasePendientes(_ cuantos: Int) -> String {
        cuantos == 1
            ? "Queda pendiente en tu servidor: se hará en cuanto llegue a tu proveedor de correo."
            : "\(cuantos) quedan pendientes en tu servidor: se harán en cuanto llegue a tu proveedor de correo."
    }

    private static func motivo(_ fallo: ResultadoAccion.Fallo) -> String {
        switch fallo.codigo {
        case "no_esta": return "ese correo ya no está (se movió o se borró desde otro sitio)."
        default: return fallo.error
        }
    }

    /// Cómo se dice un error del servidor. Los dos de las escrituras que no hicieron nada se explican; los demás, con su frase.
    static func frase(de error: ErrorAtenea) -> String {
        switch error.codigo {
        case "no_esta" where error.estado == 404 || error.estado == 200:
            return "No se ha hecho: ese correo ya no está en tu servidor (se movió o se borró desde otro sitio)."
        case "no_se_hizo":
            return "No se ha hecho: \(error.mensaje)"
        default:
            return error.mensaje
        }
    }

    /// Vuelve a pedir la bandeja (después de un rechazo del servidor) sin quedarse con lo que se había pintado.
    private func recargarDesdeElServidor() async {
        await cargarBandeja()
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
            if resultado.sinConfirmar {
                // Pudo salir y el servidor no lo reintenta: decirlo claro y no ofrecer «deshacer» (ya no se puede).
                envioDudoso = EnvioDudoso(para: envio.para, asunto: envio.asunto, aviso: resultado.aviso)
                envioReciente = nil
                avisar(
                    "Pudo salir, pero el servidor no lo confirma: míralo en Enviados antes de mandarlo otra vez.",
                    esError: true,
                    persistente: true
                )
            } else if resultado.pendiente {
                avisar(resultado.aviso ?? "El servidor lo guardará y lo reintentará: ahora mismo el proveedor no contesta.")
            } else {
                avisar("Enviado a \(envio.para.joined(separator: ", ")).")
                programarDeshacer(resultado, envio: envio)
            }
            await cargarBandeja()
            return resultado
        } catch let error as ErrorAtenea where error.estado == 503 && error.codigo == "envio_en_espera" {
            // El servidor de salida no respondió: el envío está guardado y el reloj del servidor lo reintenta solo.
            avisar("El servidor de salida no contesta: queda guardado y se reintenta solo.")
            return nil
        } catch {
            if Self.esSinConexion(error) {
                // Con la **misma** clave de idempotencia: si la petición llegó a la puerta y lo que se cortó fue la respuesta (un
                // tiempo agotado), el reintento devuelve aquel envío en vez de mandar el correo otra vez (§5).
                await encolar(accion: "enviar", datos: envio.argumentos, coleccion: "correo.envios", id: idempotencia)
                avisar("Sin conexión: el correo se mandará en cuanto vuelva.")
            } else if await tratarSesion(error) {
                return nil
            } else if let error = error as? ErrorAtenea {
                avisar(error.mensaje, esError: true)
            } else {
                avisar("No he podido enviar: \(error.localizedDescription)", esError: true)
            }
            return nil
        }
    }

    /// Si este borrador es el que pudo salir sin confirmarse, no se vuelve a mandar sin mirar.
    public func puedeMandar(_ envio: Envio) -> Bool {
        guard let dudoso = envioDudoso else { return true }
        return !(dudoso.asunto == envio.asunto && dudoso.para == envio.para)
    }

    /// «Ya lo he mirado»: quien ha mirado Enviados y sabe que el correo no salió puede volver a mandarlo.
    ///
    /// Sin esto, el mismo borrador (mismo asunto y mismos destinatarios) no se podía mandar en toda la sesión: la app no
    /// reintenta a ciegas, pero deja salir a quien lo ha comprobado.
    public func olvidarEnvioDudoso() {
        envioDudoso = nil
        if aviso?.texto.hasPrefix("Pudo salir") == true {
            cerrarAviso()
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
    ///
    /// `EnvioReciente.id` es el **`envio`** que dio el servidor (no el `c_…` del correo), que es lo que pide `deshacer_envio`.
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
        // Sin el ID del envío retenido no hay nada que deshacer; y un envío ya salido o dudoso no se deshace.
        guard let id = resultado.envio, resultado.sePuedeDeshacer else { return }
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

    /// Monta una respuesta (o un reenvío) con lo que dice el servidor (`preparar`): a quién, desde qué cuenta y con qué dirección,
    /// el original citado y, al reenviar, sus adjuntos. Devuelve el borrador, o `nil` si no se ha podido (y lo dice).
    public func prepararRespuesta(
        a mensaje: MensajeCompleto,
        modo: ModoRespuesta,
        aTodos: Bool = false
    ) async -> Borrador? {
        guard let cliente else { return nil }
        do {
            let preparado = try await cliente.preparar(id: mensaje.id, modo: modo, aTodos: aTodos)
            return Borrador.contestar(preparado, cuenta: mensaje.cuenta, original: mensaje.id, aTodos: aTodos)
        } catch {
            if await tratarSesion(error) { return nil }
            if Self.esSinConexion(error) {
                avisar("Sin conexión: para responder hace falta llegar a tu servidor.", esError: true)
            } else if let error = error as? ErrorAtenea {
                avisar("No he podido preparar la respuesta: \(Self.frase(de: error))", esError: true)
            } else {
                avisar("No he podido preparar la respuesta.", esError: true)
            }
            return nil
        }
    }

    /// Cuántos sin leer hay en Recibidos (lo que dicen las carpetas de cada cuenta).
    public var noLeidosEnRecibidos: Int {
        carpetas
            .filter { cuentaFiltrada == nil || $0.cuenta == cuentaFiltrada }
            .flatMap(\.carpetas)
            .filter { $0.uso == "entrada" || $0.uso == "inbox" }
            .reduce(0) { $0 + $1.noLeidos }
    }

    // MARK: - Eventos

    /// Aplica un evento de los que junta la puerta (§8).
    ///
    /// `correo_nuevo` trae correo; `correo_cambiado`, que algo cambió o se borró en otro sitio. Los dos piden la bandeja otra vez.
    /// El servidor del correo los llama `correo_nuevo` (con guion bajo, como su `docs/API.md`); se aceptan también los nombres con
    /// punto por si alguna versión los mandó así. Un evento de otra app no toca la bandeja.
    public func recibir(_ evento: Evento) async {
        switch evento.tipo {
        case "correo_nuevo", "correo.nuevo", "correo_actualizado", "correo.actualizado", "correo_recibido", "correo.recibido",
             "correo_enviado", "correo.enviado",
             // Lo que cambió o se borró en otro sitio (leído o destacado en el móvil, borrado desde otro cliente): la lista y los
             // no leídos se refrescan. No trae aviso: no es una noticia.
             "correo_cambiado", "correo.cambiado":
            await cargarBandeja()
        default:
            break
        }
    }

    /// Empieza a escuchar los eventos en una tarea de la app (la llama la raíz de cada plataforma, y `emparejar()` al terminar).
    ///
    /// Sin cliente no hay nada que escuchar: se vuelve sin dejar la tarea puesta, para que el emparejamiento pueda arrancarla.
    public func empezarEventos() {
        guard cliente != nil, tareaDeEventos == nil else { return }
        generacionDeEventos += 1
        let generacion = generacionDeEventos
        tareaDeEventos = Task { [weak self] in
            await self?.escucharEventos()
            // Al salir (un 401, un desemparejar o una tarea cancelada) la tarea deja de estar puesta, para que se pueda volver a
            // arrancar. Solo la quita si sigue siendo la de ahora: `pararEventos()` y otra `empezarEventos()` dejan otra.
            guard let self, self.generacionDeEventos == generacion else { return }
            self.tareaDeEventos = nil
        }
    }

    /// Deja de escuchar (al cerrar la app, al desemparejar o al volver a emparejar).
    public func pararEventos() {
        generacionDeEventos += 1
        tareaDeEventos?.cancel()
        tareaDeEventos = nil
    }

    /// Se queda escuchando los eventos hasta que se corta; al reconectar, sigue por donde iba.
    ///
    /// La espera va **al final del bucle**, no solo en el `catch`: un flujo que termina bien (un servidor con plazo, un proxy que
    /// cierra) también tiene que esperar antes de volver a conectar, o se martillea el servidor sin querer.
    public func escucharEventos() async {
        guard let cliente else { return }
        var ultimo = try? await copia?.copia.estado("correo.eventos")
        var espera = esperaDeEventos
        while !Task.isCancelled {
            var huboEventos = false
            do {
                for try await evento in cliente.cliente.eventos(desde: ultimo) {
                    huboEventos = true
                    ultimo = evento.id.isEmpty ? ultimo : evento.id
                    if let ultimo { try? await copia?.copia.ponerEstado("correo.eventos", ultimo) }
                    await recibir(evento)
                }
            } catch let error as ErrorAtenea where error.esDeSesion {
                // La instalación ya no reconoce este aparato: no tiene sentido seguir intentándolo a ciegas.
                await tratarSesion(error)
                return
            } catch {
                // Un corte no es un error de la app: se espera y se vuelve a probar.
            }
            if Task.isCancelled { return }
            // Si hubo eventos, el flujo iba bien: se vuelve a la espera corta al reconectar.
            if huboEventos { espera = esperaDeEventos }
            try? await Task.sleep(for: espera)
            // Y si se repite sin traer nada, se espera el doble, hasta cinco minutos.
            if !huboEventos {
                espera = min(espera * 2, .seconds(300))
            }
        }
    }

    // MARK: - Sin conexión

    /// Apunta un cambio para mandarlo cuando vuelva la red. Devuelve si se ha encolado.
    @discardableResult
    private func apuntarSinConexion(_ error: any Error, accion: String, datos: [String: ValorJSON]) async -> Bool {
        guard Self.esSinConexion(error) else {
            if await tratarSesion(error) { return false }
            if let error = error as? ErrorAtenea { avisar(Self.frase(de: error), esError: true) }
            return false
        }
        await encolar(accion: accion, datos: datos)
        avisar("Sin conexión: se hará en cuanto vuelva.", esError: false)
        return true
    }

    /// Si el error es que la instalación ya no reconoce el aparato (401), se borra la clave y se pide emparejar otra vez (§4.2.4).
    ///
    /// Devuelve si era eso, para no seguir como si nada.
    @discardableResult
    public func tratarSesion(_ error: any Error) async -> Bool {
        guard let error = error as? ErrorAtenea, error.esDeSesion else { return false }
        if let credencial { try? llavero.borrar(servidor: credencial.servidor) }
        credencial = nil
        cliente = nil
        pararEventos()
        necesitaEmparejar = true
        avisar("Tu instalación ya no reconoce este aparato: hay que emparejarlo otra vez.", esError: true, persistente: true)
        return true
    }

    private func encolar(
        accion: String,
        datos: [String: ValorJSON],
        coleccion: String = "correo.cambios",
        id: String = Idempotencia.nueva()
    ) async {
        guard let copia else { return }
        let datosJSON = (try? JSONEncoder().encode(datos)) ?? Data()
        // El ID del cambio es la `Idempotency-Key` con la que se manda al volver (`sincronizarPendientes`).
        try? await copia.copia.encolar(
            CambioPendiente(id: id, coleccion: coleccion, accion: accion, datos: datosJSON)
        )
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? pendientes
        sinConexion = true
    }

    /// Manda lo que quedó esperando. Devuelve cuántos han salido.
    @discardableResult
    public func sincronizarPendientes() async -> Int {
        // Una pasada a la vez: dos a la vez mandarían dos veces el mismo cambio.
        guard let copia, let cliente, !sincronizando else { return 0 }
        sincronizando = true
        defer { sincronizando = false }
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
                let resultado = try await cliente.mover(ids: ids, destino: destino)
                let noHechos = Set(resultado.noHechos)
                try? await copia.quitarDeLaBandeja(ids.filter { !noHechos.contains($0) })
            case "marcar":
                let datos = try JSONDecoder().decode([String: ValorJSON].self, from: cambio.datos)
                let ids = datos["ids"]?.lista?.compactMap(\.texto) ?? []
                let leido = datos["leido"]?.booleano
                let destacado = datos["destacado"]?.booleano
                let resultado = try await cliente.marcar(ids: ids, leido: leido, destacado: destacado)
                let noHechos = Set(resultado.noHechos)
                try? await copia.marcarEnLaBandeja(
                    ids.filter { !noHechos.contains($0) },
                    leido: leido,
                    destacado: destacado
                )
            default:
                throw ErrorAtenea(codigo: "accion_desconocida", mensaje: "«\(cambio.accion)» no se sabe mandar", estado: 400)
            }
        }
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? 0
        descartados = (try? await copia.copia.cuantosDescartados()) ?? 0
        if (resumen?.enviados ?? 0) > 0 {
            sinConexion = false
            await cargarBandeja()
        }
        return resumen?.enviados ?? 0
    }

    // MARK: - Avisos

    /// Manda el token de los avisos de Apple a la puerta (que es quien habla con Apple, §8).
    ///
    /// La ruta de la puerta es `POST /api/v1/dispositivos/avisos` con `{ token, entorno }`, y el dispositivo sale de la clave: no
    /// se manda el ID en la ruta. `entorno` es `desarrollo` o `produccion`.
    public func registrarAvisos(token: String, entorno: String? = nil) async -> Bool {
        guard credencial != nil, let cliente else { return false }
        struct Cuerpo: Encodable {
            let token: String
            let entorno: String
        }
        var cual = entorno
        if cual == nil {
            #if DEBUG
            cual = "desarrollo"
            #else
            cual = "produccion"
            #endif
        }
        do {
            let _: ValorJSON = try await cliente.cliente.pedirAbsoluta(
                "POST",
                "/api/v1/dispositivos/avisos",
                cuerpo: Cuerpo(token: token, entorno: cual ?? "produccion")
            )
            return true
        } catch {
            return false
        }
    }

    // MARK: - Avisos en pantalla

    /// Enseña un aviso unos segundos; si es persistente, se queda hasta que se cierre.
    public func avisar(_ texto: String, esError: Bool = false, persistente: Bool = false, reintentable: Bool = false) {
        aviso = Aviso(texto: texto, esError: esError, persistente: persistente || reintentable, reintentable: reintentable)
        tareaDelAviso?.cancel()
        guard !persistente, !reintentable else { return }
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
        if Self.esSinConexion(error) {
            sinConexion = true
            if let copia {
                await hacer(copia)
                avisar("Sin conexión: estás viendo la copia del aparato.")
            }
            return
        }
        if let error = error as? ErrorAtenea {
            sinConexion = false
            // Un 401 no es un aviso más: la instalación ya no reconoce el aparato (§4.2.4).
            if await tratarSesion(error) { return }
            avisar(Self.frase(de: error), esError: true, reintentable: true)
            return
        }
        avisar("Algo ha fallado: \(error.localizedDescription)", esError: true, reintentable: true)
    }

    /// Si el fallo es que no se llega a la puerta. Una respuesta que no se entiende (`respuestaIlegible`) no lo es: la puerta
    /// contestó, y tratarla como «sin conexión» encolaba otra vez algo que quizá ya se había hecho.
    static func esSinConexion(_ error: any Error) -> Bool {
        if case .sinConexion = error as? ErrorTransporte { return true }
        return false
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
        // Una cuenta que no está en la lista (un mensaje viejo) tiene su color por el nombre, con un hash estable: `hashValue`
        // de `String` va sembrado por proceso y el color cambiaría en cada arranque.
        return Int(Self.hashEstable(correo) % 8)
    }

    /// FNV-1a de 64 bits: el mismo texto da el mismo número en todas las ejecuciones.
    static func hashEstable(_ texto: String) -> UInt64 {
        var valor: UInt64 = 14_695_981_039_346_656_037
        for byte in texto.utf8 {
            valor ^= UInt64(byte)
            valor = valor &* 1_099_511_628_211
        }
        return valor
    }
}
