# El paquete de Archivos para NixOS: el servidor tal cual, envuelto con el Node y las herramientas que necesita.
#
# No hay dependencias de npm, así que no hay `npm install` ni lockfile: se copia el código y se envuelve. `pdftotext`
# (poppler-utils) y `unzip` quedan en el PATH del envoltorio, para que el servidor los encuentre sin que nadie tenga que
# acordarse de instalarlos a mano.
{ pkgs, lib ? pkgs.lib }:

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

    makeWrapper ${lib.getExe pkgs.nodejs_22} $out/bin/atenea-archivos \
      --add-flags "--disable-warning=ExperimentalWarning" \
      --add-flags "$out/lib/atenea-archivos/src/principal.mjs" \
      --prefix PATH : ${lib.makeBinPath [ pkgs.poppler-utils pkgs.unzip ]}

    # La herramienta para adoptar el índice del sistema anterior, que se pasa a mano una vez.
    makeWrapper ${lib.getExe pkgs.nodejs_22} $out/bin/atenea-archivos-adoptar \
      --add-flags "--disable-warning=ExperimentalWarning" \
      --add-flags "$out/lib/atenea-archivos/bin/adoptar-indice.mjs"

    runHook postInstall
  '';

  meta = {
    description = "El servidor de Archivos de Atenea: carpeta, índice con IDs fijos, enlaces y API del contrato";
    homepage = "https://github.com/PabloPC05/atenea-archivos";
    license = lib.licenses.agpl3Only;
    mainProgram = "atenea-archivos";
    platforms = lib.platforms.linux;
  };
}
