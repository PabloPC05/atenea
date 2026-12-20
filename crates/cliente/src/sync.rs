// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Motores de sincronización selectiva: patrones de exclusión (`.stignore`/glob), instantáneas
//! local y remota, planificador de diff bidireccional y ejecutor real contra el cliente HTTP.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use atenea_contrato::{ElementoManifiesto, ManifiestoEspacio, PerfilSync};

use crate::cache::EstadoRuta;
use crate::cliente::Cliente;
use crate::error::ErrorCliente;
use crate::tipos::{perfil_activo, perfil_solo_lectura};
use crate::util::{
    ahora_iso, ahora_ms, escribir_atomico, esta_en_git, normalizar_ruta_relativa,
    ruta_segura, sha256_archivo, sha256_hex,
};

// --- Patrones de exclusión ---------------------------------------------------------------------------------

/// Evaluador de patrones `ignorar` al estilo `.stignore`/glob, sin distinguir mayúsculas de
/// minúsculas. Soporta:
/// - nombres sueltos (`node_modules`, `target`, `.venv`, `*.log`): cualquier tramo de la ruta que
///   coincida y todo lo que cuelgue de él;
/// - patrones con `/` anclados si empiezan por `/`, o en cualquier profundidad si no;
/// - `/*/subcarpeta/*`: ignora el interior de `subcarpeta` (a cualquier profundidad bajo un primer
///   nivel si está anclado) pero **preserva la carpeta padre**, que no se marca como ignorada;
/// - `*` dentro de un tramo y `**` para cruzar tramos; `#` o `//` al principio es comentario.
#[derive(Debug, Clone, Default)]
pub struct EvaluadorIgnorar {
    patrones: Vec<PatronIgnorar>,
}

#[derive(Debug, Clone)]
struct PatronIgnorar {
    segmentos: Vec<String>,
    anclado: bool,
    contenido_solamente: bool,
    sin_barra: bool,
}

impl EvaluadorIgnorar {
    pub fn nuevo<I, S>(patrones: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let mut salida = Vec::new();
        for bloque in patrones {
            for linea in bloque.as_ref().lines() {
                if let Some(patron) = PatronIgnorar::nuevo(linea) {
                    salida.push(patron);
                }
            }
        }
        Self { patrones: salida }
    }

    pub fn desde_texto(texto: &str) -> Self {
        Self::nuevo([texto])
    }

    pub fn cuantos(&self) -> usize {
        self.patrones.len()
    }

    /// ¿Esta ruta relativa (archivo o carpeta) cae en un patrón de exclusión?
    pub fn ignorar(&self, ruta: &str) -> bool {
        let normal = normalizar_ruta_relativa(ruta).to_lowercase();
        if normal.is_empty() {
            return false;
        }
        let segmentos: Vec<&str> = normal.split('/').collect();
        self.patrones.iter().any(|patron| patron.coincide(&segmentos))
    }
}

impl PatronIgnorar {
    fn nuevo(linea: &str) -> Option<Self> {
        let recortada = linea.trim();
        if recortada.is_empty() || recortada.starts_with('#') || recortada.starts_with("//") {
            return None;
        }
        let mut texto = recortada.replace('\\', "/").to_lowercase();
        while let Some(resto) = texto.strip_prefix("./") {
            texto = resto.to_string();
        }
        let anclado = texto.starts_with('/');
        if anclado {
            texto = texto.trim_start_matches('/').to_string();
        }
        while texto.ends_with('/') {
            texto.pop();
        }
        let contenido_solamente = texto.ends_with("/*");
        if contenido_solamente {
            texto.truncate(texto.len() - 2);
        }
        let sin_barra = !anclado && !texto.contains('/');
        let segmentos: Vec<String> = if texto.is_empty() {
            Vec::new()
        } else {
            texto
                .split('/')
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        };
        if texto.is_empty() && !contenido_solamente {
            return None;
        }
        Some(Self {
            segmentos,
            anclado,
            contenido_solamente,
            sin_barra,
        })
    }

    fn coincide(&self, ruta: &[&str]) -> bool {
        if self.sin_barra {
            if self.segmentos.is_empty() {
                return self.contenido_solamente && ruta.len() > 1;
            }
            if self.contenido_solamente {
                // `foo/*`: contiene al menos un tramo `foo` que no es el último (la carpeta en sí no se ignora).
                let patron = &self.segmentos[0];
                return ruta
                    .iter()
                    .enumerate()
                    .any(|(i, seg)| i + 1 < ruta.len() && coincide_segmento(patron, seg));
            }
            return ruta
                .iter()
                .any(|seg| coincide_segmento(&self.segmentos[0], seg));
        }

        if self.contenido_solamente {
            // El interior de la carpeta que case, sin incluir la carpeta padre.
            if self.anclado {
                let mut largo = self.segmentos.len();
                if self.segmentos.iter().any(|s| s == "**") {
                    largo = 0;
                }
                if largo > 0 {
                    return ruta.len() > largo
                        && coincide_segmentos(&self.segmentos, &ruta[..largo]);
                }
                for corte in 0..ruta.len() {
                    if coincide_segmentos(&self.segmentos, &ruta[..corte]) && corte < ruta.len() {
                        return true;
                    }
                }
                return false;
            }
            for inicio in 0..ruta.len() {
                for fin in (inicio + 1)..ruta.len() {
                    if coincide_segmentos(&self.segmentos, &ruta[inicio..fin]) {
                        return true;
                    }
                }
            }
            return false;
        }

        if self.anclado {
            // Patrón con `/` anclado a la raíz: vale la ruta o una carpeta de la que cuelga.
            return (1..=ruta.len()).any(|fin| coincide_segmentos(&self.segmentos, &ruta[..fin]));
        }
        // Patrón con `/` sin anclar: vale en cualquier profundidad y lo que cuelgue de él.
        for inicio in 0..ruta.len() {
            for fin in (inicio + 1)..=ruta.len() {
                if coincide_segmentos(&self.segmentos, &ruta[inicio..fin]) {
                    return true;
                }
            }
        }
        false
    }
}

fn coincide_segmento(patron: &str, texto: &str) -> bool {
    let p: Vec<char> = patron.chars().collect();
    let t: Vec<char> = texto.chars().collect();
    let mut dp = vec![vec![false; t.len() + 1]; p.len() + 1];
    dp[0][0] = true;
    for i in 0..p.len() {
        if p[i] == '*' {
            dp[i + 1][0] = dp[i][0];
        }
    }
    for i in 0..p.len() {
        for j in 0..t.len() {
            dp[i + 1][j + 1] = match p[i] {
                '*' => dp[i][j + 1] || dp[i + 1][j],
                '?' => dp[i][j],
                c => dp[i][j] && c == t[j],
            };
        }
    }
    dp[p.len()][t.len()]
}

fn coincide_segmentos(patron: &[String], ruta: &[&str]) -> bool {
    match patron.first().map(String::as_str) {
        None => ruta.is_empty(),
        Some("**") => (0..=ruta.len()).any(|i| coincide_segmentos(&patron[1..], &ruta[i..])),
        Some(seg) => {
            !ruta.is_empty()
                && coincide_segmento(seg, ruta[0])
                && coincide_segmentos(&patron[1..], &ruta[1..])
        }
    }
}

fn es_copia_de_conflicto(ruta: &str) -> bool {
    normalizar_ruta_relativa(ruta)
        .split('/')
        .any(|segmento| segmento.contains(".sync-conflict-"))
}

fn es_metadato_del_servidor(ruta: &str) -> bool {
    normalizar_ruta_relativa(ruta)
        .split('/')
        .any(|segmento| segmento == ".atenea")
}

fn tiene_componente_oculto(ruta: &str) -> bool {
    normalizar_ruta_relativa(ruta)
        .split('/')
        .any(|segmento| segmento.starts_with('.'))
}

fn es_temporal(ruta: &str) -> bool {
    normalizar_ruta_relativa(ruta)
        .split('/')
        .any(|segmento| segmento.contains(".atenea-tmp-"))
}

// --- Instantáneas ------------------------------------------------------------------------------------------

/// Un archivo local visto para sincronizar.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EntradaLocal {
    pub ruta: String,
    pub tamano: u64,
    pub mtime_ms: i64,
    pub sha256: String,
}

/// Lo que hay en la carpeta local (sin lo ignorado).
#[derive(Debug, Clone, Default)]
pub struct InstantaneaLocal {
    pub archivos: BTreeMap<String, EntradaLocal>,
    pub carpetas: BTreeSet<String>,
    pub ignorados: usize,
}

/// Lo que dice el manifiesto remoto (sin lo ignorado).
#[derive(Debug, Clone, Default)]
pub struct InstantaneaRemota {
    pub archivos: BTreeMap<String, ElementoManifiesto>,
    pub carpetas: BTreeSet<String>,
}

/// Recorre la carpeta local y calcula tamaño, mtime y sha256 de cada archivo no ignorado.
pub fn escanear_local(
    raiz: &Path,
    evaluador: &EvaluadorIgnorar,
) -> Result<InstantaneaLocal, ErrorCliente> {
    let mut instantanea = InstantaneaLocal::default();
    if !raiz.exists() {
        return Ok(instantanea);
    }
    if !raiz.is_dir() {
        return Err(ErrorCliente::Config(format!(
            "La carpeta local {} no es una carpeta.",
            raiz.display()
        )));
    }
    recorrer_local(raiz, raiz, "", evaluador, &mut instantanea)?;
    Ok(instantanea)
}

fn recorrer_local(
    raiz: &Path,
    actual: &Path,
    relativa: &str,
    evaluador: &EvaluadorIgnorar,
    instantanea: &mut InstantaneaLocal,
) -> Result<(), ErrorCliente> {
    let mut entradas: Vec<_> = fs::read_dir(actual)?
        .filter_map(Result::ok)
        .collect();
    entradas.sort_by_key(|e| e.file_name());
    for entrada in entradas {
        let nombre = entrada.file_name().to_string_lossy().to_string();
        let rel = if relativa.is_empty() {
            nombre.clone()
        } else {
            format!("{relativa}/{nombre}")
        };
        if tiene_componente_oculto(&rel) {
            continue;
        }
        let ruta_disco = raiz.join(&rel);
        let metadatos = match fs::symlink_metadata(&ruta_disco) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if metadatos.file_type().is_symlink() {
            continue;
        }
        if es_metadato_del_servidor(&rel) || es_temporal(&rel) || es_copia_de_conflicto(&rel) {
            continue;
        }
        if evaluador.ignorar(&rel) {
            instantanea.ignorados += 1;
            continue;
        }
        if metadatos.is_dir() {
            instantanea.carpetas.insert(rel.clone());
            recorrer_local(raiz, &ruta_disco, &rel, evaluador, instantanea)?;
        } else if metadatos.is_file() {
            let sha256 = sha256_archivo(&ruta_disco)?;
            let mtime_ms = metadatos
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            instantanea.archivos.insert(
                rel.clone(),
                EntradaLocal {
                    ruta: rel,
                    tamano: metadatos.len(),
                    mtime_ms,
                    sha256,
                },
            );
        }
    }
    Ok(())
}

/// Convierte un manifiesto en la instantánea remota que ve el planificador.
pub fn instantanea_remota(
    manifiesto: &ManifiestoEspacio,
    evaluador: &EvaluadorIgnorar,
) -> InstantaneaRemota {
    let mut instantanea = InstantaneaRemota::default();
    for elemento in &manifiesto.elementos {
        let ruta = normalizar_ruta_relativa(&elemento.ruta);
        if ruta.is_empty()
            || tiene_componente_oculto(&ruta)
            || es_metadato_del_servidor(&ruta)
            || es_copia_de_conflicto(&ruta)
            || evaluador.ignorar(&ruta)
        {
            continue;
        }
        let es_carpeta = elemento.tipo.eq_ignore_ascii_case("carpeta")
            || elemento.tipo.eq_ignore_ascii_case("directorio")
            || elemento.ruta.ends_with('/');
        if es_carpeta {
            instantanea.carpetas.insert(ruta);
        } else {
            let mut limpio = elemento.clone();
            limpio.ruta = ruta.clone();
            instantanea.archivos.insert(ruta, limpio);
        }
    }
    instantanea
}

/// La huella de un elemento remoto: su `huella`/sha256 si lo trae o, si no, tamaño y fecha.
///
/// Si la huella es un SHA-256 hex de 64 caracteres se normaliza con prefijo `sha256:`; si es
/// opaca (como `"123-1734432000123450000"`, que manda el servidor de espacios) se usa tal cual.
pub fn huella_remota(elemento: &ElementoManifiesto) -> String {
    if let Some(huella) = &elemento.sha256 {
        let limpia = huella.trim();
        if !limpia.is_empty() {
            if limpia.len() == 64 && limpia.bytes().all(|b| b.is_ascii_hexdigit()) {
                return format!("sha256:{}", limpia.to_ascii_lowercase());
            }
            return limpia.to_string();
        }
    }
    if let Some(mtime) = elemento.mtime {
        return format!("meta:{}:{}", elemento.tamano.unwrap_or(0), mtime);
    }
    if let Some(fecha) = &elemento.fecha {
        return format!("meta:{}:{}", elemento.tamano.unwrap_or(0), fecha);
    }
    format!(
        "meta:{}:{}",
        elemento.tamano.unwrap_or(0),
        elemento.id.clone().unwrap_or_default()
    )
}

// --- Planificador ------------------------------------------------------------------------------------------

/// Una acción del plan de sincronización.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "tipo", rename_all = "snake_case")]
pub enum AccionSync {
    Descargar {
        ruta: String,
        #[serde(default)]
        id: Option<String>,
        huella_remota: String,
        #[serde(default)]
        tamano: Option<u64>,
        motivo: String,
    },
    Subir {
        ruta: String,
        tamano: u64,
        sha256: String,
        motivo: String,
    },
    Conflicto {
        ruta: String,
        motivo: String,
        en_git: bool,
        huella_remota: String,
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        tamano: Option<u64>,
    },
    CrearCarpetaLocal {
        ruta: String,
    },
    CrearCarpetaRemota {
        ruta: String,
    },
}

impl AccionSync {
    pub fn ruta(&self) -> &str {
        match self {
            AccionSync::Descargar { ruta, .. }
            | AccionSync::Subir { ruta, .. }
            | AccionSync::Conflicto { ruta, .. }
            | AccionSync::CrearCarpetaLocal { ruta }
            | AccionSync::CrearCarpetaRemota { ruta } => ruta,
        }
    }

    pub fn nombre(&self) -> &'static str {
        match self {
            AccionSync::Descargar { .. } => "descargar",
            AccionSync::Subir { .. } => "subir",
            AccionSync::Conflicto { .. } => "conflicto",
            AccionSync::CrearCarpetaLocal { .. } => "crear_carpeta_local",
            AccionSync::CrearCarpetaRemota { .. } => "crear_carpeta_remota",
        }
    }
}

/// Un archivo que ya está igual en los dos lados y solo hay que apuntar en el estado.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Vinculo {
    pub ruta: String,
    pub huella_remota: String,
    #[serde(default)]
    pub id_remoto: Option<String>,
    pub mtime_local: i64,
    pub tamano_local: u64,
    pub sha256_local: String,
}

/// El plan de una pasada de sincronización.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlanSync {
    pub disponible: bool,
    pub acciones: Vec<AccionSync>,
    pub conflictos: usize,
    pub conflictos_en_git: usize,
    pub ignorados: usize,
    pub avisos: Vec<String>,
    #[serde(skip)]
    pub vinculos: Vec<Vinculo>,
    #[serde(skip)]
    pub olvidar: Vec<String>,
}

impl Default for PlanSync {
    fn default() -> Self {
        Self {
            disponible: true,
            acciones: Vec::new(),
            conflictos: 0,
            conflictos_en_git: 0,
            ignorados: 0,
            avisos: Vec::new(),
            vinculos: Vec::new(),
            olvidar: Vec::new(),
        }
    }
}

fn local_cambiado(estado: &EstadoRuta, local: &EntradaLocal) -> bool {
    match &estado.sha256_local {
        Some(sha) => !sha.eq_ignore_ascii_case(&local.sha256),
        None => {
            estado.tamano_local != Some(local.tamano)
                || estado.mtime_local != Some(local.mtime_ms)
        }
    }
}

fn rutas_padre(ruta: &str) -> Vec<String> {
    let segmentos: Vec<&str> = ruta.split('/').collect();
    let mut salida = Vec::new();
    for i in 1..segmentos.len() {
        salida.push(segmentos[..i].join("/"));
    }
    salida
}

/// Calcula el diff bidireccional entre la instantánea local, el manifiesto remoto y el estado de
/// la última sincronización. Si los dos lados cambiaron desde el estado, propone un conflicto.
pub fn planificar(
    local: &InstantaneaLocal,
    remota: &InstantaneaRemota,
    estado: &HashMap<String, EstadoRuta>,
) -> PlanSync {
    let mut plan = PlanSync {
        ignorados: local.ignorados,
        ..PlanSync::default()
    };

    let mut rutas: BTreeSet<String> = BTreeSet::new();
    rutas.extend(local.archivos.keys().cloned());
    rutas.extend(remota.archivos.keys().cloned());

    for ruta in rutas {
        let local_archivo = local.archivos.get(&ruta);
        let remoto_archivo = remota.archivos.get(&ruta);
        let previo = estado.get(&ruta);
        let en_git = esta_en_git(&ruta);

        match (local_archivo, remoto_archivo) {
            (Some(local), Some(remoto)) => {
                let huella = huella_remota(remoto);
                match previo {
                    None => {
                        let igual = remoto
                            .sha256
                            .as_deref()
                            .map(|sha| sha.trim().eq_ignore_ascii_case(&local.sha256))
                            .unwrap_or(false);
                        if igual {
                            plan.vinculos.push(Vinculo {
                                ruta: ruta.clone(),
                                huella_remota: huella,
                                id_remoto: remoto.id.clone(),
                                mtime_local: local.mtime_ms,
                                tamano_local: local.tamano,
                                sha256_local: local.sha256.clone(),
                            });
                        } else {
                            plan.acciones.push(AccionSync::Conflicto {
                                ruta: ruta.clone(),
                                motivo: "ambos lados tienen el archivo y no hay estado previo".to_string(),
                                en_git,
                                huella_remota: huella,
                                id: remoto.id.clone(),
                                tamano: remoto.tamano.or(Some(local.tamano)),
                            });
                        }
                    }
                    Some(previo) => {
                        let remoto_cambio = previo.huella_remota.as_deref() != Some(huella.as_str());
                        let local_cambio = local_cambiado(previo, local);
                        match (remoto_cambio, local_cambio) {
                            (true, true) => {
                                plan.acciones.push(AccionSync::Conflicto {
                                    ruta: ruta.clone(),
                                    motivo: "cambió en los dos lados desde la última sincronización"
                                        .to_string(),
                                    en_git,
                                    huella_remota: huella,
                                    id: remoto.id.clone(),
                                    tamano: remoto.tamano.or(Some(local.tamano)),
                                });
                            }
                            (true, false) => {
                                plan.acciones.push(AccionSync::Descargar {
                                    ruta: ruta.clone(),
                                    id: remoto.id.clone(),
                                    huella_remota: huella,
                                    tamano: remoto.tamano,
                                    motivo: "cambió en el servidor".to_string(),
                                });
                            }
                            (false, true) => {
                                plan.acciones.push(AccionSync::Subir {
                                    ruta: ruta.clone(),
                                    tamano: local.tamano,
                                    sha256: local.sha256.clone(),
                                    motivo: "cambió en local".to_string(),
                                });
                            }
                            (false, false) => {}
                        }
                    }
                }
            }
            (Some(local), None) => {
                plan.acciones.push(AccionSync::Subir {
                    ruta: ruta.clone(),
                    tamano: local.tamano,
                    sha256: local.sha256.clone(),
                    motivo: if previo.is_some() {
                        "solo está en local (vuelve al servidor)".to_string()
                    } else {
                        "nuevo en local".to_string()
                    },
                });
            }
            (None, Some(remoto)) => {
                plan.acciones.push(AccionSync::Descargar {
                    ruta: ruta.clone(),
                    id: remoto.id.clone(),
                    huella_remota: huella_remota(remoto),
                    tamano: remoto.tamano,
                    motivo: if previo.is_some() {
                        "falta en local (se recupera del servidor)".to_string()
                    } else {
                        "nuevo en el servidor".to_string()
                    },
                });
            }
            (None, None) => {}
        }
    }

    // Carpetas: las locales que no están en el servidor se crean allí (así se preserva la carpeta
    // padre de `/*/subcarpeta/*` aunque su interior se ignore), y al revés.
    let mut dirs_locales = local.carpetas.clone();
    for ruta in local.archivos.keys() {
        dirs_locales.extend(rutas_padre(ruta));
    }
    let mut dirs_remotas = remota.carpetas.clone();
    for ruta in remota.archivos.keys() {
        dirs_remotas.extend(rutas_padre(ruta));
    }
    for carpeta in dirs_locales.difference(&dirs_remotas) {
        plan.acciones.push(AccionSync::CrearCarpetaRemota {
            ruta: carpeta.clone(),
        });
    }
    for carpeta in dirs_remotas.difference(&dirs_locales) {
        if !local.carpetas.contains(carpeta) {
            plan.acciones.push(AccionSync::CrearCarpetaLocal {
                ruta: carpeta.clone(),
            });
        }
    }

    plan.acciones.sort_by(|a, b| {
        let prioridad = |accion: &AccionSync| match accion {
            AccionSync::CrearCarpetaLocal { .. } => 0,
            AccionSync::CrearCarpetaRemota { .. } => 1,
            AccionSync::Descargar { .. } => 2,
            AccionSync::Subir { .. } => 3,
            AccionSync::Conflicto { .. } => 4,
        };
        (prioridad(a), a.ruta().to_string()).cmp(&(prioridad(b), b.ruta().to_string()))
    });

    for accion in &plan.acciones {
        if let AccionSync::Conflicto { ruta, en_git, .. } = accion {
            plan.conflictos += 1;
            if *en_git {
                plan.conflictos_en_git += 1;
                plan.avisos.push(format!(
                    "Conflicto dentro de .git en «{ruta}»: se guardará copia de conflicto sin destruir datos."
                ));
            }
        }
    }

    plan.olvidar = estado
        .keys()
        .filter(|ruta| !local.archivos.contains_key(*ruta) && !remota.archivos.contains_key(*ruta))
        .cloned()
        .collect();
    plan.olvidar.sort();
    plan
}

// --- Ejecutor ----------------------------------------------------------------------------------------------

/// El resultado de una acción ejecutada (o simulada).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ResultadoAccionSync {
    pub ruta: String,
    pub accion: String,
    /// `hecha`, `simulada` o `error`.
    pub estado: String,
    #[serde(default)]
    pub detalle: Option<String>,
}

/// Un conflicto resuelto: se dejó el servidor en la ruta y la copia local en `copia`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ConflictoResuelto {
    pub ruta: String,
    #[serde(default)]
    pub copia: Option<String>,
    pub en_git: bool,
    pub motivo: String,
}

/// Lo que ha pasado al ejecutar un plan (sin los estados internos).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct EjecucionSync {
    pub simulado: bool,
    pub acciones: Vec<ResultadoAccionSync>,
    pub descargados: usize,
    pub subidos: usize,
    pub conflictos: Vec<ConflictoResuelto>,
    pub errores: Vec<String>,
    pub avisos: Vec<String>,
}

/// La ejecución más los cambios de estado que el llamador debe guardar en SQLite.
#[derive(Debug, Clone, Default)]
pub struct ResultadoEjecucionSync {
    pub ejecucion: EjecucionSync,
    pub estados: Vec<EstadoRuta>,
    pub olvidar: Vec<String>,
}

fn sello_conflicto() -> String {
    let iso = ahora_iso();
    // 2026-12-17T12:34:56Z -> 20261217-123456
    let fecha = iso.get(..10).unwrap_or("0000-00-00").replace('-', "");
    let hora = iso.get(11..19).unwrap_or("00:00:00").replace(':', "");
    format!("{fecha}-{hora}")
}

fn nombre_de_conflicto(ruta: &Path, dispositivo: &str) -> String {
    let padre = ruta.parent();
    let nombre = ruta
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("archivo");
    let (base, extension) = match nombre.rsplit_once('.') {
        Some((base, ext)) if !base.is_empty() => (base, format!(".{ext}")),
        _ => (nombre, String::new()),
    };
    let dispositivo: String = dispositivo
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    let dispositivo = if dispositivo.is_empty() {
        "local".to_string()
    } else {
        dispositivo
    };
    let mut candidato = format!("{base}.sync-conflict-{}-{dispositivo}{extension}", sello_conflicto());
    let mut contador = 2;
    while let Some(p) = padre {
        if !p.join(&candidato).exists() {
            break;
        }
        candidato = format!(
            "{base}.sync-conflict-{}-{dispositivo}-{contador}{extension}",
            sello_conflicto()
        );
        contador += 1;
    }
    candidato
}

#[allow(clippy::too_many_arguments)]
async fn descargar_a_local(
    cliente: &Cliente,
    raiz: &Path,
    perfil: &str,
    espacio: Option<&str>,
    ruta: &str,
    id: Option<&str>,
    huella: &str,
    id_remoto: Option<String>,
) -> Result<EstadoRuta, ErrorCliente> {
    let destino = ruta_segura(raiz, ruta)?;
    let descarga = match espacio {
        Some(espacio) => cliente.espacio_descargar(espacio, ruta).await?,
        None => cliente.archivos_descargar(id, Some(ruta), None).await?,
    };
    escribir_atomico(&destino, &descarga.datos)?;
    let mtime_ms = fs::metadata(&destino)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(ahora_ms);
    Ok(EstadoRuta {
        perfil: perfil.to_string(),
        ruta: ruta.to_string(),
        huella_remota: Some(huella.to_string()),
        id_remoto,
        mtime_local: Some(mtime_ms),
        tamano_local: Some(descarga.datos.len() as u64),
        sha256_local: Some(sha256_hex(&descarga.datos)),
        sincronizado_en: ahora_iso(),
    })
}

async fn subir_desde_local(
    cliente: &Cliente,
    raiz: &Path,
    perfil: &str,
    espacio: Option<&str>,
    ruta: &str,
    sha256: &str,
) -> Result<EstadoRuta, ErrorCliente> {
    let origen = ruta_segura(raiz, ruta)?;
    let datos = fs::read(&origen)?;
    let huella_local = format!("sha256:{}", sha256.trim().to_lowercase());
    let (huella_remota, id_remoto) = match espacio {
        Some(espacio) => {
            let subida = cliente.espacio_subir(espacio, ruta, &datos).await?;
            let id = if subida.id.is_empty() {
                None
            } else {
                Some(subida.id)
            };
            // El servidor de espacios da una huella opaca (`tamaño-mtime`); se lee del manifiesto
            // recién actualizado para que la próxima pasada no la vea como cambio remoto.
            let huella = match cliente.manifiesto_espacio(espacio).await {
                Ok(respuesta) if respuesta.disponible => respuesta
                    .manifiesto
                    .elementos
                    .iter()
                    .find(|elemento| normalizar_ruta_relativa(&elemento.ruta) == ruta)
                    .map(huella_remota)
                    .unwrap_or_else(|| huella_local.clone()),
                _ => huella_local.clone(),
            };
            (huella, id)
        }
        None => {
            let (carpeta, nombre) = match ruta.rsplit_once('/') {
                Some((carpeta, nombre)) => (carpeta.to_string(), nombre.to_string()),
                None => (String::new(), ruta.to_string()),
            };
            let subida = cliente
                .archivos_subir(&carpeta, &nombre, &datos, None)
                .await?;
            let id = if subida.id.is_empty() {
                None
            } else {
                Some(subida.id)
            };
            (huella_local.clone(), id)
        }
    };
    let mtime_ms = fs::metadata(&origen)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or_else(ahora_ms);
    Ok(EstadoRuta {
        perfil: perfil.to_string(),
        ruta: ruta.to_string(),
        huella_remota: Some(huella_remota),
        id_remoto,
        mtime_local: Some(mtime_ms),
        tamano_local: Some(datos.len() as u64),
        sha256_local: Some(sha256.to_string()),
        sincronizado_en: ahora_iso(),
    })
}

/// Ejecuta un plan contra el cliente HTTP. Con `simulacion` no toca ni el disco ni el servidor.
#[allow(clippy::too_many_arguments)]
pub async fn ejecutar_plan(
    cliente: &Cliente,
    plan: &PlanSync,
    perfil: &str,
    espacio: &str,
    raiz: &Path,
    simulacion: bool,
    dispositivo: &str,
) -> Result<ResultadoEjecucionSync, ErrorCliente> {
    let mut ejecucion = EjecucionSync {
        simulado: simulacion,
        avisos: plan.avisos.clone(),
        ..EjecucionSync::default()
    };
    let mut estados = Vec::new();
    let mut olvidar = plan.olvidar.clone();
    let espacio_llamada: Option<&str> = if espacio.is_empty()
        || espacio.eq_ignore_ascii_case("boveda")
        || espacio.eq_ignore_ascii_case("bóveda")
    {
        None
    } else {
        Some(espacio)
    };

    for accion in &plan.acciones {
        let nombre = accion.nombre().to_string();
        match accion {
            AccionSync::CrearCarpetaLocal { ruta } => {
                if simulacion {
                    ejecucion.acciones.push(ResultadoAccionSync {
                        ruta: ruta.clone(),
                        accion: nombre,
                        estado: "simulada".to_string(),
                        detalle: None,
                    });
                    continue;
                }
                match ruta_segura(raiz, ruta).and_then(|destino| {
                    fs::create_dir_all(destino)?;
                    Ok(())
                }) {
                    Ok(()) => ejecucion.acciones.push(ResultadoAccionSync {
                        ruta: ruta.clone(),
                        accion: nombre,
                        estado: "hecha".to_string(),
                        detalle: None,
                    }),
                    Err(error) => {
                        ejecucion.errores.push(format!("{ruta}: {error}"));
                        ejecucion.acciones.push(ResultadoAccionSync {
                            ruta: ruta.clone(),
                            accion: nombre,
                            estado: "error".to_string(),
                            detalle: Some(error.to_string()),
                        });
                    }
                }
            }
            AccionSync::CrearCarpetaRemota { ruta } => {
                if simulacion {
                    ejecucion.acciones.push(ResultadoAccionSync {
                        ruta: ruta.clone(),
                        accion: nombre,
                        estado: "simulada".to_string(),
                        detalle: None,
                    });
                    continue;
                }
                let resultado = match espacio_llamada {
                    Some(espacio) => cliente
                        .espacio_crear_carpeta(espacio, ruta)
                        .await
                        .map(|_| ()),
                    None => {
                        let (carpeta, nombre_carpeta) = match ruta.rsplit_once('/') {
                            Some((carpeta, nombre_carpeta)) => {
                                (carpeta.to_string(), nombre_carpeta.to_string())
                            }
                            None => (String::new(), ruta.clone()),
                        };
                        cliente
                            .archivos_crear_carpeta(&carpeta, &nombre_carpeta, None)
                            .await
                            .map(|_| ())
                    }
                };
                match resultado {
                    Ok(()) => ejecucion.acciones.push(ResultadoAccionSync {
                        ruta: ruta.clone(),
                        accion: nombre,
                        estado: "hecha".to_string(),
                        detalle: None,
                    }),
                    Err(error) => {
                        ejecucion.errores.push(format!("{ruta}: {error}"));
                        ejecucion.acciones.push(ResultadoAccionSync {
                            ruta: ruta.clone(),
                            accion: nombre,
                            estado: "error".to_string(),
                            detalle: Some(error.to_string()),
                        });
                    }
                }
            }
            AccionSync::Descargar {
                ruta,
                id,
                huella_remota: huella,
                motivo,
                ..
            } => {
                if simulacion {
                    ejecucion.descargados += 1;
                    ejecucion.acciones.push(ResultadoAccionSync {
                        ruta: ruta.clone(),
                        accion: nombre,
                        estado: "simulada".to_string(),
                        detalle: Some(motivo.clone()),
                    });
                    continue;
                }
                match descargar_a_local(
                    cliente,
                    raiz,
                    perfil,
                    espacio_llamada,
                    ruta,
                    id.as_deref(),
                    huella,
                    id.clone(),
                )
                .await
                {
                    Ok(estado) => {
                        ejecucion.descargados += 1;
                        estados.push(estado);
                        ejecucion.acciones.push(ResultadoAccionSync {
                            ruta: ruta.clone(),
                            accion: nombre,
                            estado: "hecha".to_string(),
                            detalle: Some(motivo.clone()),
                        });
                    }
                    Err(error) => {
                        ejecucion.errores.push(format!("{ruta}: {error}"));
                        ejecucion.acciones.push(ResultadoAccionSync {
                            ruta: ruta.clone(),
                            accion: nombre,
                            estado: "error".to_string(),
                            detalle: Some(error.to_string()),
                        });
                    }
                }
            }
            AccionSync::Subir {
                ruta,
                sha256,
                motivo,
                ..
            } => {
                if simulacion {
                    ejecucion.subidos += 1;
                    ejecucion.acciones.push(ResultadoAccionSync {
                        ruta: ruta.clone(),
                        accion: nombre,
                        estado: "simulada".to_string(),
                        detalle: Some(motivo.clone()),
                    });
                    continue;
                }
                match subir_desde_local(cliente, raiz, perfil, espacio_llamada, ruta, sha256).await {
                    Ok(estado) => {
                        ejecucion.subidos += 1;
                        estados.push(estado);
                        ejecucion.acciones.push(ResultadoAccionSync {
                            ruta: ruta.clone(),
                            accion: nombre,
                            estado: "hecha".to_string(),
                            detalle: Some(motivo.clone()),
                        });
                    }
                    Err(error) => {
                        ejecucion.errores.push(format!("{ruta}: {error}"));
                        ejecucion.acciones.push(ResultadoAccionSync {
                            ruta: ruta.clone(),
                            accion: nombre,
                            estado: "error".to_string(),
                            detalle: Some(error.to_string()),
                        });
                    }
                }
            }
            AccionSync::Conflicto {
                ruta,
                motivo,
                en_git,
                huella_remota: huella,
                id,
                ..
            } => {
                if simulacion {
                    ejecucion.conflictos.push(ConflictoResuelto {
                        ruta: ruta.clone(),
                        copia: None,
                        en_git: *en_git,
                        motivo: motivo.clone(),
                    });
                    ejecucion.acciones.push(ResultadoAccionSync {
                        ruta: ruta.clone(),
                        accion: nombre,
                        estado: "simulada".to_string(),
                        detalle: Some(motivo.clone()),
                    });
                    continue;
                }
                let origen = match ruta_segura(raiz, ruta) {
                    Ok(origen) => origen,
                    Err(error) => {
                        ejecucion.errores.push(format!("{ruta}: {error}"));
                        continue;
                    }
                };
                let copia_relativa = if origen.exists() {
                    let nombre_copia = nombre_de_conflicto(&origen, dispositivo);
                    let ruta_copia = origen.with_file_name(&nombre_copia);
                    match fs::copy(&origen, &ruta_copia) {
                        Ok(_) => {
                            let relativa = match ruta.rsplit_once('/') {
                                Some((carpeta, _)) => format!("{carpeta}/{nombre_copia}"),
                                None => nombre_copia,
                            };
                            Some(relativa)
                        }
                        Err(error) => {
                            ejecucion
                                .errores
                                .push(format!("{ruta}: no se pudo guardar la copia de conflicto: {error}"));
                            None
                        }
                    }
                } else {
                    None
                };
                match descargar_a_local(
                    cliente,
                    raiz,
                    perfil,
                    espacio_llamada,
                    ruta,
                    id.as_deref(),
                    huella,
                    id.clone(),
                )
                .await
                {
                    Ok(estado) => {
                        estados.push(estado);
                        ejecucion.conflictos.push(ConflictoResuelto {
                            ruta: ruta.clone(),
                            copia: copia_relativa,
                            en_git: *en_git,
                            motivo: motivo.clone(),
                        });
                        ejecucion.acciones.push(ResultadoAccionSync {
                            ruta: ruta.clone(),
                            accion: nombre,
                            estado: "hecha".to_string(),
                            detalle: Some(motivo.clone()),
                        });
                    }
                    Err(error) => {
                        ejecucion.errores.push(format!("{ruta}: {error}"));
                        ejecucion.acciones.push(ResultadoAccionSync {
                            ruta: ruta.clone(),
                            accion: nombre,
                            estado: "error".to_string(),
                            detalle: Some(error.to_string()),
                        });
                    }
                }
            }
        }
    }

    for vinculo in &plan.vinculos {
        estados.push(EstadoRuta {
            perfil: perfil.to_string(),
            ruta: vinculo.ruta.clone(),
            huella_remota: Some(vinculo.huella_remota.clone()),
            id_remoto: vinculo.id_remoto.clone(),
            mtime_local: Some(vinculo.mtime_local),
            tamano_local: Some(vinculo.tamano_local),
            sha256_local: Some(vinculo.sha256_local.clone()),
            sincronizado_en: ahora_iso(),
        });
    }
    olvidar.sort();
    olvidar.dedup();

    Ok(ResultadoEjecucionSync {
        ejecucion,
        estados,
        olvidar,
    })
}

fn dispositivo_de_perfil(perfil: &PerfilSync) -> Option<String> {
    perfil
        .dispositivo
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

async fn dispositivo_actual(
    cliente: &Cliente,
    perfil: &PerfilSync,
) -> Result<Option<String>, ErrorCliente> {
    if let Some(id) = dispositivo_de_perfil(perfil) {
        return Ok(Some(id));
    }
    let quien = match cliente.quien().await {
        Ok(quien) => quien,
        Err(error) if error.es_no_disponible() => return Ok(None),
        Err(error) => return Err(error),
    };
    Ok(quien
        .id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .or_else(|| {
            quien
                .sujeto
                .strip_prefix("dispositivo:")
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(str::to_string)
        }))
}

fn perfil_remoto_para<'a>(
    perfiles: &'a [PerfilSync],
    espacio: &str,
    dispositivo: Option<&str>,
) -> Option<&'a PerfilSync> {
    let espacio = espacio.trim();
    let dispositivo_local = dispositivo.map(str::trim).filter(|id| !id.is_empty());
    perfiles.iter().find(|remoto| {
        if remoto.espacio.trim() != espacio {
            return false;
        }
        let dispositivo_remoto = remoto
            .dispositivo
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .or_else(|| {
                ["dispositivo_id", "dispositivoId"]
                    .iter()
                    .find_map(|clave| remoto.extra.get(*clave).and_then(|v| v.as_str()))
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
            });
        match (dispositivo_local, dispositivo_remoto) {
            (Some(local), Some(remoto)) => local == remoto,
            _ => true,
        }
    })
}

/// Prepara el plan de un perfil: pide el manifiesto al servidor, escanea la carpeta local y
/// calcula el diff. Si el servidor aún no expone espacios, devuelve un plan vacío con aviso.
pub async fn planificar_perfil(
    cliente: &Cliente,
    perfil: &PerfilSync,
    estado: &HashMap<String, EstadoRuta>,
) -> Result<PlanSync, ErrorCliente> {
    if !perfil_activo(perfil) {
        return Ok(PlanSync {
            disponible: true,
            avisos: vec![format!(
                "El perfil «{}» está inactivo; no se sincroniza.",
                perfil.nombre
            )],
            ..PlanSync::default()
        });
    }
    if perfil.carpeta.trim().is_empty() {
        return Err(ErrorCliente::Config(format!(
            "El perfil «{}» no tiene carpeta local.",
            perfil.nombre
        )));
    }

    let perfiles_remotos = cliente.perfiles_sync().await?;
    let perfil_remoto = if perfiles_remotos.disponible {
        let hay_del_espacio = perfiles_remotos
            .perfiles
            .iter()
            .any(|remoto| remoto.espacio.trim() == perfil.espacio.trim());
        let dispositivo = if hay_del_espacio {
            dispositivo_actual(cliente, perfil).await?
        } else {
            dispositivo_de_perfil(perfil)
        };
        perfil_remoto_para(
            &perfiles_remotos.perfiles,
            &perfil.espacio,
            dispositivo.as_deref(),
        )
    } else {
        None
    };
    if perfil_remoto
        .map(|remoto| !perfil_activo(remoto))
        .unwrap_or(false)
    {
        return Ok(PlanSync {
            disponible: true,
            avisos: vec![format!(
                "El perfil «{}» está inactivo en el servidor; no se sincroniza.",
                perfil.nombre
            )],
            ..PlanSync::default()
        });
    }
    let solo_lectura = perfil_solo_lectura(perfil)
        || perfil_remoto.map(perfil_solo_lectura).unwrap_or(false);
    let mut patrones = perfil.ignorar.clone();
    if let Some(remoto) = perfil_remoto {
        patrones.extend(remoto.ignorar.iter().cloned());
    }
    let evaluador = EvaluadorIgnorar::nuevo(&patrones);
    let respuesta = cliente.manifiesto_espacio(&perfil.espacio).await?;
    if !respuesta.disponible {
        return Ok(PlanSync {
            disponible: false,
            avisos: respuesta
                .aviso
                .into_iter()
                .collect::<Vec<_>>(),
            ..PlanSync::default()
        });
    }
    let local = escanear_local(Path::new(&perfil.carpeta), &evaluador)?;
    let remota = instantanea_remota(&respuesta.manifiesto, &evaluador);
    let mut plan = planificar(&local, &remota, estado);
    if let Some(aviso) = respuesta.aviso {
        plan.avisos.push(aviso);
    }
    if solo_lectura {
        let antes = plan.acciones.len();
        plan.acciones.retain(|accion| {
            !matches!(
                accion,
                AccionSync::Subir { .. } | AccionSync::CrearCarpetaRemota { .. }
            )
        });
        let omitidas = antes - plan.acciones.len();
        if omitidas > 0 {
            plan.avisos.push(format!(
                "El perfil «{}» es de solo lectura; se omiten {omitidas} cambios que modificarían el servidor.",
                perfil.nombre
            ));
        }
    }
    Ok(plan)
}

/// Planifica y ejecuta una pasada de un perfil. Devuelve el plan y el resultado con los estados
/// que el llamador tiene que guardar en su caché SQLite.
pub async fn ejecutar_perfil(
    cliente: &Cliente,
    perfil: &PerfilSync,
    estado: &HashMap<String, EstadoRuta>,
    simulacion: bool,
    dispositivo: &str,
) -> Result<(PlanSync, ResultadoEjecucionSync), ErrorCliente> {
    let plan = planificar_perfil(cliente, perfil, estado).await?;
    if !plan.disponible || plan.acciones.is_empty() {
        let mut resultado = ResultadoEjecucionSync::default();
        resultado.ejecucion.simulado = simulacion;
        resultado.ejecucion.avisos = plan.avisos.clone();
        // Aun sin acciones puede haber vínculos u olvidos que apuntar.
        if !simulacion {
            for vinculo in &plan.vinculos {
                resultado.estados.push(EstadoRuta {
                    perfil: perfil.id.clone(),
                    ruta: vinculo.ruta.clone(),
                    huella_remota: Some(vinculo.huella_remota.clone()),
                    id_remoto: vinculo.id_remoto.clone(),
                    mtime_local: Some(vinculo.mtime_local),
                    tamano_local: Some(vinculo.tamano_local),
                    sha256_local: Some(vinculo.sha256_local.clone()),
                    sincronizado_en: ahora_iso(),
                });
            }
            resultado.olvidar = plan.olvidar.clone();
        }
        return Ok((plan, resultado));
    }
    let resultado = ejecutar_plan(
        cliente,
        &plan,
        &perfil.id,
        &perfil.espacio,
        Path::new(&perfil.carpeta),
        simulacion,
        dispositivo,
    )
    .await?;
    Ok((plan, resultado))
}
