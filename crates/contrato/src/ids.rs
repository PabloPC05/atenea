// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! IDs y códigos del contrato (§4.2 y §6): `f_` (8 base32), `c_` (12 base32) y códigos de
//! emparejamiento en base32 de Crockford. El alfabeto es el de Crockford en minúscula, que es
//! el que encaja con los ejemplos del contrato (`f_7k2m9xqa`, `c_3hq8z0v2k1ma`).

use sha2::{Digest, Sha256};

/// Alfabeto base32 de Crockford en minúscula (sin `i`, `l`, `o` ni `u`).
pub const ALFABETO_BASE32: &str = "0123456789abcdefghjkmnpqrstvwxyz";

/// El mismo alfabeto en mayúscula, como se dicta y se lee un código de emparejamiento.
pub const ALFABETO_CROCKFORD_MAYUS: &str = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// Convierte bytes a base32 de Crockford, recortando a `longitud` caracteres si se indica.
pub fn base32_crockford(bytes: &[u8], longitud: Option<usize>) -> String {
    let alfabeto: Vec<char> = ALFABETO_BASE32.chars().collect();
    let mut salida = String::new();
    let mut bits: u32 = 0;
    let mut valor: u32 = 0;

    for &byte in bytes {
        valor = (valor << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let indice = ((valor >> bits) & 0b1_1111) as usize;
            salida.push(alfabeto[indice]);
            if let Some(limite) = longitud {
                if salida.len() >= limite {
                    return salida;
                }
            }
        }
        valor &= if bits == 0 { 0 } else { (1 << bits) - 1 };
    }
    if bits > 0 && longitud.is_none_or(|limite| salida.len() < limite) {
        let indice = ((valor << (5 - bits)) & 0b1_1111) as usize;
        salida.push(alfabeto[indice]);
    }
    match longitud {
        Some(limite) => salida.chars().take(limite).collect(),
        None => salida,
    }
}

fn bytes_azar(n: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; n];
    getrandom::fill(&mut bytes).expect("el sistema no ha dado bytes aleatorios");
    bytes
}

/// Un ID de documento nuevo: `f_` y 8 caracteres base32.
pub fn generar_id_documento() -> String {
    format!("f_{}", base32_crockford(&bytes_azar(8), Some(8)))
}

/// Como [`generar_id_documento`], con los bytes de azar que se le pasan (para pruebas).
pub fn generar_id_documento_con(bytes: &[u8]) -> String {
    format!("f_{}", base32_crockford(bytes, Some(8)))
}

/// ¿Tiene la forma de un ID de documento del contrato? `f_` + 8 del alfabeto.
pub fn es_id_documento(valor: &str) -> bool {
    let Some(resto) = valor.strip_prefix("f_") else {
        return false;
    };
    resto.len() == 8 && resto.chars().all(|c| ALFABETO_BASE32.contains(c))
}

/// ¿Tiene la forma de un ID de correo del contrato? `c_` + 12 del alfabeto.
pub fn es_id_correo(valor: &str) -> bool {
    let Some(resto) = valor.strip_prefix("c_") else {
        return false;
    };
    resto.len() == 12 && resto.chars().all(|c| ALFABETO_BASE32.contains(c))
}

/// ¿Es un ID del contrato, de documento o de correo?
pub fn es_id(valor: &str) -> bool {
    es_id_documento(valor) || es_id_correo(valor)
}

/// ¿Tiene la forma del id de una nota (contrato §6, v0.5)? El id de una nota es su ruta en la
/// memoria: segmentos separados por `/`, sin `..` ni `.`, sin `\` ni `%` y con extensión en el
/// último segmento.
pub fn es_id_de_nota(valor: &str) -> bool {
    if valor.is_empty() || valor.len() > 1024 {
        return false;
    }
    if valor.starts_with('/') || valor.contains('\\') || valor.contains('%') {
        return false;
    }
    let segmentos: Vec<&str> = valor.split('/').collect();
    if segmentos
        .iter()
        .any(|segmento| segmento.is_empty() || *segmento == "." || *segmento == "..")
    {
        return false;
    }
    let Some(ultimo) = segmentos.last() else {
        return false;
    };
    let Some((base, extension)) = ultimo.rsplit_once('.') else {
        return false;
    };
    !base.is_empty()
        && !extension.is_empty()
        && extension.len() <= 8
        && extension
            .chars()
            .all(|c| c.is_ascii_alphanumeric())
        && !ultimo.starts_with('.')
}

/// Normaliza un `Message-ID`: sin espacios, sin los ángulos de fuera y en minúsculas.
pub fn normalizar_message_id(message_id: &str) -> String {
    let sin_espacios: String = message_id
        .trim()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    sin_espacios
        .trim_start_matches('<')
        .trim_end_matches('>')
        .to_lowercase()
}

/// Lo que hace falta para derivar el `c_` de un correo (§6).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemillaCorreo {
    pub message_id: Option<String>,
    pub cuenta: String,
    pub fecha: String,
    pub remitente: String,
}

impl SemillaCorreo {
    pub fn nueva(
        message_id: Option<impl Into<String>>,
        cuenta: impl Into<String>,
        fecha: impl Into<String>,
        remitente: impl Into<String>,
    ) -> Self {
        Self {
            message_id: message_id.map(Into::into),
            cuenta: cuenta.into(),
            fecha: fecha.into(),
            remitente: remitente.into(),
        }
    }
}

/// El ID de un correo: `c_` y 12 caracteres derivados del `Message-ID` normalizado o, si no lo
/// hay, de cuenta + fecha + remitente.
pub fn generar_id_correo(semilla: &SemillaCorreo) -> String {
    let normalizado = normalizar_message_id(semilla.message_id.as_deref().unwrap_or(""));
    let material = if !normalizado.is_empty() {
        format!("message-id:{normalizado}")
    } else {
        format!(
            "sin-message-id:{}|{}|{}",
            semilla.cuenta.trim().to_lowercase(),
            semilla.fecha.trim(),
            semilla.remitente.trim().to_lowercase()
        )
    };
    let digest = Sha256::digest(material.as_bytes());
    format!("c_{}", base32_crockford(&digest, Some(12)))
}

/// Normaliza un código de emparejamiento (§4.2): mayúsculas, `I`/`L` → `1`, `O` → `0`, sin
/// espacios ni guiones. Devuelve `None` si no quedan exactamente 8 símbolos del alfabeto.
pub fn normalizar_codigo_emparejamiento(texto: &str) -> Option<String> {
    let mut limpio = String::new();
    for caracter in texto.chars() {
        if caracter.is_whitespace() || caracter == '-' {
            continue;
        }
        let mayuscula = caracter.to_ascii_uppercase();
        let normal = match mayuscula {
            'I' | 'L' => '1',
            'O' => '0',
            otro => otro,
        };
        if !ALFABETO_CROCKFORD_MAYUS.contains(normal) {
            return None;
        }
        limpio.push(normal);
    }
    if limpio.len() == 8 {
        Some(limpio)
    } else {
        None
    }
}

/// ¿Es un código de emparejamiento del contrato, escrito como sea?
pub fn es_codigo_emparejamiento(texto: &str) -> bool {
    normalizar_codigo_emparejamiento(texto).is_some()
}

/// El código normalizado con un guion en medio (`ABCD-2345`), para leerlo o enseñarlo.
pub fn codigo_emparejamiento_legible(texto: &str) -> Option<String> {
    let codigo = normalizar_codigo_emparejamiento(texto)?;
    Some(format!("{}-{}", &codigo[..4], &codigo[4..]))
}
