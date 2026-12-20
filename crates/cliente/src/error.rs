// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Errores del cliente de Atenea.

use thiserror::Error;

#[derive(Debug, Error)]
pub enum ErrorCliente {
    /// El servidor contestó con un error del contrato (§5).
    #[error("{codigo}: {mensaje} (HTTP {estado})")]
    Http {
        estado: u16,
        codigo: String,
        mensaje: String,
    },
    /// No se pudo hablar con el servidor (red, TLS, plazo agotado).
    #[error("No se ha podido hablar con el servidor: {0}")]
    Red(String),
    /// La respuesta no es lo que se esperaba.
    #[error("Respuesta ilegible del servidor: {0}")]
    Json(String),
    /// Faltan datos o no tienen buena forma.
    #[error("Configuración o datos no válidos: {0}")]
    Config(String),
    /// Error de disco.
    #[error("Error de archivos: {0}")]
    Io(String),
    /// Error de SQLite.
    #[error("Error de la base local: {0}")]
    Sqlite(String),
    /// No hay dispositivo emparejado.
    #[error("No hay ningún dispositivo emparejado: empareja primero con `atenea-sync emparejar` o desde la app.")]
    SinEmparejar,
}

impl ErrorCliente {
    pub fn http(estado: u16, codigo: impl Into<String>, mensaje: impl Into<String>) -> Self {
        Self::Http {
            estado,
            codigo: codigo.into(),
            mensaje: mensaje.into(),
        }
    }

    /// ¿Es un error de «esta ruta todavía no existe»? Sirve para el fallback de espacios y perfiles.
    pub fn es_no_disponible(&self) -> bool {
        match self {
            ErrorCliente::Http { estado, .. } => matches!(estado, 404 | 405 | 501),
            _ => false,
        }
    }

    pub fn es_http(&self, estado_buscado: u16) -> bool {
        matches!(self, ErrorCliente::Http { estado, .. } if *estado == estado_buscado)
    }
}

impl From<reqwest::Error> for ErrorCliente {
    fn from(error: reqwest::Error) -> Self {
        ErrorCliente::Red(error.to_string())
    }
}

impl From<rusqlite::Error> for ErrorCliente {
    fn from(error: rusqlite::Error) -> Self {
        ErrorCliente::Sqlite(error.to_string())
    }
}

impl From<std::io::Error> for ErrorCliente {
    fn from(error: std::io::Error) -> Self {
        ErrorCliente::Io(error.to_string())
    }
}

impl From<serde_json::Error> for ErrorCliente {
    fn from(error: serde_json::Error) -> Self {
        ErrorCliente::Json(error.to_string())
    }
}
