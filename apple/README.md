# Las apps de Apple

Aquí vive lo que comparten las apps de Apple de Atenea: [`AteneaKit`](AteneaKit/README.md), el Swift Package con el cliente de la
API, el emparejamiento, el Llavero, los IDs y las citas y la copia local (contrato §10).

Cada aplicación (Correo, Archivos) tiene su repo y su proyecto de Xcode; aquí solo está lo común, para que las apps no repitan el
cliente ni las reglas del contrato.

```sh
cd apple/AteneaKit
swift test
```

Versiones mínimas: iOS 26 y macOS 26 (las actuales menos una). Sin dependencias, y con AGPL-3.0 (ver el `LICENSE` del repo).
