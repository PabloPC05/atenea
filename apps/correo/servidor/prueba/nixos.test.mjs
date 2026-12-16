// El módulo de NixOS (contrato §9): la carpeta de datos tiene que quedar del usuario del servicio.
//
// La comprobación del PR #2 encontró (2.3) que con `datos` fuera de `/var/lib` el `ExecStartPre` corría como root (`+…`) y dejaba
// la carpeta `root:root 0700`: el servicio, que va con `User = atenea-correo`, no podía escribir ni la base ni `secretos/`. Es
// justo el caso que el arreglo del 3.6 tenía que resolver.
//
// Se prueba de dos formas: mirando el módulo (siempre) y **evaluándolo con NixOS** (si hay `nix` en la máquina; si no, se salta y
// se dice por qué). La evaluación es la que vale: un `install -d -o …` en el texto no dice nada si luego el módulo no lo pone.

import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const aqui = dirname(fileURLToPath(import.meta.url));
const modulo = join(aqui, "..", "..", "nixos", "default.nix");

/** Lo que devuelve un comando: `{ codigo, salida, error }`, sin lanzar. */
function correr(orden, argumentos, { timeout = 120_000 } = {}) {
    return new Promise(resolver => {
        execFile(orden, argumentos, {
            timeout,
            // El `LD_LIBRARY_PATH` de un entorno con su propio `libstdc++` (una app empaquetada, un contenedor raro) rompe el `nix`
            // del sistema: sus binarios ya llevan su ruta. Se quita para hablar con el `nix` de verdad.
            env: { ...process.env, LD_LIBRARY_PATH: "" },
            maxBuffer: 8 * 1024 * 1024
        }, (error, stdout, stderr) => {
            resolver({ codigo: error?.code ?? 0, salida: String(stdout ?? ""), error: String(stderr ?? "") });
        });
    });
}

test("2.3: el módulo crea la carpeta de datos a nombre del servicio, también fuera de /var/lib", () => {
    const texto = readFileSync(modulo, "utf8");
    // El `ExecStartPre` ya no hace `mkdir` + `chmod` como root: deja la carpeta con su dueño.
    assert.doesNotMatch(texto, /mkdir -p \$\{cfg\.datos\}/, "el módulo sigue creando la carpeta con un `mkdir` que no cambia el dueño");
    assert.doesNotMatch(texto, /chmod 0700 \$\{cfg\.datos\}/, "el módulo sigue haciendo `chmod` sin cambiar el dueño (la carpeta queda de root)");
    assert.match(texto, /install -d -o \$\{cfg\.usuario\} -g \$\{cfg\.grupo\} -m 0700/, "el `ExecStartPre` tiene que crear la carpeta del usuario del servicio");
    // Y cuando `StateDirectory` la crea (bajo /var/lib), el `ExecStartPre` sobra.
    assert.match(texto, /lib\.mkIf \(!\(lib\.hasPrefix "\/var\/lib\/" cfg\.datos\)\)/, "el `ExecStartPre` tiene que pedirse solo cuando `StateDirectory` no la crea");
});

test("2.3: evaluado con NixOS, la carpeta de /srv queda del usuario y la de /var/lib la crea systemd", { timeout: 180_000 }, async t => {
    const version = await correr("nix", ["--version"], { timeout: 30_000 });
    if (version.codigo !== 0) {
        t.skip(`no hay un «nix» que funcione en este entorno (${version.error.trim().split("\n")[0] || "sin salida"}): no se puede evaluar el módulo`);
        return;
    }
    const carpeta = mkdtempSync(join(tmpdir(), "correo-nixos-"));
    const fichero = join(carpeta, "evaluar.nix");
    // Un esqueleto de NixOS con las tres opciones que toca el módulo, y nada más: así se evalúa el módulo de verdad (con sus
    // `mkIf`, sus `optionalAttrs` y sus tipos) sin montar un sistema entero.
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
  modulo = import ${JSON.stringify(modulo)};
  evaluar = datos: (lib.evalModules {
    modules = [ esqueleto modulo { services.atenea-correo = { enable = true; package = pkgs.hello; datos = datos; }; } ];
    specialArgs = { inherit pkgs; };
  }).config.systemd.services.atenea-correo.serviceConfig;
in { porDefecto = evaluar "/var/lib/atenea-correo"; srv = evaluar "/srv/correo"; }
`, "utf8");
    try {
        const r = await correr("nix", ["eval", "--impure", "--json", "-f", fichero]);
        assert.equal(r.codigo, 0, `el módulo no se puede evaluar: ${r.error.slice(0, 2000)}`);
        const salida = JSON.parse(r.salida);
        // Por defecto: `StateDirectory` la crea systemd con su dueño y su modo, y no hay `ExecStartPre` que la pise.
        assert.equal(salida.porDefecto.StateDirectory, "atenea-correo");
        assert.equal(salida.porDefecto.StateDirectoryMode, "0700");
        assert.equal(salida.porDefecto.ExecStartPre, undefined, `con «/var/lib» sobra el ExecStartPre: ${salida.porDefecto.ExecStartPre}`);
        // Fuera de /var/lib: la crea el `ExecStartPre`, **a nombre del usuario del servicio** (y sigue siendo root, que es el único
        // que puede cambiar de dueño).
        assert.equal(salida.srv.StateDirectory, undefined);
        assert.equal(salida.srv.WorkingDirectory, "/srv/correo");
        assert.match(String(salida.srv.ExecStartPre), /^\+.*install -d -o atenea-correo -g atenea-correo -m 0700 \/srv\/correo$/,
            `el ExecStartPre deja la carpeta sin dueño: ${salida.srv.ExecStartPre}`);
        assert.deepEqual(salida.srv.ReadWritePaths, ["/srv/correo"]);
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});

test("OAuth de Microsoft en el módulo: cliente, inquilino y archivo de secreto por credencial de systemd", { timeout: 180_000 }, async t => {
    const version = await correr("nix", ["--version"], { timeout: 30_000 });
    if (version.codigo !== 0) {
        t.skip(`no hay un «nix» que funcione en este entorno (${version.error.trim().split("\n")[0] || "sin salida"}): no se puede evaluar el módulo`);
        return;
    }
    const carpeta = mkdtempSync(join(tmpdir(), "correo-nixos-oauth-"));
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
  modulo = import ${JSON.stringify(modulo)};
  evaluar = extra: (lib.evalModules {
    modules = [ esqueleto modulo { services.atenea-correo = { enable = true; package = pkgs.hello; } // extra; } ];
    specialArgs = { inherit pkgs; };
  }).config.systemd.services.atenea-correo;
  conOauth = evaluar {
    google = { cliente = "1234-abc.apps.googleusercontent.com"; secretoFile = "/run/secrets/google-secreto"; };
    microsoft = {
      cliente = "11111111-1111-1111-1111-111111111111";
      inquilino = "organizations";
      secretoFile = "/run/secrets/microsoft-secreto";
    };
  };
in {
  microsoftCliente = conOauth.environment.ATENEA_MICROSOFT_CLIENTE;
  microsoftInquilino = conOauth.environment.ATENEA_MICROSOFT_INQUILINO;
  microsoftSecreto = conOauth.environment.ATENEA_MICROSOFT_SECRETO;
  googleCliente = conOauth.environment.ATENEA_GOOGLE_CLIENTE;
  googleSecreto = conOauth.environment.ATENEA_GOOGLE_SECRETO;
  credenciales = conOauth.serviceConfig.LoadCredential;
  sinOauth = (evaluar { }).environment ? ATENEA_MICROSOFT_CLIENTE;
}
`, "utf8");
    try {
        const r = await correr("nix", ["eval", "--impure", "--json", "-f", fichero]);
        assert.equal(r.codigo, 0, `el módulo no se puede evaluar: ${r.error.slice(0, 2000)}`);
        const salida = JSON.parse(r.salida);
        assert.equal(salida.microsoftCliente, "11111111-1111-1111-1111-111111111111");
        assert.equal(salida.microsoftInquilino, "organizations");
        assert.equal(salida.microsoftSecreto, "%d/microsoft-secreto");
        assert.equal(salida.googleCliente, "1234-abc.apps.googleusercontent.com");
        assert.equal(salida.googleSecreto, "%d/google-secreto");
        assert.ok(salida.credenciales.includes("microsoft-secreto:/run/secrets/microsoft-secreto"), JSON.stringify(salida.credenciales));
        assert.ok(salida.credenciales.includes("google-secreto:/run/secrets/google-secreto"), JSON.stringify(salida.credenciales));
        assert.equal(salida.sinOauth, false, "sin configurar OAuth no se ponen esas variables");
    } finally {
        rmSync(carpeta, { recursive: true, force: true });
    }
});
