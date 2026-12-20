// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! App unificada de Atenea con Tauri v2: escritorio (macOS/Linux/Windows) y móvil (iOS/Android).
//! Los comandos son tipados y delegan en `atenea-cliente` (red, caché SQLite y sincronización).

use std::collections::HashMap;
use std::sync::{Mutex, RwLock};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Manager, State};

use atenea_cliente::cache::EstadoRuta;
use atenea_cliente::sync::{ejecutar_perfil, planificar_perfil};
use atenea_cliente::tipos::{
    Credencial, EnviarCorreo, EstadoConexion, ResponderCorreo, ResultadoPerfilGuardado,
};
use atenea_cliente::{
    CacheLocal, Cliente, EjecucionSync, ErrorCliente, PlanSync, RespuestaManifiesto,
    ResultadoEspacios,
};
use atenea_contrato::{
    CarpetasCuenta, Correo, CuentaCorreo, EnlaceCompartido, ListaCorreos, ListaEnlaces,
    ListadoArchivos, PerfilSync, RespuestaSubida, ResultadoEnvio, ResultadoLote,
};

#[derive(Clone)]
struct SesionActiva {
    credencial: Credencial,
    cliente: Cliente,
}

struct EstadoApp {
    cache: Mutex<CacheLocal>,
    sesion: RwLock<Option<SesionActiva>>,
}

impl EstadoApp {
    fn cliente(&self) -> Result<Cliente, String> {
        let guardado = self
            .sesion
            .read()
            .map_err(|_| "El estado de la sesión está bloqueado.".to_string())?;
        guardado
            .as_ref()
            .map(|sesion| sesion.cliente.clone())
            .ok_or_else(|| {
                "No hay ningún dispositivo emparejado: empareja primero.".to_string()
            })
    }

    fn nombre_dispositivo(&self) -> String {
        self.sesion
            .read()
            .ok()
            .and_then(|guardado| {
                guardado
                    .as_ref()
                    .map(|sesion| sesion.credencial.nombre.clone())
            })
            .unwrap_or_else(|| "atenea".to_string())
    }

    fn perfil_local(&self, id: &str) -> Result<PerfilSync, String> {
        let cache = self
            .cache
            .lock()
            .map_err(|_| "La caché local está bloqueada.".to_string())?;
        cache
            .obtener_perfil_local(id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("No existe el perfil de sincronización «{id}»."))
    }

    fn estado_perfil(&self, perfil_id: &str) -> Result<HashMap<String, EstadoRuta>, String> {
        let cache = self
            .cache
            .lock()
            .map_err(|_| "La caché local está bloqueada.".to_string())?;
        cache
            .cargar_estado(perfil_id)
            .map_err(|e| e.to_string())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DescargaApp {
    pub nombre: String,
    pub tipo: String,
    pub base64: String,
    pub id: Option<String>,
}

fn a_error(error: ErrorCliente) -> String {
    error.to_string()
}

fn espacio_real(espacio: Option<&str>) -> Option<&str> {
    let espacio = espacio?.trim();
    if espacio.is_empty()
        || espacio.eq_ignore_ascii_case("boveda")
        || espacio.eq_ignore_ascii_case("bóveda")
    {
        None
    } else {
        Some(espacio)
    }
}

fn unir_ruta(carpeta: &str, nombre: &str) -> String {
    let carpeta = carpeta.trim_matches('/');
    let nombre = nombre.trim_matches('/');
    if carpeta.is_empty() {
        nombre.to_string()
    } else if nombre.is_empty() {
        carpeta.to_string()
    } else {
        format!("{carpeta}/{nombre}")
    }
}

fn nombre_base(ruta: &str) -> &str {
    ruta.rsplit('/').next().unwrap_or(ruta)
}

fn padre_ruta(ruta: &str) -> &str {
    ruta.rsplit_once('/').map(|(padre, _)| padre).unwrap_or("")
}

fn a_descarga_app(
    descarga: atenea_cliente::DescargaArchivo,
    ruta: Option<String>,
) -> DescargaApp {
    DescargaApp {
        nombre: descarga
            .nombre
            .or(ruta)
            .unwrap_or_else(|| "archivo".to_string()),
        tipo: descarga.tipo,
        base64: base64::engine::general_purpose::STANDARD.encode(&descarga.datos),
        id: descarga.id,
    }
}

// --- Sesión y emparejamiento -------------------------------------------------------------------------------

#[tauri::command]
async fn emparejar(
    estado: State<'_, EstadoApp>,
    servidor: String,
    codigo: String,
    nombre: String,
) -> Result<EstadoConexion, String> {
    let anonimo = Cliente::nuevo(&servidor, None).map_err(a_error)?;
    let credencial = anonimo
        .emparejar(&codigo, &nombre)
        .await
        .map_err(a_error)?;
    {
        let cache = estado
            .cache
            .lock()
            .map_err(|_| "La caché local está bloqueada.".to_string())?;
        cache
            .guardar_dispositivo(&credencial)
            .map_err(|e| e.to_string())?;
    }
    let cliente = Cliente::nuevo(&credencial.servidor, Some(&credencial.clave)).map_err(a_error)?;
    {
        let mut sesion = estado
            .sesion
            .write()
            .map_err(|_| "El estado de la sesión está bloqueado.".to_string())?;
        *sesion = Some(SesionActiva {
            credencial: credencial.clone(),
            cliente,
        });
    }
    Ok(EstadoConexion {
        emparejado: true,
        servidor: Some(credencial.servidor),
        dispositivo_id: Some(credencial.dispositivo_id),
        nombre: Some(credencial.nombre),
        permisos: Some(credencial.permisos),
        conectado: true,
        quien: None,
        error: None,
    })
}

#[tauri::command]
async fn estado_conexion(estado: State<'_, EstadoApp>) -> Result<EstadoConexion, String> {
    let activa = estado
        .sesion
        .read()
        .map_err(|_| "El estado de la sesión está bloqueado.".to_string())?
        .clone();
    let Some(activa) = activa else {
        return Ok(EstadoConexion {
            emparejado: false,
            ..EstadoConexion::default()
        });
    };
    let mut salida = EstadoConexion {
        emparejado: true,
        servidor: Some(activa.credencial.servidor.clone()),
        dispositivo_id: Some(activa.credencial.dispositivo_id.clone()),
        nombre: Some(activa.credencial.nombre.clone()),
        permisos: Some(activa.credencial.permisos.clone()),
        conectado: false,
        quien: None,
        error: None,
    };
    match activa.cliente.quien().await {
        Ok(quien) => {
            salida.conectado = true;
            salida.permisos = Some(quien.permisos.clone());
            salida.quien = Some(quien);
        }
        Err(error) => {
            salida.error = Some(error.to_string());
        }
    }
    Ok(salida)
}

#[tauri::command]
fn cerrar_sesion(estado: State<'_, EstadoApp>) -> Result<(), String> {
    {
        let cache = estado
            .cache
            .lock()
            .map_err(|_| "La caché local está bloqueada.".to_string())?;
        cache.borrar_dispositivo().map_err(|e| e.to_string())?;
    }
    let mut sesion = estado
        .sesion
        .write()
        .map_err(|_| "El estado de la sesión está bloqueado.".to_string())?;
    *sesion = None;
    Ok(())
}

// --- Correo ------------------------------------------------------------------------------------------------

#[tauri::command]
async fn correo_cuentas(estado: State<'_, EstadoApp>) -> Result<Vec<CuentaCorreo>, String> {
    let cliente = estado.cliente()?;
    match cliente.correo_cuentas().await {
        Ok(cuentas) => {
            if let Ok(cache) = estado.cache.lock() {
                let _ = cache.guardar_cuentas(&cuentas);
            }
            Ok(cuentas)
        }
        Err(error) => {
            if let Ok(cache) = estado.cache.lock() {
                if let Ok(cuentas) = cache.listar_cuentas() {
                    if !cuentas.is_empty() {
                        return Ok(cuentas);
                    }
                }
            }
            Err(error.to_string())
        }
    }
}

#[tauri::command]
async fn correo_carpetas(
    estado: State<'_, EstadoApp>,
    cuenta: Option<String>,
) -> Result<Vec<CarpetasCuenta>, String> {
    let cliente = estado.cliente()?;
    cliente
        .correo_carpetas(cuenta.as_deref())
        .await
        .map_err(a_error)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn correo_listar(
    estado: State<'_, EstadoApp>,
    cuenta: Option<String>,
    carpeta: Option<String>,
    q: Option<String>,
    limite: Option<u32>,
    despues: Option<String>,
) -> Result<ListaCorreos, String> {
    let cliente = estado.cliente()?;
    match cliente
        .correo_listar(
            cuenta.as_deref(),
            carpeta.as_deref(),
            q.as_deref(),
            limite,
            despues.as_deref(),
        )
        .await
    {
        Ok(lista) => {
            if let Ok(cache) = estado.cache.lock() {
                let clave_cuenta = cuenta.clone().unwrap_or_else(|| "todas".to_string());
                let clave_carpeta = carpeta.clone().unwrap_or_default();
                let _ = cache.guardar_correos_resumen(
                    &clave_cuenta,
                    &clave_carpeta,
                    &lista.correos,
                );
            }
            Ok(lista)
        }
        Err(error) => {
            if let Ok(cache) = estado.cache.lock() {
                let clave_cuenta = cuenta.clone().unwrap_or_else(|| "todas".to_string());
                let clave_carpeta = carpeta.clone().unwrap_or_default();
                if let Ok(correos) = cache.listar_correos_resumen(&clave_cuenta, &clave_carpeta)
                {
                    if !correos.is_empty() {
                        return Ok(ListaCorreos {
                            correos,
                            ..ListaCorreos::default()
                        });
                    }
                }
            }
            Err(error.to_string())
        }
    }
}

#[tauri::command]
async fn correo_leer(
    estado: State<'_, EstadoApp>,
    id: String,
    cuenta: Option<String>,
    copia: Option<String>,
    marcar_leido: Option<bool>,
) -> Result<Correo, String> {
    let cliente = estado.cliente()?;
    let clave_cache = cuenta.clone().unwrap_or_else(|| "todas".to_string());
    match cliente
        .correo_leer(
            &id,
            cuenta.as_deref(),
            copia.as_deref(),
            marcar_leido.unwrap_or(false),
        )
        .await
    {
        Ok(correo) => {
            if let Ok(cache) = estado.cache.lock() {
                let _ = cache.guardar_correo(&clave_cache, &correo);
            }
            Ok(correo)
        }
        Err(error) => {
            if let Ok(cache) = estado.cache.lock() {
                if let Ok(Some(correo)) = cache.leer_correo(&clave_cache, &id) {
                    return Ok(correo);
                }
            }
            Err(error.to_string())
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn correo_enviar(
    estado: State<'_, EstadoApp>,
    para: String,
    asunto: String,
    texto: Option<String>,
    cc: Option<String>,
    cco: Option<String>,
    cuenta: Option<String>,
) -> Result<ResultadoEnvio, String> {
    let cliente = estado.cliente()?;
    let correo = EnviarCorreo {
        para,
        asunto,
        texto: texto.unwrap_or_default(),
        cc,
        cco,
        cuenta,
        ..EnviarCorreo::default()
    };
    cliente.correo_enviar(&correo).await.map_err(a_error)
}

#[tauri::command]
async fn correo_responder(
    estado: State<'_, EstadoApp>,
    id: String,
    texto: String,
    a_todos: Option<bool>,
    cuenta: Option<String>,
) -> Result<ResultadoEnvio, String> {
    let cliente = estado.cliente()?;
    let respuesta = ResponderCorreo {
        id,
        texto,
        a_todos,
        cuenta,
        ..ResponderCorreo::default()
    };
    cliente.correo_responder(&respuesta).await.map_err(a_error)
}

#[tauri::command]
async fn correo_marcar(
    estado: State<'_, EstadoApp>,
    ids: Vec<String>,
    leido: Option<bool>,
    destacado: Option<bool>,
    cuenta: Option<String>,
    copia: Option<String>,
) -> Result<ResultadoLote, String> {
    let cliente = estado.cliente()?;
    cliente
        .correo_marcar(
            &ids,
            leido,
            destacado,
            cuenta.as_deref(),
            copia.as_deref(),
        )
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn correo_mover(
    estado: State<'_, EstadoApp>,
    ids: Vec<String>,
    destino: String,
    cuenta: Option<String>,
    copia: Option<String>,
) -> Result<ResultadoLote, String> {
    let cliente = estado.cliente()?;
    cliente
        .correo_mover(&ids, &destino, cuenta.as_deref(), copia.as_deref())
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn correo_borrar(
    estado: State<'_, EstadoApp>,
    ids: Vec<String>,
    cuenta: Option<String>,
    copia: Option<String>,
) -> Result<ResultadoLote, String> {
    let cliente = estado.cliente()?;
    cliente
        .correo_borrar(&ids, cuenta.as_deref(), copia.as_deref())
        .await
        .map_err(a_error)
}

// --- Archivos y Espacios -----------------------------------------------------------------------------------

#[tauri::command]
async fn archivos_listar(
    estado: State<'_, EstadoApp>,
    carpeta: Option<String>,
    limite: Option<u32>,
    despues: Option<String>,
    espacio: Option<String>,
) -> Result<ListadoArchivos, String> {
    let cliente = estado.cliente()?;
    if let Some(espacio) = espacio_real(espacio.as_deref()) {
        return cliente
            .espacio_listar(espacio, carpeta.as_deref().unwrap_or(""))
            .await
            .map_err(a_error);
    }
    cliente
        .archivos_listar(
            carpeta.as_deref().unwrap_or(""),
            limite,
            despues.as_deref(),
            None,
        )
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn archivos_descargar(
    estado: State<'_, EstadoApp>,
    id: Option<String>,
    ruta: Option<String>,
    espacio: Option<String>,
) -> Result<DescargaApp, String> {
    let cliente = estado.cliente()?;
    if let Some(espacio) = espacio_real(espacio.as_deref()) {
        let ruta = ruta
            .ok_or_else(|| "Falta la ruta para descargar de un espacio.".to_string())?;
        let descarga = cliente
            .espacio_descargar(espacio, &ruta)
            .await
            .map_err(a_error)?;
        return Ok(a_descarga_app(descarga, Some(ruta)));
    }
    let descarga = cliente
        .archivos_descargar(id.as_deref(), ruta.as_deref(), None)
        .await
        .map_err(a_error)?;
    Ok(a_descarga_app(descarga, ruta))
}

#[tauri::command]
async fn archivos_subir(
    estado: State<'_, EstadoApp>,
    carpeta: String,
    nombre: String,
    datos: String,
    espacio: Option<String>,
) -> Result<RespuestaSubida, String> {
    let cliente = estado.cliente()?;
    let limpio = datos
        .split_once("base64,")
        .map(|(_, resto)| resto)
        .unwrap_or(&datos);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(limpio.trim())
        .map_err(|e| format!("Los datos de la subida no son base64: {e}"))?;
    if let Some(espacio) = espacio_real(espacio.as_deref()) {
        let ruta = unir_ruta(&carpeta, &nombre);
        return cliente
            .espacio_subir(espacio, &ruta, &bytes)
            .await
            .map_err(a_error);
    }
    cliente
        .archivos_subir(&carpeta, &nombre, &bytes, None)
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn archivos_crear_carpeta(
    estado: State<'_, EstadoApp>,
    carpeta: String,
    nombre: String,
    espacio: Option<String>,
) -> Result<String, String> {
    let cliente = estado.cliente()?;
    if let Some(espacio) = espacio_real(espacio.as_deref()) {
        let ruta = unir_ruta(&carpeta, &nombre);
        return cliente
            .espacio_crear_carpeta(espacio, &ruta)
            .await
            .map_err(a_error);
    }
    cliente
        .archivos_crear_carpeta(&carpeta, &nombre, None)
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn archivos_mover(
    estado: State<'_, EstadoApp>,
    id: Option<String>,
    ruta: Option<String>,
    carpeta: Option<String>,
    nombre: Option<String>,
    espacio: Option<String>,
) -> Result<Value, String> {
    let cliente = estado.cliente()?;
    if let Some(espacio) = espacio_real(espacio.as_deref()) {
        let de = ruta
            .clone()
            .ok_or_else(|| "Falta la ruta para mover en un espacio.".to_string())?;
        let a = match nombre.as_deref().filter(|n| !n.trim().is_empty()) {
            Some(nombre) => unir_ruta(
                carpeta.as_deref().unwrap_or_else(|| padre_ruta(&de)),
                nombre,
            ),
            None => match carpeta.as_deref() {
                Some(destino) => unir_ruta(destino, nombre_base(&de)),
                None => de.clone(),
            },
        };
        return cliente
            .espacio_mover(espacio, &de, &a)
            .await
            .map_err(a_error);
    }
    cliente
        .archivos_mover(
            id.as_deref(),
            ruta.as_deref(),
            carpeta.as_deref(),
            nombre.as_deref(),
            None,
        )
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn archivos_borrar(
    estado: State<'_, EstadoApp>,
    id: Option<String>,
    ruta: Option<String>,
    espacio: Option<String>,
) -> Result<Value, String> {
    let cliente = estado.cliente()?;
    if let Some(espacio) = espacio_real(espacio.as_deref()) {
        let ruta = ruta
            .ok_or_else(|| "Falta la ruta para borrar en un espacio.".to_string())?;
        return cliente
            .espacio_borrar(espacio, &ruta)
            .await
            .map_err(a_error);
    }
    cliente
        .archivos_borrar(id.as_deref(), ruta.as_deref(), None)
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn archivos_compartir(
    estado: State<'_, EstadoApp>,
    id: Option<String>,
    ruta: Option<String>,
    caduca: Option<u64>,
    usos: Option<u32>,
    espacio: Option<String>,
) -> Result<EnlaceCompartido, String> {
    let cliente = estado.cliente()?;
    cliente
        .archivos_compartir(
            id.as_deref(),
            ruta.as_deref(),
            caduca,
            usos,
            espacio.as_deref(),
        )
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn archivos_enlaces(estado: State<'_, EstadoApp>) -> Result<ListaEnlaces, String> {
    let cliente = estado.cliente()?;
    cliente.archivos_enlaces().await.map_err(a_error)
}

#[tauri::command]
async fn espacios_listar(estado: State<'_, EstadoApp>) -> Result<ResultadoEspacios, String> {
    let cliente = estado.cliente()?;
    cliente.listar_espacios().await.map_err(a_error)
}

#[tauri::command]
async fn espacios_manifiesto(
    estado: State<'_, EstadoApp>,
    id: String,
) -> Result<RespuestaManifiesto, String> {
    let cliente = estado.cliente()?;
    cliente.manifiesto_espacio(&id).await.map_err(a_error)
}

// --- Sincronización ----------------------------------------------------------------------------------------

#[tauri::command]
fn sync_perfiles_listar(estado: State<'_, EstadoApp>) -> Result<Vec<PerfilSync>, String> {
    let cache = estado
        .cache
        .lock()
        .map_err(|_| "La caché local está bloqueada.".to_string())?;
    cache.listar_perfiles_locales().map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_perfil_guardar(
    estado: State<'_, EstadoApp>,
    perfil: PerfilSync,
) -> Result<ResultadoPerfilGuardado, String> {
    let guardado_local = {
        let cache = estado
            .cache
            .lock()
            .map_err(|_| "La caché local está bloqueada.".to_string())?;
        cache
            .guardar_perfil_local(&perfil)
            .map_err(|e| e.to_string())?
    };
    let cliente = match estado.cliente() {
        Ok(cliente) => cliente,
        Err(_) => {
            return Ok(ResultadoPerfilGuardado {
                disponible: false,
                perfil: guardado_local,
                aviso: Some(
                    "Sin dispositivo emparejado: el perfil se ha guardado solo en este dispositivo."
                        .to_string(),
                ),
            });
        }
    };
    match cliente.guardar_perfil_sync(&guardado_local).await {
        Ok(resultado) => {
            let mut perfil_final = guardado_local.clone();
            let mut aviso = resultado.aviso;
            if resultado.disponible {
                perfil_final = resultado.perfil;
                if perfil_final.id.trim().is_empty() {
                    perfil_final.id = guardado_local.id.clone();
                }
                if let Ok(cache) = estado.cache.lock() {
                    let _ = cache.guardar_perfil_local(&perfil_final);
                }
            } else if aviso.is_none() {
                aviso = Some(
                    "El servidor no guarda perfiles todavía: se guardan en este dispositivo."
                        .to_string(),
                );
            }
            Ok(ResultadoPerfilGuardado {
                disponible: resultado.disponible,
                perfil: perfil_final,
                aviso,
            })
        }
        Err(error) => Ok(ResultadoPerfilGuardado {
            disponible: false,
            perfil: guardado_local,
            aviso: Some(format!(
                "Guardado en este dispositivo; el servidor no ha podido guardarlo: {error}"
            )),
        }),
    }
}

#[tauri::command]
fn sync_perfil_borrar(estado: State<'_, EstadoApp>, id: String) -> Result<(), String> {
    let cache = estado
        .cache
        .lock()
        .map_err(|_| "La caché local está bloqueada.".to_string())?;
    cache.borrar_perfil_local(&id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_planificar(
    estado: State<'_, EstadoApp>,
    perfil_id: String,
) -> Result<PlanSync, String> {
    let cliente = estado.cliente()?;
    let perfil = estado.perfil_local(&perfil_id)?;
    let mapa_estado = estado.estado_perfil(&perfil.id)?;
    planificar_perfil(&cliente, &perfil, &mapa_estado)
        .await
        .map_err(a_error)
}

#[tauri::command]
async fn sync_ejecutar(
    estado: State<'_, EstadoApp>,
    perfil_id: String,
    simular: Option<bool>,
) -> Result<EjecucionSync, String> {
    let cliente = estado.cliente()?;
    let perfil = estado.perfil_local(&perfil_id)?;
    let mapa_estado = estado.estado_perfil(&perfil.id)?;
    let dispositivo = estado.nombre_dispositivo();
    let simulado = simular.unwrap_or(false);
    let (_, resultado) = ejecutar_perfil(
        &cliente,
        &perfil,
        &mapa_estado,
        simulado,
        &dispositivo,
    )
    .await
    .map_err(a_error)?;
    if !simulado {
        let cache = estado
            .cache
            .lock()
            .map_err(|_| "La caché local está bloqueada.".to_string())?;
        cache
            .guardar_estados(&resultado.estados)
            .map_err(|e| e.to_string())?;
        cache
            .olvidar_estados(&perfil.id, &resultado.olvidar)
            .map_err(|e| e.to_string())?;
    }
    Ok(resultado.ejecucion)
}

// --- Arranque ----------------------------------------------------------------------------------------------

fn error_io<E: std::fmt::Display>(error: E) -> std::io::Error {
    std::io::Error::other(error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let directorio = app.path().app_data_dir().map_err(error_io)?;
            std::fs::create_dir_all(&directorio).map_err(error_io)?;
            let cache = CacheLocal::abrir(directorio.join("estado.sqlite")).map_err(error_io)?;
            let credencial = cache.cargar_dispositivo().map_err(error_io)?;
            let sesion = credencial.and_then(|credencial| {
                credencial
                    .cliente()
                    .ok()
                    .map(|cliente| SesionActiva {
                        credencial,
                        cliente,
                    })
            });
            app.manage(EstadoApp {
                cache: Mutex::new(cache),
                sesion: RwLock::new(sesion),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            emparejar,
            estado_conexion,
            cerrar_sesion,
            correo_cuentas,
            correo_carpetas,
            correo_listar,
            correo_leer,
            correo_enviar,
            correo_responder,
            correo_marcar,
            correo_mover,
            correo_borrar,
            archivos_listar,
            archivos_descargar,
            archivos_subir,
            archivos_crear_carpeta,
            archivos_mover,
            archivos_borrar,
            archivos_compartir,
            archivos_enlaces,
            espacios_listar,
            espacios_manifiesto,
            sync_perfiles_listar,
            sync_perfil_guardar,
            sync_perfil_borrar,
            sync_planificar,
            sync_ejecutar,
        ])
        .run(tauri::generate_context!())
        .expect("no se pudo arrancar la app de Atenea");
}
