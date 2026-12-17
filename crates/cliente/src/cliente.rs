// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Cliente HTTPS de la puerta de Atenea: habla con `/api/v1/...` con `Authorization: Bearer`
//! (contrato §4.2 y §5) y lleva `Idempotency-Key` en las escrituras.

use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_DISPOSITION, CONTENT_TYPE};
use reqwest::Url;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use atenea_contrato::{
    normalizar_codigo_emparejamiento, permisos_canonicos, Correo, CuentaCorreo, DocumentoArchivo,
    ElementoManifiesto, EnlaceCompartido, Espacio, ListaCorreos, ListaEnlaces,
    ListadoArchivos, ManifiestoEspacio, PerfilSync, Quien, RespuestaSubida, ResultadoBusqueda,
    ResultadoEnvio, ResultadoLote,
};

use crate::error::ErrorCliente;
use crate::tipos::{
    Credencial, DescargaArchivo, EnviarCorreo, ResponderCorreo, RespuestaManifiesto,
    ResultadoEspacios, ResultadoPerfilGuardado, ResultadoPerfiles,
};
use crate::util::{
    ahora_iso, clave_aleatoria, decodificar_porcentaje, escapar_segmento,
};

const TROZO_MAXIMO: usize = 8 * 1024 * 1024;

/// Un cliente de la puerta, reutilizable (clona barato: comparte el pool de conexiones).
#[derive(Clone)]
pub struct Cliente {
    servidor: String,
    clave: Option<String>,
    http: reqwest::Client,
}

#[derive(Clone)]
enum Cuerpo {
    Ninguno,
    Json(Value),
    Bytes(Vec<u8>),
}

struct RespuestaCruda {
    cuerpo: Vec<u8>,
    cabeceras: reqwest::header::HeaderMap,
}

impl Cliente {
    /// Crea el cliente contra la dirección de la puerta. Solo admite HTTPS o, en la propia
    /// máquina (`127.0.0.1`, `::1`, `localhost`), HTTP para pruebas.
    pub fn nuevo(servidor: &str, clave: Option<&str>) -> Result<Self, ErrorCliente> {
        let base = normalizar_servidor(servidor)?;
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .user_agent("atenea-cliente/0.1")
            .build()
            .map_err(|e| ErrorCliente::Red(e.to_string()))?;
        Ok(Self {
            servidor: base,
            clave: clave.map(|c| c.trim().to_string()).filter(|c| !c.is_empty()),
            http,
        })
    }

    pub fn con_credencial(credencial: &Credencial) -> Result<Self, ErrorCliente> {
        Self::nuevo(&credencial.servidor, Some(&credencial.clave))
    }

    pub fn servidor(&self) -> &str {
        &self.servidor
    }

    fn url(&self, ruta: &str, consulta: &[(&str, Option<String>)]) -> Result<Url, ErrorCliente> {
        let ruta = if ruta.starts_with('/') {
            ruta.to_string()
        } else {
            format!("/{ruta}")
        };
        let mut url = Url::parse(&format!("{}{}", self.servidor, ruta))
            .map_err(|e| ErrorCliente::Config(format!("URL no válida: {e}")))?;
        {
            let mut pares = url.query_pairs_mut();
            for (clave, valor) in consulta {
                if let Some(valor) = valor {
                    if !valor.is_empty() {
                        pares.append_pair(clave, valor);
                    }
                }
            }
        }
        Ok(url)
    }

    async fn ejecutar(
        &self,
        metodo: reqwest::Method,
        ruta: &str,
        consulta: &[(&str, Option<String>)],
        cuerpo: Cuerpo,
        sin_clave: bool,
        idempotencia: Option<&str>,
        aceptar: Option<&str>,
    ) -> Result<RespuestaCruda, ErrorCliente> {
        let url = self.url(ruta, consulta)?;
        let es_escritura = metodo != reqwest::Method::GET && metodo != reqwest::Method::HEAD;
        let mut peticion = self.http.request(metodo, url);
        peticion = peticion.header(
            ACCEPT,
            aceptar.unwrap_or("application/json"),
        );
        if !sin_clave {
            if let Some(clave) = &self.clave {
                peticion = peticion.header(AUTHORIZATION, format!("Bearer {clave}"));
            }
        }
        if es_escritura {
            let clave_idem = idempotencia
                .map(|c| c.to_string())
                .unwrap_or_else(clave_aleatoria);
            peticion = peticion.header("Idempotency-Key", clave_idem);
        }
        peticion = match cuerpo {
            Cuerpo::Ninguno => peticion,
            Cuerpo::Json(valor) => peticion
                .header(CONTENT_TYPE, "application/json; charset=utf-8")
                .body(serde_json::to_vec(&valor)?),
            Cuerpo::Bytes(bytes) => peticion
                .header(CONTENT_TYPE, "application/octet-stream")
                .body(bytes),
        };

        let respuesta = peticion
            .send()
            .await
            .map_err(|e| ErrorCliente::Red(e.to_string()))?;
        let estado = respuesta.status().as_u16();
        let cabeceras = respuesta.headers().clone();
        let cuerpo = respuesta
            .bytes()
            .await
            .map_err(|e| ErrorCliente::Red(e.to_string()))?
            .to_vec();

        if estado >= 200 && estado < 300 {
            return Ok(RespuestaCruda { cuerpo, cabeceras });
        }

        let (codigo, mensaje) = interpretar_error(&cuerpo, estado);
        Err(ErrorCliente::http(estado, codigo, mensaje))
    }

    async fn json<T: DeserializeOwned>(
        &self,
        metodo: reqwest::Method,
        ruta: &str,
        consulta: &[(&str, Option<String>)],
        cuerpo: Cuerpo,
        sin_clave: bool,
    ) -> Result<T, ErrorCliente> {
        let respuesta = self
            .ejecutar(metodo, ruta, consulta, cuerpo, sin_clave, None, None)
            .await?;
        serde_json::from_slice(&respuesta.cuerpo).map_err(|e| {
            ErrorCliente::Json(format!(
                "no se entiende la respuesta de {ruta}: {e} ({} bytes)",
                respuesta.cuerpo.len()
            ))
        })
    }

    async fn json_value(
        &self,
        metodo: reqwest::Method,
        ruta: &str,
        consulta: &[(&str, Option<String>)],
        cuerpo: Cuerpo,
    ) -> Result<Value, ErrorCliente> {
        let respuesta = self
            .ejecutar(metodo, ruta, consulta, cuerpo, false, None, None)
            .await?;
        if respuesta.cuerpo.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&respuesta.cuerpo).map_err(|e| {
            ErrorCliente::Json(format!(
                "no se entiende la respuesta de {ruta}: {e}"
            ))
        })
    }

    // --- Puerta: salud y dispositivos ---------------------------------------------------------------------

    pub async fn salud(&self) -> Result<Value, ErrorCliente> {
        let respuesta = self
            .ejecutar(
                reqwest::Method::GET,
                "/salud",
                &[],
                Cuerpo::Ninguno,
                true,
                None,
                None,
            )
            .await?;
        serde_json::from_slice(&respuesta.cuerpo)
            .map_err(|e| ErrorCliente::Json(e.to_string()))
    }

    /// `POST /api/v1/dispositivos/emparejar` (§4.2). Normaliza el código y devuelve la credencial.
    pub async fn emparejar(
        &self,
        codigo: &str,
        nombre: &str,
    ) -> Result<Credencial, ErrorCliente> {
        let codigo = normalizar_codigo_emparejamiento(codigo).ok_or_else(|| {
            ErrorCliente::Config(
                "El código de emparejamiento no vale: son 8 caracteres de base32 de Crockford.".to_string(),
            )
        })?;
        let nombre = nombre.trim();
        if nombre.is_empty() {
            return Err(ErrorCliente::Config(
                "Falta el nombre del dispositivo.".to_string(),
            ));
        }
        let respuesta = self
            .ejecutar(
                reqwest::Method::POST,
                "/api/v1/dispositivos/emparejar",
                &[],
                Cuerpo::Json(json!({ "codigo": codigo, "nombre": nombre })),
                true,
                None,
                None,
            )
            .await?;
        let valor: Value = serde_json::from_slice(&respuesta.cuerpo)
            .map_err(|e| ErrorCliente::Json(e.to_string()))?;
        let dispositivo_id = valor
            .get("id")
            .or_else(|| valor.get("dispositivo_id"))
            .and_then(Value::as_str)
            .ok_or_else(|| ErrorCliente::Json("la respuesta no trae el id del dispositivo".to_string()))?
            .to_string();
        let clave = valor
            .get("clave")
            .and_then(Value::as_str)
            .ok_or_else(|| ErrorCliente::Json("la respuesta no trae la clave".to_string()))?
            .to_string();
        let permisos = valor
            .get("permisos")
            .map(|v| match v {
                Value::String(s) => s.clone(),
                Value::Array(lista) => permisos_canonicos(
                    lista.iter().filter_map(Value::as_str).collect::<Vec<_>>(),
                ),
                _ => "leer".to_string(),
            })
            .unwrap_or_else(|| "leer".to_string());
        Ok(Credencial {
            dispositivo_id,
            servidor: self.servidor.clone(),
            nombre: valor
                .get("nombre")
                .and_then(Value::as_str)
                .unwrap_or(nombre)
                .to_string(),
            tipo: valor
                .get("tipo")
                .and_then(Value::as_str)
                .unwrap_or("dispositivo")
                .to_string(),
            permisos,
            sujeto: valor.get("sujeto").and_then(Value::as_str).map(str::to_string),
            clave,
            emparejado: valor
                .get("creado")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| Some(ahora_iso())),
        })
    }

    /// `GET /api/v1/dispositivos/quien` (§4.3).
    pub async fn quien(&self) -> Result<Quien, ErrorCliente> {
        self.json(
            reqwest::Method::GET,
            "/api/v1/dispositivos/quien",
            &[],
            Cuerpo::Ninguno,
            false,
        )
        .await
    }

    /// La búsqueda conjunta de la puerta (§7).
    pub async fn buscar(
        &self,
        q: &str,
        limite: Option<u32>,
        despues: Option<&str>,
    ) -> Result<ResultadoBusqueda, ErrorCliente> {
        let consulta = [
            ("q", Some(q.to_string())),
            ("limite", limite.map(|n| n.to_string())),
            ("despues", despues.map(str::to_string)),
        ];
        self.json(
            reqwest::Method::GET,
            "/api/v1/buscar",
            &consulta,
            Cuerpo::Ninguno,
            false,
        )
        .await
    }

    // --- Correo -------------------------------------------------------------------------------------------

    pub async fn correo_cuentas(&self) -> Result<Vec<CuentaCorreo>, ErrorCliente> {
        let valor = self
            .json_value(
                reqwest::Method::GET,
                "/api/v1/correo/cuentas",
                &[],
                Cuerpo::Ninguno,
            )
            .await?;
        let lista = match &valor {
            Value::Array(_) => valor,
            Value::Object(mapa) => mapa
                .get("cuentas")
                .cloned()
                .unwrap_or_else(|| Value::Array(Vec::new())),
            _ => return Err(ErrorCliente::Json("lista de cuentas inesperada".to_string())),
        };
        Ok(serde_json::from_value(lista)?)
    }

    pub async fn correo_carpetas(
        &self,
        cuenta: Option<&str>,
    ) -> Result<Vec<atenea_contrato::CarpetasCuenta>, ErrorCliente> {
        let consulta = [("cuenta", cuenta.map(str::to_string))];
        let valor = self
            .json_value(
                reqwest::Method::GET,
                "/api/v1/correo/carpetas",
                &consulta,
                Cuerpo::Ninguno,
            )
            .await?;
        match valor {
            Value::Array(_) => Ok(serde_json::from_value(valor)?),
            Value::Object(ref mapa) => {
                if mapa.contains_key("cuenta") {
                    return Ok(vec![serde_json::from_value(valor)?]);
                }
                if let Some(Value::Array(carpetas)) = mapa.get("carpetas") {
                    return Ok(vec![atenea_contrato::CarpetasCuenta {
                        cuenta: String::new(),
                        carpetas: serde_json::from_value(serde_json::Value::Array(carpetas.clone()))?,
                    }]);
                }
                Ok(Vec::new())
            }
            _ => Ok(Vec::new()),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn correo_listar(
        &self,
        cuenta: Option<&str>,
        carpeta: Option<&str>,
        q: Option<&str>,
        limite: Option<u32>,
        despues: Option<&str>,
    ) -> Result<ListaCorreos, ErrorCliente> {
        let consulta = [
            ("cuenta", cuenta.map(str::to_string)),
            ("carpeta", carpeta.map(str::to_string)),
            ("q", q.map(str::to_string)),
            ("limite", limite.map(|n| n.to_string())),
            ("despues", despues.map(str::to_string)),
        ];
        let valor = self
            .json_value(
                reqwest::Method::GET,
                "/api/v1/correo/correos",
                &consulta,
                Cuerpo::Ninguno,
            )
            .await?;
        match valor {
            Value::Array(_) => {
                let correos = serde_json::from_value(valor)?;
                Ok(ListaCorreos {
                    correos,
                    siguiente: None,
                    total: None,
                    mostrando: None,
                })
            }
            Value::Object(_) => Ok(serde_json::from_value(valor)?),
            _ => Ok(ListaCorreos::default()),
        }
    }

    pub async fn correo_leer(
        &self,
        id: &str,
        cuenta: Option<&str>,
        copia: Option<&str>,
        marcar_leido: bool,
    ) -> Result<Correo, ErrorCliente> {
        let ruta = format!("/api/v1/correo/correos/{}", escapar_segmento(id));
        let consulta = [
            ("cuenta", cuenta.map(str::to_string)),
            ("copia", copia.map(str::to_string)),
            (
                "marcar_leido",
                if marcar_leido {
                    Some("1".to_string())
                } else {
                    None
                },
            ),
        ];
        self.json(
            reqwest::Method::GET,
            &ruta,
            &consulta,
            Cuerpo::Ninguno,
            false,
        )
        .await
    }

    pub async fn correo_enviar(
        &self,
        correo: &EnviarCorreo,
    ) -> Result<ResultadoEnvio, ErrorCliente> {
        self.json(
            reqwest::Method::POST,
            "/api/v1/correo/enviar",
            &[],
            Cuerpo::Json(serde_json::to_value(correo)?),
            false,
        )
        .await
    }

    pub async fn correo_responder(
        &self,
        respuesta: &ResponderCorreo,
    ) -> Result<ResultadoEnvio, ErrorCliente> {
        self.json(
            reqwest::Method::POST,
            "/api/v1/correo/responder",
            &[],
            Cuerpo::Json(serde_json::to_value(respuesta)?),
            false,
        )
        .await
    }

    pub async fn correo_marcar(
        &self,
        ids: &[String],
        leido: Option<bool>,
        destacado: Option<bool>,
        cuenta: Option<&str>,
        copia: Option<&str>,
    ) -> Result<ResultadoLote, ErrorCliente> {
        let mut cuerpo = json!({ "ids": ids });
        if let Some(leido) = leido {
            cuerpo["leido"] = json!(leido);
        }
        if let Some(destacado) = destacado {
            cuerpo["destacado"] = json!(destacado);
        }
        if let Some(cuenta) = cuenta {
            cuerpo["cuenta"] = json!(cuenta);
        }
        if let Some(copia) = copia {
            cuerpo["copia"] = json!(copia);
        }
        self.json(
            reqwest::Method::POST,
            "/api/v1/correo/marcar",
            &[],
            Cuerpo::Json(cuerpo),
            false,
        )
        .await
    }

    pub async fn correo_mover(
        &self,
        ids: &[String],
        destino: &str,
        cuenta: Option<&str>,
        copia: Option<&str>,
    ) -> Result<ResultadoLote, ErrorCliente> {
        let mut cuerpo = json!({ "ids": ids, "destino": destino });
        if let Some(cuenta) = cuenta {
            cuerpo["cuenta"] = json!(cuenta);
        }
        if let Some(copia) = copia {
            cuerpo["copia"] = json!(copia);
        }
        self.json(
            reqwest::Method::POST,
            "/api/v1/correo/mover",
            &[],
            Cuerpo::Json(cuerpo),
            false,
        )
        .await
    }

    /// Borrar en Correo es mover a la papelera (así lo hace la API y el comando `atenea`).
    pub async fn correo_borrar(
        &self,
        ids: &[String],
        cuenta: Option<&str>,
        copia: Option<&str>,
    ) -> Result<ResultadoLote, ErrorCliente> {
        self.correo_mover(ids, "papelera", cuenta, copia).await
    }

    // --- Archivos -----------------------------------------------------------------------------------------

    pub async fn archivos_listar(
        &self,
        carpeta: &str,
        limite: Option<u32>,
        despues: Option<&str>,
        espacio: Option<&str>,
    ) -> Result<ListadoArchivos, ErrorCliente> {
        let consulta = [
            ("carpeta", Some(carpeta.to_string())),
            ("limite", limite.map(|n| n.to_string())),
            ("despues", despues.map(str::to_string)),
            ("espacio", espacio.map(str::to_string)),
        ];
        self.json(
            reqwest::Method::GET,
            "/api/v1/archivos/archivos",
            &consulta,
            Cuerpo::Ninguno,
            false,
        )
        .await
    }

    pub async fn archivos_descargar(
        &self,
        id: Option<&str>,
        ruta: Option<&str>,
        espacio: Option<&str>,
    ) -> Result<DescargaArchivo, ErrorCliente> {
        let consulta = [
            ("id", id.map(str::to_string)),
            ("ruta", ruta.map(str::to_string)),
            ("espacio", espacio.map(str::to_string)),
        ];
        let respuesta = self
            .ejecutar(
                reqwest::Method::GET,
                "/api/v1/archivos/descargar",
                &consulta,
                Cuerpo::Ninguno,
                false,
                None,
                Some("*/*"),
            )
            .await?;
        let cabecera_disp = respuesta
            .cabeceras
            .get(CONTENT_DISPOSITION)
            .and_then(|v| v.to_str().ok());
        let nombre = nombre_de_disposicion(cabecera_disp);
        let tipo = respuesta
            .cabeceras
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_string();
        let id_archivo = respuesta
            .cabeceras
            .get("x-atenea-id")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        Ok(DescargaArchivo {
            nombre,
            tipo,
            datos: respuesta.cuerpo,
            id: id_archivo,
        })
    }

    pub async fn archivos_subir(
        &self,
        carpeta: &str,
        nombre: &str,
        datos: &[u8],
        espacio: Option<&str>,
    ) -> Result<RespuestaSubida, ErrorCliente> {
        if datos.len() <= TROZO_MAXIMO {
            let consulta = [
                ("carpeta", Some(carpeta.to_string())),
                ("nombre", Some(nombre.to_string())),
                ("espacio", espacio.map(str::to_string)),
            ];
            let respuesta = self
                .ejecutar(
                    reqwest::Method::POST,
                    "/api/v1/archivos/subir",
                    &consulta,
                    Cuerpo::Bytes(datos.to_vec()),
                    false,
                    None,
                    None,
                )
                .await?;
            return serde_json::from_slice(&respuesta.cuerpo)
                .map_err(|e| ErrorCliente::Json(e.to_string()));
        }

        // Lo grande, por trozos de 8 MiB (contrato §5).
        let mut preparar = json!({
            "carpeta": carpeta,
            "nombre": nombre,
            "bytes": datos.len(),
        });
        if let Some(espacio) = espacio {
            preparar["espacio"] = json!(espacio);
        }
        let subida: RespuestaSubida = self
            .json(
                reqwest::Method::POST,
                "/api/v1/archivos/subidas",
                &[],
                Cuerpo::Json(preparar),
                false,
            )
            .await?;
        if subida.id.is_empty() {
            return Err(ErrorCliente::Json(
                "el servidor no ha dado id a la subida por trozos".to_string(),
            ));
        }
        let id_subida = subida.id.clone();
        let mut desde = 0usize;
        while desde < datos.len() {
            let fin = (desde + TROZO_MAXIMO).min(datos.len());
            let consulta = [("desde", Some(desde.to_string()))];
            let ruta = format!(
                "/api/v1/archivos/subidas/{}/trozos",
                escapar_segmento(&id_subida)
            );
            match self
                .ejecutar(
                    reqwest::Method::PUT,
                    &ruta,
                    &consulta,
                    Cuerpo::Bytes(datos[desde..fin].to_vec()),
                    false,
                    None,
                    None,
                )
                .await
            {
                Ok(_respuesta) => {}
                Err(error) => {
                    let _ = self
                        .ejecutar(
                            reqwest::Method::DELETE,
                            &format!(
                                "/api/v1/archivos/subidas/{}",
                                escapar_segmento(&id_subida)
                            ),
                            &[],
                            Cuerpo::Ninguno,
                            false,
                            None,
                            None,
                        )
                        .await;
                    return Err(error);
                }
            }
            desde = fin;
        }
        let ruta_cerrar = format!(
            "/api/v1/archivos/subidas/{}/cerrar",
            escapar_segmento(&id_subida)
        );
        let respuesta = self
            .ejecutar(
                reqwest::Method::POST,
                &ruta_cerrar,
                &[],
                Cuerpo::Ninguno,
                false,
                None,
                None,
            )
            .await?;
        serde_json::from_slice(&respuesta.cuerpo)
            .map_err(|e| ErrorCliente::Json(e.to_string()))
    }

    pub async fn archivos_crear_carpeta(
        &self,
        carpeta: &str,
        nombre: &str,
        espacio: Option<&str>,
    ) -> Result<String, ErrorCliente> {
        let mut cuerpo = json!({ "carpeta": carpeta, "nombre": nombre });
        if let Some(espacio) = espacio {
            cuerpo["espacio"] = json!(espacio);
        }
        let valor = self
            .json_value(
                reqwest::Method::POST,
                "/api/v1/archivos/carpetas",
                &[],
                Cuerpo::Json(cuerpo),
            )
            .await?;
        Ok(valor
            .get("ruta")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| {
                if carpeta.is_empty() {
                    nombre.to_string()
                } else {
                    format!("{carpeta}/{nombre}")
                }
            }))
    }

    pub async fn archivos_mover(
        &self,
        id: Option<&str>,
        ruta: Option<&str>,
        carpeta: Option<&str>,
        nombre: Option<&str>,
        espacio: Option<&str>,
    ) -> Result<Value, ErrorCliente> {
        let mut cuerpo = json!({});
        if let Some(id) = id {
            cuerpo["id"] = json!(id);
        }
        if let Some(ruta) = ruta {
            cuerpo["ruta"] = json!(ruta);
        }
        if let Some(carpeta) = carpeta {
            cuerpo["carpeta"] = json!(carpeta);
        }
        if let Some(nombre) = nombre {
            cuerpo["nombre"] = json!(nombre);
        }
        if let Some(espacio) = espacio {
            cuerpo["espacio"] = json!(espacio);
        }
        self.json_value(
            reqwest::Method::POST,
            "/api/v1/archivos/mover",
            &[],
            Cuerpo::Json(cuerpo),
        )
        .await
    }

    pub async fn archivos_borrar(
        &self,
        id: Option<&str>,
        ruta: Option<&str>,
        espacio: Option<&str>,
    ) -> Result<Value, ErrorCliente> {
        let mut cuerpo = json!({});
        if let Some(id) = id {
            cuerpo["id"] = json!(id);
        }
        if let Some(ruta) = ruta {
            cuerpo["ruta"] = json!(ruta);
        }
        if let Some(espacio) = espacio {
            cuerpo["espacio"] = json!(espacio);
        }
        self.json_value(
            reqwest::Method::POST,
            "/api/v1/archivos/papelera",
            &[],
            Cuerpo::Json(cuerpo),
        )
        .await
    }

    pub async fn archivos_compartir(
        &self,
        id: Option<&str>,
        ruta: Option<&str>,
        caduca: Option<u64>,
        usos: Option<u32>,
        espacio: Option<&str>,
    ) -> Result<EnlaceCompartido, ErrorCliente> {
        let mut cuerpo = json!({});
        if let Some(id) = id {
            cuerpo["id"] = json!(id);
        }
        if let Some(ruta) = ruta {
            cuerpo["ruta"] = json!(ruta);
        }
        if let Some(caduca) = caduca {
            cuerpo["caduca"] = json!(caduca);
        }
        if let Some(usos) = usos {
            cuerpo["usos"] = json!(usos);
        }
        if let Some(espacio) = espacio {
            cuerpo["espacio"] = json!(espacio);
        }
        self.json(
            reqwest::Method::POST,
            "/api/v1/archivos/compartir",
            &[],
            Cuerpo::Json(cuerpo),
            false,
        )
        .await
    }

    pub async fn archivos_enlaces(&self) -> Result<ListaEnlaces, ErrorCliente> {
        let valor = self
            .json_value(
                reqwest::Method::GET,
                "/api/v1/archivos/compartir",
                &[("limite", Some("200".to_string()))],
                Cuerpo::Ninguno,
            )
            .await?;
        match valor {
            Value::Array(_) => {
                let elementos = serde_json::from_value(valor)?;
                Ok(ListaEnlaces {
                    total: None,
                    elementos,
                    siguiente: None,
                })
            }
            _ => Ok(serde_json::from_value(valor)?),
        }
    }

    pub async fn documento_por_id(&self, id: &str) -> Result<DocumentoArchivo, ErrorCliente> {
        self.json(
            reqwest::Method::GET,
            &format!("/api/v1/archivos/resolver/{}", escapar_segmento(id)),
            &[],
            Cuerpo::Ninguno,
            false,
        )
        .await
    }

    pub async fn documento_por_ruta(&self, ruta: &str) -> Result<DocumentoArchivo, ErrorCliente> {
        self.json(
            reqwest::Method::GET,
            "/api/v1/archivos/id",
            &[("ruta", Some(ruta.to_string()))],
            Cuerpo::Ninguno,
            false,
        )
        .await
    }

    // --- Espacios y perfiles de sincronización (resilientes) ----------------------------------------------

    /// `GET /api/v1/archivos/espacios`. Si el servidor aún no expone espacios, devuelve `disponible: false`
    /// y un aviso en vez de fallar: la UI sigue enseñando la Bóveda.
    pub async fn listar_espacios(&self) -> Result<ResultadoEspacios, ErrorCliente> {
        let respuesta = match self
            .ejecutar(
                reqwest::Method::GET,
                "/api/v1/archivos/espacios",
                &[],
                Cuerpo::Ninguno,
                false,
                None,
                None,
            )
            .await
        {
            Ok(respuesta) => respuesta,
            Err(error) if error.es_no_disponible() => {
                return Ok(ResultadoEspacios {
                    disponible: false,
                    espacios: Vec::new(),
                    siguiente: None,
                    aviso: Some(
                        "Este servidor todavía no expone espacios; enseña la Bóveda.".to_string(),
                    ),
                });
            }
            Err(error) => return Err(error),
        };
        let valor: Value = serde_json::from_slice(&respuesta.cuerpo)?;
        let (espacios, siguiente) = match valor {
            Value::Array(_) => (serde_json::from_value::<Vec<Espacio>>(valor)?, None),
            Value::Object(mapa) => {
                let lista = mapa
                    .get("espacios")
                    .cloned()
                    .unwrap_or_else(|| Value::Array(Vec::new()));
                let espacios = serde_json::from_value::<Vec<Espacio>>(lista)?;
                let siguiente = mapa
                    .get("siguiente")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                (espacios, siguiente)
            }
            _ => (Vec::new(), None),
        };
        Ok(ResultadoEspacios {
            disponible: true,
            espacios,
            siguiente,
            aviso: None,
        })
    }

    /// El manifiesto de un espacio (`GET /api/v1/archivos/espacios/:id/manifiesto`). Para la Bóveda
    /// (`boveda`) o para un servidor sin `/espacios`, se arma listando la bóveda por carpetas.
    pub async fn manifiesto_espacio(
        &self,
        espacio: &str,
    ) -> Result<RespuestaManifiesto, ErrorCliente> {
        if es_boveda(espacio) {
            return self.manifiesto_boveda().await;
        }
        let ruta = format!(
            "/api/v1/archivos/espacios/{}/manifiesto",
            escapar_segmento(espacio)
        );
        let respuesta = match self
            .ejecutar(
                reqwest::Method::GET,
                &ruta,
                &[],
                Cuerpo::Ninguno,
                false,
                None,
                None,
            )
            .await
        {
            Ok(respuesta) => respuesta,
            Err(error) if error.es_no_disponible() => {
                return Ok(RespuestaManifiesto {
                    disponible: false,
                    manifiesto: ManifiestoEspacio::default(),
                    aviso: Some(format!(
                        "Este servidor todavía no expone el manifiesto del espacio «{espacio}»."
                    )),
                });
            }
            Err(error) => return Err(error),
        };
        let valor: Value = serde_json::from_slice(&respuesta.cuerpo)?;
        let mut manifiesto = match valor {
            Value::Array(_) => ManifiestoEspacio {
                elementos: serde_json::from_value(valor)?,
                ..ManifiestoEspacio::default()
            },
            Value::Object(_) => serde_json::from_value(valor)?,
            _ => ManifiestoEspacio::default(),
        };
        if manifiesto.espacio.is_none() && manifiesto.id.is_none() {
            manifiesto.espacio = Some(espacio.to_string());
        }
        Ok(RespuestaManifiesto {
            disponible: true,
            manifiesto,
            aviso: None,
        })
    }

    async fn manifiesto_boveda(&self) -> Result<RespuestaManifiesto, ErrorCliente> {
        let mut elementos = Vec::new();
        let mut pendientes = vec![String::new()];
        let mut visitadas = 0usize;
        while let Some(carpeta) = pendientes.pop() {
            visitadas += 1;
            if visitadas > 10_000 {
                break;
            }
            let mut despues: Option<String> = None;
            loop {
                let listado = match self
                    .archivos_listar(&carpeta, Some(200), despues.as_deref(), None)
                    .await
                {
                    Ok(listado) => listado,
                    Err(error) if error.es_no_disponible() => {
                        return Ok(RespuestaManifiesto {
                            disponible: false,
                            manifiesto: ManifiestoEspacio::default(),
                            aviso: Some(
                                "Este servidor todavía no expone el listado de archivos.".to_string(),
                            ),
                        });
                    }
                    Err(error) => return Err(error),
                };
                for elemento in &listado.elementos {
                    if elemento.tipo == "carpeta" {
                        pendientes.push(elemento.ruta.clone());
                    } else {
                        let mut manifiesto = ElementoManifiesto {
                            ruta: elemento.ruta.clone(),
                            tipo: "archivo".to_string(),
                            id: elemento.id.clone(),
                            tamano: elemento.tamano,
                            fecha: elemento.fecha.clone(),
                            mtime: None,
                            sha256: None,
                            extra: serde_json::Map::new(),
                        };
                        // Enriquecer con /id por ruta para tener sha256 (si el servidor lo da).
                        if let Ok(documento) = self.documento_por_ruta(&elemento.ruta).await {
                            manifiesto.id = Some(documento.id);
                            manifiesto.sha256 = documento.sha256;
                            manifiesto.tamano = documento.tamano.or(manifiesto.tamano);
                            manifiesto.fecha = documento.fecha.or(manifiesto.fecha);
                        }
                        elementos.push(manifiesto);
                    }
                }
                match listado.siguiente {
                    Some(siguiente) if !siguiente.is_empty() => despues = Some(siguiente),
                    _ => break,
                }
            }
        }
        elementos.sort_by(|a, b| a.ruta.cmp(&b.ruta));
        Ok(RespuestaManifiesto {
            disponible: true,
            manifiesto: ManifiestoEspacio {
                espacio: Some("boveda".to_string()),
                elementos,
                ..ManifiestoEspacio::default()
            },
            aviso: None,
        })
    }

    pub async fn perfiles_sync(&self) -> Result<ResultadoPerfiles, ErrorCliente> {
        let respuesta = match self
            .ejecutar(
                reqwest::Method::GET,
                "/api/v1/archivos/sync/perfiles",
                &[],
                Cuerpo::Ninguno,
                false,
                None,
                None,
            )
            .await
        {
            Ok(respuesta) => respuesta,
            Err(error) if error.es_no_disponible() => {
                return Ok(ResultadoPerfiles {
                    disponible: false,
                    perfiles: Vec::new(),
                    aviso: Some(
                        "Este servidor todavía no guarda perfiles de sincronización; se guardan en este dispositivo."
                            .to_string(),
                    ),
                });
            }
            Err(error) => return Err(error),
        };
        let valor: Value = serde_json::from_slice(&respuesta.cuerpo)?;
        let perfiles = match valor {
            Value::Array(_) => serde_json::from_value::<Vec<PerfilSync>>(valor)?,
            Value::Object(ref mapa) => mapa
                .get("perfiles")
                .cloned()
                .map(serde_json::from_value::<Vec<PerfilSync>>)
                .transpose()?
                .unwrap_or_default(),
            _ => Vec::new(),
        };
        Ok(ResultadoPerfiles {
            disponible: true,
            perfiles,
            aviso: None,
        })
    }

    pub async fn guardar_perfil_sync(
        &self,
        perfil: &PerfilSync,
    ) -> Result<ResultadoPerfilGuardado, ErrorCliente> {
        let cuerpo = Cuerpo::Json(serde_json::to_value(perfil)?);
        let respuesta = match self
            .ejecutar(
                reqwest::Method::POST,
                "/api/v1/archivos/sync/perfiles",
                &[],
                cuerpo.clone(),
                false,
                None,
                None,
            )
            .await
        {
            Ok(respuesta) => respuesta,
            Err(error) if error.es_http(405) => {
                match self
                    .ejecutar(
                        reqwest::Method::PUT,
                        "/api/v1/archivos/sync/perfiles",
                        &[],
                        cuerpo,
                        false,
                        None,
                        None,
                    )
                    .await
                {
                    Ok(respuesta) => respuesta,
                    Err(error) if error.es_no_disponible() => {
                        return Ok(ResultadoPerfilGuardado {
                            disponible: false,
                            perfil: perfil.clone(),
                            aviso: Some(
                                "Este servidor todavía no guarda perfiles de sincronización; se guardan en este dispositivo."
                                    .to_string(),
                            ),
                        });
                    }
                    Err(error) => return Err(error),
                }
            }
            Err(error) if error.es_no_disponible() => {
                return Ok(ResultadoPerfilGuardado {
                    disponible: false,
                    perfil: perfil.clone(),
                    aviso: Some(
                        "Este servidor todavía no guarda perfiles de sincronización; se guardan en este dispositivo."
                            .to_string(),
                    ),
                });
            }
            Err(error) => return Err(error),
        };
        let valor: Value = if respuesta.cuerpo.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&respuesta.cuerpo)?
        };
        let mut guardado = perfil.clone();
        if let Some(objeto) = valor.get("perfil") {
            if let Ok(parseado) = serde_json::from_value::<PerfilSync>(objeto.clone()) {
                guardado = parseado;
            }
        } else if valor.is_object() && valor.get("id").is_some() {
            if let Ok(parseado) = serde_json::from_value::<PerfilSync>(valor.clone()) {
                guardado = parseado;
            }
        }
        Ok(ResultadoPerfilGuardado {
            disponible: true,
            perfil: guardado,
            aviso: None,
        })
    }
}

fn es_boveda(espacio: &str) -> bool {
    let normal = espacio.trim().to_lowercase();
    normal.is_empty() || normal == "boveda" || normal == "bóveda"
}

fn normalizar_servidor(servidor: &str) -> Result<String, ErrorCliente> {
    let limpio = servidor.trim();
    if limpio.is_empty() {
        return Err(ErrorCliente::Config(
            "Falta la dirección del servidor.".to_string(),
        ));
    }
    let url = Url::parse(limpio)
        .map_err(|_| ErrorCliente::Config(format!("La dirección «{servidor}» no es una URL.")))?;
    let esquema = url.scheme().to_lowercase();
    let host = url
        .host_str()
        .map(|h| h.trim_matches(['[', ']']).to_lowercase())
        .unwrap_or_default();
    if host.is_empty() {
        return Err(ErrorCliente::Config(format!(
            "La dirección «{servidor}» no tiene servidor."
        )));
    }
    let es_local = matches!(host.as_str(), "127.0.0.1" | "::1" | "localhost");
    if esquema != "https" && !(esquema == "http" && es_local) {
        return Err(ErrorCliente::Config(
            "La dirección tiene que ser HTTPS (o HTTP en 127.0.0.1 para pruebas).".to_string(),
        ));
    }
    let mut base = url;
    base.set_query(None);
    base.set_fragment(None);
    let ruta = base.path().trim_end_matches('/').to_string();
    base.set_path(if ruta.is_empty() { "/" } else { &ruta });
    let mut texto = base.to_string();
    while texto.ends_with('/') {
        texto.pop();
    }
    Ok(texto)
}

fn interpretar_error(cuerpo: &[u8], estado: u16) -> (String, String) {
    if let Ok(valor) = serde_json::from_slice::<Value>(cuerpo) {
        if let Some(error) = valor.get("error") {
            let codigo = error
                .get("codigo")
                .and_then(Value::as_str)
                .unwrap_or("error_desconocido")
                .to_string();
            let mensaje = error
                .get("mensaje")
                .and_then(Value::as_str)
                .unwrap_or("El servidor ha contestado con un error.")
                .to_string();
            return (codigo, mensaje);
        }
    }
    let texto = String::from_utf8_lossy(cuerpo).trim().to_string();
    if texto.is_empty() {
        (
            "error_desconocido".to_string(),
            format!("El servidor ha contestado {estado}."),
        )
    } else {
        ("error_desconocido".to_string(), texto)
    }
}

fn nombre_de_disposicion(cabecera: Option<&str>) -> Option<String> {
    let cabecera = cabecera?;
    // filename*=UTF-8''...
    if let Some(pos) = cabecera.to_lowercase().find("filename*=") {
        let resto = &cabecera[pos + "filename*=".len()..];
        let valor = resto.split(';').next().unwrap_or("").trim();
        if let Some((_, codificado)) = valor.split_once("''") {
            return Some(decodificar_porcentaje(codificado.trim_matches('"')));
        }
    }
    if let Some(pos) = cabecera.to_lowercase().find("filename=") {
        let resto = &cabecera[pos + "filename=".len()..];
        let valor = resto.split(';').next().unwrap_or("").trim();
        return Some(valor.trim_matches('"').to_string());
    }
    None
}

