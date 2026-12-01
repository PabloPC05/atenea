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
        .library(name: "AteneaKit", targets: ["AteneaKit"])
    ],
    targets: [
        .target(
            name: "AteneaKit",
            path: "Fuentes/AteneaKit",
            linkerSettings: [.linkedLibrary("sqlite3")]
        ),
        .testTarget(
            name: "AteneaKitPruebas",
            dependencies: ["AteneaKit"],
            path: "Pruebas/AteneaKitPruebas"
        )
    ],
    swiftLanguageModes: [.v6]
)
