// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Tipos propios del cliente: credencial del dispositivo, peticiones de correo y respuestas de
//! espacios/perfiles con su indicador de disponibilidad.

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use atenea_contrato::{Espacio, ManifiestoEspacio, PerfilSync};

/// La credencial que devuelve el emparejamiento (§4.2). La clave no sale en `Debug`.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Credencial {
    pub dispositivo_id: String,
    pub servidor: String,
    pub nombre: String,
    #[serde(default)]
    pub tipo: String,
    #[serde(default)]
    pub permisos: String,
    #[serde(default)]
    pub sujeto: Option<String>,
    pub clave: String,
    #[serde(default)]
    pub emparejado: Option<String>,
}

impl fmt::Debug for Credencial {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Credencial")
            .field("dispositivo_id", &self.dispositivo_id)
            .field("servidor", &self.servidor)
            .field("nombre", &self.nombre)
            .field("tipo", &self.tipo)
            .field("permisos", &self.permisos)
            .field("sujeto", &self.sujeto)
            .field("clave", &"…")
            .field("emparejado", &self.emparejado)
            .finish()
    }
}

impl Credencial {
    pub fn cliente(&self) -> Result<crate::cliente::Cliente, crate::error::ErrorCliente> {
        crate::cliente::Cliente::nuevo(&self.servidor, Some(&self.clave))
    }
}

/// Lo que se manda a `POST /api/v1/correo/enviar`.
#[derive(Debug, Clone, Serialize, Default)]
pub struct EnviarCorreo {
    pub para: String,
    pub asunto: String,
    #[serde(default)]
    pub texto: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cco: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cuenta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub de: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adjuntos: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub en_respuesta_a: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub referencias: Option<Vec<String>>,
}

/// Lo que se manda a `POST /api/v1/correo/responder`.
#[derive(Debug, Clone, Serialize, Default)]
pub struct ResponderCorreo {
    pub id: String,
    #[serde(default)]
    pub texto: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub para: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asunto: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cuenta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub copia: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub a_todos: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
}

/// Lo que devuelve `archivos_descargar`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DescargaArchivo {
    pub nombre: Option<String>,
    pub tipo: String,
    pub datos: Vec<u8>,
    pub id: Option<String>,
}

/// El resultado de listar espacios, con el fallback limpio de un servidor que aún no tiene `/espacios`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ResultadoEspacios {
    pub disponible: bool,
    #[serde(default)]
    pub espacios: Vec<Espacio>,
    #[serde(default)]
    pub siguiente: Option<String>,
    #[serde(default)]
    pub aviso: Option<String>,
}

/// El resultado de pedir el manifiesto de un espacio.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RespuestaManifiesto {
    pub disponible: bool,
    pub manifiesto: ManifiestoEspacio,
    #[serde(default)]
    pub aviso: Option<String>,
}

/// El resultado de listar los perfiles de sincronización del servidor.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ResultadoPerfiles {
    pub disponible: bool,
    #[serde(default)]
    pub perfiles: Vec<PerfilSync>,
    #[serde(default)]
    pub aviso: Option<String>,
}

/// El resultado de guardar un perfil en el servidor (o de su fallback local).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ResultadoPerfilGuardado {
    pub disponible: bool,
    pub perfil: PerfilSync,
    #[serde(default)]
    pub aviso: Option<String>,
}

/// El estado de la conexión que enseña la app.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct EstadoConexion {
    pub emparejado: bool,
    pub servidor: Option<String>,
    pub dispositivo_id: Option<String>,
    pub nombre: Option<String>,
    pub permisos: Option<String>,
    pub conectado: bool,
    pub quien: Option<atenea_contrato::Quien>,
    pub error: Option<String>,
}

/// Lee un ajuste booleano del perfil que llega como campo extra del contrato de #2
/// (`activo`, `solo_lectura`/`soloLectura`). Devuelve `None` si no se especificó o no es booleano.
pub(crate) fn ajuste_booleano_perfil(perfil: &PerfilSync, claves: &[&str]) -> Option<bool> {
    claves
        .iter()
        .find_map(|clave| perfil.extra.get(*clave).and_then(Value::as_bool))
}

/// Un perfil sin `activo` explícito se considera activo, como en #2.
pub(crate) fn perfil_activo(perfil: &PerfilSync) -> bool {
    ajuste_booleano_perfil(perfil, &["activo"]).unwrap_or(true)
}

/// Un perfil sin `solo_lectura` explícito se considera de lectura y escritura, como en #2.
pub(crate) fn perfil_solo_lectura(perfil: &PerfilSync) -> bool {
    ajuste_booleano_perfil(perfil, &["solo_lectura", "soloLectura"]).unwrap_or(false)
}
