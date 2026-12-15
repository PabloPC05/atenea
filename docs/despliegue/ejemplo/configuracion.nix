# SPDX-License-Identifier: AGPL-3.0-only
# Este archivo es parte de Atenea: software libre bajo AGPL-3.0 (ver LICENSE en la raíz del repo).
# El `configuration.nix` de mentira que importa `ejemplo/flake.nix`. Solo está para que el ejemplo evalúe tal cual se copia:
# cámbialo entero por el de tu máquina (`nixos-generate-config` deja uno con tu hardware de verdad), que es lo único que
# tiene esto de particular.
{ config, lib, pkgs, ... }:

{
  system.stateVersion = "25.05";

  # Tu disco y tu cargador de arranque (los de `nixos-generate-config`). Estos son de mentira.
  boot.loader.grub.device = "/dev/sda";
  fileSystems."/" = {
    device = "/dev/sda1";
    fsType = "ext4";
  };

  # Un usuario para entrar (cambia el nombre y la clave).
  users.users.tu-usuario = {
    isNormalUser = true;
    extraGroups = [ "wheel" ];
  };
  security.sudo.wheelNeedsPassword = true;

  # Tus ajustes de red, tu zona horaria, tus paquetes… lo de siempre.
  networking.hostName = "servidor";
  time.timeZone = "UTC";
}
