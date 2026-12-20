// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Servidor HTTP de juguete en loopback para las pruebas de integración de `atenea-cliente`.
//! Cumple el contrato v0.7 y expone los endpoints de espacios y perfiles con interruptores para
//! probar el fallback de un servidor que aún no los tiene.

#![allow(dead_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

use atenea_cliente::util::{decodificar_porcentaje, sha256_hex};

pub struct Juguete {
    pub url: String,
    pub estado: Arc<Mutex<EstadoJuguete>>,
    tarea: JoinHandle<()>,
}

pub struct EstadoJuguete {
    pub dispositivo_id: String,
    pub clave: String,
    pub nombre: String,
    pub permisos: String,
    pub codigo: String,
    pub espacios_disponibles: bool,
    pub perfiles_disponibles: bool,
    pub perfiles_error: Option<u16>,
    pub archivos_boveda: BTreeMap<String, Vec<u8>>,
    pub carpetas_boveda: BTreeSet<String>,
    pub archivos_espacios: BTreeMap<String, BTreeMap<String, Vec<u8>>>,
    pub carpetas_espacios: BTreeMap<String, BTreeSet<String>>,
    pub espacios: Vec<Value>,
    pub perfiles: Vec<Value>,
    pub ultimo_envio: Option<Value>,
    pub ultimo_responder: Option<Value>,
    pub ultimo_marcar: Option<Value>,
    pub ultimo_mover: Option<Value>,
    pub ultimo_perfil: Option<Value>,
    pub idempotency_keys: Vec<Option<String>>,
    pub peticiones: Vec<(String, String)>,
}

impl Default for EstadoJuguete {
    fn default() -> Self {
        let mut archivos_espacios = BTreeMap::new();
        archivos_espacios.insert("e_proyectos".to_string(), BTreeMap::new());
        archivos_espacios.insert("e_conflictos".to_string(), BTreeMap::new());
        archivos_espacios.insert("e_documentos".to_string(), BTreeMap::new());
        let mut carpetas_espacios = BTreeMap::new();
        for id in ["e_proyectos", "e_conflictos", "e_documentos"] {
            carpetas_espacios.insert(id.to_string(), BTreeSet::new());
        }
        let mut archivos_boveda = BTreeMap::new();
        archivos_boveda.insert("documentos/informe.txt".to_string(), b"hola desde la boveda".to_vec());
        let mut carpetas_boveda = BTreeSet::new();
        carpetas_boveda.insert("documentos".to_string());
        Self {
            dispositivo_id: "disp_1".to_string(),
            clave: "clave-de-prueba-del-juguete-0123456789abcdef".to_string(),
            nombre: "Portatil de pruebas".to_string(),
            permisos: "leer,enviar,gestionar".to_string(),
            codigo: "ABCD2345".to_string(),
            espacios_disponibles: true,
            perfiles_disponibles: true,
            perfiles_error: None,
            archivos_boveda,
            carpetas_boveda,
            archivos_espacios,
            carpetas_espacios,
            espacios: vec![
                json!({
                    "id": "e_proyectos",
                    "nombre": "Proyectos",
                    "descripcion": "Proyectos de ejemplo",
                    "indexarIds": true,
                    "soloLectura": false,
                }),
                json!({
                    "id": "e_documentos",
                    "nombre": "Documentos",
                    "indexarIds": false,
                    "soloLectura": true,
                }),
                json!({"id": "e_conflictos", "nombre": "Conflictos"}),
            ],
            perfiles: Vec::new(),
            ultimo_envio: None,
            ultimo_responder: None,
            ultimo_marcar: None,
            ultimo_mover: None,
            ultimo_perfil: None,
            idempotency_keys: Vec::new(),
            peticiones: Vec::new(),
        }
    }
}

impl Juguete {
    pub async fn levantar() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let direccion = listener.local_addr().unwrap();
        let estado = Arc::new(Mutex::new(EstadoJuguete::default()));
        let estado_tarea = estado.clone();
        let tarea = tokio::spawn(async move {
            loop {
                let (stream, _) = match listener.accept().await {
                    Ok(par) => par,
                    Err(_) => break,
                };
                let estado = estado_tarea.clone();
                tokio::spawn(async move {
                    atender_conexion(stream, estado).await;
                });
            }
        });
        Self {
            url: format!("http://{}", direccion),
            estado,
            tarea,
        }
    }

    pub fn poner_archivo_espacio(&self, espacio: &str, ruta: &str, datos: &[u8]) {
        let mut estado = self.estado.lock().unwrap();
        estado
            .archivos_espacios
            .entry(espacio.to_string())
            .or_default()
            .insert(ruta.to_string(), datos.to_vec());
    }

    pub fn poner_archivo_boveda(&self, ruta: &str, datos: &[u8]) {
        let mut estado = self.estado.lock().unwrap();
        estado
            .archivos_boveda
            .insert(ruta.to_string(), datos.to_vec());
    }

    pub fn con_espacios(&self, disponibles: bool) {
        self.estado.lock().unwrap().espacios_disponibles = disponibles;
    }

    pub fn con_perfiles(&self, disponibles: bool) {
        self.estado.lock().unwrap().perfiles_disponibles = disponibles;
    }

    pub fn con_error_perfiles(&self, estado: Option<u16>) {
        self.estado.lock().unwrap().perfiles_error = estado;
    }

    pub fn poner_perfil_remoto(&self, perfil: Value) {
        self.estado.lock().unwrap().perfiles.push(perfil);
    }

    pub fn archivo_espacio(&self, espacio: &str, ruta: &str) -> Option<Vec<u8>> {
        self.estado
            .lock()
            .unwrap()
            .archivos_espacios
            .get(espacio)
            .and_then(|mapa| mapa.get(ruta))
            .cloned()
    }

    pub fn ultimo_envio(&self) -> Option<Value> {
        self.estado.lock().unwrap().ultimo_envio.clone()
    }

    pub fn ultimo_responder(&self) -> Option<Value> {
        self.estado.lock().unwrap().ultimo_responder.clone()
    }

    pub fn ultimo_mover(&self) -> Option<Value> {
        self.estado.lock().unwrap().ultimo_mover.clone()
    }

    pub fn ultimo_marcar(&self) -> Option<Value> {
        self.estado.lock().unwrap().ultimo_marcar.clone()
    }

    pub fn claves_idempotencia(&self) -> Vec<Option<String>> {
        self.estado.lock().unwrap().idempotency_keys.clone()
    }

    pub fn peticiones(&self) -> Vec<(String, String)> {
        self.estado.lock().unwrap().peticiones.clone()
    }
}

impl Drop for Juguete {
    fn drop(&mut self) {
        self.tarea.abort();
    }
}

struct Peticion {
    metodo: String,
    ruta: String,
    consulta: BTreeMap<String, String>,
    cabeceras: BTreeMap<String, String>,
    cuerpo: Vec<u8>,
}

struct Respuesta {
    estado: u16,
    tipo: String,
    cabeceras: Vec<(String, String)>,
    cuerpo: Vec<u8>,
}

impl Respuesta {
    fn json(estado: u16, valor: Value) -> Self {
        Self {
            estado,
            tipo: "application/json; charset=utf-8".to_string(),
            cabeceras: Vec::new(),
            cuerpo: serde_json::to_vec(&valor).unwrap(),
        }
    }

    fn error(estado: u16, codigo: &str, mensaje: &str) -> Self {
        Self::json(
            estado,
            json!({"error": {"codigo": codigo, "mensaje": mensaje}}),
        )
    }

    fn bytes(cuerpo: Vec<u8>, tipo: &str, nombre: &str, id: &str) -> Self {
        Self {
            estado: 200,
            tipo: tipo.to_string(),
            cabeceras: vec![
                (
                    "Content-Disposition".to_string(),
                    format!("attachment; filename=\"{}\"", nombre.replace('"', "")),
                ),
                ("X-Atenea-Id".to_string(), id.to_string()),
            ],
            cuerpo,
        }
    }
}

async fn atender_conexion(mut stream: TcpStream, estado: Arc<Mutex<EstadoJuguete>>) {
    let peticion = match leer_peticion(&mut stream).await {
        Some(p) => p,
        None => return,
    };
    {
        let mut guardado = estado.lock().unwrap();
        guardado
            .peticiones
            .push((peticion.metodo.clone(), peticion.ruta.clone()));
        if peticion.metodo != "GET" {
            guardado
                .idempotency_keys
                .push(peticion.cabeceras.get("idempotency-key").cloned());
        }
    }
    let respuesta = responder(peticion, estado);
    escribir_respuesta(&mut stream, respuesta).await;
}

fn parsear_consulta(texto: &str) -> BTreeMap<String, String> {
    let mut mapa = BTreeMap::new();
    for par in texto.split('&') {
        if par.is_empty() {
            continue;
        }
        let (clave, valor) = par.split_once('=').unwrap_or((par, ""));
        mapa.insert(
            decodificar_porcentaje(&clave.replace('+', " ")),
            decodificar_porcentaje(&valor.replace('+', " ")),
        );
    }
    mapa
}

async fn leer_peticion(stream: &mut TcpStream) -> Option<Peticion> {
    let mut buffer = Vec::new();
    let mut temporal = [0u8; 4096];
    let posicion_cabecera = loop {
        if let Some(pos) = buscar(&buffer, b"\r\n\r\n") {
            break pos;
        }
        let leidos = stream.read(&mut temporal).await.ok()?;
        if leidos == 0 {
            return None;
        }
        buffer.extend_from_slice(&temporal[..leidos]);
        if buffer.len() > 2 * 1024 * 1024 {
            return None;
        }
    };
    let cabecera_texto = String::from_utf8_lossy(&buffer[..posicion_cabecera]).to_string();
    let mut lineas = cabecera_texto.split("\r\n");
    let primera = lineas.next()?;
    let mut partes = primera.split_whitespace();
    let metodo = partes.next()?.to_string();
    let destino = partes.next()?.to_string();
    let (ruta, consulta_texto) = destino
        .split_once('?')
        .map(|(r, c)| (r.to_string(), c.to_string()))
        .unwrap_or((destino.clone(), String::new()));
    let mut cabeceras = BTreeMap::new();
    for linea in lineas {
        if let Some((nombre, valor)) = linea.split_once(':') {
            cabeceras.insert(nombre.trim().to_lowercase(), valor.trim().to_string());
        }
    }
    let content_length = cabeceras
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    let inicio_cuerpo = posicion_cabecera + 4;
    while buffer.len() < inicio_cuerpo + content_length {
        let leidos = stream.read(&mut temporal).await.ok()?;
        if leidos == 0 {
            break;
        }
        buffer.extend_from_slice(&temporal[..leidos]);
    }
    let cuerpo = buffer[inicio_cuerpo..(inicio_cuerpo + content_length).min(buffer.len())].to_vec();
    Some(Peticion {
        metodo,
        ruta: decodificar_porcentaje(&ruta),
        consulta: parsear_consulta(&consulta_texto),
        cabeceras,
        cuerpo,
    })
}

fn buscar(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|ventana| ventana == needle)
}

async fn escribir_respuesta(stream: &mut TcpStream, respuesta: Respuesta) {
    let razon = match respuesta.estado {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        413 => "Payload Too Large",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        _ => "OK",
    };
    let mut texto = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        respuesta.estado,
        razon,
        respuesta.tipo,
        respuesta.cuerpo.len()
    );
    for (nombre, valor) in &respuesta.cabeceras {
        texto.push_str(&format!("{nombre}: {valor}\r\n"));
    }
    texto.push_str("\r\n");
    let _ = stream.write_all(texto.as_bytes()).await;
    let _ = stream.write_all(&respuesta.cuerpo).await;
    let _ = stream.shutdown().await;
}

fn id_para(ruta: &str) -> String {
    format!("f_{}", &sha256_hex(ruta.as_bytes())[..8])
}

fn huella_para(datos: &[u8]) -> String {
    // Forma opaca del servidor de espacios: no es un SHA-256 hex de 64 caracteres.
    format!("{}-{}", datos.len(), &sha256_hex(datos)[..16])
}

fn manifiesto_de(
    archivos: &BTreeMap<String, Vec<u8>>,
    carpetas: &BTreeSet<String>,
) -> Vec<Value> {
    let mut dirs: BTreeSet<String> = carpetas.clone();
    for ruta in archivos.keys() {
        let segmentos: Vec<&str> = ruta.split('/').collect();
        for i in 1..segmentos.len() {
            dirs.insert(segmentos[..i].join("/"));
        }
    }
    let mut elementos = Vec::new();
    for dir in &dirs {
        elementos.push(json!({
            "ruta": dir,
            "tipo": "carpeta",
            "tamano": null,
            "modificadoMs": 1734432000000.0_f64,
            "huella": null,
        }));
    }
    for (ruta, datos) in archivos {
        elementos.push(json!({
            "ruta": ruta,
            "tipo": "archivo",
            "tamano": datos.len(),
            "modificadoMs": 1734432000123.45_f64,
            "huella": huella_para(datos),
        }));
    }
    elementos.sort_by(|a, b| {
        a["ruta"]
            .as_str()
            .unwrap_or("")
            .cmp(b["ruta"].as_str().unwrap_or(""))
    });
    elementos
}

fn anadir_carpeta_listado(
    entradas: &mut BTreeMap<String, Value>,
    espacio: &str,
    nombre: &str,
    ruta_carpeta: &str,
) {
    entradas
        .entry(ruta_carpeta.to_string())
        .or_insert_with(|| {
            json!({
                "nombre": nombre,
                "ruta": ruta_carpeta,
                "tipo": "carpeta",
                "tamano": null,
                "modificado": "2026-12-01T10:00:00Z",
                "espacio": espacio,
            })
        });
}

fn listar_espacio_de(
    espacio: &str,
    archivos: &BTreeMap<String, Vec<u8>>,
    carpetas: &BTreeSet<String>,
    ruta: &str,
) -> Vec<Value> {
    let prefijo = if ruta.is_empty() {
        String::new()
    } else {
        format!("{}/", ruta.trim_matches('/'))
    };
    let mut entradas: BTreeMap<String, Value> = BTreeMap::new();
    for ruta_archivo in archivos.keys() {
        let Some(resto) = ruta_archivo.strip_prefix(&prefijo) else {
            continue;
        };
        if let Some((hijo, _)) = resto.split_once('/') {
            let ruta_carpeta = format!("{prefijo}{hijo}");
            anadir_carpeta_listado(&mut entradas, espacio, hijo, &ruta_carpeta);
        } else if !resto.is_empty() {
            let datos = &archivos[ruta_archivo];
            entradas.insert(
                ruta_archivo.clone(),
                json!({
                    "nombre": resto,
                    "ruta": ruta_archivo,
                    "tipo": "archivo",
                    "tamano": datos.len(),
                    "modificado": 1734432000123.0_f64,
                }),
            );
        }
    }
    for ruta_carpeta in carpetas {
        let Some(resto) = ruta_carpeta.strip_prefix(&prefijo) else {
            continue;
        };
        if !resto.is_empty() && !resto.contains('/') {
            anadir_carpeta_listado(&mut entradas, espacio, resto, ruta_carpeta);
        }
    }
    entradas.into_values().collect()
}

fn responder(peticion: Peticion, estado: Arc<Mutex<EstadoJuguete>>) -> Respuesta {
    let clave = estado.lock().unwrap().clave.clone();

    // Salud y emparejar no llevan clave.
    if peticion.metodo == "GET" && peticion.ruta == "/salud" {
        return Respuesta::json(200, json!({"estado": "ok", "app": "juguete"}));
    }
    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/dispositivos/emparejar" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        let codigo = cuerpo.get("codigo").and_then(Value::as_str).unwrap_or("");
        let nombre = cuerpo.get("nombre").and_then(Value::as_str).unwrap_or("");
        let guardado = estado.lock().unwrap();
        if codigo != guardado.codigo {
            return Respuesta::error(401, "codigo_no_vale", "Ese código no vale o ha caducado.");
        }
        if nombre.trim().is_empty() {
            return Respuesta::error(400, "peticion_mala", "Falta el nombre.");
        }
        return Respuesta::json(
            201,
            json!({
                "id": guardado.dispositivo_id,
                "tipo": "dispositivo",
                "nombre": nombre,
                "sujeto": format!("dispositivo:{}", guardado.dispositivo_id),
                "permisos": guardado.permisos,
                "clave": guardado.clave,
                "creado": "2026-12-01T10:00:00Z",
            }),
        );
    }

    // El resto pide `Authorization: Bearer <clave>`.
    let autorizacion = peticion
        .cabeceras
        .get("authorization")
        .map(String::as_str)
        .unwrap_or("");
    if autorizacion != format!("Bearer {clave}") {
        return Respuesta::error(401, "sin_clave", "Falta o no vale la clave del dispositivo.");
    }

    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/dispositivos/quien" {
        let guardado = estado.lock().unwrap();
        return Respuesta::json(
            200,
            json!({
                "id": guardado.dispositivo_id,
                "sujeto": format!("dispositivo:{}", guardado.dispositivo_id),
                "tipo": "dispositivo",
                "nombre": guardado.nombre,
                "permisos": guardado.permisos,
            }),
        );
    }

    // --- Correo -------------------------------------------------------------------------------------------
    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/correo/cuentas" {
        return Respuesta::json(
            200,
            json!({"cuentas": [{
                "id": "cuenta-1",
                "correo": "ana@ejemplo.com",
                "nombre": "Ana",
                "tipo": "imap",
                "estado": "al día",
                "remitentes": [],
                "carpetas": ["entrada", "enviados"],
            }]}),
        );
    }
    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/correo/carpetas" {
        return Respuesta::json(
            200,
            json!([{
                "cuenta": "ana@ejemplo.com",
                "carpetas": [
                    {"ruta": "entrada", "nombre": "Recibidos", "uso": "entrada", "no_leidos": 1},
                    {"ruta": "enviados", "nombre": "Enviados", "uso": "enviados"}
                ]
            }]),
        );
    }
    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/correo/correos" {
        let q = peticion.consulta.get("q").map(|s| s.to_lowercase());
        let mut correos = vec![json!({
            "id": "c_3hq8z0v2k1ma",
            "id_c": "c_3hq8z0v2k1ma",
            "cuenta": "ana@ejemplo.com",
            "fecha": "2026-11-26T10:00:00Z",
            "de": "Ana <ana@ejemplo.com>",
            "para": "tu@ejemplo.com",
            "asunto": "Una factura",
            "extracto": "Te paso la factura",
            "leido": false,
            "carpetas": ["entrada"],
        })];
        if let Some(q) = q {
            correos.retain(|c| {
                c["asunto"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains(&q)
            });
        }
        return Respuesta::json(200, json!({"correos": correos, "siguiente": null}));
    }
    if peticion.metodo == "GET" && peticion.ruta.starts_with("/api/v1/correo/correos/") {
        let id = peticion.ruta.trim_start_matches("/api/v1/correo/correos/");
        if id != "c_3hq8z0v2k1ma" {
            return Respuesta::error(404, "no_esta", "No existe ese correo.");
        }
        return Respuesta::json(
            200,
            json!({
                "id": id,
                "id_c": id,
                "cuenta": "ana@ejemplo.com",
                "fecha": "2026-11-26T10:00:00Z",
                "de": "Ana <ana@ejemplo.com>",
                "para": "tu@ejemplo.com",
                "asunto": "Una factura",
                "texto": "Te paso la factura del mes.",
                "html": "<p>Te paso la factura del mes.</p>",
                "adjuntos": [{"indice": 0, "nombre": "factura.txt", "tipo": "text/plain", "tamano": 12}],
                "carpetas": ["entrada"],
                "destacado": false,
                "leido": false,
                "mensajes_en_hilo": 1,
                "cita": "[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Una factura»]"
            }),
        );
    }
    if peticion.metodo == "POST"
        && (peticion.ruta == "/api/v1/correo/enviar"
            || peticion.ruta == "/api/v1/correo/responder")
    {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        let mut guardado = estado.lock().unwrap();
        if peticion.ruta.ends_with("/enviar") {
            guardado.ultimo_envio = Some(cuerpo);
        } else {
            guardado.ultimo_responder = Some(cuerpo);
        }
        return Respuesta::json(
            200,
            json!({
                "id": "c_envio00000001",
                "id_c": "c_envio00000001",
                "envio": "envio-1",
                "estado": "enviado",
                "de": "ana@ejemplo.com",
                "para": ["tu@ejemplo.com"],
            }),
        );
    }
    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/correo/marcar" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        let ids = cuerpo.get("ids").cloned().unwrap_or_else(|| json!([]));
        estado.lock().unwrap().ultimo_marcar = Some(cuerpo);
        return Respuesta::json(200, json!({"hechos": ids, "errores": []}));
    }
    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/correo/mover" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        let ids = cuerpo.get("ids").cloned().unwrap_or_else(|| json!([]));
        estado.lock().unwrap().ultimo_mover = Some(cuerpo);
        return Respuesta::json(200, json!({"hechos": ids, "errores": []}));
    }

    // --- Archivos y espacios ------------------------------------------------------------------------------
    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/archivos/archivos" {
        let carpeta = peticion
            .consulta
            .get("carpeta")
            .cloned()
            .unwrap_or_default();
        let guardado = estado.lock().unwrap();
        let mut elementos = Vec::new();
        let prefijo = if carpeta.is_empty() {
            String::new()
        } else {
            format!("{carpeta}/")
        };
        let mut vistos: BTreeSet<String> = BTreeSet::new();
        for ruta in guardado.archivos_boveda.keys() {
            if let Some(resto) = ruta.strip_prefix(&prefijo) {
                if let Some((hijo, resto2)) = resto.split_once('/') {
                    let ruta_carpeta = format!("{prefijo}{hijo}");
                    if vistos.insert(ruta_carpeta.clone()) {
                        elementos.push(json!({
                            "id": null,
                            "tipo": "carpeta",
                            "titulo": hijo,
                            "ruta": ruta_carpeta,
                            "tamano": null,
                            "fecha": "2026-12-01T10:00:00Z",
                            "ruta_web": format!("/archivos/{ruta_carpeta}"),
                        }));
                    }
                    let _ = resto2;
                } else {
                    let datos = &guardado.archivos_boveda[ruta];
                    elementos.push(json!({
                        "id": id_para(ruta),
                        "tipo": "archivo",
                        "titulo": resto,
                        "ruta": ruta,
                        "tamano": datos.len(),
                        "fecha": "2026-12-01T10:00:00Z",
                        "ruta_web": format!("/archivos/{ruta}"),
                    }));
                }
            }
        }
        for ruta in &guardado.carpetas_boveda {
            if let Some(resto) = ruta.strip_prefix(&prefijo) {
                if !resto.contains('/') && vistos.insert(ruta.clone()) {
                    elementos.push(json!({
                        "id": null,
                        "tipo": "carpeta",
                        "titulo": resto,
                        "ruta": ruta,
                        "tamano": null,
                        "fecha": "2026-12-01T10:00:00Z",
                        "ruta_web": format!("/archivos/{ruta}"),
                    }));
                }
            }
        }
        return Respuesta::json(
            200,
            json!({
                "carpeta": carpeta,
                "total": elementos.len(),
                "truncado": false,
                "elementos": elementos,
                "siguiente": null,
            }),
        );
    }

    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/archivos/id" {
        let ruta = peticion.consulta.get("ruta").cloned().unwrap_or_default();
        let guardado = estado.lock().unwrap();
        let Some(datos) = guardado.archivos_boveda.get(&ruta) else {
            return Respuesta::error(404, "no_encontrado", "No existe ese archivo.");
        };
        let titulo = ruta.rsplit('/').next().unwrap_or(&ruta);
        return Respuesta::json(
            200,
            json!({
                "id": id_para(&ruta),
                "tipo": "archivo",
                "titulo": titulo,
                "ruta": ruta,
                "tamano": datos.len(),
                "fecha": "2026-12-01T10:00:00Z",
                "sha256": sha256_hex(datos),
                "en_papelera": false,
                "ruta_web": format!("/archivos/{ruta}"),
            }),
        );
    }

    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/archivos/descargar" {
        let espacio = peticion.consulta.get("espacio").cloned();
        let ruta = peticion.consulta.get("ruta").cloned();
        let id = peticion.consulta.get("id").cloned();
        let guardado = estado.lock().unwrap();
        let datos = match espacio.as_deref() {
            Some(espacio) => guardado.archivos_espacios.get(espacio).and_then(|m| {
                let ruta_real = m
                    .keys()
                    .find(|r| {
                        ruta.as_deref() == Some(r.as_str())
                            || id.as_deref() == Some(id_para(r).as_str())
                    })
                    .cloned()?;
                m.get(&ruta_real)
                    .cloned()
                    .map(|d| (ruta_real, d, espacio.to_string()))
            }),
            None => guardado
                .archivos_boveda
                .keys()
                .find(|r| {
                    ruta.as_deref() == Some(r.as_str())
                        || id.as_deref() == Some(id_para(r).as_str())
                })
                .map(|r| {
                    (
                        r.clone(),
                        guardado.archivos_boveda[r].clone(),
                        r.clone(),
                    )
                }),
        };
        let Some((ruta_real, datos, _)) = datos else {
            return Respuesta::error(404, "no_encontrado", "No existe ese archivo.");
        };
        let nombre = ruta_real.rsplit('/').next().unwrap_or(&ruta_real);
        return Respuesta::bytes(datos, "application/octet-stream", nombre, &id_para(&ruta_real));
    }

    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/archivos/subir" {
        let carpeta = peticion.consulta.get("carpeta").cloned().unwrap_or_default();
        let nombre = peticion.consulta.get("nombre").cloned().unwrap_or_else(|| "archivo".to_string());
        let espacio = peticion.consulta.get("espacio").cloned();
        let ruta = if carpeta.is_empty() {
            nombre
        } else {
            format!("{carpeta}/{nombre}")
        };
        let mut guardado = estado.lock().unwrap();
        match espacio {
            Some(espacio) => {
                guardado
                    .archivos_espacios
                    .entry(espacio)
                    .or_default()
                    .insert(ruta.clone(), peticion.cuerpo.clone());
            }
            None => {
                guardado
                    .archivos_boveda
                    .insert(ruta.clone(), peticion.cuerpo.clone());
            }
        }
        return Respuesta::json(
            200,
            json!({"id": id_para(&ruta), "ruta": ruta, "tamano": peticion.cuerpo.len()}),
        );
    }

    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/archivos/subidas" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        return Respuesta::json(
            200,
            json!({
                "id": "s_subida1",
                "carpeta": cuerpo.get("carpeta").cloned().unwrap_or(json!("")),
                "nombre": cuerpo.get("nombre").cloned().unwrap_or(json!("archivo")),
                "bytes": cuerpo.get("bytes").cloned().unwrap_or(json!(null)),
                "recibidos": 0,
                "caduca": "2026-12-02T10:00:00Z",
            }),
        );
    }
    if peticion.ruta.starts_with("/api/v1/archivos/subidas/") && peticion.ruta.ends_with("/trozos") {
        return Respuesta::json(
            200,
            json!({"id": "s_subida1", "recibidos": peticion.cuerpo.len(), "completo": true}),
        );
    }
    if peticion.ruta.starts_with("/api/v1/archivos/subidas/") && peticion.ruta.ends_with("/cerrar") {
        return Respuesta::json(200, json!({"id": "f_grande1", "ruta": "grande.bin", "tamano": 0}));
    }

    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/archivos/carpetas" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        let carpeta = cuerpo.get("carpeta").and_then(Value::as_str).unwrap_or("").to_string();
        let nombre = cuerpo.get("nombre").and_then(Value::as_str).unwrap_or("carpeta").to_string();
        let espacio = cuerpo.get("espacio").and_then(Value::as_str).map(str::to_string);
        let ruta = if carpeta.is_empty() {
            nombre
        } else {
            format!("{carpeta}/{nombre}")
        };
        let mut guardado = estado.lock().unwrap();
        match espacio {
            Some(espacio) => {
                guardado
                    .carpetas_espacios
                    .entry(espacio)
                    .or_default()
                    .insert(ruta.clone());
            }
            None => {
                guardado.carpetas_boveda.insert(ruta.clone());
            }
        }
        return Respuesta::json(200, json!({"ruta": ruta}));
    }

    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/archivos/mover" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        estado.lock().unwrap().ultimo_mover = Some(cuerpo);
        return Respuesta::json(200, json!({"ruta": "documentos/movido.txt", "id": id_para("documentos/movido.txt")}));
    }
    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/archivos/papelera" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        return Respuesta::json(200, json!({"ruta": cuerpo.get("ruta").cloned().unwrap_or(json!("")), "caduca": "2026-12-31T10:00:00Z"}));
    }
    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/archivos/compartir" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        return Respuesta::json(
            200,
            json!({
                "id": "e_7k2m9xqa",
                "tipo": "descarga",
                "documento": cuerpo.get("id").cloned().unwrap_or(json!(null)),
                "ruta": cuerpo.get("ruta").cloned().unwrap_or(json!(null)),
                "caduca": "2026-12-08T14:05:00Z",
                "usos": 1,
                "usos_hechos": 0,
                "vivo": true,
                "url": "https://atenea.ejemplo.com/api/v1/archivos/compartido/token",
            }),
        );
    }
    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/archivos/compartir" {
        return Respuesta::json(
            200,
            json!({"total": 1, "elementos": [{"id": "e_7k2m9xqa", "tipo": "descarga", "vivo": true}], "siguiente": null}),
        );
    }

    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/archivos/espacios" {
        let guardado = estado.lock().unwrap();
        if !guardado.espacios_disponibles {
            return Respuesta::error(404, "no_encontrado", "Todavía no hay espacios.");
        }
        return Respuesta::json(
            200,
            json!({"total": guardado.espacios.len(), "espacios": guardado.espacios}),
        );
    }

    // --- Espacios: endpoints de PR #2 (`listar`, `descargar`, `subir`, `carpeta`, `mover`, `borrar`)
    if peticion.ruta.starts_with("/api/v1/archivos/espacios/") {
        let resto = peticion
            .ruta
            .trim_start_matches("/api/v1/archivos/espacios/");
        if let Some((espacio, accion)) = resto.split_once('/') {
            let guardado_listo = estado.lock().unwrap().espacios_disponibles;
            if !guardado_listo {
                return Respuesta::error(404, "no_encontrado", "Todavía no hay espacios.");
            }
            match (peticion.metodo.as_str(), accion) {
                ("GET", "listar") => {
                    let ruta = peticion.consulta.get("ruta").cloned().unwrap_or_default();
                    let guardado = estado.lock().unwrap();
                    let Some(archivos) = guardado.archivos_espacios.get(espacio) else {
                        return Respuesta::error(404, "no_encontrado", "No existe ese espacio.");
                    };
                    let carpetas = guardado
                        .carpetas_espacios
                        .get(espacio)
                        .cloned()
                        .unwrap_or_default();
                    return Respuesta::json(
                        200,
                        json!({
                            "espacio": espacio,
                            "ruta": ruta,
                            "entradas": listar_espacio_de(espacio, archivos, &carpetas, &ruta),
                        }),
                    );
                }
                ("GET", "descargar") => {
                    let ruta = peticion.consulta.get("ruta").cloned().unwrap_or_default();
                    let guardado = estado.lock().unwrap();
                    let datos = guardado
                        .archivos_espacios
                        .get(espacio)
                        .and_then(|archivos| archivos.get(&ruta))
                        .cloned();
                    let Some(datos) = datos else {
                        return Respuesta::error(404, "no_encontrado", "No existe ese archivo.");
                    };
                    let nombre = ruta.rsplit('/').next().unwrap_or(&ruta);
                    return Respuesta::bytes(
                        datos,
                        "application/octet-stream",
                        nombre,
                        &id_para(&ruta),
                    );
                }
                ("PUT", "subir") => {
                    let ruta = peticion.consulta.get("ruta").cloned().unwrap_or_default();
                    let mut guardado = estado.lock().unwrap();
                    guardado
                        .archivos_espacios
                        .entry(espacio.to_string())
                        .or_default()
                        .insert(ruta.clone(), peticion.cuerpo.clone());
                    return Respuesta::json(
                        200,
                        json!({
                            "id": id_para(&ruta),
                            "ruta": ruta,
                            "tamano": peticion.cuerpo.len(),
                        }),
                    );
                }
                ("POST", "carpeta") => {
                    let cuerpo: Value =
                        serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
                    let ruta = cuerpo
                        .get("ruta")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .or_else(|| {
                            let carpeta = cuerpo
                                .get("carpeta")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim_matches('/');
                            let nombre = cuerpo.get("nombre").and_then(Value::as_str)?;
                            Some(if carpeta.is_empty() {
                                nombre.to_string()
                            } else {
                                format!("{carpeta}/{nombre}")
                            })
                        })
                        .unwrap_or_default();
                    if ruta.is_empty() {
                        return Respuesta::error(400, "peticion_mala", "Falta la ruta de la carpeta.");
                    }
                    let mut guardado = estado.lock().unwrap();
                    guardado
                        .carpetas_espacios
                        .entry(espacio.to_string())
                        .or_default()
                        .insert(ruta.clone());
                    return Respuesta::json(200, json!({"ruta": ruta}));
                }
                ("POST", "mover") => {
                    let cuerpo: Value =
                        serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
                    let de = cuerpo
                        .get("de")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let a = cuerpo
                        .get("a")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if de.is_empty() || a.is_empty() {
                        return Respuesta::error(400, "peticion_mala", "Faltan de y a.");
                    }
                    let mut guardado = estado.lock().unwrap();
                    let mut movidos = Vec::new();
                    if let Some(archivos) = guardado.archivos_espacios.get_mut(espacio) {
                        if let Some(datos) = archivos.remove(&de) {
                            archivos.insert(a.clone(), datos);
                            movidos.push((de.clone(), a.clone()));
                        }
                        let prefijo = format!("{de}/");
                        let sufijo: Vec<String> = archivos
                            .keys()
                            .filter(|r| r.starts_with(&prefijo))
                            .cloned()
                            .collect();
                        for vieja in sufijo {
                            if let Some(datos) = archivos.remove(&vieja) {
                                let nueva = format!("{a}/{}", &vieja[prefijo.len()..]);
                                archivos.insert(nueva.clone(), datos);
                                movidos.push((vieja, nueva));
                            }
                        }
                    }
                    if let Some(carpetas) = guardado.carpetas_espacios.get_mut(espacio) {
                        if carpetas.remove(&de) {
                            carpetas.insert(a.clone());
                        }
                        let prefijo = format!("{de}/");
                        let hijas: Vec<String> = carpetas
                            .iter()
                            .filter(|r| r.starts_with(&prefijo))
                            .cloned()
                            .collect();
                        for vieja in hijas {
                            carpetas.remove(&vieja);
                            carpetas.insert(format!("{a}/{}", &vieja[prefijo.len()..]));
                        }
                    }
                    return Respuesta::json(200, json!({"de": de, "a": a, "movidos": movidos}));
                }
                ("DELETE", "borrar") => {
                    let ruta = peticion.consulta.get("ruta").cloned().unwrap_or_default();
                    let mut guardado = estado.lock().unwrap();
                    let mut borrado = false;
                    if let Some(archivos) = guardado.archivos_espacios.get_mut(espacio) {
                        let prefijo = format!("{ruta}/");
                        let claves: Vec<String> = archivos
                            .keys()
                            .filter(|r| *r == &ruta || r.starts_with(&prefijo))
                            .cloned()
                            .collect();
                        for clave in claves {
                            archivos.remove(&clave);
                            borrado = true;
                        }
                    }
                    if let Some(carpetas) = guardado.carpetas_espacios.get_mut(espacio) {
                        let prefijo = format!("{ruta}/");
                        let claves: Vec<String> = carpetas
                            .iter()
                            .filter(|r| *r == &ruta || r.starts_with(&prefijo))
                            .cloned()
                            .collect();
                        for clave in claves {
                            carpetas.remove(&clave);
                            borrado = true;
                        }
                    }
                    return Respuesta::json(200, json!({"ruta": ruta, "borrado": borrado}));
                }
                _ => {}
            }
        }
    }

    if peticion.metodo == "GET"
        && peticion.ruta.starts_with("/api/v1/archivos/espacios/")
        && peticion.ruta.ends_with("/manifiesto")
    {
        let espacio = peticion
            .ruta
            .trim_start_matches("/api/v1/archivos/espacios/")
            .trim_end_matches("/manifiesto");
        let guardado = estado.lock().unwrap();
        if !guardado.espacios_disponibles {
            return Respuesta::error(404, "no_encontrado", "Todavía no hay espacios.");
        }
        let Some(archivos) = guardado.archivos_espacios.get(espacio) else {
            return Respuesta::error(404, "no_encontrado", "No existe ese espacio.");
        };
        let carpetas = guardado
            .carpetas_espacios
            .get(espacio)
            .cloned()
            .unwrap_or_default();
        return Respuesta::json(
            200,
            json!({
                "espacio": espacio,
                "generadoEn": "2026-12-17T10:00:00Z",
                "entradas": manifiesto_de(archivos, &carpetas),
            }),
        );
    }

    if peticion.metodo == "PUT"
        && peticion.ruta.starts_with("/api/v1/archivos/sync/perfiles/")
    {
        let dispositivo = peticion
            .ruta
            .trim_start_matches("/api/v1/archivos/sync/perfiles/");
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        let mut guardado = estado.lock().unwrap();
        if !guardado.perfiles_disponibles {
            return Respuesta::error(404, "no_encontrado", "Todavía no hay perfiles.");
        }
        guardado.perfiles.push(cuerpo.clone());
        guardado.ultimo_perfil = Some(cuerpo.clone());
        return Respuesta::json(
            200,
            json!({
                "dispositivo": dispositivo,
                "perfil": cuerpo,
            }),
        );
    }
    if peticion.metodo == "GET" && peticion.ruta == "/api/v1/archivos/sync/perfiles" {
        let guardado = estado.lock().unwrap();
        if let Some(codigo) = guardado.perfiles_error {
            return Respuesta::error(
                codigo,
                "fallo_interno",
                "Fallo de prueba al leer los perfiles.",
            );
        }
        if !guardado.perfiles_disponibles {
            return Respuesta::error(404, "no_encontrado", "Todavía no hay perfiles.");
        }
        return Respuesta::json(
            200,
            json!({"total": guardado.perfiles.len(), "perfiles": guardado.perfiles}),
        );
    }
    if peticion.metodo == "POST" && peticion.ruta == "/api/v1/archivos/sync/perfiles" {
        let cuerpo: Value = serde_json::from_slice(&peticion.cuerpo).unwrap_or(Value::Null);
        let mut guardado = estado.lock().unwrap();
        if !guardado.perfiles_disponibles {
            return Respuesta::error(404, "no_encontrado", "Todavía no hay perfiles.");
        }
        let mut perfil = cuerpo;
        if perfil.get("id").and_then(Value::as_str).unwrap_or("").is_empty() {
            perfil["id"] = json!("perfil-1");
        }
        guardado.perfiles.push(perfil.clone());
        guardado.ultimo_perfil = Some(perfil.clone());
        return Respuesta::json(200, json!({"perfil": perfil}));
    }

    Respuesta::error(
        404,
        "ruta_desconocida",
        &format!("No hay {} {}.", peticion.metodo, peticion.ruta),
    )
}
