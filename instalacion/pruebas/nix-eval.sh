#!/usr/bin/env bash
# Comprueba que el módulo de NixOS evalúa y que deja lo que tiene que dejar: cuatro servicios, cuatro usuarios, sus
# puertos, la clave compartida como credencial y el cortafuegos. Monta un sistema mínimo con `pkgs.hello` de mentira,
# porque los paquetes de verdad los publica cada repo.
#
#   ./pruebas/nix-eval.sh
#
# Necesita red la primera vez (nix descarga nixpkgs). No construye nada: solo evalúa.

set -euo pipefail
cd "$(dirname "$0")/.."

nix eval --impure --json --expr '
let
  flake = builtins.getFlake (toString ./.);
  nixpkgs = flake.inputs.nixpkgs;
  sistema = builtins.currentSystem;
  pkgs = import nixpkgs { system = sistema; };
  config = (nixpkgs.lib.nixosSystem {
    system = sistema;
    modules = [
      flake.nixosModules.default
      ({ ... }: {
        system.stateVersion = "25.05";
        boot.loader.grub.enable = false;
        fileSystems."/" = { device = "/dev/sda1"; fsType = "ext4"; };
        services.atenea = {
          enable = true;
          dominio = "atenea.ejemplo.com";
          claveCompartidaArchivo = "/etc/atenea/clave-compartida";
          puerta.paquete = pkgs.hello;
          correo.paquete = pkgs.hello;
          archivos.paquete = pkgs.hello;
          memoria.paquete = pkgs.hello;
        };
      })
    ];
  }).config;
in {
  servicios = builtins.sort builtins.lessThan (builtins.attrNames config.systemd.services);
  usuarios = builtins.filter (usuario: builtins.match "atenea-.*" usuario != null) (
    builtins.attrNames config.users.users
  );
  puertos = [
    config.services.atenea.puerta.puerto
    config.services.atenea.correo.puerto
    config.services.atenea.archivos.puerto
    config.services.atenea.memoria.puerto
  ];
  entornoPuerta = config.systemd.services.atenea-puerta.environment;
  usuarioDeLaPuerta = config.systemd.services.atenea-puerta.serviceConfig.User;
  carpetaDatos = config.systemd.services.atenea-correo.serviceConfig.StateDirectory;
  credencial = config.systemd.services.atenea-memoria.serviceConfig.LoadCredential;
  cortafuegos = config.networking.firewall.allowedTCPPorts;
}
' | node -e '
const datos = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const fallos = [];
const mirar = (condicion, queja) => { if (!condicion) fallos.push(queja); };

const piezas = ["puerta", "correo", "archivos", "memoria"];
for (const pieza of piezas) {
	mirar(datos.servicios.includes(`atenea-${pieza}`), `falta el servicio atenea-${pieza}`);
	mirar(datos.usuarios.includes(`atenea-${pieza}`), `falta el usuario atenea-${pieza}`);
}
mirar(JSON.stringify(datos.puertos) === JSON.stringify([8790, 8791, 8792, 8781]), `puertos: ${JSON.stringify(datos.puertos)}`);
mirar(datos.usuarioDeLaPuerta === "atenea-puerta", `la puerta corre como ${datos.usuarioDeLaPuerta}`);
mirar(datos.carpetaDatos === "atenea-correo", `carpeta de datos del correo: ${datos.carpetaDatos}`);
mirar(JSON.stringify(datos.credencial) === JSON.stringify(["clave-compartida:/etc/atenea/clave-compartida"]), `credencial: ${JSON.stringify(datos.credencial)}`);
mirar(datos.entornoPuerta.ATENEA_CORREO_URL === "http://127.0.0.1:8791", `ATENEA_CORREO_URL: ${datos.entornoPuerta.ATENEA_CORREO_URL}`);
mirar(datos.entornoPuerta.ATENEA_MEMORIA_URL === "http://127.0.0.1:8781", `ATENEA_MEMORIA_URL: ${datos.entornoPuerta.ATENEA_MEMORIA_URL}`);
mirar(datos.entornoPuerta.ATENEA_URL_PUBLICA === "https://atenea.ejemplo.com", `ATENEA_URL_PUBLICA: ${datos.entornoPuerta.ATENEA_URL_PUBLICA}`);
mirar(datos.cortafuegos.includes(8790), `cortafuegos: ${JSON.stringify(datos.cortafuegos)}`);

if (fallos.length) {
	console.error("el módulo no deja lo que tiene que dejar:");
	for (const fallo of fallos) console.error(`  - ${fallo}`);
	process.exit(1);
}
console.log("el módulo evalúa y deja lo que tiene que dejar:");
console.log(`  servicios: ${piezas.map((pieza) => `atenea-${pieza}`).join(", ")}`);
console.log(`  usuarios: ${datos.usuarios.join(", ")}`);
console.log(`  puertos: ${datos.puertos.join(", ")}`);
console.log(`  clave compartida: ${datos.credencial[0]}`);
console.log(`  datos: /var/lib/${datos.carpetaDatos} (y los demás)`);
'
