// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! La firma de la puerta hacia las apps (contrato §4.4).
//!
//! La cadena canónica es:
//!
//! ```text
//! <método>\n<ruta con consulta>\n<sujeto>\n<permisos>\n<hora>\n<sha256 del cuerpo>
//! ```
//!
//! y la firma es su HMAC-SHA256 en hex minúscula. La ventana es de 30 s y las firmas aceptadas se
//! recuerdan 60 s para que una petición capturada no se repita (v0.2).

use std::collections::HashMap;
use std::fmt;

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

pub use crate::tipos::{permisos_canonicos, tiene_permiso, valor_permisos, PermisosValor};

/// Cabeceras con las que la puerta dice quién llama.
pub const CABECERA_SUJETO: &str = "x-atenea-sujeto";
pub const CABECERA_PERMISOS: &str = "x-atenea-permisos";
pub const CABECERA_HORA: &str = "x-atenea-hora";
pub const CABECERA_FIRMA: &str = "x-atenea-firma";

/// Margen aceptado entre la hora de la puerta y la de la app (contrato §4.4: 30 s).
pub const VENTANA_FIRMA_MS: i64 = 30_000;

/// Cuánto se acuerda una app de las firmas que ya aceptó: el doble de la ventana.
pub const RETENCION_FIRMAS_MS: i64 = 60_000;

type HmacSha256 = Hmac<Sha256>;

/// Una petición tal y como se firma.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeticionFirmable {
    /// Método HTTP; se firma en mayúsculas.
    pub metodo: String,
    /// Ruta con consulta tal y como la ve la app.
    pub ruta: String,
    /// `sesion:<id>`, `dispositivo:<id>`, `agente:<id>` o `anonimo`.
    pub sujeto: String,
    /// Permisos como cadena o como lista.
    pub permisos: PermisosValor,
    /// Epoch en milisegundos.
    pub hora: i64,
    /// Cuerpo de la petición.
    pub cuerpo: Vec<u8>,
}

impl PeticionFirmable {
    pub fn nueva(
        metodo: impl Into<String>,
        ruta: impl Into<String>,
        sujeto: impl Into<String>,
        permisos: impl Into<PermisosValor>,
        hora: i64,
        cuerpo: impl Into<Vec<u8>>,
    ) -> Self {
        Self {
            metodo: metodo.into(),
            ruta: ruta.into(),
            sujeto: sujeto.into(),
            permisos: permisos.into(),
            hora,
            cuerpo: cuerpo.into(),
        }
    }
}

impl From<&str> for PermisosValor {
    fn from(valor: &str) -> Self {
        PermisosValor::Texto(valor.to_string())
    }
}

impl From<String> for PermisosValor {
    fn from(valor: String) -> Self {
        PermisosValor::Texto(valor)
    }
}

impl From<Vec<String>> for PermisosValor {
    fn from(valor: Vec<String>) -> Self {
        PermisosValor::Lista(valor)
    }
}

impl From<&[&str]> for PermisosValor {
    fn from(valor: &[&str]) -> Self {
        PermisosValor::Lista(valor.iter().map(|p| (*p).to_string()).collect())
    }
}

/// Por qué una firma no vale.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MotivoFirmaInvalida {
    SinFirma,
    FirmaInvalida,
    FueraDePlazo,
    FirmaRepetida,
}

impl MotivoFirmaInvalida {
    pub fn codigo(self) -> &'static str {
        match self {
            MotivoFirmaInvalida::SinFirma => "sin_firma",
            MotivoFirmaInvalida::FirmaInvalida => "firma_invalida",
            MotivoFirmaInvalida::FueraDePlazo => "fuera_de_plazo",
            MotivoFirmaInvalida::FirmaRepetida => "firma_repetida",
        }
    }
}

/// El fallo de una firma, con su código y el mensaje para la respuesta 401.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FirmaInvalida {
    pub codigo: MotivoFirmaInvalida,
    pub mensaje: String,
}

impl FirmaInvalida {
    pub fn nueva(codigo: MotivoFirmaInvalida, mensaje: impl Into<String>) -> Self {
        Self {
            codigo,
            mensaje: mensaje.into(),
        }
    }
}

impl fmt::Display for FirmaInvalida {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.codigo.codigo(), self.mensaje)
    }
}

impl std::error::Error for FirmaInvalida {}

/// Las firmas que una app ya aceptó, para rechazar repeticiones dentro de la ventana.
#[derive(Debug, Clone)]
pub struct FirmasVistas {
    vistas: HashMap<String, i64>,
    retencion_ms: i64,
    maximo: usize,
    ultima_limpieza: i64,
}

impl Default for FirmasVistas {
    fn default() -> Self {
        Self::nueva()
    }
}

impl FirmasVistas {
    pub fn nueva() -> Self {
        Self::con_opciones(RETENCION_FIRMAS_MS, 1000)
    }

    pub fn con_opciones(retencion_ms: i64, maximo: usize) -> Self {
        Self {
            vistas: HashMap::new(),
            retencion_ms,
            maximo: maximo.max(1),
            ultima_limpieza: 0,
        }
    }

    /// ¿Esta firma ya se aceptó hace menos de la retención?
    pub fn repetida(&mut self, firma: &str, ahora_ms: i64) -> bool {
        let Some(vista) = self.vistas.get(firma).copied() else {
            return false;
        };
        if ahora_ms - vista > self.retencion_ms {
            self.vistas.remove(firma);
            return false;
        }
        true
    }

    /// Apunta una firma aceptada; si se llena, se va la más vieja.
    pub fn apuntar(&mut self, firma: &str, ahora_ms: i64) {
        self.limpiar(ahora_ms);
        if !self.vistas.contains_key(firma) && self.vistas.len() >= self.maximo {
            if let Some((mas_vieja, _)) = self
                .vistas
                .iter()
                .min_by_key(|(_, &hora)| hora)
                .map(|(clave, hora)| (clave.clone(), *hora))
            {
                self.vistas.remove(&mas_vieja);
            }
        }
        self.vistas.insert(firma.to_string(), ahora_ms);
    }

    pub fn tamano(&self) -> usize {
        self.vistas.len()
    }

    fn limpiar(&mut self, ahora_ms: i64) {
        if self.vistas.is_empty() {
            return;
        }
        if ahora_ms - self.ultima_limpieza < self.retencion_ms / 6 {
            return;
        }
        self.ultima_limpieza = ahora_ms;
        self.vistas
            .retain(|_, &mut vista| ahora_ms - vista <= self.retencion_ms);
    }
}

/// sha256 del cuerpo en hex minúscula. El cuerpo vacío tiene su propio hash.
pub fn huella_cuerpo(cuerpo: &[u8]) -> String {
    hex::encode(Sha256::digest(cuerpo))
}

/// La cadena canónica que se firma.
pub fn cadena_canonica(peticion: &PeticionFirmable) -> String {
    [
        peticion.metodo.to_uppercase(),
        peticion.ruta.clone(),
        peticion.sujeto.clone(),
        valor_permisos(&peticion.permisos),
        peticion.hora.to_string(),
        huella_cuerpo(&peticion.cuerpo),
    ]
    .join("\n")
}

/// HMAC-SHA256 en hex minúscula de la cadena canónica.
pub fn firmar_peticion(peticion: &PeticionFirmable, clave: &[u8]) -> String {
    let mut mac = HmacSha256::new_from_slice(clave).expect("HMAC acepta cualquier longitud de clave");
    mac.update(cadena_canonica(peticion).as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Opciones de verificación de una firma.
pub struct OpcionesVerificacion<'a> {
    pub ahora_ms: i64,
    pub ventana_ms: i64,
    pub repetidas: Option<&'a mut FirmasVistas>,
}

impl<'a> OpcionesVerificacion<'a> {
    pub fn en(ahora_ms: i64) -> Self {
        Self {
            ahora_ms,
            ventana_ms: VENTANA_FIRMA_MS,
            repetidas: None,
        }
    }

    pub fn con_repetidas(mut self, repetidas: &'a mut FirmasVistas) -> Self {
        self.repetidas = Some(repetidas);
        self
    }

    pub fn con_ventana(mut self, ventana_ms: i64) -> Self {
        self.ventana_ms = ventana_ms;
        self
    }
}

/// Comprueba la firma de una petición recibida: ventana de tiempo, HMAC y, si se pasa memoria de
/// firmas, que no sea una firma ya aceptada.
pub fn verificar_firma(
    peticion: &PeticionFirmable,
    firma: Option<&str>,
    clave: &[u8],
    opciones: OpcionesVerificacion<'_>,
) -> Result<(), FirmaInvalida> {
    let firma = firma.unwrap_or("").trim().to_lowercase();
    if firma.is_empty() {
        return Err(FirmaInvalida::nueva(
            MotivoFirmaInvalida::SinFirma,
            "Falta la cabecera X-Atenea-Firma.",
        ));
    }
    if (opciones.ahora_ms - peticion.hora).abs() > opciones.ventana_ms {
        return Err(FirmaInvalida::nueva(
            MotivoFirmaInvalida::FueraDePlazo,
            format!(
                "La hora de la firma no está dentro de {} s.",
                (opciones.ventana_ms / 1000).max(0)
            ),
        ));
    }
    let bytes_firma = hex::decode(&firma).map_err(|_| {
        FirmaInvalida::nueva(
            MotivoFirmaInvalida::FirmaInvalida,
            "La firma no tiene la forma de un HMAC-SHA256 en hex.",
        )
    })?;
    if firma.len() != 64 || bytes_firma.len() != 32 {
        return Err(FirmaInvalida::nueva(
            MotivoFirmaInvalida::FirmaInvalida,
            "La firma no tiene la forma de un HMAC-SHA256 en hex.",
        ));
    }
    let mut mac = HmacSha256::new_from_slice(clave).expect("HMAC acepta cualquier longitud de clave");
    mac.update(cadena_canonica(peticion).as_bytes());
    mac.verify_slice(&bytes_firma).map_err(|_| {
        FirmaInvalida::nueva(
            MotivoFirmaInvalida::FirmaInvalida,
            "La firma no corresponde a la petición.",
        )
    })?;

    if let Some(repetidas) = opciones.repetidas {
        if repetidas.repetida(&firma, opciones.ahora_ms) {
            return Err(FirmaInvalida::nueva(
                MotivoFirmaInvalida::FirmaRepetida,
                "Esa firma ya se aceptó una vez: esas peticiones no valen dos veces.",
            ));
        }
        repetidas.apuntar(&firma, opciones.ahora_ms);
    }
    Ok(())
}

/// Las cabeceras firmadas, listas para mandar a la app.
pub fn cabeceras_firmadas(peticion: &PeticionFirmable, clave: &[u8]) -> HashMap<String, String> {
    let mut cabeceras = HashMap::new();
    cabeceras.insert("X-Atenea-Sujeto".to_string(), peticion.sujeto.clone());
    cabeceras.insert(
        "X-Atenea-Permisos".to_string(),
        valor_permisos(&peticion.permisos),
    );
    cabeceras.insert("X-Atenea-Hora".to_string(), peticion.hora.to_string());
    cabeceras.insert(
        "X-Atenea-Firma".to_string(),
        firmar_peticion(peticion, clave),
    );
    cabeceras
}

/// Una petición ya leída de las cabeceras HTTP, con su firma aparte.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeticionConFirma {
    pub peticion: PeticionFirmable,
    pub firma: Option<String>,
}

/// Lee las cuatro cabeceras de una petición HTTP (sin importar mayúsculas).
pub fn peticion_desde_cabeceras<'a, I>(
    metodo: &str,
    ruta: &str,
    cabeceras: I,
    cuerpo: Vec<u8>,
) -> PeticionConFirma
where
    I: IntoIterator<Item = (&'a str, &'a str)>,
{
    let mut mapa: HashMap<String, String> = HashMap::new();
    for (nombre, valor) in cabeceras {
        mapa.entry(nombre.to_lowercase()).or_insert_with(|| valor.to_string());
    }
    let leer = |nombre: &str| mapa.get(nombre).cloned().unwrap_or_default();
    let hora_texto = leer(CABECERA_HORA);
    let hora = hora_texto.trim().parse::<i64>().unwrap_or(0);
    PeticionConFirma {
        peticion: PeticionFirmable {
            metodo: metodo.to_string(),
            ruta: ruta.to_string(),
            sujeto: leer(CABECERA_SUJETO),
            permisos: PermisosValor::Texto(leer(CABECERA_PERMISOS)),
            hora,
            cuerpo,
        },
        firma: mapa.get(CABECERA_FIRMA).cloned(),
    }
}
