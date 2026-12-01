# Atenea

**Atenea** es una suite de aplicaciones autoalojada: cada persona la instala en su propio servidor y es dueña de sus datos.

- **Correo** ([`atenea-correo`](https://github.com/PabloPC05/atenea-correo)): todas tus cuentas en una bandeja, con una copia local
  sincronizada en tu servidor. Apps para iPhone y Mac (SwiftUI) y web.
- **Archivos** ([`atenea-archivos`](https://github.com/PabloPC05/atenea-archivos)): tus archivos en tu servidor, como un Drive propio,
  con IDs fijos, búsqueda y enlaces para compartir. App para iPhone, app para Mac tipo Drive (más adelante) y web.
- **La memoria** ([`atenea-memoria`](https://github.com/PabloPC05/atenea-memoria)): no se ve como una aplicación. Es una capa que se
  construye a partir de tus archivos, de tu correo y de lo que hablas con tus agentes de IA, y que los agentes usan por el comando
  `atenea` y su servidor MCP.

Y es ampliable: una aplicación nueva es un repo más que cumple el [contrato común](docs/CONTRATO.md).

Este repo es **lo común**: la puerta que da una sola dirección HTTPS y comprueba quién eres (passkeys en la web, dispositivos
emparejados en las apps), el contrato que cumplen todas las aplicaciones (inicio de sesión, IDs, citas, búsqueda, eventos), la
librería compartida de las apps de Apple (`AteneaKit`), el comando `atenea` y el servidor MCP para agentes, y la instalación
(módulo de NixOS e imagen de Docker).

Cada instalación usa su propio dominio con HTTPS, como Nextcloud o Immich; si no tienes, [`DOMINIO.md`](docs/DOMINIO.md)
explica las alternativas. Una persona por instalación, por ahora. Licencia: [AGPL-3.0](LICENSE) (cada fuente lo dice en
su cabecera y la licencia va dentro de la imagen y del paquete).

Instalación: `nixosModules.default` (o `nixosModules.puerta`) con `services.atenea.puerta`, y
`nix build .#puerta` para el paquete; `nix flake check` evalúa el módulo con apps y sin ellas.

> La puerta habla HTTP plano: el TLS lo pone un proxy delante (Caddy o el que sea, §3 del contrato) y la cookie
> de sesión va con `Secure`, que solo vale sobre HTTPS. Sin proxy no hay sesión de navegador; no expongas el
> puerto tal cual.

> En desarrollo: todavía no hay una versión que instalar.
