# Atenea

**Atenea** es una suite de aplicaciones autoalojada: cada persona la instala en su propio servidor y es dueña de sus datos.

- **Correo** ([`apps/correo`](apps/correo)): todas tus cuentas en una bandeja, con una copia local sincronizada en tu servidor.
  Servidor (copia local, IMAP/SMTP, Gmail y Microsoft 365), web y apps para iPhone y Mac (SwiftUI).
- **Archivos** ([`apps/archivos`](apps/archivos)): tus archivos en tu servidor, como un Drive propio, con IDs fijos (`f_…`),
  búsqueda y enlaces para compartir. Servidor, web y app para iPhone.
- **La memoria** ([`apps/memoria`](apps/memoria)): no se ve como una aplicación. Es una capa que se construye a partir de tus
  archivos, de tu correo y de lo que hablas con tus agentes de IA, y que los agentes usan por el comando `atenea` y su servidor MCP.

Este es el **monorepo** de toda la suite. Cada pieza era antes un repo aparte y sigue siendo una carpeta independiente con su
historial intacto:

| Carpeta | Qué lleva |
|---|---|
| [`puerta/`](puerta) | la puerta: una sola dirección HTTPS, quién llama (passkeys, dispositivos, agentes) y el reparto a las apps |
| [`paquetes/contrato/`](paquetes/contrato) | el contrato común como librería de Node y su batería de conformidad |
| [`apps/correo/`](apps/correo) | servidor, web y apps de Apple de Correo |
| [`apps/archivos/`](apps/archivos) | servidor, web y apps de Apple de Archivos |
| [`apps/memoria/`](apps/memoria) | la memoria: notas en Markdown con git, su servidor, su CLI y la pieza del contrato |
| [`cli/`](cli) | el comando `atenea` y el servidor MCP para agentes |
| [`crates/`](crates) | el workspace de Rust: `contrato` (IDs, firma, tipos del contrato v0.7) y `cliente` (núcleo local-first, caché SQLite, sincronización selectiva y `atenea-sync`) |
| [`app/`](app) | la app multiplataforma unificada Tauri v2 (escritorio y móvil) con interfaz React/TypeScript |
| [`apple/AteneaKit/`](apple/AteneaKit) | el cliente compartido de las apps de Apple (Swift Package) |
| [`pruebas/integracion/`](pruebas/integracion) | la prueba de integración que levanta la puerta y las apps desde rutas locales |
| [`docs/`](docs) | el contrato, `DOMINIO.md`, la instalación y la hoja de ruta a Rust |

Todo cumple el [contrato común](docs/CONTRATO.md) (inicio de sesión, IDs, citas, búsqueda, eventos, firma). El plan para migrar
las piezas a un único workspace de Rust está en [`docs/ROADMAP-RUST.md`](docs/ROADMAP-RUST.md).

Cada instalación usa su propio dominio con HTTPS, como Nextcloud o Immich; si no tienes, [`DOMINIO.md`](docs/DOMINIO.md)
explica las alternativas. Una persona por instalación, por ahora. Licencia: [AGPL-3.0](LICENSE) (cada fuente lo dice en
su cabecera y la licencia va dentro de la imagen y del paquete).

## Estructura del flake

El [`flake.nix`](flake.nix) de la raíz expone toda la suite:

- **Paquetes** (`nix build .#<nombre>`): `puerta`, `correo`, `archivos`, `memoria`, `cli` y `default` (todos juntos).
- **Módulos de NixOS** (`nixosModules`): `puerta`, `correo`, `archivos`, `memoria` y `default` (la suite entera).
- **Checks** (`nix flake check`): evalúan cada módulo con su configuración mínima.

```nix
# flake.nix de tu instalación
{
  inputs.atenea.url = "github:PabloPC05/atenea";
  outputs = { atenea, ... }: {
    nixosConfigurations.servidor = atenea.lib.nixosSystem {
      modules = [
        atenea.nixosModules.default       # enciende las cuatro piezas juntas
        {
          services.atenea.dominio = "atenea.ejemplo.com";
          # …
        }
      ];
    };
  };
}
```

> La puerta habla HTTP plano: el TLS lo pone un proxy delante (Caddy o el que sea, §3 del contrato) y la cookie
> de sesión va con `Secure`, que solo vale sobre HTTPS. Sin proxy no hay sesión de navegador; no expongas el
> puerto tal cual.

> En desarrollo: todavía no hay una versión que instalar.
