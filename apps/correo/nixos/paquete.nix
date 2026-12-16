# El paquete de Correo para NixOS: el servidor, su web ya construida y un lanzador con Node 22.
#
# El servidor es JavaScript sin dependencias (la base la trae Node), así que se copia y se envuelve: no hay `npm install` que hacer
# con él. La web (carpeta `web/`) sí tiene dependencias: se construye con Vite en una derivación aparte, con las que fija su
# `package-lock.json` (bajadas antes, sin red en la construcción) y guardando solo `dist`. La web queda al lado del servidor y el
# envoltorio deja puesta su `ATENEA_CORREO_WEB`: el paquete sirve la web en `/correo/` sin configurar nada.
{
  pkgs,
  lib ? pkgs.lib,
}:

let
  nodejs = pkgs.nodejs_22;

  # Los estáticos de la web, tal y como los deja `npm run build` en `web/dist`: eso es lo único que se guarda.
  web = pkgs.buildNpmPackage {
    pname = "atenea-correo-web";
    version = "0.1.0";

    # `../web`, sin lo que se genera solo (`node_modules`, `dist`, los resultados de las pruebas).
    src = lib.cleanSourceWith {
      src = ../web;
      filter =
        ruta: _tipo:
        !(builtins.elem (baseNameOf ruta) [
          "node_modules"
          "dist"
          "test-results"
          "playwright-report"
          ".vite"
        ]);
    };

    # La huella de las dependencias del lockfile. Si cambia `web/package-lock.json` hay que volver a calcularla: `nix build` la dice
    # en el error, y también `nix run nixpkgs#prefetch-npm-deps -- web/package-lock.json`.
    npmDepsHash = "sha256-WCnaY3QY6sT/Ac79GpcKDAbJdoR1zBxerUYbWtYzX1A=";

    # Playwright no descarga navegadores aquí: en el paquete solo hacen falta los estáticos (y en la construcción no hay red).
    env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";

    # Nada de `npm pack`: lo que se queda es lo construido.
    installPhase = ''
      runHook preInstall
      mkdir -p $out
      cp -r dist/. $out/
      runHook postInstall
    '';

    meta = {
      description = "La web de Correo de Atenea, construida con Vite";
      license = lib.licenses.agpl3Only;
    };
  };
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "atenea-correo";
  version = "0.1.0";

  src = lib.cleanSource ../servidor;

  nativeBuildInputs = [ pkgs.makeWrapper ];

  dontBuild = true;

  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib/atenea-correo
    cp -r . $out/lib/atenea-correo/

    # La web construida, al lado del servidor: es la que sirve él mismo (`ATENEA_CORREO_WEB`).
    cp -r ${web} $out/lib/atenea-correo/web

    makeWrapper ${lib.getExe nodejs} $out/bin/atenea-correo \
      --add-flags "$out/lib/atenea-correo/servidor.mjs" \
      --set-default ATENEA_CORREO_WEB "$out/lib/atenea-correo/web"

    runHook postInstall
  '';

  meta = {
    description = "El servidor y la web de Correo de Atenea: copia local, IMAP/SMTP, Gmail y Microsoft 365, y la API del contrato";
    homepage = "https://github.com/PabloPC05/atenea-correo";
    license = lib.licenses.agpl3Only;
    mainProgram = "atenea-correo";
    platforms = lib.platforms.linux;
  };
}
