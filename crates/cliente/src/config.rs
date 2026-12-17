// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Configuración de `atenea-sync`: `~/.config/atenea-sync/config.toml` y la clave en
//! `~/.config/atenea-sync/clave` (0600). El resto de plataformas usan las mismas rutas bajo
//! `HOME`/`USERPROFILE`, y se pueden cambiar con `ATENEA_SYNC_CONFIG_DIR`.

use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use atenea_contrato::PerfilSync;

use crate::error::ErrorCliente;

/// Lo que se guarda del dispositivo emparejado (la clave va aparte, en su archivo 0600).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct DispositivoConfig {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub nombre: String,
    #[serde(default)]
    pub tipo: String,
    #[serde(default)]
    pub permisos: String,
    #[serde(default)]
    pub sujeto: Option<String>,
    #[serde(default)]
    pub emparejado: Option<String>,
}

/// La configuración completa de `atenea-sync`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ConfiguracionSync {
    #[serde(default)]
    pub servidor: String,
    #[serde(default)]
    pub clave_archivo: Option<String>,
    #[serde(default)]
    pub dispositivo: Option<DispositivoConfig>,
    #[serde(default)]
    pub perfiles: Vec<PerfilSync>,
    #[serde(default)]
    pub intervalo_segundos: Option<u64>,
}

impl ConfiguracionSync {
    pub fn tiene_servidor(&self) -> bool {
        !self.servidor.trim().is_empty()
    }

    pub fn esta_emparejado(&self) -> bool {
        self.tiene_servidor()
            && self
                .dispositivo
                .as_ref()
                .map(|d| !d.id.trim().is_empty())
                .unwrap_or(false)
    }
}

fn variable_no_vacia(nombre: &str) -> Option<String> {
    env::var(nombre)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn home() -> Result<PathBuf, ErrorCliente> {
    variable_no_vacia("HOME")
        .or_else(|| variable_no_vacia("USERPROFILE"))
        .map(PathBuf::from)
        .ok_or_else(|| {
            ErrorCliente::Config(
                "No se sabe dónde está tu carpeta personal (HOME/USERPROFILE).".to_string(),
            )
        })
}

pub fn carpeta_config() -> Result<PathBuf, ErrorCliente> {
    if let Some(dir) = variable_no_vacia("ATENEA_SYNC_CONFIG_DIR") {
        return Ok(PathBuf::from(dir));
    }
    if let Some(xdg) = variable_no_vacia("XDG_CONFIG_HOME") {
        return Ok(PathBuf::from(xdg).join("atenea-sync"));
    }
    Ok(home()?.join(".config").join("atenea-sync"))
}

pub fn carpeta_estado() -> Result<PathBuf, ErrorCliente> {
    if let Some(dir) = variable_no_vacia("ATENEA_SYNC_STATE_DIR") {
        return Ok(PathBuf::from(dir));
    }
    if let Some(xdg) = variable_no_vacio("XDG_STATE_HOME") {
        return Ok(PathBuf::from(xdg).join("atenea-sync"));
    }
    Ok(home()?.join(".local").join("state").join("atenea-sync"))
}

fn variable_no_vacio(nombre: &str) -> Option<String> {
    variable_no_vacia(nombre)
}

pub fn ruta_config() -> Result<PathBuf, ErrorCliente> {
    Ok(carpeta_config()?.join("config.toml"))
}

pub fn ruta_clave() -> Result<PathBuf, ErrorCliente> {
    Ok(carpeta_config()?.join("clave"))
}

pub fn ruta_estado_db() -> Result<PathBuf, ErrorCliente> {
    Ok(carpeta_estado()?.join("estado.sqlite"))
}

fn crear_carpeta_privada(carpeta: &Path) -> Result<(), ErrorCliente> {
    fs::create_dir_all(carpeta)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(carpeta, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Carga `config.toml`; si todavía no existe, devuelve una configuración vacía.
pub fn cargar_config() -> Result<ConfiguracionSync, ErrorCliente> {
    let ruta = ruta_config()?;
    if !ruta.exists() {
        return Ok(ConfiguracionSync::default());
    }
    let texto = fs::read_to_string(&ruta)?;
    toml::from_str::<ConfiguracionSync>(&texto)
        .map_err(|e| ErrorCliente::Config(format!("config.toml no vale: {e}")))
}

/// Guarda `config.toml` (0600 en Unix).
pub fn guardar_config(config: &ConfiguracionSync) -> Result<PathBuf, ErrorCliente> {
    let ruta = ruta_config()?;
    if let Some(carpeta) = ruta.parent() {
        crear_carpeta_privada(carpeta)?;
    }
    let texto = toml::to_string_pretty(config)
        .map_err(|e| ErrorCliente::Config(format!("no se pudo escribir config.toml: {e}")))?;
    fs::write(&ruta, texto)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&ruta, fs::Permissions::from_mode(0o600));
    }
    Ok(ruta)
}

/// La ruta de la clave: la indicada en la configuración o la de por defecto.
pub fn ruta_clave_de(config: &ConfiguracionSync) -> Result<PathBuf, ErrorCliente> {
    match config
        .clave_archivo
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty())
    {
        Some(ruta) => Ok(PathBuf::from(ruta)),
        None => ruta_clave(),
    }
}

/// Guarda la clave en un archivo 0600 (y la carpeta en 0700).
pub fn guardar_clave_en(ruta: &Path, clave: &str) -> Result<(), ErrorCliente> {
    if let Some(carpeta) = ruta.parent() {
        crear_carpeta_privada(carpeta)?;
    }
    let mut opciones = fs::OpenOptions::new();
    opciones.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opciones.mode(0o600);
    }
    let mut archivo = opciones.open(ruta)?;
    archivo.write_all(clave.trim().as_bytes())?;
    archivo.write_all(b"\n")?;
    archivo.sync_all()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(ruta, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// Lee la clave de `config` (o de la ruta por defecto) exigiendo permisos 0600 en Unix.
pub fn leer_clave(config: &ConfiguracionSync) -> Result<String, ErrorCliente> {
    let ruta = ruta_clave_de(config)?;
    let metadatos = fs::metadata(&ruta).map_err(|error| {
        ErrorCliente::Config(format!(
            "No se puede leer la clave de {}: {error}",
            ruta.display()
        ))
    })?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let modo = metadatos.permissions().mode() & 0o777;
        if modo & 0o077 != 0 {
            return Err(ErrorCliente::Config(format!(
                "La clave de {} la puede leer más gente que tú (permisos {:o}): ponla en 0600 con `chmod 600 {}`.",
                ruta.display(),
                modo,
                ruta.display()
            )));
        }
    }
    let texto = fs::read_to_string(&ruta)?;
    let clave = texto.trim().to_string();
    if clave.is_empty() {
        return Err(ErrorCliente::Config(format!(
            "El archivo de la clave ({}) está vacío.",
            ruta.display()
        )));
    }
    Ok(clave)
}
