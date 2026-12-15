// SPDX-License-Identifier: AGPL-3.0
// Las capturas del diseño: cada pantalla de la app, con un correo de muestra (el juguete), en claro y en oscuro, a PNG.
//
// No es una prueba de lo que hace la app (para eso están las demás): es la foto con la que se mira el diseño, antes y después de
// cambiarlo. Solo corre si se le dice dónde dejar las imágenes (`CAPTURAS_DIR`, o `TEST_RUNNER_CAPTURAS_DIR` por `xcodebuild`);
// si no, se salta. En el iPhone pinta la ventana entera con `drawHierarchy`; en el Mac, la ventana sin ponerla en pantalla
// (`cacheDisplay`): nada se mueve ni se enfoca, que este Mac lo está usando alguien.

import AteneaKit
#if os(iOS)
@testable import AteneaCorreo
import UIKit
#else
@testable import AteneaCorreoMac
import AppKit
#endif
import SwiftUI
import XCTest

@MainActor
final class CapturasPruebas: XCTestCase {
    private var carpeta: URL?

    override func setUp() async throws {
        let entorno = ProcessInfo.processInfo.environment
        guard let ruta = entorno["CAPTURAS_DIR"], !ruta.isEmpty else {
            throw XCTSkip("Sin CAPTURAS_DIR: las capturas del diseño solo se hacen cuando se piden (guion/capturas.sh).")
        }
        let url = URL(fileURLWithPath: ruta, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        carpeta = url
    }

    // MARK: - El correo de muestra

    /// Una fecha de hace tanto, en ISO (las listas dicen «09:30» hoy y «28 nov» antes, así que la muestra va respecto a ahora).
    private static func hace(_ segundos: TimeInterval) -> String {
        FormatoFecha.iso(Date().addingTimeInterval(-segundos))
    }

    /// El juguete con una bandeja que se parece a una de verdad: dos cuentas, un hilo, adjuntos, leídos y sin leer.
    static func jugueteDeMuestra() throws -> CorreoJuguete {
        let hora: TimeInterval = 3600
        let dia: TimeInterval = 86400
        let juguete = try CorreoJuguete(mensajes: [
            ("c_000000000001", "ana@ejemplo.com", hace(25 * 60), "Lucía Fernández <lucia@ejemplo.org>", "Presupuesto de la reforma",
             "Hola, Ana:\n\nTe adjunto el presupuesto cerrado con los cambios que hablamos el lunes: la cocina abierta, el suelo de la entrada y la ventana del baño. Si te encaja, lo firmamos el jueves por la tarde.\n\nUn abrazo,\nLucía\n\n> ¿Me puedes mandar la versión final cuando la tengas?\n"),
            ("c_000000000002", "ana@ejemplo.com", hace(3 * hora), "Ana Ejemplo <ana@ejemplo.com>", "Presupuesto de la reforma",
             "¿Me puedes mandar la versión final cuando la tengas? Así la miro con calma este fin de semana.\n"),
            ("c_000000000003", "leo@ejemplo.com", hace(5 * hora), "Biblioteca municipal <avisos@biblioteca.ejemplo.es>", "Tu reserva ya está disponible",
             "El libro que reservaste ya te espera en el mostrador. Tienes siete días para recogerlo.\n"),
            ("c_000000000004", "ana@ejemplo.com", hace(1 * dia + 2 * hora), "Marcos Ruiz <marcos@ejemplo.org>", "Fotos del sábado",
             "Aquí van las fotos de la excursión. La del mirador es para enmarcarla.\n"),
            ("c_000000000005", "leo@ejemplo.com", hace(2 * dia), "Equipo de ejemplo <hola@ejemplo.net>", "Novedades de diciembre",
             "Este mes llegan tres cosas nuevas que te van a gustar: carpetas compartidas, búsqueda más rápida y un modo oscuro.\n"),
            ("c_000000000006", "ana@ejemplo.com", hace(3 * dia), "Carmen López <carmen@ejemplo.com>", "Cena del viernes",
             "¿Te viene bien a las nueve? He reservado en el sitio de siempre, pero puedo cambiarlo.\n"),
            ("c_000000000007", "leo@ejemplo.com", hace(5 * dia), "Banco de ejemplo <avisos@banco.ejemplo>", "Tu extracto de noviembre",
             "Ya tienes disponible el extracto del mes. Lo encontrarás adjunto a este correo.\n"),
            ("c_000000000008", "ana@ejemplo.com", hace(8 * dia), "Diego Martín <diego@ejemplo.org>", "Apuntes de Álgebra",
             "Te paso los apuntes del tema 4. Faltan los ejercicios del final, los subo mañana.\n"),
            ("c_000000000009", "ana@ejemplo.com", hace(12 * dia), "Seguros de ejemplo <poliza@seguros.ejemplo>", "Renovación de tu póliza",
             "Tu póliza se renueva el 1 de enero. No tienes que hacer nada si quieres mantener las mismas condiciones.\n"),
            ("c_000000000010", "leo@ejemplo.com", hace(20 * dia), "Lucía Fernández <lucia@ejemplo.org>", "Llaves del trastero",
             "Te dejo las llaves en el buzón, que mañana no estoy.\n")
        ])
        juguete.retocar(
            "c_000000000001",
            leido: false,
            destacado: true,
            hilo: "h-reforma",
            para: "Ana Ejemplo <ana@ejemplo.com>",
            cc: "Marcos Ruiz <marcos@ejemplo.org>",
            adjuntos: [("presupuesto-reforma.pdf", "application/pdf", 245_760), ("plano-cocina.png", "image/png", 1_320_000)]
        )
        juguete.retocar("c_000000000002", leido: true, hilo: "h-reforma", para: "Lucía Fernández <lucia@ejemplo.org>")
        juguete.retocar("c_000000000003", leido: false)
        juguete.retocar("c_000000000004", leido: true, adjuntos: [
            ("mirador.jpg", "image/jpeg", 3_400_000), ("grupo.jpg", "image/jpeg", 2_900_000), ("camino.jpg", "image/jpeg", 3_100_000)
        ])
        juguete.retocar("c_000000000005", leido: true)
        juguete.retocar("c_000000000006", leido: false, destacado: true)
        juguete.retocar("c_000000000007", leido: true, adjuntos: [("extracto-noviembre.pdf", "application/pdf", 98_000)])
        juguete.ponerHTML(
            """
            <div style="font-family:Helvetica,Arial,sans-serif;color:#333333">
            <h2 style="color:#0b3d6e;margin:0 0 8px">Tu extracto de noviembre</h2>
            <p>Hola, Leo. Ya tienes disponible el extracto del mes.</p>
            <table style="width:100%;border-collapse:collapse;font-size:14px">
            <tr style="background:#f1f4f8"><td style="padding:6px">Saldo inicial</td><td style="padding:6px;text-align:right">1.204,50 €</td></tr>
            <tr><td style="padding:6px">Ingresos</td><td style="padding:6px;text-align:right">2.150,00 €</td></tr>
            <tr style="background:#f1f4f8"><td style="padding:6px">Gastos</td><td style="padding:6px;text-align:right">−1.873,20 €</td></tr>
            <tr><td style="padding:6px"><b>Saldo final</b></td><td style="padding:6px;text-align:right"><b>1.481,30 €</b></td></tr>
            </table>
            <p style="color:#666666;font-size:12px">Nunca te pediremos tus claves por correo.</p>
            </div>
            """,
            en: "c_000000000007"
        )
        juguete.retocar("c_000000000008", leido: true)
        juguete.retocar("c_000000000009", leido: true)
        juguete.retocar("c_000000000010", leido: true)
        return juguete
    }

    private func estado(_ juguete: CorreoJuguete, emparejado: Bool = true) throws -> EstadoApp {
        let credencial = emparejado ? CredencialDispositivo(
            dispositivoID: "d_1",
            clave: juguete.clave,
            servidor: juguete.base,
            nombre: "iPhone de Ana",
            permisos: [.leer, .enviar, .gestionar]
        ) : nil
        return EstadoApp(
            credencial: credencial,
            copia: CopiaCorreo(copia: try CopiaLocal(temporal: "capturas")),
            llavero: LlaveroEnMemoria()
        )
    }

    // MARK: - Las pantallas

    func testCapturasDeTodasLasPantallas() async throws {
        let juguete = try Self.jugueteDeMuestra()
        for oscuro in [false, true] {
            try await capturarTodo(juguete, oscuro: oscuro)
        }
        try await capturarConLetraGrande(juguete)
    }

    /// La bandeja, la lectura y redactar con la letra al tamaño de accesibilidad 3 (más del doble del cuerpo): nada se puede
    /// cortar ni montar encima de otra cosa.
    private func capturarConLetraGrande(_ juguete: CorreoJuguete) async throws {
        let estadoGrande = try estado(juguete)
        await estadoGrande.cargarTodo()
        try await capturar(PantallasDeMuestra.raiz(estadoGrande).environment(\.dynamicTypeSize, .accessibility3), "bandeja", "grande")
        let primero = try XCTUnwrap(estadoGrande.mensajes.first { $0.id == "c_000000000001" })
        await estadoGrande.abrir(primero)
        try await capturar(PantallasDeMuestra.lectura(estadoGrande).environment(\.dynamicTypeSize, .accessibility3), "lectura", "grande")
        let borrador = try await PantallasDeMuestra.borradorDeRespuesta(estadoGrande, id: "c_000000000001")
        try await capturar(
            PantallasDeMuestra.redactar(estadoGrande, borrador).environment(\.dynamicTypeSize, .accessibility3),
            "redactar", "grande", tamanoMac: CGSize(width: 680, height: 620)
        )
    }

    private func capturarTodo(_ juguete: CorreoJuguete, oscuro: Bool) async throws {
        let modo = oscuro ? "oscuro" : "claro"

        // La bandeja (la raíz de la app, tal cual arranca).
        let bandeja = try estado(juguete)
        await bandeja.cargarTodo()
        try await capturar(PantallasDeMuestra.raiz(bandeja), "bandeja", modo)

        // La bandeja con un envío que se puede deshacer.
        bandeja.envioReciente = EstadoApp.EnvioReciente(
            id: "env_1",
            para: ["lucia@ejemplo.org"],
            asunto: "RE: Presupuesto de la reforma",
            hasta: Date().addingTimeInterval(5)
        )
        try await capturar(PantallasDeMuestra.raiz(bandeja), "bandeja-deshacer", modo)
        bandeja.envioReciente = nil

        // Los buzones y las cuentas.
        let buzones = try estado(juguete)
        await buzones.cargarTodo()
        try await capturar(PantallasDeMuestra.buzones(buzones), "buzones", modo)

        // La lectura del primero (con su hilo, su cc y sus adjuntos).
        let lectura = try estado(juguete)
        await lectura.cargarTodo()
        let primero = try XCTUnwrap(lectura.mensajes.first { $0.id == "c_000000000001" })
        await lectura.abrir(primero)
        try await capturar(PantallasDeMuestra.lectura(lectura), "lectura", modo)

        // Un correo en HTML con sus propios colores: va sobre blanco y crece hasta su alto.
        let html = try estado(juguete)
        await html.cargarTodo()
        let extracto = try XCTUnwrap(html.mensajes.first { $0.id == "c_000000000007" })
        await html.abrir(extracto)
        try await capturar(PantallasDeMuestra.lectura(html), "lectura-html", modo, espera: .milliseconds(2800))

        // Responder (lo que monta el servidor con `preparar`).
        let redactar = try estado(juguete)
        await redactar.cargarTodo()
        let borrador = try await PantallasDeMuestra.borradorDeRespuesta(redactar, id: "c_000000000001")
        try await capturar(PantallasDeMuestra.redactar(redactar, borrador), "redactar", modo, tamanoMac: CGSize(width: 680, height: 620))

        // Ajustes y emparejar.
        let ajustes = try estado(juguete)
        await ajustes.cargarTodo()
        try await capturar(PantallasDeMuestra.ajustes(ajustes), "ajustes", modo, tamanoMac: CGSize(width: 560, height: 640))
        let sinEmparejar = try estado(juguete, emparejado: false)
        try await capturar(PantallasDeMuestra.emparejar(sinEmparejar), "emparejar", modo, tamanoMac: CGSize(width: 560, height: 640))
    }

    // MARK: - Pintar

    private func destino(_ nombre: String, _ modo: String) throws -> URL {
        let carpeta = try XCTUnwrap(carpeta)
        #if os(iOS)
        let plataforma = "iphone"
        #else
        let plataforma = "mac"
        #endif
        return carpeta.appendingPathComponent("\(plataforma)-\(nombre)-\(modo).png")
    }

    #if os(iOS)
    private func capturar(
        _ vista: some View,
        _ nombre: String,
        _ modo: String,
        tamanoMac: CGSize = .zero,
        espera: Duration = .milliseconds(1800)
    ) async throws {
        let escena = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let ventana = UIWindow(windowScene: escena)
        ventana.overrideUserInterfaceStyle = modo == "oscuro" ? .dark : .light
        ventana.rootViewController = UIHostingController(rootView: vista)
        ventana.makeKeyAndVisible()
        try await Task.sleep(for: espera)
        let formato = UIGraphicsImageRendererFormat()
        formato.scale = 2
        let imagen = UIGraphicsImageRenderer(bounds: ventana.bounds, format: formato).image { _ in
            _ = ventana.drawHierarchy(in: ventana.bounds, afterScreenUpdates: true)
        }
        try XCTUnwrap(imagen.pngData()).write(to: try destino(nombre, modo))
        ventana.isHidden = true
        ventana.rootViewController = nil
    }
    #else
    private func capturar(
        _ vista: some View,
        _ nombre: String,
        _ modo: String,
        tamanoMac: CGSize = .zero,
        espera: Duration = .milliseconds(1800)
    ) async throws {
        let tamano = tamanoMac == .zero ? CGSize(width: 1280, height: 800) : tamanoMac
        let anfitrion = NSHostingController(rootView: vista.frame(width: tamano.width, height: tamano.height))
        anfitrion.sceneBridgingOptions = [.toolbars, .title]
        let ventana = VentanaDeCaptura(
            contentRect: NSRect(origin: .zero, size: tamano),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        ventana.contentViewController = anfitrion
        ventana.appearance = NSAppearance(named: modo == "oscuro" ? .darkAqua : .aqua)
        ventana.isReleasedWhenClosed = false
        ventana.setContentSize(tamano)
        // macOS solo pinta lo que no está tapado (fuera de la pantalla, las listas se quedaban vacías). La ventana va en pantalla
        // pero al 2 % de opacidad (no se ve), sin ratón (los clics pasan a lo de debajo), sin hacerse principal ni activar la app:
        // se pinta, pero no se nota, no recibe clics ni se lleva el teclado. Lo que se fotografía son sus capas, a opacidad entera.
        // Con `CAPTURAS_MAC_A_LA_VISTA=1` (cuando nadie usa el Mac) la ventana se ve de verdad: macOS da por tapada una ventana
        // casi transparente y entonces SwiftUI no la pinta.
        let aLaVista = ProcessInfo.processInfo.environment["CAPTURAS_MAC_A_LA_VISTA"] == "1"
        ventana.alphaValue = aLaVista ? 1 : 0.02
        ventana.ignoresMouseEvents = true
        ventana.collectionBehavior = [.transient, .ignoresCycle, .canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        ventana.hasShadow = false
        ventana.level = .floating
        if let pantalla = NSScreen.main?.visibleFrame {
            ventana.setFrameOrigin(NSPoint(x: pantalla.minX, y: pantalla.minY))
        }
        ventana.orderFrontRegardless()
        try await Task.sleep(for: espera)
        guard ventana.deVerdadSeVe else {
            ventana.orderOut(nil)
            ventana.close()
            throw XCTSkip(
                "macOS da la ventana por tapada (pantalla bloqueada, o casi transparente para no molestar a quien usa el Mac) y no la "
                    + "pinta: la captura saldría en blanco. Con nadie delante: CAPTURAS_MAC_A_LA_VISTA=1 guion/capturas.sh <carpeta>."
            )
        }
        ventana.layoutIfNeeded()
        ventana.displayIfNeeded()
        // SwiftUI pinta en capas (no en `draw(_:)`), así que `cacheDisplay` dejaba la ventana en blanco: se pinta el árbol de
        // capas del marco de la ventana (barra de herramientas incluida).
        let marco = try XCTUnwrap(ventana.contentView?.superview ?? ventana.contentView)
        marco.wantsLayer = true
        let capa = try XCTUnwrap(marco.layer)
        let escala = ventana.backingScaleFactor
        let ancho = Int(marco.bounds.width * escala)
        let alto = Int(marco.bounds.height * escala)
        let contexto = try XCTUnwrap(CGContext(
            data: nil, width: ancho, height: alto, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        contexto.scaleBy(x: escala, y: escala)
        if marco.isFlipped {
            contexto.translateBy(x: 0, y: marco.bounds.height)
            contexto.scaleBy(x: 1, y: -1)
        }
        capa.render(in: contexto)
        let imagen = try XCTUnwrap(contexto.makeImage())
        let mapa = NSBitmapImageRep(cgImage: imagen)
        try XCTUnwrap(mapa.representation(using: .png, properties: [:])).write(to: try destino(nombre, modo))
        ventana.orderOut(nil)
        ventana.contentViewController = nil
        ventana.close()
    }
    #endif
}

#if os(macOS)
/// Una ventana que se deja poner fuera de la pantalla (AppKit la mete dentro al enseñarla).
private final class VentanaDeCaptura: NSWindow {
    override func constrainFrameRect(_ marco: NSRect, to pantalla: NSScreen?) -> NSRect { marco }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    /// Con la pantalla bloqueada (o la ventana fuera de ella), macOS da todas las ventanas por tapadas y SwiftUI no pinta nada:
    /// esta dice que se ve, que es lo que hace falta para fotografiarla.
    override var occlusionState: NSWindow.OcclusionState { [.visible] }
    /// Lo que dice de verdad el sistema (no lo de arriba): si la pantalla está bloqueada, no se ve.
    var deVerdadSeVe: Bool { super.occlusionState.contains(.visible) }
}
#endif
