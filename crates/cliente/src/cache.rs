// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Caché local SQLite: dispositivo emparejado, cuentas y correos en caché, estado de
//! sincronización por ruta y perfiles locales de sincronización.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use atenea_contrato::{Correo, CorreoResumen, CuentaCorreo, PerfilSync};

use crate::error::ErrorCliente;
use crate::tipos::Credencial;
use crate::util::{ahora_iso, clave_aleatoria};

/// La última vez que se sincronizó una ruta: huella remota, mtime/tamaño/sha local.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct EstadoRuta {
    pub perfil: String,
    pub ruta: String,
    #[serde(default)]
    pub huella_remota: Option<String>,
    #[serde(default)]
    pub id_remoto: Option<String>,
    #[serde(default)]
    pub mtime_local: Option<i64>,
    #[serde(default)]
    pub tamano_local: Option<u64>,
    #[serde(default)]
    pub sha256_local: Option<String>,
    #[serde(default)]
    pub sincronizado_en: String,
}

pub struct CacheLocal {
    conexion: Connection,
}

impl CacheLocal {
    /// Abre (o crea) la base en `ruta` y aplica el esquema. En Unix deja el archivo en 0600.
    pub fn abrir(ruta: impl AsRef<Path>) -> Result<Self, ErrorCliente> {
        let ruta = ruta.as_ref();
        if let Some(padre) = ruta.parent() {
            std::fs::create_dir_all(padre)?;
        }
        let conexion = Connection::open(ruta)?;
        let cache = Self { conexion };
        cache.inicializar()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(ruta, std::fs::Permissions::from_mode(0o600));
        }
        Ok(cache)
    }

    /// Una base en memoria, para pruebas.
    pub fn en_memoria() -> Result<Self, ErrorCliente> {
        let conexion = Connection::open_in_memory()?;
        let cache = Self { conexion };
        cache.inicializar()?;
        Ok(cache)
    }

    fn inicializar(&self) -> Result<(), ErrorCliente> {
        self.conexion.execute_batch(
            r#"
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS dispositivo (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                dispositivo_id TEXT NOT NULL,
                servidor TEXT NOT NULL,
                nombre TEXT NOT NULL,
                tipo TEXT NOT NULL DEFAULT 'dispositivo',
                permisos TEXT NOT NULL DEFAULT 'leer',
                sujeto TEXT,
                clave TEXT NOT NULL,
                emparejado TEXT
            );
            CREATE TABLE IF NOT EXISTS cuentas (
                id TEXT PRIMARY KEY,
                correo TEXT NOT NULL DEFAULT '',
                nombre TEXT,
                tipo TEXT,
                estado TEXT,
                actualizado TEXT NOT NULL,
                datos_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS correos_cache (
                cuenta TEXT NOT NULL,
                carpeta TEXT NOT NULL DEFAULT '',
                id TEXT NOT NULL,
                datos_json TEXT NOT NULL,
                actualizado TEXT NOT NULL,
                PRIMARY KEY (cuenta, carpeta, id)
            );
            CREATE TABLE IF NOT EXISTS correos_completos (
                cuenta TEXT NOT NULL,
                id TEXT NOT NULL,
                datos_json TEXT NOT NULL,
                actualizado TEXT NOT NULL,
                PRIMARY KEY (cuenta, id)
            );
            CREATE TABLE IF NOT EXISTS sync_estado (
                perfil TEXT NOT NULL,
                ruta TEXT NOT NULL,
                huella_remota TEXT,
                id_remoto TEXT,
                mtime_local INTEGER,
                tamano_local INTEGER,
                sha256_local TEXT,
                sincronizado_en TEXT NOT NULL,
                PRIMARY KEY (perfil, ruta)
            );
            CREATE TABLE IF NOT EXISTS perfiles_locales (
                id TEXT PRIMARY KEY,
                nombre TEXT NOT NULL,
                espacio TEXT NOT NULL,
                carpeta TEXT NOT NULL,
                ignorar_json TEXT NOT NULL,
                actualizado TEXT NOT NULL
            );
            "#,
        )?;
        Ok(())
    }

    // --- Dispositivo --------------------------------------------------------------------------------------

    pub fn guardar_dispositivo(&self, credencial: &Credencial) -> Result<(), ErrorCliente> {
        self.conexion.execute(
            "INSERT OR REPLACE INTO dispositivo
             (id, dispositivo_id, servidor, nombre, tipo, permisos, sujeto, clave, emparejado)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                credencial.dispositivo_id,
                credencial.servidor,
                credencial.nombre,
                credencial.tipo,
                credencial.permisos,
                credencial.sujeto,
                credencial.clave,
                credencial.emparejado,
            ],
        )?;
        Ok(())
    }

    pub fn cargar_dispositivo(&self) -> Result<Option<Credencial>, ErrorCliente> {
        let fila = self
            .conexion
            .query_row(
                "SELECT dispositivo_id, servidor, nombre, tipo, permisos, sujeto, clave, emparejado
                 FROM dispositivo WHERE id = 1",
                [],
                |fila| {
                    Ok(Credencial {
                        dispositivo_id: fila.get(0)?,
                        servidor: fila.get(1)?,
                        nombre: fila.get(2)?,
                        tipo: fila.get(3)?,
                        permisos: fila.get(4)?,
                        sujeto: fila.get(5)?,
                        clave: fila.get(6)?,
                        emparejado: fila.get(7)?,
                    })
                },
            )
            .optional()?;
        Ok(fila)
    }

    pub fn borrar_dispositivo(&self) -> Result<(), ErrorCliente> {
        self.conexion
            .execute("DELETE FROM dispositivo WHERE id = 1", [])?;
        Ok(())
    }

    // --- Cuentas y correos en caché -----------------------------------------------------------------------

    pub fn guardar_cuentas(&self, cuentas: &[CuentaCorreo]) -> Result<(), ErrorCliente> {
        let ahora = ahora_iso();
        self.conexion.execute("DELETE FROM cuentas", [])?;
        for cuenta in cuentas {
            let json = serde_json::to_string(cuenta)?;
            self.conexion.execute(
                "INSERT OR REPLACE INTO cuentas
                 (id, correo, nombre, tipo, estado, actualizado, datos_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    cuenta.id,
                    cuenta.correo,
                    cuenta.nombre,
                    cuenta.tipo,
                    cuenta.estado,
                    ahora,
                    json,
                ],
            )?;
        }
        Ok(())
    }

    pub fn listar_cuentas(&self) -> Result<Vec<CuentaCorreo>, ErrorCliente> {
        let mut sentencia = self
            .conexion
            .prepare("SELECT datos_json FROM cuentas ORDER BY id")?;
        let filas = sentencia.query_map([], |fila| fila.get::<_, String>(0))?;
        let mut cuentas = Vec::new();
        for fila in filas {
            let json = fila?;
            if let Ok(cuenta) = serde_json::from_str::<CuentaCorreo>(&json) {
                cuentas.push(cuenta);
            }
        }
        Ok(cuentas)
    }

    pub fn guardar_correos_resumen(
        &self,
        cuenta: &str,
        carpeta: &str,
        correos: &[CorreoResumen],
    ) -> Result<(), ErrorCliente> {
        let ahora = ahora_iso();
        self.conexion.execute(
            "DELETE FROM correos_cache WHERE cuenta = ?1 AND carpeta = ?2",
            params![cuenta, carpeta],
        )?;
        for correo in correos {
            let json = serde_json::to_string(correo)?;
            self.conexion.execute(
                "INSERT OR REPLACE INTO correos_cache
                 (cuenta, carpeta, id, datos_json, actualizado)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![cuenta, carpeta, correo.id, json, ahora],
            )?;
        }
        Ok(())
    }

    pub fn listar_correos_resumen(
        &self,
        cuenta: &str,
        carpeta: &str,
    ) -> Result<Vec<CorreoResumen>, ErrorCliente> {
        let mut sentencia = self.conexion.prepare(
            "SELECT datos_json FROM correos_cache
             WHERE cuenta = ?1 AND carpeta = ?2 ORDER BY id",
        )?;
        let filas = sentencia.query_map(params![cuenta, carpeta], |fila| {
            fila.get::<_, String>(0)
        })?;
        let mut correos = Vec::new();
        for fila in filas {
            let json = fila?;
            if let Ok(correo) = serde_json::from_str::<CorreoResumen>(&json) {
                correos.push(correo);
            }
        }
        Ok(correos)
    }

    pub fn guardar_correo(&self, cuenta: &str, correo: &Correo) -> Result<(), ErrorCliente> {
        let json = serde_json::to_string(correo)?;
        self.conexion.execute(
            "INSERT OR REPLACE INTO correos_completos
             (cuenta, id, datos_json, actualizado) VALUES (?1, ?2, ?3, ?4)",
            params![cuenta, correo.id, json, ahora_iso()],
        )?;
        Ok(())
    }

    pub fn leer_correo(&self, cuenta: &str, id: &str) -> Result<Option<Correo>, ErrorCliente> {
        let json: Option<String> = self
            .conexion
            .query_row(
                "SELECT datos_json FROM correos_completos WHERE cuenta = ?1 AND id = ?2",
                params![cuenta, id],
                |fila| fila.get(0),
            )
            .optional()?;
        match json {
            Some(json) => Ok(Some(serde_json::from_str(&json)?)),
            None => Ok(None),
        }
    }

    // --- Estado de sincronización -------------------------------------------------------------------------

    pub fn cargar_estado(&self, perfil: &str) -> Result<HashMap<String, EstadoRuta>, ErrorCliente> {
        let mut sentencia = self.conexion.prepare(
            "SELECT ruta, huella_remota, id_remoto, mtime_local, tamano_local, sha256_local, sincronizado_en
             FROM sync_estado WHERE perfil = ?1",
        )?;
        let filas = sentencia.query_map(params![perfil], |fila| {
            let ruta: String = fila.get(0)?;
            Ok((
                ruta.clone(),
                EstadoRuta {
                    perfil: perfil.to_string(),
                    ruta,
                    huella_remota: fila.get(1)?,
                    id_remoto: fila.get(2)?,
                    mtime_local: fila.get(3)?,
                    tamano_local: fila.get(4)?,
                    sha256_local: fila.get(5)?,
                    sincronizado_en: fila.get(6)?,
                },
            ))
        })?;
        let mut mapa = HashMap::new();
        for fila in filas {
            let (ruta, estado) = fila?;
            mapa.insert(ruta, estado);
        }
        Ok(mapa)
    }

    pub fn guardar_estado(&self, estado: &EstadoRuta) -> Result<(), ErrorCliente> {
        self.conexion.execute(
            "INSERT OR REPLACE INTO sync_estado
             (perfil, ruta, huella_remota, id_remoto, mtime_local, tamano_local, sha256_local, sincronizado_en)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                estado.perfil,
                estado.ruta,
                estado.huella_remota,
                estado.id_remoto,
                estado.mtime_local,
                estado.tamano_local.map(|v| v as i64),
                estado.sha256_local,
                estado.sincronizado_en,
            ],
        )?;
        Ok(())
    }

    pub fn guardar_estados(&self, estados: &[EstadoRuta]) -> Result<(), ErrorCliente> {
        self.conexion.execute_batch("BEGIN")?;
        let resultado = (|| -> Result<(), ErrorCliente> {
            for estado in estados {
                self.guardar_estado(estado)?;
            }
            Ok(())
        })();
        match resultado {
            Ok(()) => {
                self.conexion.execute_batch("COMMIT")?;
                Ok(())
            }
            Err(error) => {
                let _ = self.conexion.execute_batch("ROLLBACK");
                Err(error)
            }
        }
    }

    pub fn olvidar_estados(&self, perfil: &str, rutas: &[String]) -> Result<(), ErrorCliente> {
        for ruta in rutas {
            self.conexion.execute(
                "DELETE FROM sync_estado WHERE perfil = ?1 AND ruta = ?2",
                params![perfil, ruta],
            )?;
        }
        Ok(())
    }

    // --- Perfiles locales de sincronización ---------------------------------------------------------------

    pub fn guardar_perfil_local(&self, perfil: &PerfilSync) -> Result<PerfilSync, ErrorCliente> {
        let mut guardado = perfil.clone();
        if guardado.id.trim().is_empty() {
            guardado.id = format!("p_{}", &clave_aleatoria()[..12]);
        }
        if guardado.nombre.trim().is_empty() {
            guardado.nombre = guardado.id.clone();
        }
        if guardado.espacio.trim().is_empty() {
            guardado.espacio = "boveda".to_string();
        }
        let ignorar = serde_json::to_string(&guardado.ignorar)?;
        let actualizado = ahora_iso();
        self.conexion.execute(
            "INSERT OR REPLACE INTO perfiles_locales
             (id, nombre, espacio, carpeta, ignorar_json, actualizado)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                guardado.id,
                guardado.nombre,
                guardado.espacio,
                guardado.carpeta,
                ignorar,
                actualizado,
            ],
        )?;
        guardado.actualizado = Some(actualizado);
        Ok(guardado)
    }

    pub fn listar_perfiles_locales(&self) -> Result<Vec<PerfilSync>, ErrorCliente> {
        let mut sentencia = self.conexion.prepare(
            "SELECT id, nombre, espacio, carpeta, ignorar_json, actualizado
             FROM perfiles_locales ORDER BY nombre, id",
        )?;
        let filas = sentencia.query_map([], |fila| {
            let ignorar_json: String = fila.get(4)?;
            Ok(PerfilSync {
                id: fila.get(0)?,
                nombre: fila.get(1)?,
                espacio: fila.get(2)?,
                carpeta: fila.get(3)?,
                ruta: None,
                ignorar: serde_json::from_str(&ignorar_json).unwrap_or_default(),
                dispositivo: None,
                creado: None,
                actualizado: fila.get(5)?,
                extra: serde_json::Map::new(),
            })
        })?;
        let mut perfiles = Vec::new();
        for fila in filas {
            perfiles.push(fila?);
        }
        Ok(perfiles)
    }

    pub fn obtener_perfil_local(&self, id: &str) -> Result<Option<PerfilSync>, ErrorCliente> {
        Ok(self
            .listar_perfiles_locales()?
            .into_iter()
            .find(|perfil| perfil.id == id))
    }

    pub fn borrar_perfil_local(&self, id: &str) -> Result<(), ErrorCliente> {
        self.conexion
            .execute("DELETE FROM perfiles_locales WHERE id = ?1", params![id])?;
        self.conexion.execute(
            "DELETE FROM sync_estado WHERE perfil = ?1",
            params![id],
        )?;
        Ok(())
    }
}
