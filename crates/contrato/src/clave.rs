// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! La clave compartida puerta↔app, leída de un archivo (contrato §4.4 y §9).

use std::fmt;
use std::fs;
use std::path::Path;

/// La longitud mínima de una clave compartida (16 bytes, como en el resto de la suite).
pub const LONGITUD_MINIMA_CLAVE: usize = 16;

#[derive(Debug)]
pub struct ErrorClave(pub String);

impl fmt::Display for ErrorClave {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for ErrorClave {}

/// Lee la clave de un archivo: quita los espacios y saltos de los extremos y exige al menos
/// `LONGITUD_MINIMA_CLAVE` bytes.
pub fn leer_clave_de_archivo(ruta: impl AsRef<Path>) -> Result<Vec<u8>, ErrorClave> {
    let ruta = ruta.as_ref();
    let texto = fs::read_to_string(ruta).map_err(|error| {
        ErrorClave(format!(
            "No se puede leer la clave de {}: {error}",
            ruta.display()
        ))
    })?;
    let limpia = texto.trim();
    if limpia.len() < LONGITUD_MINIMA_CLAVE {
        return Err(ErrorClave(format!(
            "La clave de {} es demasiado corta ({} bytes; hacen falta al menos {}).",
            ruta.display(),
            limpia.len(),
            LONGITUD_MINIMA_CLAVE
        )));
    }
    Ok(limpia.as_bytes().to_vec())
}
