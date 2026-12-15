// El paquete lleva la web y el módulo de NixOS la sirve por defecto (contrato §9): lo que antes solo hacía la imagen de Docker.
//
//   · `nixos/paquete.nix` construye `web/dist` con `buildNpmPackage` (dependencias fijadas por `web/package-lock.json`, sin red, sin
//     descargar los navegadores de Playwright) y deja la web al lado del servidor, con su `ATENEA_CORREO_WEB` en el envoltorio.
//   · `services.atenea-correo.web` vale por defecto lo que trae el paquete, así que una instalación normal sirve `/correo/` sin
//     configurar nada; `web = null` la deja sin web.
//
// Como la prueba del módulo de al lado: se mira el texto de los archivos (siempre) y se evalúa el módulo con NixOS (si hay `nix`).

import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const aqui = dirname(fileURLToPath(import.meta.url));
const modulo = join(aqui, "..", "..", "nixos", "default.nix");
const paquete = join(aqui, "..", "..", "nixos", "paquete.nix");
const flake = join(aqui, "..", "..", "flake.nix");

/** Lo que devuelve un comando: `{ codigo, salida, error }`, sin lanzar. */
function correr(orden, argumentos, { timeout = 120_000 } = {}) {
    return new Promise(resolver => {
        execFile(orden, argumentos, {
            timeout,
            // El `LD_LIBRARY_PATH` de un entorno con su propio `libstdc++` rompe el `nix` del sistema: sus binarios ya llevan su ruta.
            env: { ...process.env, LD_LIBRARY_PATH: "" },
            maxBuffer: 8 * 1024 * 1024
        }, (error, stdout, stderr) => {
            resolver({ codigo: error?.code ?? 0, salida: String(stdout ?? ""), error: String(stderr ?? "") });
        });
    });
}

test("la web la construye `buildNpmPackage` con su lockfile, sin navegadores, y solo se guarda `dist`", () => {
    const texto = readFileSync(paquete, "utf8");
    assert.match(texto, /pkgs\.buildNpmPackage/, "el paquete tiene que construir la web con `buildNpmPackage`");
    assert.match(texto, /src = \.\.\/web;/, "la web se construye desde `./web`");
    assert.match(texto, /npmDepsHash = "sha256-[A-Za-z0-9+\/]{43}="/, "`npmDepsHash` tiene que estar fijado (y no ser el de relleno)");
    assert.doesNotMatch(texto, /sha256-AAAA/, "`npmDepsHash` sigue siendo el de relleno: `nix build` lo dice");
    assert.match(texto, /PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"/, "Playwright no puede descargar navegadores en la construcción");
    assert.match(texto, /cp -r dist\/\. \$out\//, "de la web solo se guarda lo construido (`dist`)");
    // Y el servidor la lleva dentro, con su variable puesta para que la sirva sin configurar nada.
    assert.match(texto, /cp -r \$\{web\} \$out\/lib\/atenea-correo\/web/, "el paquete del servidor tiene que llevar la web");
    assert.match(texto, /--set-default ATENEA_CORREO_WEB "\$out\/lib\/atenea-correo\/web"/, "el envoltorio tiene que dejar puesta `ATENEA_CORREO_WEB`");
    // El flake empaqueta con ese archivo (y no con una copia suya).
    assert.match(readFileSync(flake, "utf8"), /default = import \.\/nixos\/paquete\.nix \{ inherit pkgs; \};/,
        "el flake tiene que empaquetar con `nixos/paquete.nix`");
});

test("evaluado con NixOS: la web por defecto es la del paquete, y `null` deja la instalación sin web", { timeout: 180_000 }, async t => {
    const version = await correr("nix", ["--version"], { timeout: 30_000 });
    if (version.codigo !== 0) {
        t.skip(`no hay un «nix» que funcione en este entorno (${version.error.trim().split("\n")[0] || "sin salida"}): no se puede evaluar el módulo`);
        return;
    }
    const carpeta = mkdtempSync(join(tmpdir(), "correo-nixos-web-"));
    const fichero = join(carpeta, "evaluar.nix");
    writeFileSync(fichero, `
let
  nixpkgs = builtins.getFlake "github:NixOS/nixpkgs/nixos-unstable";
  pkgs = import nixpkgs { system = builtins.currentSystem; };
  lib = pkgs.lib;
  esqueleto = { lib, ... }: {
    options.users.users = lib.mkOption { type = lib.types.attrsOf (lib.types.attrsOf lib.types.anything); default = { }; };
    options.users.groups = lib.mkOption { type = lib.types.attrsOf (lib.types.attrsOf lib.types.anything); default = { }; };
    options.systemd.services = lib.mkOption { type = lib.types.attrsOf (lib.types.attrsOf lib.types.anything); default = { }; };
  };
  modulo = import ${JSON.stringify(modulo)} { self = null; };
  # El paquete, de mentira: aquí solo se mira qué variable se le pasa al servicio (construirlo es un «nix build»).
  service = extra: (lib.evalModules {
    modules = [ esqueleto modulo { services.atenea-correo = { enable = true; package = pkgs.hello; } // extra; } ];
    specialArgs = { inherit pkgs; };
  }).config.systemd.services.atenea-correo;
in {
  esperado = "\${pkgs.hello}/lib/atenea-correo/web";
  porDefecto = (service { }).environment.ATENEA_CORREO_WEB;
  sinWeb = (service { web = null; }).environment.ATENEA_CORREO_WEB;
  otraWeb = (service { web = "/srv/atenea-correo/web"; }).environment.ATENEA_CORREO_WEB;
}
`, "utf8");
    try {
        const r = await correr("nix", ["eval", "--impure", "--json", "-f", fichero]);
        assert.equal(r.codigo, 0, `el módulo no se puede evaluar: ${r.error.slice(0, 2000)}`);
        const salida = JSON.parse(r.salida);
        // Sin tocar nada: la que trae el paquete configurado (`pkgs.hello` aquí).
        assert.equal(salida.porDefecto, salida.esperado, `la web por defecto no es la del paquete: ${salida.porDefecto}`);
        // `null`: la variable va vacía a propósito, que es como el servidor entiende «aquí no se sirve la web».
        assert.equal(salida.sinWeb, "", `con «web = null» la variable tiene que ir vacía: ${JSON.stringify(salida.sinWeb)}`);
        // Y una carpeta puesta a mano manda.
        assert.equal(salida.otraWeb, "/srv/atenea-correo/web");
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});
