// swift-tools-version: 6.0
// SPDX-License-Identifier: AGPL-3.0
// AteneaKit: lo que comparten las apps de Apple de Atenea (docs/CONTRATO.md §10).

import PackageDescription

let paquete = Package(
    name: "AteneaKit",
    // Las versiones actuales menos una (contrato §10).
    platforms: [
        .macOS("26.0"),
        .iOS("26.0")
    ],
    products: [
        .library(name: "AteneaKit", targets: ["AteneaKit"]),
        // Los juguetes de las pruebas, en un solo sitio para que las apps no repitan su copia.
        .library(name: "AteneaKitJuguete", targets: ["AteneaKitJuguete"])
    ],
    targets: [
        .target(
            name: "AteneaKit",
            path: "Fuentes/AteneaKit",
            linkerSettings: [.linkedLibrary("sqlite3")]
        ),
        .target(
            name: "AteneaKitJuguete",
            path: "Fuentes/AteneaKitJuguete"
        ),
        .testTarget(
            name: "AteneaKitPruebas",
            dependencies: ["AteneaKit", "AteneaKitJuguete"],
            path: "Pruebas/AteneaKitPruebas"
        )
    ],
    swiftLanguageModes: [.v6]
)
