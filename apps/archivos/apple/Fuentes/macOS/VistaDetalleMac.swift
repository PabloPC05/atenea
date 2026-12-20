// SPDX-License-Identifier: AGPL-3.0
// La columna de detalle en el Mac: los datos del archivo o la carpeta elegidos (tipo, ubicación, ruta, tamaño, fecha, ID y cita,
// todo de los modelos de AteneaKit), sus acciones reutilizando las hojas comunes y los estados vacíos, sin emparejar y de error.

import AppKit
import AteneaKit
import SwiftUI

/// La columna de la derecha: la información del elemento elegido.
public struct VistaDetalleMac: View {
    @Bindable var estado: EstadoApp
    @Bindable var navegador: NavegadorMac
    public var alEmparejar: () -> Void

    @State private var accion: AccionPedida?
    @State private var idConsultado: String?
    @State private var errorDelID: String?

    public init(estado: EstadoApp, navegador: NavegadorMac, alEmparejar: @escaping () -> Void) {
        self.estado = estado
        self.navegador = navegador
        self.alEmparejar = alEmparejar
    }

    public var body: some View {
        Group {
            if !estado.emparejado {
                vistaSinEmparejar
            } else if let elemento = navegador.seleccionado(en: estado) {
                contenido(elemento)
            } else {
                vistaVacia
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.ateneaFondo)
        .hojasDeAcciones(estado: estado, accion: $accion)
        .task(id: navegador.seleccion) { await consultarID() }
    }

    // MARK: - Los estados sin elemento

    private var vistaSinEmparejar: some View {
        VistaVacia(
            simbolo: "folder.badge.person.crop",
            titulo: "Sin emparejar",
            detalle: "Empareja este Mac con tu instalación para ver y ordenar tus archivos.",
            accion: (titulo: "Emparejar…", simbolo: "link", hacer: alEmparejar)
        )
    }

    @ViewBuilder
    private var vistaVacia: some View {
        switch navegador.seccion {
        case .compartidos:
            VistaVacia(
                simbolo: "link",
                titulo: "Tus enlaces",
                detalle: "Crea un enlace desde el detalle de un archivo. Aquí ves su caducidad y lo revocas."
            )
        case .papelera:
            VistaVacia(
                simbolo: "trash",
                titulo: "Papelera",
                detalle: "Lo que tires se guarda 30 días. Recupéralo desde la lista."
            )
        case .miUnidad, .recientes, .destacados:
            VistaVacia(
                simbolo: "doc.text.magnifyingglass",
                titulo: "Elige un archivo",
                detalle: "Selecciona un archivo o una carpeta para ver su información."
            )
        }
    }

    // MARK: - El detalle de un elemento

    private func contenido(_ elemento: Elemento) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                cabecera(elemento)
                acciones(elemento)
                informacion(elemento)
            }
            .padding(24)
            .frame(maxWidth: 620, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private func cabecera(_ elemento: Elemento) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if !elemento.esCarpeta {
                MiniaturaDeArchivo(elemento: elemento, local: { [estado, elemento] in await estado.archivoLocal(de: elemento) })
                    .frame(height: 160)
                    .frame(maxWidth: .infinity)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            HStack(alignment: .top, spacing: 12) {
                IconoDeElemento(elemento: elemento, marcado: estado.estaMarcado(elemento), tamano: 40)
                VStack(alignment: .leading, spacing: 3) {
                    Text(elemento.titulo)
                        .font(.title3.weight(.semibold))
                        .lineLimit(3)
                        .truncationMode(.middle)
                        .textSelection(.enabled)
                    Text(resumen(elemento))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func resumen(_ elemento: Elemento) -> String {
        var partes = [DatosDeDetalleMac.tipo(elemento)]
        if let tamano = DatosDeDetalleMac.tamano(elemento) { partes.append(tamano) }
        return partes.joined(separator: " · ")
    }

    @ViewBuilder
    private func acciones(_ elemento: Elemento) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                if elemento.esCarpeta {
                    Button {
                        navegador.abrir(elemento)
                    } label: {
                        Label("Abrir carpeta", systemImage: "folder")
                    }
                    .buttonStyle(.borderedProminent)
                } else {
                    Button {
                        abrir(elemento)
                    } label: {
                        HStack(spacing: 6) {
                            if estado.abriendo == elemento.ruta { ProgressView().controlSize(.small) }
                            Label("Abrir", systemImage: "arrow.up.forward.app")
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(estado.abriendo == elemento.ruta)
                }
                Button {
                    Task { await estado.ponerFavorito(elemento, !estado.esFavorito(elemento)) }
                } label: {
                    Label(
                        estado.esFavorito(elemento) ? "Quitar de destacados" : "Destacar",
                        systemImage: estado.esFavorito(elemento) ? "star.slash" : "star"
                    )
                }
                .buttonStyle(.bordered)
            }

            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8, alignment: .leading)], alignment: .leading, spacing: 8) {
                if !elemento.esCarpeta {
                    Button {
                        Task { await estado.marcarSinConexion(elemento, !estado.estaMarcado(elemento)) }
                    } label: {
                        Label(
                            estado.estaMarcado(elemento) ? "Quitar de sin conexión" : "Disponible sin conexión",
                            systemImage: estado.estaMarcado(elemento) ? "icloud.slash" : "arrow.down.circle"
                        )
                    }
                    Button {
                        Task { await copiarCita(elemento, estado: estado) }
                    } label: {
                        Label("Copiar la cita", systemImage: "quote.bubble")
                    }
                    if estado.puedeCompartir {
                        Button {
                            accion = .compartir(elemento)
                        } label: {
                            Label("Compartir con enlace…", systemImage: "link")
                        }
                    }
                }
                if estado.puedeGestionar {
                    Button {
                        accion = .renombrar(elemento)
                    } label: {
                        Label("Renombrar…", systemImage: "pencil")
                    }
                    Button {
                        accion = .mover(elemento)
                    } label: {
                        Label("Mover…", systemImage: "folder")
                    }
                    Button {
                        accion = .copiar(elemento)
                    } label: {
                        Label("Copiar en…", systemImage: "plus.square.on.square")
                    }
                    Button(role: .destructive) {
                        accion = .tirar(elemento)
                    } label: {
                        Label("A la papelera", systemImage: "trash")
                    }
                }
            }
            .buttonStyle(.bordered)
        }
    }

    @ViewBuilder
    private func informacion(_ elemento: Elemento) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Información")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 9) {
                fila("Tipo", DatosDeDetalleMac.tipo(elemento))
                fila("Ubicación", DatosDeDetalleMac.ubicacion(elemento))
                fila("Ruta", elemento.ruta)
                if elemento.esCarpeta {
                    let cuantos = estado.contenido(de: elemento.ruta).count
                    fila("Contiene", cuantos == 1 ? "1 elemento" : "\(cuantos) elementos")
                }
                if let tamano = DatosDeDetalleMac.tamano(elemento) {
                    fila("Tamaño", tamano, monoespaciado: true)
                }
                if let modificado = DatosDeDetalleMac.modificado(elemento) {
                    fila("Modificado", modificado, monoespaciado: true)
                }
                if !elemento.esCarpeta {
                    filaDelID(elemento)
                }
                if let cita = DatosDeDetalleMac.cita(elemento, id: idConsultado) {
                    fila("Cita", cita, monoespaciado: true)
                }
            }
            if let errorDelID {
                Label(errorDelID, systemImage: "exclamationmark.triangle.fill")
                    .font(.callout)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel("Error: \(errorDelID)")
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.ateneaFondoSecundario, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func fila(_ etiqueta: String, _ valor: String, monoespaciado: Bool = false) -> some View {
        GridRow(alignment: .firstTextBaseline) {
            Text(etiqueta)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Text(valor)
                .font(monoespaciado ? .body.monospaced() : .body)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func filaDelID(_ elemento: Elemento) -> some View {
        GridRow(alignment: .firstTextBaseline) {
            Text("ID")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            if let id = elemento.idDocumento ?? idConsultado {
                Text(id)
                    .font(.body.monospaced())
                    .textSelection(.enabled)
            } else if errorDelID == nil {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text("Consultando…")
                        .foregroundStyle(.secondary)
                }
            } else {
                Text("—")
                    .foregroundStyle(.secondary)
            }
        }
    }

    // MARK: - Las acciones

    private func abrir(_ elemento: Elemento) {
        Task {
            if let abierto = await estado.abrir(elemento) {
                NSWorkspace.shared.open(abierto.url)
            }
        }
    }

    /// El ID de un archivo que aún no lo trae en el listado: se pide a la puerta (`GET /id?ruta=`), y si falla se dice aquí.
    private func consultarID() async {
        idConsultado = nil
        errorDelID = nil
        guard estado.emparejado, let elemento = navegador.seleccionado(en: estado), !elemento.esCarpeta, elemento.idDocumento == nil else { return }
        do {
            let id = try await estado.idDe(elemento)
            if !Task.isCancelled { idConsultado = id }
        } catch is CancellationError {
            return
        } catch {
            if Task.isCancelled { return }
            if let error = error as? ErrorAtenea {
                if await estado.tratarSesion(error) { return }
                errorDelID = error.mensaje
            } else if EstadoApp.esSinConexion(error) {
                errorDelID = "Sin conexión: hace falta conexión la primera vez para consultar el ID."
            } else {
                errorDelID = "No he podido consultar el ID: \(error.localizedDescription)"
            }
        }
    }
}
