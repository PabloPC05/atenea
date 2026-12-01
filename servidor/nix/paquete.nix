# El paquete de Archivos para NixOS: el servidor y su web, envueltos con el Node y las herramientas que necesitan.
#
# El servidor no tiene dependencias de npm, así que no hay `npm install` ni lockfile: se copia el código y se envuelve.
# La web (carpeta `web/`) sí: se compila con Vite en una derivación aparte, con las dependencias que fija su
# `package-lock.json` (ya resueltas, sin red en la construcción). `pdftotext` (poppler-utils) y `unzip` quedan en el
# PATH del envoltorio, para que el servidor los encuentre sin que nadie tenga que acordarse de instalarlos a mano.
{
  pkgs,
  lib ? pkgs.lib,
}:

let
  nodejs = pkgs.nodejs_22;

  # Los estáticos de la web, tal como los deja `npm run build` en `web/dist`: eso es lo único que se guarda.
  web = pkgs.buildNpmPackage {
    pname = "atenea-archivos-web";
    version = "0.1.0";

    # `../../web`, sin lo que se genera solo (`node_modules`, `dist`, los resultados de las pruebas).
    src = lib.cleanSourceWith {
      src = ../../web;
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

    # La huella de las dependencias del lockfile (`nix build` la dice si cambia el lockfile; también
    # `nix run nixpkgs#prefetch-npm-deps -- web/package-lock.json`).
    npmDepsHash = "sha256-Qv9xt/6QdBWVpXUGlOzmGvUWLxcwrUuWoqnL3HUbCAo=";

    # Playwright no descarga navegadores aquí: en el paquete y en la imagen solo hacen falta los estáticos.
    env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";

    # Nada de `npm pack`: lo que se queda es lo construido.
    installPhase = ''
      runHook preInstall
      mkdir -p $out
      cp -r dist/. $out/
      runHook postInstall
    '';

    meta = {
      description = "La web de Archivos de Atenea, construida con Vite";
      license = lib.licenses.agpl3Only;
    };
  };
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "atenea-archivos";
  version = "0.1.0";

  # `./..` es `servidor/`, que es donde vive el servidor.
  src = ./..;

  nativeBuildInputs = [ pkgs.makeWrapper ];

  dontBuild = true;

  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib/atenea-archivos $out/bin
    cp -r src bin package.json $out/lib/atenea-archivos/

    # La web compilada, al lado del servidor: es la que sirve él mismo (`ATENEA_ARCHIVOS_WEB`).
    cp -r ${web} $out/lib/atenea-archivos/web

    makeWrapper ${lib.getExe nodejs} $out/bin/atenea-archivos \
      --add-flags "--disable-warning=ExperimentalWarning" \
      --add-flags "$out/lib/atenea-archivos/src/principal.mjs" \
      --set-default ATENEA_ARCHIVOS_WEB "$out/lib/atenea-archivos/web" \
      --prefix PATH : ${
        lib.makeBinPath [
          pkgs.poppler-utils
          pkgs.unzip
        ]
      }

    # La herramienta para adoptar el índice del sistema anterior, que se pasa a mano una vez.
    makeWrapper ${lib.getExe nodejs} $out/bin/atenea-archivos-adoptar \
      --add-flags "--disable-warning=ExperimentalWarning" \
      --add-flags "$out/lib/atenea-archivos/bin/adoptar-indice.mjs"

    runHook postInstall
  '';

  meta = {
    description = "El servidor y la web de Archivos de Atenea: carpeta, índice con IDs fijos, enlaces y API del contrato";
    homepage = "https://github.com/PabloPC05/atenea-archivos";
    license = lib.licenses.agpl3Only;
    mainProgram = "atenea-archivos";
    platforms = lib.platforms.linux;
  };
}
