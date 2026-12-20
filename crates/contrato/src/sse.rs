// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Los eventos del contrato (§8): `{ tipo, id, fecha, datos }` en Server-Sent Events, con
//! `Last-Event-ID`. Se formatea y se lee igual que en `paquetes/contrato`.

use serde::de::{self, Deserializer};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;

fn deserializar_id<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    struct Visita;
    impl<'de> de::Visitor<'de> for Visita {
        type Value = String;
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("un id como número o como cadena")
        }
        fn visit_str<E: de::Error>(self, v: &str) -> Result<String, E> {
            Ok(v.to_string())
        }
        fn visit_string<E: de::Error>(self, v: String) -> Result<String, E> {
            Ok(v)
        }
        fn visit_i64<E: de::Error>(self, v: i64) -> Result<String, E> {
            Ok(v.to_string())
        }
        fn visit_u64<E: de::Error>(self, v: u64) -> Result<String, E> {
            Ok(v.to_string())
        }
        fn visit_none<E: de::Error>(self) -> Result<String, E> {
            Ok(String::new())
        }
        fn visit_unit<E: de::Error>(self) -> Result<String, E> {
            Ok(String::new())
        }
    }
    deserializer.deserialize_any(Visita)
}

fn serializar_id<S: Serializer>(id: &String, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(id)
}

/// Un evento del contrato (§8).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct EventoSse {
    #[serde(default)]
    pub tipo: String,
    #[serde(
        default,
        deserialize_with = "deserializar_id",
        serialize_with = "serializar_id"
    )]
    pub id: String,
    #[serde(default)]
    pub fecha: String,
    #[serde(default)]
    pub datos: Value,
}

/// Un evento listo para escribir en un flujo SSE.
#[derive(Debug, Clone, PartialEq)]
pub struct EventoAEnviar {
    pub id: Option<String>,
    pub tipo: Option<String>,
    pub datos: Value,
}

impl EventoAEnviar {
    pub fn nuevo(datos: Value) -> Self {
        Self {
            id: None,
            tipo: None,
            datos,
        }
    }
}

/// Convierte un evento en un bloque SSE listo para escribir.
pub fn formatear_evento(evento: &EventoAEnviar) -> String {
    let mut lineas: Vec<String> = Vec::new();
    if let Some(id) = &evento.id {
        lineas.push(format!("id: {id}"));
    }
    if let Some(tipo) = &evento.tipo {
        lineas.push(format!("event: {tipo}"));
    }
    let datos = match &evento.datos {
        Value::String(texto) => texto.clone(),
        otro => serde_json::to_string(otro).unwrap_or_else(|_| "null".to_string()),
    };
    for linea in datos.split('\n') {
        lineas.push(format!("data: {linea}"));
    }
    format!("{}\n\n", lineas.join("\n"))
}

/// Un comentario SSE para mantener viva la conexión sin mandar un evento.
pub fn formatear_latido(texto: &str) -> String {
    let texto = if texto.is_empty() { "latido" } else { texto };
    format!(": {texto}\n\n")
}

/// Lector incremental de SSE, tolerante a trozos cortados y a `\r\n`. Mantiene el último `id`
/// como dice la norma, y devuelve cada evento completo en cuanto llega su línea en blanco.
#[derive(Debug, Clone, Default)]
pub struct LectorEventos {
    pendiente: String,
    id: Option<String>,
    tipo: Option<String>,
    datos: Vec<String>,
}

impl LectorEventos {
    pub fn nuevo() -> Self {
        Self::default()
    }

    /// Alimenta el lector con un trozo (texto o bytes UTF-8) y devuelve los eventos completos.
    pub fn alimentar(&mut self, trozo: &[u8]) -> Vec<EventoSse> {
        let texto = String::from_utf8_lossy(trozo);
        self.alimentar_texto(&texto)
    }

    pub fn alimentar_texto(&mut self, trozo: &str) -> Vec<EventoSse> {
        let mut salida = Vec::new();
        self.pendiente.push_str(trozo);
        self.pendiente = self.pendiente.replace("\r\n", "\n");

        while let Some(corte) = self.pendiente.find('\n') {
            let linea = self.pendiente[..corte].trim_end_matches('\r').to_string();
            self.pendiente = self.pendiente[corte + 1..].to_string();
            if linea.is_empty() {
                if let Some(evento) = self.evento_completo() {
                    salida.push(evento);
                }
                self.datos.clear();
                self.tipo = None;
            } else {
                self.anotar(&linea);
            }
        }
        salida
    }

    fn anotar(&mut self, linea: &str) {
        if linea.starts_with(':') {
            return;
        }
        let (campo, mut valor) = match linea.find(':') {
            Some(pos) => (&linea[..pos], &linea[pos + 1..]),
            None => (linea, ""),
        };
        if let Some(resto) = valor.strip_prefix(' ') {
            valor = resto;
        }
        match campo {
            "id" if !valor.contains('\0') => self.id = Some(valor.to_string()),
            "event" => self.tipo = Some(valor.to_string()),
            "data" => self.datos.push(valor.to_string()),
            _ => {}
        }
    }

    fn evento_completo(&self) -> Option<EventoSse> {
        if self.datos.is_empty() {
            return None;
        }
        let datos_texto = self.datos.join("\n");
        let datos = serde_json::from_str::<Value>(&datos_texto)
            .unwrap_or_else(|_| Value::String(datos_texto.clone()));
        if let Ok(mut evento) = serde_json::from_value::<EventoSse>(datos.clone()) {
            if let Some(id) = &self.id {
                evento.id = id.clone();
            }
            if evento.tipo.is_empty() {
                if let Some(tipo) = &self.tipo {
                    evento.tipo = tipo.clone();
                }
            }
            return Some(evento);
        }
        Some(EventoSse {
            tipo: self.tipo.clone().unwrap_or_else(|| "desconocido".to_string()),
            id: self.id.clone().unwrap_or_default(),
            fecha: String::new(),
            datos: Value::String(datos_texto),
        })
    }
}
