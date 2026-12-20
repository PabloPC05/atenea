// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Tipos `serde` del contrato v0.7: errores, permisos, quién llama, búsqueda, correo, archivos,
//! espacios y perfiles de sincronización. Los campos que el contrato puede omitir van con
//! `#[serde(default)]`, para que un servidor algo más viejo o más nuevo no rompa la lectura.

use std::collections::BTreeSet;
use std::fmt;

use serde::de::{self, Deserializer};
use serde::ser::Serializer;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

// --- Errores -----------------------------------------------------------------------------------------------

/// El detalle de un error del contrato (§5): `{ "codigo", "mensaje" }`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ErrorDetalle {
    #[serde(default)]
    pub codigo: String,
    #[serde(default)]
    pub mensaje: String,
}

/// El sobre de error del contrato: `{ "error": { "codigo", "mensaje" } }`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RespuestaError {
    pub error: ErrorDetalle,
}

/// Alias corto para leer un error del contrato.
pub type ErrorAtenea = ErrorDetalle;

// --- Permisos ----------------------------------------------------------------------------------------------

/// Los permisos del contrato (§4.4), de menor a mayor: `gestionar` incluye `enviar` y `enviar`
/// incluye `leer`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permiso {
    Leer,
    Enviar,
    Gestionar,
}

impl Permiso {
    pub const TODOS: [Permiso; 3] = [Permiso::Leer, Permiso::Enviar, Permiso::Gestionar];

    pub fn como_cadena(self) -> &'static str {
        match self {
            Permiso::Leer => "leer",
            Permiso::Enviar => "enviar",
            Permiso::Gestionar => "gestionar",
        }
    }

    pub fn desde_cadena(texto: &str) -> Option<Permiso> {
        match texto.trim().to_lowercase().as_str() {
            "leer" => Some(Permiso::Leer),
            "enviar" => Some(Permiso::Enviar),
            "gestionar" => Some(Permiso::Gestionar),
            _ => None,
        }
    }
}

impl fmt::Display for Permiso {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.como_cadena())
    }
}

/// Los permisos tal y como llegan en JSON: una cadena separada por comas o una lista.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PermisosValor {
    Texto(String),
    Lista(Vec<String>),
}

impl Serialize for PermisosValor {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            PermisosValor::Texto(texto) => serializer.serialize_str(texto),
            PermisosValor::Lista(lista) => lista.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for PermisosValor {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visita;
        impl<'de> de::Visitor<'de> for Visita {
            type Value = PermisosValor;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("permisos como cadena separada por comas o como lista")
            }

            fn visit_str<E: de::Error>(self, valor: &str) -> Result<Self::Value, E> {
                Ok(PermisosValor::Texto(valor.to_string()))
            }

            fn visit_string<E: de::Error>(self, valor: String) -> Result<Self::Value, E> {
                Ok(PermisosValor::Texto(valor))
            }

            fn visit_seq<A: de::SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut lista = Vec::new();
                while let Some(elemento) = seq.next_element::<String>()? {
                    lista.push(elemento);
                }
                Ok(PermisosValor::Lista(lista))
            }

            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(PermisosValor::Lista(Vec::new()))
            }

            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(PermisosValor::Lista(Vec::new()))
            }
        }
        deserializer.deserialize_any(Visita)
    }
}

/// Los permisos en el orden del contrato (`leer,enviar,gestionar`), expandiendo las jerarquías.
pub fn permisos_canonicos<I, S>(permisos: I) -> String
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut conjunto: BTreeSet<&'static str> = BTreeSet::new();
    for permiso in permisos {
        for trozo in permiso.as_ref().split([',', ' ']) {
            match trozo.trim().to_lowercase().as_str() {
                "gestionar" => {
                    conjunto.insert("leer");
                    conjunto.insert("enviar");
                    conjunto.insert("gestionar");
                }
                "enviar" => {
                    conjunto.insert("leer");
                    conjunto.insert("enviar");
                }
                "leer" => {
                    conjunto.insert("leer");
                }
                _ => {}
            }
        }
    }
    ["leer", "enviar", "gestionar"]
        .into_iter()
        .filter(|p| conjunto.contains(p))
        .collect::<Vec<_>>()
        .join(",")
}

/// El valor de la cabecera `X-Atenea-Permisos`, tal y como se firma.
pub fn valor_permisos(permisos: &PermisosValor) -> String {
    match permisos {
        PermisosValor::Texto(texto) => texto.clone(),
        PermisosValor::Lista(lista) => permisos_canonicos(lista),
    }
}

/// ¿El sujeto y los permisos permiten esta acción?
pub fn tiene_permiso(permisos: &str, necesario: Permiso) -> bool {
    if permisos.is_empty() {
        return false;
    }
    let conjunto = permisos_canonicos([permisos]);
    conjunto.split(',').any(|p| p == necesario.como_cadena())
}

/// Deserializa permisos que pueden venir como cadena o como lista y los normaliza a cadena.
pub fn deserializar_permisos<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<String, D::Error> {
    let valor = PermisosValor::deserialize(deserializer)?;
    Ok(match valor {
        PermisosValor::Texto(texto) => texto,
        PermisosValor::Lista(lista) => permisos_canonicos(lista),
    })
}

fn serializar_permisos<S: Serializer>(permisos: &String, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(permisos)
}

// --- Quién llama -------------------------------------------------------------------------------------------

/// `GET /api/v1/dispositivos/quien` (§4.3): quién es la clave y qué puede hacer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Quien {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub sujeto: String,
    #[serde(default)]
    pub tipo: String,
    #[serde(default)]
    pub nombre: String,
    #[serde(
        default,
        deserialize_with = "deserializar_permisos",
        serialize_with = "serializar_permisos"
    )]
    pub permisos: String,
}

impl Quien {
    pub fn tiene(&self, necesario: Permiso) -> bool {
        tiene_permiso(&self.permisos, necesario)
    }
}

// --- Búsqueda (§7) -----------------------------------------------------------------------------------------

/// Un resultado de búsqueda del contrato (§7).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ElementoBusqueda {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub tipo: String,
    #[serde(default)]
    pub titulo: String,
    #[serde(default)]
    pub resumen: String,
    #[serde(default)]
    pub fecha: Option<String>,
    #[serde(default)]
    pub ruta_web: Option<String>,
    #[serde(default)]
    pub app: Option<String>,
}

/// La respuesta de `GET /api/v1/buscar` o de la búsqueda de una app (§7).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ResultadoBusqueda {
    #[serde(default)]
    pub total: u64,
    #[serde(default)]
    pub resultados: Vec<ElementoBusqueda>,
    #[serde(default)]
    pub siguiente: Option<String>,
    #[serde(default)]
    pub caidas: Vec<String>,
}

// --- Correo ------------------------------------------------------------------------------------------------

/// Una cuenta de correo dada de alta (`GET /api/v1/correo/cuentas`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct CuentaCorreo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub correo: String,
    #[serde(default)]
    pub tipo: Option<String>,
    #[serde(default)]
    pub nombre: Option<String>,
    #[serde(default)]
    pub estado: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub remitentes: Vec<String>,
    #[serde(default)]
    pub carpetas: Vec<String>,
}

/// El sobre de `GET /api/v1/correo/cuentas`: `{ "cuentas": [...] }`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ListaCuentas {
    #[serde(default)]
    pub cuentas: Vec<CuentaCorreo>,
}

/// Una carpeta de correo con sus no leídos.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct CarpetaCorreo {
    #[serde(default)]
    pub ruta: String,
    #[serde(default)]
    pub nombre: String,
    #[serde(default)]
    pub uso: Option<String>,
    #[serde(default)]
    pub no_leidos: Option<u64>,
    #[serde(default)]
    pub total: Option<u64>,
}

/// Las carpetas de una cuenta.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct CarpetasCuenta {
    #[serde(default)]
    pub cuenta: String,
    #[serde(default)]
    pub carpetas: Vec<CarpetaCorreo>,
}

/// La ficha de un adjunto, sin los bytes.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct AdjuntoCorreo {
    #[serde(default)]
    pub indice: u32,
    #[serde(default)]
    pub nombre: String,
    #[serde(default)]
    pub tipo: String,
    #[serde(default)]
    pub tamano: Option<u64>,
    #[serde(default)]
    pub en_linea: bool,
    #[serde(default)]
    pub contenido_id: Option<String>,
}

/// Un correo en la lista (`GET /api/v1/correo/correos`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct CorreoResumen {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub id_c: Option<String>,
    #[serde(default)]
    pub copia: Option<String>,
    #[serde(default)]
    pub cuenta: String,
    #[serde(default)]
    pub fecha: String,
    #[serde(default)]
    pub de: String,
    #[serde(default)]
    pub para: String,
    #[serde(default)]
    pub cc: Option<String>,
    #[serde(default)]
    pub asunto: String,
    #[serde(default)]
    pub extracto: String,
    #[serde(default)]
    pub leido: bool,
    #[serde(default)]
    pub destacado: bool,
    #[serde(default)]
    pub adjuntos: Vec<AdjuntoCorreo>,
    #[serde(default)]
    pub carpetas: Vec<String>,
    #[serde(default)]
    pub hilo: Option<String>,
    #[serde(default)]
    pub mensajes_en_hilo: Option<u32>,
    #[serde(default)]
    pub sin_leer_en_hilo: Option<u32>,
}

/// La respuesta de `GET /api/v1/correo/correos`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ListaCorreos {
    #[serde(default)]
    pub correos: Vec<CorreoResumen>,
    #[serde(default)]
    pub siguiente: Option<String>,
    #[serde(default)]
    pub total: Option<u64>,
    #[serde(default)]
    pub mostrando: Option<u64>,
}

/// Un correo entero (`GET /api/v1/correo/correos/<id>`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Correo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub id_c: Option<String>,
    #[serde(default)]
    pub copia: Option<String>,
    #[serde(default)]
    pub cuenta: String,
    #[serde(default)]
    pub fecha: String,
    #[serde(default)]
    pub de: String,
    #[serde(default)]
    pub para: String,
    #[serde(default)]
    pub cc: Option<String>,
    #[serde(default)]
    pub asunto: String,
    #[serde(default)]
    pub texto: String,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub adjuntos: Vec<AdjuntoCorreo>,
    #[serde(default)]
    pub carpetas: Vec<String>,
    #[serde(default)]
    pub destacado: bool,
    #[serde(default)]
    pub leido: bool,
    #[serde(default)]
    pub mensajes_en_hilo: Option<u32>,
    #[serde(default)]
    pub cita: Option<String>,
}

/// Un error por correo dentro de una acción en lote (`marcar`, `mover`, `etiquetar`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ErrorAccion {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub codigo: Option<String>,
}

/// El resultado de una acción en lote (`{ hechos, errores, pendientes? }`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ResultadoLote {
    #[serde(default)]
    pub hechos: Vec<Value>,
    #[serde(default)]
    pub errores: Vec<ErrorAccion>,
    #[serde(default)]
    pub pendientes: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// El resultado de `enviar`, `responder` o `reenviar`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ResultadoEnvio {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub id_c: Option<String>,
    #[serde(default)]
    pub envio: Option<String>,
    #[serde(default)]
    pub estado: String,
    #[serde(default)]
    pub de: Option<String>,
    #[serde(default)]
    pub para: Vec<String>,
    #[serde(default)]
    pub retiene_hasta: Option<String>,
    #[serde(default)]
    pub deshacer: Option<String>,
    #[serde(default)]
    pub aviso: Option<String>,
    #[serde(default)]
    pub rechazados: Vec<String>,
    #[serde(default)]
    pub reenviar: Option<String>,
    #[serde(default)]
    pub descartar: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

// --- Archivos ----------------------------------------------------------------------------------------------

/// Un elemento de una carpeta de Archivos (`GET /api/v1/archivos/archivos`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ElementoArchivo {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub tipo: String,
    #[serde(default)]
    pub titulo: String,
    #[serde(default)]
    pub ruta: String,
    #[serde(default)]
    pub tamano: Option<u64>,
    #[serde(default)]
    pub fecha: Option<String>,
    #[serde(default)]
    pub ruta_web: Option<String>,
}

/// La respuesta de `GET /api/v1/archivos/archivos`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ListadoArchivos {
    #[serde(default)]
    pub carpeta: String,
    #[serde(default)]
    pub total: Option<u64>,
    #[serde(default)]
    pub truncado: Option<bool>,
    #[serde(default)]
    pub elementos: Vec<ElementoArchivo>,
    #[serde(default)]
    pub siguiente: Option<String>,
}

/// La ficha de un documento de Archivos (`/id`, `/ruta`, `/resolver/<id>`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct DocumentoArchivo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub tipo: Option<String>,
    #[serde(default)]
    pub titulo: String,
    #[serde(default)]
    pub ruta: String,
    #[serde(default)]
    pub tamano: Option<u64>,
    #[serde(default)]
    pub fecha: Option<String>,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub en_papelera: bool,
    #[serde(default)]
    pub ruta_web: Option<String>,
    #[serde(default)]
    pub cita: Option<String>,
}

/// La respuesta de `POST /subir` o del cierre de una subida por trozos.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RespuestaSubida {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub ruta: String,
    #[serde(default)]
    pub tamano: Option<u64>,
    #[serde(default)]
    pub recibidos: Option<u64>,
    #[serde(default)]
    pub bytes: Option<u64>,
    #[serde(default)]
    pub caduca: Option<String>,
    #[serde(default)]
    pub completo: Option<bool>,
}

/// Un enlace para compartir de Archivos.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct EnlaceCompartido {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub tipo: Option<String>,
    #[serde(default)]
    pub documento: Option<String>,
    #[serde(default)]
    pub ruta: Option<String>,
    #[serde(default)]
    pub carpeta: Option<String>,
    #[serde(default)]
    pub nombre: Option<String>,
    #[serde(default)]
    pub creado: Option<String>,
    #[serde(default)]
    pub caduca: Option<String>,
    #[serde(default)]
    pub usos: Option<u64>,
    #[serde(default)]
    pub usos_hechos: Option<u64>,
    #[serde(default)]
    pub vivo: Option<bool>,
    #[serde(default)]
    pub url: Option<String>,
}

/// La lista de enlaces para compartir.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ListaEnlaces {
    #[serde(default)]
    pub total: Option<u64>,
    #[serde(default)]
    pub elementos: Vec<EnlaceCompartido>,
    #[serde(default)]
    pub siguiente: Option<String>,
}

// --- Espacios y sincronización -----------------------------------------------------------------------------

/// Un espacio de Archivos (`GET /api/v1/archivos/espacios`).
///
/// El servidor de espacios está creciendo en paralelo: los campos conocidos se leen tipados y lo
/// que añada queda en `extra`, para no romper nada.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct Espacio {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub nombre: String,
    #[serde(default)]
    pub descripcion: Option<String>,
    #[serde(default)]
    pub ruta: Option<String>,
    #[serde(default)]
    pub propietario: Option<String>,
    #[serde(default)]
    pub rol: Option<String>,
    #[serde(default)]
    pub estado: Option<String>,
    #[serde(default)]
    pub creado: Option<String>,
    #[serde(default)]
    pub actualizado: Option<String>,
    #[serde(default)]
    pub cuota: Option<u64>,
    #[serde(default)]
    pub tamano: Option<u64>,
    #[serde(default, alias = "indexarIds")]
    pub indexar_ids: bool,
    #[serde(default, alias = "soloLectura")]
    pub solo_lectura: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// La respuesta de `GET /api/v1/archivos/espacios`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ListaEspacios {
    #[serde(default)]
    pub total: Option<u64>,
    #[serde(default)]
    pub espacios: Vec<Espacio>,
    #[serde(default)]
    pub siguiente: Option<String>,
}

/// Deserializa un `mtime` que puede llegar como entero (ms) o como flotante (`Number(ns) /
/// 1_000_000` en JS, con decimales); se redondea a milisegundos enteros.
fn deserializar_mtime_opcional<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: Deserializer<'de>,
{
    let valor = Option::<Value>::deserialize(deserializer)?;
    match valor {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(numero)) => {
            if let Some(entero) = numero.as_i64() {
                return Ok(Some(entero));
            }
            if let Some(entero) = numero.as_u64() {
                return Ok(Some(entero.min(i64::MAX as u64) as i64));
            }
            if let Some(flotante) = numero.as_f64() {
                if flotante.is_finite() {
                    return Ok(Some(flotante.round() as i64));
                }
            }
            Err(de::Error::custom(
                "el mtime del manifiesto no es un número válido",
            ))
        }
        Some(Value::String(texto)) => {
            let limpio = texto.trim();
            if let Ok(entero) = limpio.parse::<i64>() {
                return Ok(Some(entero));
            }
            if let Ok(flotante) = limpio.parse::<f64>() {
                if flotante.is_finite() {
                    return Ok(Some(flotante.round() as i64));
                }
            }
            Err(de::Error::custom(
                "el mtime del manifiesto no es un número válido",
            ))
        }
        Some(_) => Err(de::Error::custom(
            "el mtime del manifiesto debe ser un número o null",
        )),
    }
}

/// Un elemento del manifiesto de un espacio.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ElementoManifiesto {
    #[serde(default)]
    pub ruta: String,
    #[serde(default)]
    pub tipo: String,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub tamano: Option<u64>,
    #[serde(default)]
    pub fecha: Option<String>,
    #[serde(
        default,
        alias = "modificadoMs",
        deserialize_with = "deserializar_mtime_opcional"
    )]
    pub mtime: Option<i64>,
    #[serde(default, alias = "huella")]
    pub sha256: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// El manifiesto de un espacio (`GET /api/v1/archivos/espacios/:id/manifiesto`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ManifiestoEspacio {
    #[serde(default)]
    pub espacio: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default, alias = "generadoEn")]
    pub generado: Option<String>,
    #[serde(
        default,
        alias = "entradas",
        alias = "archivos",
        alias = "ficheros"
    )]
    pub elementos: Vec<ElementoManifiesto>,
    #[serde(default)]
    pub siguiente: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Un perfil de sincronización (`/api/v1/archivos/sync/perfiles` o la configuración local).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct PerfilSync {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub nombre: String,
    #[serde(default)]
    pub espacio: String,
    #[serde(default)]
    pub carpeta: String,
    #[serde(default)]
    pub ruta: Option<String>,
    #[serde(default)]
    pub ignorar: Vec<String>,
    #[serde(default)]
    pub dispositivo: Option<String>,
    #[serde(default)]
    pub creado: Option<String>,
    #[serde(default)]
    pub actualizado: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// La lista de perfiles de sincronización.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ListaPerfilesSync {
    #[serde(default)]
    pub total: Option<u64>,
    #[serde(default)]
    pub perfiles: Vec<PerfilSync>,
    #[serde(default)]
    pub siguiente: Option<String>,
}
