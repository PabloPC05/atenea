// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Las citas del contrato (§6): lo que las apps escriben para nombrar un documento, un correo o
//! una nota de la memoria.

use std::fmt;

/// Fallo al construir una cita (por ejemplo, una fecha que no se entiende).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ErrorCita(pub String);

impl fmt::Display for ErrorCita {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for ErrorCita {}

/// El día (`YYYY-MM-DD`) de una fecha ISO; si ya empieza por un día, se devuelve tal cual.
pub fn dia_de_fecha(fecha: &str) -> Result<String, ErrorCita> {
    let recortada = fecha.trim();
    let bytes = recortada.as_bytes();
    if bytes.len() >= 10
        && bytes[0..4].iter().all(u8::is_ascii_digit)
        && bytes[4] == b'-'
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[7] == b'-'
        && bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return Ok(recortada[..10].to_string());
    }
    Err(ErrorCita(format!(
        "Fecha no válida para una cita: {fecha}"
    )))
}

/// `[doc: f_7k2m9xqa · Carpeta/archivo.pdf]`
pub fn citar_documento(id: &str, ruta: &str) -> String {
    format!("[doc: {id} · {}]", ruta.trim_start_matches('/'))
}

/// `[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Asunto»]`
pub fn citar_correo(id: &str, fecha: &str, asunto: &str) -> Result<String, ErrorCita> {
    let dia = dia_de_fecha(fecha)?;
    let asunto_limpio = asunto.split_whitespace().collect::<Vec<_>>().join(" ");
    Ok(format!("[correo: {id} · {dia} · «{asunto_limpio}»]"))
}

/// `[[nombre-de-la-nota]]`: el nombre del archivo, sin carpetas ni `.md`.
pub fn citar_nota(ruta: &str) -> String {
    let limpia = ruta.trim().trim_start_matches('/');
    let nombre = limpia.rsplit('/').next().unwrap_or(limpia);
    let sin_md = nombre
        .strip_suffix(".md")
        .or_else(|| nombre.strip_suffix(".MD"))
        .unwrap_or(nombre);
    format!("[[{sin_md}]]")
}
