// SPDX-License-Identifier: AGPL-3.0
// El estado de la app de Archivos: las carpetas, lo abierto, las subidas, la papelera, los enlaces y lo que espera sin conexión.

import AteneaKit
import Foundation
import Observation

/// Todo lo que la app de Archivos sabe y hace. Las vistas solo leen y llaman: nada de red ni de disco en las vistas.
@MainActor
@Observable
public final class EstadoApp {
    /// Un aviso corto en la pantalla (un error o una confirmación).
    public struct Aviso: Identifiable, Sendable {
        public var id = UUID()
        public var texto: String
        public var esError: Bool
        public var persistente: Bool

        public init(texto: String, esError: Bool = false, persistente: Bool = false) {
            self.texto = texto
            self.esError = esError
            self.persistente = persistente
        }
    }

    /// Una subida que se ve en la banda de abajo, con su progreso.
    public struct SubidaEnCurso: Identifiable, Hashable, Sendable {
        public enum Fase: Hashable, Sendable {
            case esperando
            case subiendo
            /// Se cortó (o no hay red): sigue donde se quedó en cuanto se pueda.
            case enPausa
            case hecha
            case fallida(String)
        }

        /// El ID del cambio de la cola (también es la raíz de sus claves de idempotencia).
        public var id: String
        public var nombre: String
        public var carpeta: String
        public var total: Int64
        public var enviados: Int64
        public var fase: Fase

        public var fraccion: Double {
            guard total > 0 else { return fase == .hecha ? 1 : 0 }
            return min(1, max(0, Double(enviados) / Double(total)))
        }
    }

    /// Un documento abierto, listo para la vista previa.
    public struct Abierto: Identifiable, Hashable, Sendable {
        public var id: String { url.path }
        public var elemento: Elemento
        public var url: URL
        /// Si viene de la copia del aparato (sin conexión), no de una descarga ahora.
        public var desdeLaCopia: Bool
    }

    // MARK: - Lo que hace falta para funcionar

    private let llavero: any AlmacenCredenciales
    public private(set) var copia: CopiaArchivos?
    public private(set) var credencial: CredencialDispositivo?
    public private(set) var cliente: ClienteArchivos?
    /// El buzón de la extensión de compartir (sin firma no hay grupo de apps y es `nil`).
    public var buzon: BuzonCompartido?
    /// El tamaño de los trozos al subir (8 MiB; las pruebas lo bajan para cortar a mitad).
    public var tamanoDeTrozo = Subidor.trozoPorDefecto

    // MARK: - Lo que se ve

    /// Lo que hay en cada carpeta que se ha abierto (la raíz es `""`).
    public var contenidos: [String: PaginaDeCarpeta] = [:]
    /// Las carpetas que se están cargando.
    public var cargandoCarpetas: Set<String> = []
    /// Las que se ven ahora (las recargan los eventos).
    public var visibles: Set<String> = [""]
    public var resultados: [Elemento] = []
    public var buscando = false
    public var recientes: [Elemento] = []
    public var favoritos: [Elemento] = []
    /// Los `f_…` guardados para usar sin conexión.
    public var marcados: Set<String> = []
    public var papelera: [ElementoDePapelera] = []
    public var enlaces: [Enlace] = []
    public var subidas: [SubidaEnCurso] = []
    public var abierto: Abierto?
    /// La ruta de lo que se está bajando para abrir (para el indicador de la fila).
    public var abriendo: String?
    public var cargando = false
    public var sinConexion = false
    public var aviso: Aviso?
    public var pendientes = 0
    public var descartados = 0
    public var necesitaEmparejar = false
    public var ultimaActualizacion: Date?

    /// Cuánto se espera antes de volver a escuchar los eventos (se dobla hasta 5 minutos).
    public var esperaDeEventos: Duration = .seconds(15)
    /// Cuánto se espera entre intentos de mandar la cola cuando no hay conexión (se dobla hasta 5 minutos).
    public var esperaDeReintento: Duration = .seconds(15)

    public var emparejado: Bool { credencial != nil }
    /// Crear, subir, mover, copiar, renombrar, papelera: `gestionar`.
    public var puedeGestionar: Bool { credencial?.permisos.contains(.gestionar) ?? false }
    /// Compartir es «enviar» en Archivos (API §3).
    public var puedeCompartir: Bool { credencial?.permisos.contains(.enviar) ?? false }

    private var sincronizando = false
    private var tareaDelAviso: Task<Void, Never>?
    private var tareaDeEventos: Task<Void, Never>?
    private var tareaDeReintento: Task<Void, Never>?
    private var generacionDeEventos = 0

    public init(
        credencial: CredencialDispositivo? = nil,
        cliente: ClienteArchivos? = nil,
        copia: CopiaArchivos? = nil,
        llavero: any AlmacenCredenciales = LlaveroConRespaldo(),
        buzon: BuzonCompartido? = nil
    ) {
        self.credencial = credencial
        self.cliente = cliente ?? credencial.map { ClienteArchivos(credencial: $0) }
        self.copia = copia
        self.llavero = llavero
        self.buzon = buzon
    }

    /// La carpeta de la copia: `Application Support/Atenea/Archivos`.
    public static var carpetaDeLaCopia: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Atenea/Archivos", isDirectory: true)
    }

    /// Abre la copia local y la protege: fuera de la copia de seguridad de iCloud (se puede volver a bajar) y, en iOS, cifrada con el
    /// aparato bloqueado salvo lo que esté abierto (`completeUnlessOpen`: una subida en curso puede seguir).
    public func prepararCopia() {
        guard copia == nil else { return }
        let carpeta = Self.carpetaDeLaCopia
        try? FileManager.default.createDirectory(at: carpeta, withIntermediateDirectories: true)
        Self.proteger(carpeta)
        copia = CopiaArchivos.abrirOtraVez(en: carpeta)
    }

    public static func proteger(_ carpeta: URL) {
        var valores = URLResourceValues()
        valores.isExcludedFromBackup = true
        var mutable = carpeta
        try? mutable.setResourceValues(valores)
        #if os(iOS)
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUnlessOpen], ofItemAtPath: carpeta.path)
        #endif
    }

    /// Arranca: busca el aparato en el Llavero y, si lo hay, trae la raíz, recoge lo compartido y manda lo que quedó esperando.
    public func arrancar() async {
        prepararCopia()
        if credencial == nil {
            credencial = (try? llavero.todas())?.first
            if let credencial { cliente = ClienteArchivos(credencial: credencial) }
        }
        await cargarLoLocal()
        guard emparejado else { return }
        await cargar(carpeta: "")
        await recogerElBuzon()
        await mandarLaColaSiHay()
    }

    /// Al volver a primer plano: lo compartido desde otras apps, la cola y la carpeta que se ve.
    public func alVolver() async {
        guard emparejado else { return }
        await recogerElBuzon()
        for carpeta in visibles { await cargar(carpeta: carpeta) }
        await mandarLaColaSiHay()
    }

    /// Recientes, favoritos, lo marcado y la cola, de la copia del aparato.
    public func cargarLoLocal() async {
        guard let copia else { return }
        recientes = (try? await copia.recientes()) ?? []
        favoritos = ((try? await copia.favoritos()) ?? []).sorted { $0.titulo.localizedStandardCompare($1.titulo) == .orderedAscending }
        marcados = Set(((try? await copia.marcadosSinConexion()) ?? []).compactMap(\.elemento.idDocumento))
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? 0
        descartados = (try? await copia.copia.cuantosDescartados()) ?? 0
        await reconstruirSubidas()
    }

    // MARK: - Emparejar

    /// Empareja con lo que se ha escaneado o escrito (el QR o el código de 8 caracteres, §4.2).
    public func emparejar(_ texto: String, nombre: String, servidor: URL?) async -> Bool {
        guard let invitacion = Invitacion(texto: texto) else {
            avisar("Ese código no se entiende: son 8 caracteres del código de la puerta (sin I, L, O ni U), o su QR.", esError: true)
            return false
        }
        guard let destino = invitacion.servidor ?? servidor else {
            avisar("Falta la dirección de la instalación: escanea el QR o escríbela.", esError: true)
            return false
        }
        guard SeguridadDeLaDireccion.vale(destino) else {
            avisar(SeguridadDeLaDireccion.motivo(destino), esError: true)
            return false
        }
        cargando = true
        defer { cargando = false }
        do {
            let nueva = try await Emparejador(agente: "Atenea Archivos").emparejar(
                invitacion: Invitacion(codigo: invitacion.codigo, servidor: destino),
                servidor: destino,
                nombre: nombre
            )
            try llavero.guardar(nueva)
            credencial = nueva
            cliente = ClienteArchivos(credencial: nueva)
            necesitaEmparejar = false
            avisar("Aparato emparejado. Ya puedes ver tus archivos.")
            pararEventos()
            empezarEventos()
            await cargar(carpeta: "")
            await recogerElBuzon()
            return true
        } catch let error as ErrorAtenea {
            avisar(error.mensaje, esError: true)
            return false
        } catch {
            avisar("No he podido emparejar: \(error.localizedDescription)", esError: true)
            return false
        }
    }

    /// Deja de usar este aparato (borra su clave del Llavero). La copia se queda: es del aparato.
    public func desemparejar() {
        pararEventos()
        tareaDeReintento?.cancel()
        tareaDeReintento = nil
        if let credencial { try? llavero.borrar(servidor: credencial.servidor) }
        credencial = nil
        cliente = nil
        contenidos = [:]
        resultados = []
        papelera = []
        enlaces = []
        abierto = nil
        necesitaEmparejar = false
    }

    // MARK: - Las carpetas

    /// Lo que hay en una carpeta, de lo último que se vio (o vacío).
    public func contenido(de carpeta: String) -> [Elemento] {
        contenidos[RutaArchivos.limpiar(carpeta)]?.elementos ?? []
    }

    /// Trae una carpeta del servidor; sin conexión, la de la copia.
    public func cargar(carpeta pedida: String) async {
        let carpeta = RutaArchivos.limpiar(pedida)
        guard let cliente else { return }
        cargandoCarpetas.insert(carpeta)
        defer { cargandoCarpetas.remove(carpeta) }
        do {
            let pagina = try await cliente.listarEntera(carpeta: carpeta)
            contenidos[carpeta] = pagina
            sinConexion = false
            ultimaActualizacion = Date()
            try? await copia?.guardarCarpeta(pagina)
            apuntarCarpetasConocidas()
            await mandarLaColaSiHay()
        } catch {
            await caerEnLaCopia(error) {
                if let guardada = try? await self.copia?.carpetaGuardada(carpeta) {
                    self.contenidos[carpeta] = guardada
                } else if self.contenidos[carpeta] == nil {
                    self.contenidos[carpeta] = PaginaDeCarpeta(carpeta: carpeta, elementos: [])
                }
            }
        }
    }

    /// Las carpetas que la extensión de compartir puede ofrecer como destino.
    private func apuntarCarpetasConocidas() {
        guard let buzon else { return }
        var carpetas: Set<String> = [""]
        for (carpeta, pagina) in contenidos {
            carpetas.insert(carpeta)
            for elemento in pagina.elementos where elemento.esCarpeta { carpetas.insert(elemento.ruta) }
        }
        buzon.guardarCarpetasConocidas(Array(carpetas))
    }

    /// Busca por el nombre y dentro del texto (§7); sin conexión, por el nombre en lo que se ha visto.
    public func buscar(_ consulta: String, en carpeta: String? = nil) async {
        let texto = consulta.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !texto.isEmpty else {
            resultados = []
            return
        }
        buscando = true
        defer { buscando = false }
        do {
            guard let cliente else { return }
            resultados = try await cliente.buscar(texto, en: carpeta).resultados
            sinConexion = false
        } catch {
            if Self.esSinConexion(error) {
                sinConexion = true
                resultados = await buscarEnLaCopia(texto, en: carpeta)
            } else if await tratarSesion(error) {
                return
            } else if let error = error as? ErrorAtenea {
                avisar(error.mensaje, esError: true)
            }
        }
    }

    /// La búsqueda sin conexión: por el nombre, sin mayúsculas ni acentos, con todas las palabras.
    func buscarEnLaCopia(_ texto: String, en carpeta: String?) async -> [Elemento] {
        let paginas = (try? await copia?.todasLasCarpetas()) ?? Array(contenidos.values)
        let palabras = Self.normalizar(texto).split(separator: " ").map(String.init)
        var vistos: Set<String> = []
        var salida: [Elemento] = []
        for pagina in paginas {
            for elemento in pagina.elementos where !vistos.contains(elemento.ruta) {
                if let carpeta, !RutaArchivos.estaDentro(elemento.ruta, de: carpeta) { continue }
                let nombre = Self.normalizar(elemento.titulo)
                if palabras.allSatisfy(nombre.contains) {
                    vistos.insert(elemento.ruta)
                    salida.append(elemento)
                }
            }
        }
        return salida.sorted { $0.titulo.localizedStandardCompare($1.titulo) == .orderedAscending }
    }

    nonisolated static func normalizar(_ texto: String) -> String {
        texto.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "es")).lowercased()
    }

    // MARK: - Abrir

    /// Baja un documento (o lo toma de la copia si está marcado) y lo deja listo para la vista previa.
    @discardableResult
    public func abrir(_ elemento: Elemento) async -> Abierto? {
        guard !elemento.esCarpeta, let copia else { return nil }
        abriendo = elemento.ruta
        defer { abriendo = nil }
        // Lo marcado se abre de la copia, con o sin red: es para lo que se marca.
        if let id = elemento.idDocumento, let local = try? await copia.archivoSinConexion(id) {
            return await dejarAbierto(elemento, url: local, desdeLaCopia: true)
        }
        guard let cliente else { return nil }
        do {
            let temporal = try await cliente.descargar(id: elemento.idDocumento, ruta: elemento.ruta)
            let destino = copia.destinoDeAbierto(elemento)
            try? FileManager.default.removeItem(at: destino)
            try FileManager.default.createDirectory(at: destino.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: temporal, to: destino)
            sinConexion = false
            return await dejarAbierto(elemento, url: destino, desdeLaCopia: false)
        } catch {
            if Self.esSinConexion(error) {
                sinConexion = true
                // Lo último que se abrió sigue en la caché aunque no esté marcado: mejor eso que nada, y se dice.
                let cache = copia.destinoDeAbierto(elemento)
                if FileManager.default.fileExists(atPath: cache.path) {
                    avisar("Sin conexión: es la copia de la última vez que lo abriste.")
                    return await dejarAbierto(elemento, url: cache, desdeLaCopia: true)
                }
                avisar("Sin conexión, y este archivo no está guardado en el aparato. Márcalo «Disponible sin conexión» para abrirlo sin red.", esError: true)
            } else if await tratarSesion(error) {
                return nil
            } else if let error = error as? ErrorAtenea {
                avisar(error.mensaje, esError: true)
            } else {
                avisar("No he podido abrirlo: \(error.localizedDescription)", esError: true)
            }
            return nil
        }
    }

    private func dejarAbierto(_ elemento: Elemento, url: URL, desdeLaCopia: Bool) async -> Abierto {
        let nuevo = Abierto(elemento: elemento, url: url, desdeLaCopia: desdeLaCopia)
        abierto = nuevo
        try? await copia?.apuntarReciente(elemento)
        recientes = (try? await copia?.recientes()) ?? recientes
        return nuevo
    }

    public func cerrarAbierto() {
        abierto = nil
    }

    /// El `f_…` de un archivo: el que trae el listado o, si el escaneo no lo ha visto todavía, el que da `GET /id?ruta=`.
    public func idDe(_ elemento: Elemento) async throws -> String {
        if let id = elemento.idDocumento { return id }
        guard let cliente else { throw ErrorAtenea(codigo: "sin_aparato", mensaje: "Este aparato no está emparejado.", estado: 401) }
        let documento = try await cliente.documento(ruta: elemento.ruta)
        // Se apunta en lo que se ve, para no volver a preguntarlo.
        let carpeta = elemento.carpeta
        if var pagina = contenidos[carpeta], let indice = pagina.elementos.firstIndex(where: { $0.ruta == elemento.ruta }) {
            pagina.elementos[indice].idDocumento = documento.id
            contenidos[carpeta] = pagina
        }
        return documento.id
    }

    /// La cita del contrato (§6) de un documento: `[doc: f_… · ruta]`.
    public func cita(de elemento: Elemento) async -> String? {
        do {
            let id = try await idDe(elemento)
            var conId = elemento
            conId.idDocumento = id
            return conId.cita
        } catch {
            if await tratarSesion(error) { return nil }
            avisar("No he podido saber el ID de «\(elemento.titulo)»: hace falta conexión la primera vez.", esError: true)
            return nil
        }
    }

    // MARK: - Sin conexión, favoritos y recientes

    public func estaMarcado(_ elemento: Elemento) -> Bool {
        elemento.idDocumento.map(marcados.contains) ?? false
    }

    /// Guarda un documento en el aparato (o deja de guardarlo) para abrirlo sin red.
    public func marcarSinConexion(_ elemento: Elemento, _ marcar: Bool) async {
        guard !elemento.esCarpeta, let copia else { return }
        if !marcar {
            if let id = elemento.idDocumento {
                try? await copia.quitarSinConexion(id)
                marcados.remove(id)
            }
            return
        }
        guard let cliente else { return }
        do {
            let id = try await idDe(elemento)
            let temporal = try await cliente.descargar(id: id, ruta: elemento.ruta)
            _ = try await copia.guardarSinConexion(elemento, id: id, desde: temporal)
            marcados.insert(id)
            avisar("«\(elemento.titulo)» se puede abrir sin conexión.")
        } catch {
            if Self.esSinConexion(error) {
                sinConexion = true
                avisar("Sin conexión: para guardarlo en el aparato hay que bajarlo una vez.", esError: true)
            } else if await tratarSesion(error) {
                return
            } else if let error = error as? ErrorAtenea {
                avisar(error.mensaje, esError: true)
            }
        }
    }

    /// Vuelve a bajar lo marcado que ha cambiado en el servidor (el servidor manda), y apunta dónde está si se movió.
    public func ponerAlDiaLoMarcado() async {
        guard let cliente, let copia else { return }
        for guardado in (try? await copia.marcadosSinConexion()) ?? [] {
            guard let id = guardado.elemento.idDocumento,
                  let actual = try? await cliente.documento(id: id), !actual.enPapelera
            else { continue }
            if actual.tamano != guardado.elemento.tamano || actual.fecha != guardado.elemento.fecha {
                if let temporal = try? await cliente.descargar(id: id, ruta: actual.ruta) {
                    _ = try? await copia.guardarSinConexion(actual.elemento, id: id, desde: temporal)
                }
            } else if actual.ruta != guardado.elemento.ruta {
                try? await copia.actualizarSinConexion(id, elemento: actual.elemento)
            }
        }
    }

    public func esFavorito(_ elemento: Elemento) -> Bool {
        let clave = CopiaArchivos.claveDeFavorito(elemento)
        return favoritos.contains { CopiaArchivos.claveDeFavorito($0) == clave }
    }

    public func ponerFavorito(_ elemento: Elemento, _ favorito: Bool) async {
        var conId = elemento
        if favorito, !elemento.esCarpeta, elemento.idDocumento == nil {
            // Un favorito de archivo va por su ID (sigue valiendo si se mueve); si no se puede saber, por la ruta.
            conId.idDocumento = try? await idDe(elemento)
        }
        try? await copia?.ponerFavorito(conId, favorito)
        favoritos = ((try? await copia?.favoritos()) ?? []).sorted { $0.titulo.localizedStandardCompare($1.titulo) == .orderedAscending }
    }

    // MARK: - Escribir (permiso `gestionar`)

    /// Una carpeta nueva.
    @discardableResult
    public func crearCarpeta(_ nombre: String, en carpeta: String) async -> Bool {
        let limpio = nombre.trimmingCharacters(in: .whitespacesAndNewlines)
        guard RutaArchivos.nombreValido(limpio) else {
            avisar("Ese nombre no vale para una carpeta.", esError: true)
            return false
        }
        let nueva = Elemento(tipo: "carpeta", titulo: limpio, ruta: RutaArchivos.unir(carpeta, limpio), fecha: Date())
        return await operar(
            Operacion.carpeta(carpeta: RutaArchivos.limpiar(carpeta), nombre: limpio),
            hecho: "Carpeta «\(limpio)» creada.",
            sinRed: { estado in await estado.verLocal(añadir: nueva, a: carpeta) },
            recargar: [carpeta]
        )
    }

    /// Cambia el nombre (es un `mover` sin carpeta: el ID no cambia).
    @discardableResult
    public func renombrar(_ elemento: Elemento, a nombre: String) async -> Bool {
        let limpio = nombre.trimmingCharacters(in: .whitespacesAndNewlines)
        guard RutaArchivos.nombreValido(limpio) else {
            avisar("Ese nombre no vale.", esError: true)
            return false
        }
        guard limpio != elemento.titulo else { return true }
        let nuevo = elemento.movido(a: elemento.carpeta, nombre: limpio)
        return await operar(
            Operacion.mover(objetivo: .de(elemento), carpeta: nil, nombre: limpio),
            hecho: "Ahora se llama «\(limpio)».",
            sinRed: { estado in await estado.verLocal(mover: elemento, a: nuevo) },
            recargar: [elemento.carpeta],
            despues: { estado in try? await estado.copia?.seHaMovido(de: elemento, a: nuevo); await estado.cargarLoLocal() }
        )
    }

    /// Mueve a otra carpeta (el ID no cambia).
    @discardableResult
    public func mover(_ elemento: Elemento, a carpeta: String) async -> Bool {
        let destino = RutaArchivos.limpiar(carpeta)
        guard destino != elemento.carpeta else { return true }
        if elemento.esCarpeta, RutaArchivos.estaDentro(destino, de: elemento.ruta) {
            avisar("Una carpeta no se puede mover dentro de sí misma.", esError: true)
            return false
        }
        let nuevo = elemento.movido(a: destino)
        return await operar(
            Operacion.mover(objetivo: .de(elemento), carpeta: destino, nombre: nil),
            hecho: "Movido a «\(RutaArchivos.titulo(destino))».",
            sinRed: { estado in await estado.verLocal(mover: elemento, a: nuevo) },
            recargar: [elemento.carpeta, destino],
            despues: { estado in try? await estado.copia?.seHaMovido(de: elemento, a: nuevo); await estado.cargarLoLocal() }
        )
    }

    /// Copia (con un ID nuevo). En la misma carpeta, el servidor le pone «(1)».
    @discardableResult
    public func copiar(_ elemento: Elemento, a carpeta: String) async -> Bool {
        let destino = RutaArchivos.limpiar(carpeta)
        var copiaVista = elemento.movido(a: destino)
        copiaVista.idDocumento = nil
        return await operar(
            Operacion.copiar(objetivo: .de(elemento), carpeta: destino, nombre: nil),
            hecho: "Copiado en «\(RutaArchivos.titulo(destino))».",
            sinRed: { estado in
                // En la misma carpeta, el nombre lo pone el servidor al volver; mientras tanto no se pinta otra fila igual.
                if destino != elemento.carpeta { await estado.verLocal(añadir: copiaVista, a: destino) }
            },
            recargar: [destino]
        )
    }

    /// A la papelera (30 días, recuperable).
    @discardableResult
    public func tirar(_ elemento: Elemento) async -> Bool {
        await operar(
            Operacion.papelera(objetivo: .de(elemento)),
            hecho: "«\(elemento.titulo)» está en la papelera.",
            sinRed: { estado in await estado.verLocal(quitar: elemento) },
            recargar: [elemento.carpeta],
            despues: { estado in
                try? await estado.copia?.seHaTirado(elemento)
                if let id = elemento.idDocumento { await estado.marcarSinConexion(elemento, false); estado.marcados.remove(id) }
                await estado.cargarLoLocal()
            }
        )
    }

    /// Lo que hay en la papelera.
    public func cargarPapelera() async {
        guard let cliente else { return }
        do {
            papelera = try await cliente.papelera().elementos
            sinConexion = false
        } catch {
            await caerEnLaCopia(error) {}
        }
    }

    /// Lo saca de la papelera y lo devuelve a su sitio, con su ID.
    @discardableResult
    public func recuperar(_ elemento: ElementoDePapelera) async -> Bool {
        await operar(
            Operacion.recuperar(id: elemento.id),
            hecho: "«\(elemento.nombre)» ha vuelto a «\(RutaArchivos.titulo(RutaArchivos.padre(elemento.ruta)))».",
            sinRed: { estado in estado.papelera.removeAll { $0.id == elemento.id } },
            recargar: [RutaArchivos.padre(elemento.ruta)],
            despues: { estado in await estado.cargarPapelera() }
        )
    }

    // MARK: - Compartir (permiso `enviar`)

    /// Un enlace para quien no tiene cuenta: con caducidad (segundos) y usos (1 es un solo uso). Necesita conexión: el token solo
    /// existe en la respuesta.
    public func compartir(_ elemento: Elemento, caduca segundos: Int, usos: Int) async -> Enlace? {
        guard puedeCompartir else {
            avisar("Este aparato no tiene permiso para compartir.", esError: true)
            return nil
        }
        guard let cliente else { return nil }
        do {
            let id = try await idDe(elemento)
            let enlace = try await cliente.compartir(id: id, caduca: segundos, usos: usos)
            sinConexion = false
            await cargarEnlaces()
            return enlace
        } catch {
            if Self.esSinConexion(error) {
                sinConexion = true
                avisar("Sin conexión: los enlaces los crea el servidor, hace falta red.", esError: true)
            } else if await tratarSesion(error) {
                return nil
            } else if let error = error as? ErrorAtenea {
                avisar(error.mensaje, esError: true)
            }
            return nil
        }
    }

    public func cargarEnlaces() async {
        guard let cliente, puedeCompartir else { return }
        do {
            enlaces = try await cliente.enlaces().elementos
        } catch {
            await caerEnLaCopia(error) {}
        }
    }

    /// Los enlaces de un documento.
    public func enlaces(de elemento: Elemento) -> [Enlace] {
        guard let id = elemento.idDocumento else { return [] }
        return enlaces.filter { $0.documento == id }
    }

    /// Revoca un enlace: la siguiente petición ya no vale.
    @discardableResult
    public func revocar(_ enlace: Enlace) async -> Bool {
        guard let cliente else { return false }
        do {
            try await cliente.revocar(enlace: enlace.id)
            avisar("Enlace revocado: ya no vale.")
            await cargarEnlaces()
            return true
        } catch {
            if Self.esSinConexion(error) {
                sinConexion = true
                avisar("Sin conexión: no se ha podido revocar. Inténtalo con red.", esError: true)
            } else if await tratarSesion(error) {
                return false
            } else if let error = error as? ErrorAtenea {
                avisar(error.mensaje, esError: true)
            }
            return false
        }
    }

    // MARK: - Subir

    /// Sube un archivo del aparato a una carpeta. Se **copia** a la copia de la app y va a la cola: si se corta, sigue donde se quedó;
    /// sin conexión, sale al volver.
    @discardableResult
    public func subir(_ origen: URL, nombre: String? = nil, a carpeta: String, moverOrigen: Bool = false) async -> String? {
        guard let copia else { return nil }
        guard puedeGestionar else {
            avisar("Este aparato no tiene permiso para subir archivos.", esError: true)
            return nil
        }
        let cambio = Idempotencia.nueva()
        let destino = copia.archivoDeSubida(cambio)
        let accedido = origen.startAccessingSecurityScopedResource()
        defer { if accedido { origen.stopAccessingSecurityScopedResource() } }
        do {
            try? FileManager.default.removeItem(at: destino)
            if moverOrigen {
                try FileManager.default.moveItem(at: origen, to: destino)
            } else {
                try FileManager.default.copyItem(at: origen, to: destino)
            }
        } catch {
            avisar("No he podido leer «\(origen.lastPathComponent)»: \(error.localizedDescription)", esError: true)
            return nil
        }
        let bytes = Int64((try? destino.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        let nombreFinal = BuzonCompartido.limpiarNombre(nombre ?? origen.lastPathComponent)
        return await encolarSubida(cambio: cambio, peticion: PeticionDeSubida(carpeta: RutaArchivos.limpiar(carpeta), nombre: nombreFinal, bytes: bytes))
    }

    /// Sube unos bytes (una foto de la cámara, un texto).
    @discardableResult
    public func subir(datos: Data, nombre: String, a carpeta: String) async -> String? {
        guard let copia else { return nil }
        guard puedeGestionar else {
            avisar("Este aparato no tiene permiso para subir archivos.", esError: true)
            return nil
        }
        let cambio = Idempotencia.nueva()
        do {
            try datos.write(to: copia.archivoDeSubida(cambio), options: .atomic)
        } catch {
            avisar("No he podido guardar «\(nombre)» para subirlo.", esError: true)
            return nil
        }
        return await encolarSubida(
            cambio: cambio,
            peticion: PeticionDeSubida(carpeta: RutaArchivos.limpiar(carpeta), nombre: BuzonCompartido.limpiarNombre(nombre), bytes: Int64(datos.count))
        )
    }

    private func encolarSubida(cambio: String, peticion: PeticionDeSubida) async -> String? {
        guard let copia else { return nil }
        do {
            try await copia.copia.encolar(
                CambioPendiente(id: cambio, coleccion: "archivos.subidas", accion: "subir", datos: try JSONEncoder().encode(peticion))
            )
        } catch {
            avisar("No he podido apuntar la subida.", esError: true)
            return nil
        }
        subidas.append(SubidaEnCurso(id: cambio, nombre: peticion.nombre, carpeta: peticion.carpeta, total: peticion.bytes, enviados: 0, fase: .esperando))
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? pendientes
        await sincronizarPendientes()
        return cambio
    }

    /// Lo que ha llegado desde otras apps (la extensión de compartir) pasa a la cola de subidas.
    @discardableResult
    public func recogerElBuzon() async -> Int {
        guard let buzon, puedeGestionar else { return 0 }
        var recogidas = 0
        for entrada in buzon.pendientes() {
            let archivo = buzon.archivo(de: entrada)
            if await subir(archivo, nombre: entrada.nombre, a: entrada.carpeta, moverOrigen: true) != nil {
                buzon.quitar(entrada)
                recogidas += 1
            }
        }
        if recogidas > 0 {
            avisar(recogidas == 1 ? "Subiendo lo que compartiste desde otra app." : "Subiendo \(recogidas) archivos compartidos desde otras apps.")
        }
        return recogidas
    }

    /// Deja de subir algo que espera en la cola (y lo dice al servidor si ya había empezado).
    public func cancelarSubida(_ id: String) async {
        guard let copia else { return }
        if let estado = try? await copia.estadoDeSubida(id), !estado.subida.isEmpty {
            try? await cliente?.cancelarSubida(estado.subida)
        }
        try? await copia.copia.quitarPendiente(id)
        try? await copia.ponerEstadoDeSubida(id, nil)
        try? FileManager.default.removeItem(at: copia.archivoDeSubida(id))
        subidas.removeAll { $0.id == id }
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? 0
    }

    /// Las subidas que esperan en la cola, para la banda (también al arrancar: lo que quedó a medias).
    private func reconstruirSubidas() async {
        guard let copia else { return }
        let enLaCola = (try? await copia.copia.pendientes(limite: 500)) ?? []
        var nuevas: [SubidaEnCurso] = []
        for cambio in enLaCola where cambio.accion == "subir" {
            guard let peticion = try? JSONDecoder().decode(PeticionDeSubida.self, from: cambio.datos) else { continue }
            let hecho = (try? await copia.estadoDeSubida(cambio.id))?.recibidos ?? 0
            let anterior = subidas.first { $0.id == cambio.id }
            nuevas.append(SubidaEnCurso(
                id: cambio.id,
                nombre: peticion.nombre,
                carpeta: peticion.carpeta,
                total: peticion.bytes,
                enviados: max(hecho, anterior?.enviados ?? 0),
                fase: anterior?.fase ?? (sinConexion ? .enPausa : .esperando)
            ))
        }
        // Las que acaban de terminar se quedan un momento, para ver que han llegado.
        nuevas.append(contentsOf: subidas.filter { $0.fase == .hecha && !nuevas.map(\.id).contains($0.id) })
        subidas = nuevas
    }

    private func progreso(_ id: String, enviados: Int64, total: Int64) {
        // Lo que llega tarde de un trozo que ya falló no mueve la barra: en pausa se ve lo que el servidor tiene.
        guard let indice = subidas.firstIndex(where: { $0.id == id }), subidas[indice].fase == .subiendo else { return }
        subidas[indice].enviados = max(subidas[indice].enviados, min(enviados, total))
        subidas[indice].total = total
    }

    /// Una subida que se corta: la barra vuelve a lo que el servidor ha confirmado (lo que se mandó del trozo que falló no cuenta).
    private func parar(_ id: String, _ fase: SubidaEnCurso.Fase, confirmados: Int64) {
        guard let indice = subidas.firstIndex(where: { $0.id == id }) else { return }
        subidas[indice].fase = fase
        subidas[indice].enviados = confirmados
    }

    private func fase(_ id: String, _ fase: SubidaEnCurso.Fase) {
        guard let indice = subidas.firstIndex(where: { $0.id == id }) else { return }
        subidas[indice].fase = fase
        if fase == .hecha {
            subidas[indice].enviados = subidas[indice].total
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(4))
                self?.subidas.removeAll { $0.id == id && $0.fase == .hecha }
            }
        }
    }

    // MARK: - La cola sin conexión

    /// Lo que se puede hacer sin conexión y mandar al volver. Va en la cola (`CambioPendiente`) como JSON.
    public enum Operacion: Hashable, Sendable, Codable {
        case carpeta(carpeta: String, nombre: String)
        case mover(objetivo: ClienteArchivos.Objetivo, carpeta: String?, nombre: String?)
        case copiar(objetivo: ClienteArchivos.Objetivo, carpeta: String?, nombre: String?)
        case papelera(objetivo: ClienteArchivos.Objetivo)
        case recuperar(id: String)

        var accion: String {
            switch self {
            case .carpeta: return "carpeta"
            case .mover: return "mover"
            case .copiar: return "copiar"
            case .papelera: return "papelera"
            case .recuperar: return "recuperar"
            }
        }

        /// La manda al servidor con su clave de idempotencia (la misma si se reintenta: no se hace dos veces).
        @discardableResult
        func mandar(_ cliente: ClienteArchivos, idempotencia: String) async throws -> ResultadoDeOperacion {
            switch self {
            case let .carpeta(carpeta, nombre):
                return try await cliente.crearCarpeta(en: carpeta, nombre: nombre, idempotencia: idempotencia)
            case let .mover(objetivo, carpeta, nombre):
                return try await cliente.mover(objetivo, a: carpeta, nombre: nombre, idempotencia: idempotencia)
            case let .copiar(objetivo, carpeta, nombre):
                return try await cliente.copiar(objetivo, a: carpeta, nombre: nombre, idempotencia: idempotencia)
            case let .papelera(objetivo):
                return try await cliente.tirar(objetivo, idempotencia: idempotencia)
            case let .recuperar(id):
                return try await cliente.recuperar(id: id, idempotencia: idempotencia)
            }
        }
    }

    /// Hace una operación: con red, al servidor y se recarga lo que cambia; sin red, a la cola **con la misma clave** (si la petición
    /// llegó y se perdió la respuesta, el reintento no la repite) y la pantalla y la copia dicen ya lo que pasará.
    private func operar(
        _ operacion: Operacion,
        hecho: String,
        sinRed: @escaping @MainActor (EstadoApp) async -> Void,
        recargar: [String],
        despues: (@MainActor (EstadoApp) async -> Void)? = nil
    ) async -> Bool {
        guard puedeGestionar else {
            avisar("Este aparato no tiene permiso para cambiar archivos.", esError: true)
            return false
        }
        guard let cliente else { return false }
        let clave = Idempotencia.nueva()
        do {
            try await operacion.mandar(cliente, idempotencia: clave)
            sinConexion = false
            avisar(hecho)
            for carpeta in Set(recargar.map(RutaArchivos.limpiar)) { await cargar(carpeta: carpeta) }
            await despues?(self)
            return true
        } catch {
            if Self.esPasajero(error) {
                await encolar(operacion, id: clave)
                if Self.esSinConexion(error) { sinConexion = true }
                await sinRed(self)
                await despues?(self)
                avisar("Sin conexión: se hará en cuanto vuelva.")
                return true
            }
            if await tratarSesion(error) { return false }
            if let error = error as? ErrorAtenea {
                avisar(error.mensaje, esError: true)
            } else {
                avisar("No se ha podido: \(error.localizedDescription)", esError: true)
            }
            for carpeta in Set(recargar.map(RutaArchivos.limpiar)) { await cargar(carpeta: carpeta) }
            return false
        }
    }

    private func encolar(_ operacion: Operacion, id: String) async {
        guard let copia, let datos = try? JSONEncoder().encode(operacion) else { return }
        try? await copia.copia.encolar(CambioPendiente(id: id, coleccion: "archivos.cambios", accion: operacion.accion, datos: datos))
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? pendientes
        programarReintento()
    }

    /// Si hay algo en la cola, se manda. Lo llaman el arranque, volver a primer plano y cada carga que llega al servidor (la señal de
    /// que la conexión ha vuelto).
    private func mandarLaColaSiHay() async {
        guard !sincronizando, let copia else { return }
        let enLaCola = (try? await copia.copia.cuantosPendientes()) ?? 0
        if enLaCola > 0 { await sincronizarPendientes() }
    }

    /// Manda lo que espera, en orden y una pasada a la vez. Devuelve cuántos cambios han salido.
    @discardableResult
    public func sincronizarPendientes() async -> Int {
        guard let copia, let cliente, !sincronizando else { return 0 }
        sincronizando = true
        defer { sincronizando = false }
        await reconstruirSubidas()
        let subidor = Subidor(cliente: cliente, copia: copia, tamanoDeTrozo: tamanoDeTrozo)
        let sincronizador = Sincronizador(copia: copia.copia)
        let resumen: ResumenSincronizacion?
        let estado = self
        do {
            resumen = try await sincronizador.subir { cambio in
                switch cambio.accion {
                case "subir":
                    let peticion = try JSONDecoder().decode(PeticionDeSubida.self, from: cambio.datos)
                    await estado.fase(cambio.id, .subiendo)
                    do {
                        _ = try await subidor.subir(cambio: cambio.id, peticion: peticion) { enviados, total in
                            Task { @MainActor in estado.progreso(cambio.id, enviados: enviados, total: total) }
                        }
                    } catch {
                        let confirmados = (try? await copia.estadoDeSubida(cambio.id))?.recibidos ?? 0
                        await estado.parar(cambio.id, Self.esPasajero(error) ? .enPausa : .fallida(Self.textoDe(error)), confirmados: confirmados)
                        throw error
                    }
                    await estado.fase(cambio.id, .hecha)
                    await estado.apuntarTocada(peticion.carpeta)
                default:
                    let operacion = try JSONDecoder().decode(Operacion.self, from: cambio.datos)
                    let resultado = try await operacion.mandar(cliente, idempotencia: cambio.id)
                    await estado.apuntarTocada(RutaArchivos.padre(resultado.ruta))
                    if let de = resultado.de { await estado.apuntarTocada(RutaArchivos.padre(de)) }
                }
            }
        } catch {
            resumen = nil
        }
        let tocadas = carpetasTocadas
        carpetasTocadas = []
        pendientes = (try? await copia.copia.cuantosPendientes()) ?? 0
        descartados = (try? await copia.copia.cuantosDescartados()) ?? 0
        // Lo que el servidor rechazó para siempre se dice (una vez) y deja de dar vueltas.
        for cambio in (try? await copia.copia.pendientesDescartados()) ?? [] where !avisados.contains(cambio.id) {
            avisados.insert(cambio.id)
            avisar("El servidor no acepta un cambio hecho sin conexión: \(cambio.ultimoError ?? "sin motivo"). Está en Ajustes.", esError: true)
            if let indice = subidas.firstIndex(where: { $0.id == cambio.id }) {
                subidas[indice].fase = .fallida(cambio.ultimoError ?? "rechazada")
            }
        }
        if (resumen?.enviados ?? 0) > 0 {
            sinConexion = false
            for carpeta in tocadas.union(visibles) {
                await cargarSinVaciarLaCola(carpeta)
            }
        }
        if pendientes > 0 { programarReintento() } else { tareaDeReintento?.cancel(); tareaDeReintento = nil }
        return resumen?.enviados ?? 0
    }

    private var carpetasTocadas: Set<String> = []
    private var avisados: Set<String> = []

    private func apuntarTocada(_ carpeta: String) {
        carpetasTocadas.insert(RutaArchivos.limpiar(carpeta))
    }

    /// Como `cargar`, pero sin volver a mandar la cola (se llama desde la propia pasada).
    private func cargarSinVaciarLaCola(_ carpeta: String) async {
        guard let cliente else { return }
        if let pagina = try? await cliente.listarEntera(carpeta: carpeta) {
            contenidos[carpeta] = pagina
            ultimaActualizacion = Date()
            try? await copia?.guardarCarpeta(pagina)
        }
    }

    /// Mientras quede algo en la cola, se vuelve a probar de vez en cuando (15 s, doblando hasta 5 minutos): así lo hecho sin red
    /// sale solo cuando vuelve, aunque nadie toque la app.
    private func programarReintento() {
        guard tareaDeReintento == nil else { return }
        tareaDeReintento = Task { [weak self] in
            var espera = self?.esperaDeReintento ?? .seconds(15)
            while !Task.isCancelled {
                try? await Task.sleep(for: espera)
                guard let self, !Task.isCancelled else { return }
                if self.pendientes == 0 { break }
                let enviados = await self.sincronizarPendientes()
                espera = enviados > 0 ? self.esperaDeReintento : min(espera * 2, .seconds(300))
            }
            self?.tareaDeReintento = nil
        }
    }

    /// Lo que se apartó tras fallar siempre: se puede mirar en Ajustes y quitar.
    public func descartadosEnLaCola() async -> [CambioPendiente] {
        (try? await copia?.copia.pendientesDescartados()) ?? []
    }

    public func olvidarDescartado(_ cambio: CambioPendiente) async {
        try? await copia?.copia.quitarPendiente(cambio.id)
        if let copia { try? FileManager.default.removeItem(at: copia.archivoDeSubida(cambio.id)) }
        subidas.removeAll { $0.id == cambio.id }
        descartados = (try? await copia?.copia.cuantosDescartados()) ?? 0
    }

    // MARK: - Lo que se pinta sin conexión

    private func verLocal(añadir elemento: Elemento, a carpeta: String) async {
        let clave = RutaArchivos.limpiar(carpeta)
        var pagina = contenidos[clave] ?? PaginaDeCarpeta(carpeta: clave, elementos: [])
        pagina.elementos.removeAll { $0.ruta == elemento.ruta }
        pagina.elementos.append(elemento)
        pagina.elementos.sort(by: Self.orden)
        pagina.total = pagina.elementos.count
        contenidos[clave] = pagina
        try? await copia?.guardarCarpeta(pagina)
    }

    private func verLocal(quitar elemento: Elemento) async {
        let clave = elemento.carpeta
        guard var pagina = contenidos[clave] else {
            try? await copia?.cambiarCarpeta(clave) { $0.elementos.removeAll { $0.ruta == elemento.ruta } }
            return
        }
        pagina.elementos.removeAll { $0.ruta == elemento.ruta }
        pagina.total = pagina.elementos.count
        contenidos[clave] = pagina
        try? await copia?.guardarCarpeta(pagina)
    }

    private func verLocal(mover anterior: Elemento, a nuevo: Elemento) async {
        await verLocal(quitar: anterior)
        if contenidos[nuevo.carpeta] != nil || nuevo.carpeta == anterior.carpeta {
            await verLocal(añadir: nuevo, a: nuevo.carpeta)
        } else {
            try? await copia?.cambiarCarpeta(nuevo.carpeta) { pagina in
                pagina.elementos.removeAll { $0.ruta == nuevo.ruta }
                pagina.elementos.append(nuevo)
                pagina.elementos.sort(by: Self.orden)
            }
        }
    }

    /// El orden del servidor: carpetas primero y luego por nombre.
    nonisolated static func orden(_ a: Elemento, _ b: Elemento) -> Bool {
        if a.esCarpeta != b.esCarpeta { return a.esCarpeta }
        return a.titulo.localizedStandardCompare(b.titulo) == .orderedAscending
    }

    // MARK: - Eventos (§8)

    /// Aplica un evento de la puerta: lo de Archivos recarga las carpetas que se ven.
    public func recibir(_ evento: Evento) async {
        let esDeArchivos = evento.tipo.hasPrefix("archivo_") || evento.tipo.hasPrefix("carpeta_") || evento.id.hasPrefix("archivos:")
        guard esDeArchivos, !evento.tipo.hasPrefix("enlace_") else {
            if evento.tipo.hasPrefix("enlace_") { await cargarEnlaces() }
            return
        }
        for carpeta in visibles { await cargarSinVaciarLaCola(carpeta) }
    }

    public func empezarEventos() {
        guard cliente != nil, tareaDeEventos == nil else { return }
        generacionDeEventos += 1
        let generacion = generacionDeEventos
        tareaDeEventos = Task { [weak self] in
            await self?.escucharEventos()
            guard let self, self.generacionDeEventos == generacion else { return }
            self.tareaDeEventos = nil
        }
    }

    public func pararEventos() {
        generacionDeEventos += 1
        tareaDeEventos?.cancel()
        tareaDeEventos = nil
    }

    /// Escucha hasta que se corta; al reconectar sigue por donde iba (`Last-Event-ID` tal cual llegó), esperando entre intentos.
    public func escucharEventos() async {
        guard let cliente else { return }
        var ultimo = try? await copia?.copia.estado("archivos.eventos")
        var espera = esperaDeEventos
        while !Task.isCancelled {
            var huboEventos = false
            do {
                for try await evento in cliente.cliente.eventos(desde: ultimo) {
                    huboEventos = true
                    if !evento.id.isEmpty {
                        ultimo = evento.id
                        try? await copia?.copia.ponerEstado("archivos.eventos", evento.id)
                    }
                    await recibir(evento)
                }
            } catch let error as ErrorAtenea where error.esDeSesion {
                await tratarSesion(error)
                return
            } catch {
                // Un corte no es un error de la app: se espera y se vuelve a probar.
            }
            if Task.isCancelled { return }
            if huboEventos { espera = esperaDeEventos }
            try? await Task.sleep(for: espera)
            if !huboEventos { espera = min(espera * 2, .seconds(300)) }
        }
    }

    // MARK: - Sesión y avisos

    /// Un 401: la instalación ya no reconoce el aparato. Se borra la clave y se pide emparejar otra vez (§4.2.4).
    @discardableResult
    public func tratarSesion(_ error: any Error) async -> Bool {
        guard let error = error as? ErrorAtenea, error.esDeSesion, error.estado == 401 else { return false }
        if let credencial { try? llavero.borrar(servidor: credencial.servidor) }
        credencial = nil
        cliente = nil
        pararEventos()
        tareaDeReintento?.cancel()
        tareaDeReintento = nil
        necesitaEmparejar = true
        avisar("Tu instalación ya no reconoce este aparato: hay que emparejarlo otra vez.", esError: true, persistente: true)
        return true
    }

    public func avisar(_ texto: String, esError: Bool = false, persistente: Bool = false) {
        aviso = Aviso(texto: texto, esError: esError, persistente: persistente)
        tareaDelAviso?.cancel()
        guard !persistente else { return }
        tareaDelAviso = Task { [weak self] in
            try? await Task.sleep(for: .seconds(esError ? 6 : 4))
            guard !Task.isCancelled, let self, self.aviso?.texto == texto else { return }
            self.aviso = nil
        }
    }

    public func cerrarAviso() {
        tareaDelAviso?.cancel()
        aviso = nil
    }

    /// Sin red se usa lo guardado y se dice; un rechazo del servidor se enseña tal cual.
    private func caerEnLaCopia(_ error: any Error, hacer: () async -> Void) async {
        // Una carga cancelada (la pantalla que la pidió se ha ido) no es un fallo: no se dice nada.
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        if Self.esSinConexion(error) {
            sinConexion = true
            await hacer()
            return
        }
        if await tratarSesion(error) { return }
        if let error = error as? ErrorAtenea {
            sinConexion = false
            if error.convieneReintentar { await hacer() }
            avisar(error.mensaje, esError: true)
            return
        }
        avisar("Algo ha fallado: \(error.localizedDescription)", esError: true)
    }

    /// No llegar a la puerta. Una respuesta que no se entiende no lo es (la puerta contestó).
    nonisolated static func esSinConexion(_ error: any Error) -> Bool {
        if case .sinConexion = error as? ErrorTransporte { return true }
        return false
    }

    /// Lo que se arregla solo esperando: sin conexión, o un error que el contrato manda reintentar (5xx, 408, 429; la puerta da 502
    /// si la app de detrás no contesta).
    nonisolated static func esPasajero(_ error: any Error) -> Bool {
        if esSinConexion(error) { return true }
        if let error = error as? ErrorAtenea { return error.convieneReintentar }
        return false
    }

    nonisolated static func textoDe(_ error: any Error) -> String {
        if let error = error as? ErrorAtenea { return error.mensaje }
        return error.localizedDescription
    }
}
