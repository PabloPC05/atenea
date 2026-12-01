{
  lib,
  buildNpmPackage,
  nodejs_22,
}:

# El paquete de la puerta y del contrato común, con las dos órdenes de la batería.
#
# OJO: `npmDepsHash` no se ha podido calcular aquí (en la máquina donde se escribió esto no había Nix). La
# primera vez que se construya, Nix dirá el hash verdadero; se pega en su sitio y ya está.

buildNpmPackage rec {
  pname = "atenea-puerta";
  version = "0.1.0";

  src = lib.cleanSource ../.;
  nodejs = nodejs_22;

  npmDepsHash = lib.fakeHash;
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

    mkdir -p $out/lib/atenea $out/bin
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
