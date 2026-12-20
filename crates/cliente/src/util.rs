// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Utilidades internas: fechas ISO, hashes, azar y rutas seguras.

use std::fs::File;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use crate::error::ErrorCliente;

/// Epoch en milisegundos.
pub fn ahora_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Fecha ISO 8601 UTC con segundos (`2026-12-01T14:05:00Z`), calculada sin dependencias externas.
pub fn iso_de_ms(ms: i64) -> String {
    let segundos = ms.div_euclid(1000);
    let dias = segundos.div_euclid(86_400);
    let resto = segundos.rem_euclid(86_400);
    let hora = resto / 3600;
    let minuto = (resto % 3600) / 60;
    let segundo = resto % 60;

    // Algoritmo civil_from_days de Howard Hinnant (días desde 1970-01-01).
    let z = dias + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{hora:02}:{minuto:02}:{segundo:02}Z")
}

pub fn ahora_iso() -> String {
    iso_de_ms(ahora_ms())
}

/// sha256 en hex minúscula de unos bytes.
pub fn sha256_hex(datos: &[u8]) -> String {
    hex::encode(Sha256::digest(datos))
}

/// sha256 en hex minúscula de un archivo, leyéndolo por trozos.
pub fn sha256_archivo(ruta: &Path) -> Result<String, ErrorCliente> {
    let mut archivo = File::open(ruta).map_err(|e| ErrorCliente::Io(e.to_string()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let leidos = archivo
            .read(&mut buffer)
            .map_err(|e| ErrorCliente::Io(e.to_string()))?;
        if leidos == 0 {
            break;
        }
        hasher.update(&buffer[..leidos]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Un identificador aleatorio en hex (para `Idempotency-Key`).
pub fn clave_aleatoria() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("el sistema no ha dado bytes aleatorios");
    hex::encode(bytes)
}

/// Normaliza una ruta relativa de sincronización: `/` como separador, sin barra inicial ni final.
pub fn normalizar_ruta_relativa(ruta: &str) -> String {
    let con_barras = ruta.replace('\\', "/");
    let mut segmentos = Vec::new();
    for segmento in con_barras.split('/') {
        let segmento = segmento.trim();
        if segmento.is_empty() || segmento == "." {
            continue;
        }
        segmentos.push(segmento);
    }
    segmentos.join("/")
}

/// Convierte una ruta relativa en una ruta dentro de `raiz`, rechazando `..`, rutas absolutas y
/// caracteres nulos. Sin esto un manifiesto hostil podría escribir fuera de la carpeta local.
pub fn ruta_segura(raiz: &Path, relativa: &str) -> Result<PathBuf, ErrorCliente> {
    let normalizada = normalizar_ruta_relativa(relativa);
    if normalizada.is_empty() {
        return Err(ErrorCliente::Config(
            "La ruta relativa está vacía.".to_string(),
        ));
    }
    if normalizada.contains('\0') {
        return Err(ErrorCliente::Config(
            "La ruta relativa contiene un carácter nulo.".to_string(),
        ));
    }
    let rel_path = Path::new(&normalizada);
    if rel_path.is_absolute() {
        return Err(ErrorCliente::Config(format!(
            "La ruta «{relativa}» es absoluta: no puede salir de la carpeta."
        )));
    }
    for componente in rel_path.components() {
        match componente {
            Component::Normal(_) => {}
            _ => {
                return Err(ErrorCliente::Config(format!(
                    "La ruta «{relativa}» se sale de la carpeta."
                )))
            }
        }
    }
    Ok(raiz.join(rel_path))
}

/// ¿La ruta está dentro de `.git`? (por cualquier tramo que sea `.git`)
pub fn esta_en_git(ruta: &str) -> bool {
    normalizar_ruta_relativa(ruta)
        .split('/')
        .any(|segmento| segmento.eq_ignore_ascii_case(".git"))
}

/// Escribe un archivo de forma atómica: primero en un temporal en la misma carpeta y luego lo
/// renombra, para no dejar un archivo a medias si se corta.
pub fn escribir_atomico(destino: &Path, datos: &[u8]) -> Result<(), ErrorCliente> {
    if let Some(padre) = destino.parent() {
        std::fs::create_dir_all(padre)?;
    }
    let nombre = destino
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("archivo");
    let temporal = destino.with_file_name(format!(
        ".{nombre}.atenea-tmp-{}",
        clave_aleatoria()
    ));
    std::fs::write(&temporal, datos)?;
    match std::fs::rename(&temporal, destino) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = std::fs::remove_file(&temporal);
            Err(ErrorCliente::Io(error.to_string()))
        }
    }
}

/// Escapa un tramo de ruta (un ID, un nombre) para que no pueda cambiar la ruta.
pub fn escapar_segmento(texto: &str) -> String {
    let mut salida = String::new();
    for byte in texto.as_bytes() {
        let c = *byte as char;
        if c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_' | '~') {
            salida.push(c);
        } else {
            salida.push_str(&format!("%{byte:02X}"));
        }
    }
    salida
}

/// Decodifica un `%XX` de una cabecera (para el `filename*`).
pub fn decodificar_porcentaje(texto: &str) -> String {
    let bytes = texto.as_bytes();
    let mut salida = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(a), Some(b)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                salida.push((a * 16 + b) as u8);
                i += 3;
                continue;
            }
        }
        salida.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&salida).into_owned()
}
