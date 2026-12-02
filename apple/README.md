# Las apps de Apple

Aquí vive lo que comparten las apps de Apple de Atenea: [`AteneaKit`](AteneaKit/README.md), el Swift Package con el cliente de la
API, el emparejamiento, el Llavero, los IDs y las citas y la copia local (contrato §10).

Cada aplicación (Correo, Archivos) tiene su repo y su proyecto de Xcode; aquí solo está lo común, para que las apps no repitan el
cliente ni las reglas del contrato.

```sh
cd apple/AteneaKit
swift test        # contra el servidor de juguete del propio paquete
```

Además hay siete pruebas contra la **puerta de verdad** (`Pruebas/AteneaKitPruebas/PuertaRealPruebas.swift`), que se saltan solas
si no hay servidores. El arnés que los levanta (los juguetes de IMAP y SMTP, el servidor de Correo y la puerta, todo en
`127.0.0.1`) vive en el repo de la app de Correo, en `atenea-correo/apple/pruebas-reales/`:

```sh
atenea-correo/apple/pruebas-reales/arrancar.sh --limpio
atenea-correo/apple/guion/pruebas-reales.sh ateneakit
atenea-correo/apple/pruebas-reales/parar.sh
```

Versiones mínimas: iOS 26 y macOS 26 (las actuales menos una). Sin dependencias, y con AGPL-3.0 (ver el `LICENSE` del repo).
