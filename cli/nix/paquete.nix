# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# El paquete del comando `atenea` y del servidor MCP: se copian tal cual y se envuelven con Node 22.
# Sin compilación ni dependencias de npm: Node 22.18 y posteriores quitan los tipos de TypeScript solos
# (el MCP no importa el SDK en tiempo de ejecución, solo lo usan sus pruebas).
{
  lib,
  stdenvNoCC,
  makeWrapper,
  nodejs_22,
}:

stdenvNoCC.mkDerivation {
  pname = "atenea";
  version = "0.1.0";

  # El comando (bin/ + src/) y el servidor MCP (mcp/bin/ + mcp/src/). Los módulos del MCP importan
  # de `../src`, el mismo código que usa el comando, por eso van los dos juntos en el paquete.
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../bin
      ../src
      ../mcp/bin
      ../mcp/src
    ];
  };

  nativeBuildInputs = [ makeWrapper ];
  dontBuild = true;

  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib/atenea
    cp -r bin src mcp $out/lib/atenea/

    makeWrapper ${lib.getExe nodejs_22} $out/bin/atenea \
      --add-flags "$out/lib/atenea/bin/atenea"

    makeWrapper ${lib.getExe nodejs_22} $out/bin/atenea-mcp \
      --add-flags "$out/lib/atenea/mcp/bin/atenea-mcp"

    runHook postInstall
  '';

  meta = {
    description = "El comando y el servidor MCP de Atenea, que hablan con la puerta";
    license = lib.licenses.agpl3Only;
    mainProgram = "atenea";
    platforms = lib.platforms.linux ++ lib.platforms.darwin;
  };
}
