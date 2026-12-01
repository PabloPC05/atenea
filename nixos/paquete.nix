{
  lib,
  buildNpmPackage,
  nodejs_22,
}:

# El paquete de la puerta y del contrato común, con las dos órdenes de la batería.
#
# `npmDepsHash` es el de `package-lock.json` (calculado con Nix 2.34 y Node 22): si cambian las dependencias,
# hay que poner el nuevo. Nix lo dice al construir: «got: sha256-…».

buildNpmPackage rec {
  pname = "atenea-puerta";
  version = "0.1.0";

  src = lib.cleanSource ../.;
  nodejs = nodejs_22;

  npmDepsHash = "sha256-chyNW4i4Jm28B9vgOqJxxdlltkB8MXT4VkGZ7pVx1Co=";
  npmWorkspaces = [
    "paquetes/contrato"
    "puerta"
  ];
  npmBuildScript = "build";

  # Las pruebas no van en la imagen, y el paquete tampoco las necesita.
  postBuild = ''
    rm -rf puerta/dist/pruebas paquetes/contrato/dist/pruebas
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib/atenea $out/bin $out/share/licenses/atenea-puerta
    # La AGPL-3.0 pide entregar la licencia junto con el programa (§4 y §5 de la propia licencia).
    install -Dm644 LICENSE $out/share/licenses/atenea-puerta/LICENSE
    cp -r node_modules $out/lib/atenea/
    cp -r paquetes $out/lib/atenea/
    cp -r puerta $out/lib/atenea/
    cp package.json $out/lib/atenea/

    chmod +x $out/lib/atenea/puerta/dist/main.js
    chmod +x $out/lib/atenea/paquetes/contrato/dist/conformidad-cli.js
    chmod +x $out/lib/atenea/paquetes/contrato/dist/juguete-cli.js

    ln -s $out/lib/atenea/puerta/dist/main.js $out/bin/atenea-puerta
    ln -s $out/lib/atenea/paquetes/contrato/dist/conformidad-cli.js $out/bin/atenea-conformidad
    ln -s $out/lib/atenea/paquetes/contrato/dist/juguete-cli.js $out/bin/atenea-juguete

    runHook postInstall
  '';

  meta = {
    description = "La puerta de Atenea: la única dirección pública, el inicio de sesión y los dispositivos";
    homepage = "https://github.com/PabloPC05/atenea";
    license = lib.licenses.agpl3Only;
    mainProgram = "atenea-puerta";
    platforms = lib.platforms.linux;
  };
}
