// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

mod comun;

use atenea_cliente::cache::CacheLocal;
use atenea_cliente::tipos::{Credencial, EnviarCorreo, ResponderCorreo};
use atenea_cliente::{Cliente, ErrorCliente};
use comun::Juguete;

fn clave_de(juguete: &Juguete) -> String {
    juguete.estado.lock().unwrap().clave.clone()
}

#[tokio::test]
async fn emparejar_y_quien_contra_el_juguete() {
    let juguete = Juguete::levantar().await;
    let anonimo = Cliente::nuevo(&juguete.url, None).unwrap();
    let credencial = anonimo
        .emparejar(" abcd-2345 ", "Portatil")
        .await
        .unwrap();
    assert_eq!(credencial.dispositivo_id, "disp_1");
    assert_eq!(credencial.nombre, "Portatil");
    assert_eq!(credencial.permisos, "leer,enviar,gestionar");
    assert_eq!(credencial.servidor, juguete.url);
    assert!(!credencial.clave.is_empty());
    assert!(!format!("{credencial:?}").contains(&credencial.clave));

    let cliente = credencial.cliente().unwrap();
    let quien = cliente.quien().await.unwrap();
    assert_eq!(quien.sujeto, "dispositivo:disp_1");
    assert_eq!(quien.tipo, "dispositivo");
    assert_eq!(quien.permisos, "leer,enviar,gestionar");
    assert!(quien.tiene(atenea_contrato::Permiso::Gestionar));

    // Un código con U no es del alfabeto: se rechaza antes de hablar.
    let error = anonimo.emparejar("ABCD234U", "Portatil").await.unwrap_err();
    assert!(matches!(error, ErrorCliente::Config(_)));

    // Un código con forma buena pero que la puerta no conoce: 401 del contrato.
    let error = anonimo.emparejar("WXYZ2345", "Portatil").await.unwrap_err();
    assert!(matches!(error, ErrorCliente::Http { estado: 401, .. }));

    // Sin clave, el resto dice 401.
    let error = anonimo.quien().await.unwrap_err();
    assert!(matches!(error, ErrorCliente::Http { estado: 401, .. }));
}

#[tokio::test]
async fn salud_y_direccion_segura() {
    let juguete = Juguete::levantar().await;
    let cliente = Cliente::nuevo(&juguete.url, None).unwrap();
    let salud = cliente.salud().await.unwrap();
    assert_eq!(salud["estado"], "ok");

    assert!(Cliente::nuevo("http://ejemplo.com", None).is_err());
    assert!(Cliente::nuevo("ftp://127.0.0.1", None).is_err());
    assert!(Cliente::nuevo("https://atenea.ejemplo.com/", None).is_ok());
}

#[tokio::test]
async fn correo_listar_leer_enviar_responder_marcar_mover_borrar() {
    let juguete = Juguete::levantar().await;
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let cuentas = cliente.correo_cuentas().await.unwrap();
    assert_eq!(cuentas.len(), 1);
    assert_eq!(cuentas[0].correo, "ana@ejemplo.com");
    assert_eq!(cuentas[0].nombre.as_deref(), Some("Ana"));

    let carpetas = cliente.correo_carpetas(None).await.unwrap();
    assert_eq!(carpetas.len(), 1);
    assert_eq!(carpetas[0].cuenta, "ana@ejemplo.com");
    assert_eq!(carpetas[0].carpetas.len(), 2);

    let lista = cliente
        .correo_listar(None, Some("entrada"), None, Some(10), None)
        .await
        .unwrap();
    assert_eq!(lista.correos.len(), 1);
    assert_eq!(lista.correos[0].id, "c_3hq8z0v2k1ma");
    assert_eq!(lista.correos[0].asunto, "Una factura");

    let filtrada = cliente
        .correo_listar(None, None, Some("factura"), Some(10), None)
        .await
        .unwrap();
    assert_eq!(filtrada.correos.len(), 1);
    let vacia = cliente
        .correo_listar(None, None, Some("no-existe"), Some(10), None)
        .await
        .unwrap();
    assert!(vacia.correos.is_empty());

    let correo = cliente
        .correo_leer("c_3hq8z0v2k1ma", None, None, true)
        .await
        .unwrap();
    assert_eq!(correo.asunto, "Una factura");
    assert!(correo.texto.contains("factura"));
    assert_eq!(correo.html.as_deref(), Some("<p>Te paso la factura del mes.</p>"));
    assert_eq!(correo.adjuntos.len(), 1);
    assert_eq!(correo.cita.as_deref(), Some("[correo: c_3hq8z0v2k1ma · 2026-11-26 · «Una factura»]"));

    let error = cliente
        .correo_leer("c_inventado000", None, None, false)
        .await
        .unwrap_err();
    assert!(matches!(error, ErrorCliente::Http { estado: 404, .. }));

    let envio = cliente
        .correo_enviar(&EnviarCorreo {
            para: "tu@ejemplo.com".to_string(),
            asunto: "Hola".to_string(),
            texto: "Un saludo".to_string(),
            cc: Some("copia@ejemplo.com".to_string()),
            ..EnviarCorreo::default()
        })
        .await
        .unwrap();
    assert_eq!(envio.estado, "enviado");
    let enviado = juguete.ultimo_envio().unwrap();
    assert_eq!(enviado["para"], "tu@ejemplo.com");
    assert_eq!(enviado["asunto"], "Hola");
    assert_eq!(enviado["cc"], "copia@ejemplo.com");

    let respuesta = cliente
        .correo_responder(&ResponderCorreo {
            id: "c_3hq8z0v2k1ma".to_string(),
            texto: "Gracias".to_string(),
            a_todos: Some(true),
            ..ResponderCorreo::default()
        })
        .await
        .unwrap();
    assert_eq!(respuesta.estado, "enviado");
    assert_eq!(juguete.ultimo_responder().unwrap()["id"], "c_3hq8z0v2k1ma");

    let ids = vec!["c_3hq8z0v2k1ma".to_string()];
    let marcado = cliente
        .correo_marcar(&ids, Some(true), Some(true), None, None)
        .await
        .unwrap();
    assert_eq!(marcado.errores.len(), 0);
    assert_eq!(juguete.ultimo_marcar().unwrap()["leido"], true);
    assert_eq!(juguete.ultimo_marcar().unwrap()["destacado"], true);

    let movido = cliente
        .correo_mover(&ids, "archivo", None, None)
        .await
        .unwrap();
    assert_eq!(movido.errores.len(), 0);
    assert_eq!(juguete.ultimo_mover().unwrap()["destino"], "archivo");

    cliente.correo_borrar(&ids, None, None).await.unwrap();
    assert_eq!(juguete.ultimo_mover().unwrap()["destino"], "papelera");

    // Todas las escrituras llevan Idempotency-Key no vacía.
    let claves = juguete.claves_idempotencia();
    assert!(!claves.is_empty());
    assert!(claves.iter().all(|c| c.as_deref().map(|k| !k.is_empty()).unwrap_or(false)));
}

#[test]
fn cache_local_guarda_dispositivo_cuentas_correos_y_estado() {
    let cache = CacheLocal::en_memoria().unwrap();
    let credencial = Credencial {
        dispositivo_id: "disp_1".to_string(),
        servidor: "https://atenea.ejemplo.com".to_string(),
        nombre: "Portatil".to_string(),
        tipo: "dispositivo".to_string(),
        permisos: "leer,enviar".to_string(),
        sujeto: Some("dispositivo:disp_1".to_string()),
        clave: "clave-de-prueba-0123456789abcdef".to_string(),
        emparejado: Some("2026-12-01T10:00:00Z".to_string()),
    };
    cache.guardar_dispositivo(&credencial).unwrap();
    assert_eq!(cache.cargar_dispositivo().unwrap(), Some(credencial.clone()));
    cache.borrar_dispositivo().unwrap();
    assert!(cache.cargar_dispositivo().unwrap().is_none());

    let cuenta = atenea_contrato::CuentaCorreo {
        id: "cuenta-1".to_string(),
        correo: "ana@ejemplo.com".to_string(),
        nombre: Some("Ana".to_string()),
        tipo: Some("imap".to_string()),
        ..Default::default()
    };
    cache.guardar_cuentas(std::slice::from_ref(&cuenta)).unwrap();
    assert_eq!(cache.listar_cuentas().unwrap(), vec![cuenta]);

    let resumen = atenea_contrato::CorreoResumen {
        id: "c_3hq8z0v2k1ma".to_string(),
        asunto: "Hola".to_string(),
        ..Default::default()
    };
    cache
        .guardar_correos_resumen("ana@ejemplo.com", "entrada", std::slice::from_ref(&resumen))
        .unwrap();
    assert_eq!(
        cache
            .listar_correos_resumen("ana@ejemplo.com", "entrada")
            .unwrap(),
        vec![resumen]
    );

    let completo = atenea_contrato::Correo {
        id: "c_3hq8z0v2k1ma".to_string(),
        asunto: "Hola".to_string(),
        texto: "Cuerpo".to_string(),
        ..Default::default()
    };
    cache.guardar_correo("ana@ejemplo.com", &completo).unwrap();
    assert_eq!(
        cache.leer_correo("ana@ejemplo.com", "c_3hq8z0v2k1ma").unwrap(),
        Some(completo)
    );

    let estado = atenea_cliente::EstadoRuta {
        perfil: "perfil-1".to_string(),
        ruta: "documentos/a.txt".to_string(),
        huella_remota: Some("sha256:abc".to_string()),
        id_remoto: Some("f_2m9xqa7k".to_string()),
        mtime_local: Some(1_800_000_000_000),
        tamano_local: Some(12),
        sha256_local: Some("abc".to_string()),
        sincronizado_en: "2026-12-01T10:00:00Z".to_string(),
    };
    cache.guardar_estado(&estado).unwrap();
    let mapa = cache.cargar_estado("perfil-1").unwrap();
    assert_eq!(mapa.get("documentos/a.txt"), Some(&estado));
    cache
        .olvidar_estados("perfil-1", &["documentos/a.txt".to_string()])
        .unwrap();
    assert!(cache.cargar_estado("perfil-1").unwrap().is_empty());

    let perfil = atenea_contrato::PerfilSync {
        nombre: "Documentos".to_string(),
        espacio: "e_documentos".to_string(),
        carpeta: "/tmp/documentos".to_string(),
        ignorar: vec!["node_modules".to_string()],
        ..Default::default()
    };
    let guardado = cache.guardar_perfil_local(&perfil).unwrap();
    assert!(guardado.id.starts_with("p_"));
    assert_eq!(
        cache.listar_perfiles_locales().unwrap(),
        vec![guardado.clone()]
    );
    assert_eq!(
        cache.obtener_perfil_local(&guardado.id).unwrap(),
        Some(guardado.clone())
    );
    cache.borrar_perfil_local(&guardado.id).unwrap();
    assert!(cache.listar_perfiles_locales().unwrap().is_empty());
}

#[tokio::test]
async fn archivos_y_espacios_y_perfiles() {
    let juguete = Juguete::levantar().await;
    juguete.poner_archivo_espacio("e_proyectos", "proyecto/documentacion/guia.md", b"# Guia\n");
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let listado = cliente
        .archivos_listar("", Some(50), None, None)
        .await
        .unwrap();
    assert_eq!(listado.elementos.len(), 1);
    assert_eq!(listado.elementos[0].tipo, "carpeta");
    assert_eq!(listado.elementos[0].ruta, "documentos");

    let descargado = cliente
        .archivos_descargar(None, Some("documentos/informe.txt"), None)
        .await
        .unwrap();
    assert_eq!(descargado.datos, b"hola desde la boveda");
    assert_eq!(descargado.nombre.as_deref(), Some("informe.txt"));
    let esperado_id = format!(
        "f_{}",
        &atenea_cliente::util::sha256_hex(b"documentos/informe.txt")[..8]
    );
    assert_eq!(descargado.id.as_deref(), Some(esperado_id.as_str()));

    let subido = cliente
        .archivos_subir("documentos", "nuevo.txt", b"contenido nuevo", None)
        .await
        .unwrap();
    assert_eq!(subido.ruta, "documentos/nuevo.txt");
    assert_eq!(subido.tamano, Some(15));

    let carpeta = cliente
        .archivos_crear_carpeta("documentos", "carpeta-nueva", None)
        .await
        .unwrap();
    assert_eq!(carpeta, "documentos/carpeta-nueva");

    let movido = cliente
        .archivos_mover(None, Some("documentos/nuevo.txt"), Some("documentos"), Some("renombrado.txt"), None)
        .await
        .unwrap();
    assert_eq!(movido["ruta"], "documentos/movido.txt");
    assert_eq!(juguete.estado.lock().unwrap().ultimo_mover.as_ref().unwrap()["nombre"], "renombrado.txt");

    cliente
        .archivos_borrar(None, Some("documentos/movido.txt"), None)
        .await
        .unwrap();

    let enlace = cliente
        .archivos_compartir(Some("f_2m9xqa7k"), None, Some(3600), Some(2), None)
        .await
        .unwrap();
    assert_eq!(enlace.id, "e_7k2m9xqa");
    assert!(enlace.url.as_deref().unwrap().contains("compartido/"));
    let enlaces = cliente.archivos_enlaces().await.unwrap();
    assert_eq!(enlaces.elementos.len(), 1);

    let espacios = cliente.listar_espacios().await.unwrap();
    assert!(espacios.disponible);
    assert_eq!(espacios.espacios.len(), 3);
    assert_eq!(espacios.espacios[0].id, "e_proyectos");

    let manifiesto = cliente.manifiesto_espacio("e_proyectos").await.unwrap();
    assert!(manifiesto.disponible);
    assert!(manifiesto
        .manifiesto
        .elementos
        .iter()
        .any(|e| e.ruta == "proyecto/documentacion/guia.md"));
    assert!(manifiesto
        .manifiesto
        .elementos
        .iter()
        .any(|e| e.ruta == "proyecto/documentacion" && e.tipo == "carpeta"));

    let descargado_espacio = cliente
        .espacio_descargar("e_proyectos", "proyecto/documentacion/guia.md")
        .await
        .unwrap();
    assert_eq!(descargado_espacio.datos, b"# Guia\n");

    let perfil = atenea_contrato::PerfilSync {
        id: "perfil-1".to_string(),
        nombre: "Proyectos".to_string(),
        espacio: "e_proyectos".to_string(),
        carpeta: "/tmp/proyectos".to_string(),
        ignorar: vec!["node_modules".to_string()],
        ..Default::default()
    };
    let guardado = cliente.guardar_perfil_sync(&perfil).await.unwrap();
    assert!(guardado.disponible);
    assert_eq!(guardado.perfil.id, "perfil-1");
    assert_eq!(guardado.perfil.nombre, "Proyectos");
    assert_eq!(guardado.perfil.carpeta, "/tmp/proyectos");
    let cuerpo = juguete.estado.lock().unwrap().ultimo_perfil.clone().unwrap();
    assert_eq!(cuerpo["espacio"], "e_proyectos");
    assert!(
        cuerpo.get("activo").is_none(),
        "sin especificar no se pisa «activo»: {cuerpo}"
    );
    assert_eq!(cuerpo["ignorar"], serde_json::json!(["node_modules"]));
    assert!(
        cuerpo.get("solo_lectura").is_none(),
        "sin especificar no se pisa «solo_lectura»: {cuerpo}"
    );
    assert!(juguete
        .peticiones()
        .iter()
        .any(|(metodo, ruta)| metodo == "PUT"
            && ruta == "/api/v1/archivos/sync/perfiles/disp_1"));
    let perfiles = cliente.perfiles_sync().await.unwrap();
    assert!(perfiles.disponible);
    assert_eq!(perfiles.perfiles.len(), 1);
    assert_eq!(perfiles.perfiles[0].espacio, "e_proyectos");

    // Con `dispositivo` explícito no hace falta preguntar quién llama.
    let mut con_disp = perfil.clone();
    con_disp.id = "perfil-2".to_string();
    con_disp.dispositivo = Some("disp_9".to_string());
    let guardado2 = cliente.guardar_perfil_sync(&con_disp).await.unwrap();
    assert!(guardado2.disponible);
    assert_eq!(guardado2.perfil.id, "perfil-2");
    assert!(juguete
        .peticiones()
        .iter()
        .any(|(metodo, ruta)| metodo == "PUT"
            && ruta == "/api/v1/archivos/sync/perfiles/disp_9"));
}

#[tokio::test]
async fn guardar_perfil_sync_preserva_ajustes_de_pr2_sin_pisar_los_omitidos() {
    let juguete = Juguete::levantar().await;
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    // Perfil como lo devuelve #2: con activo y solo_lectura en los campos extra del contrato.
    let perfil: atenea_contrato::PerfilSync = serde_json::from_value(serde_json::json!({
        "id": "perfil-ajustes",
        "nombre": "Ajustes",
        "espacio": "e_proyectos",
        "carpeta": "/tmp/ajustes",
        "ignorar": ["node_modules"],
        "dispositivo": "disp_1",
        "activo": false,
        "solo_lectura": true
    }))
    .unwrap();
    let guardado = cliente.guardar_perfil_sync(&perfil).await.unwrap();
    assert!(guardado.disponible);
    let cuerpo = juguete.estado.lock().unwrap().ultimo_perfil.clone().unwrap();
    assert_eq!(cuerpo["activo"], false);
    assert_eq!(cuerpo["solo_lectura"], true);
    assert_eq!(guardado.perfil.extra.get("activo"), Some(&serde_json::json!(false)));
    assert_eq!(
        guardado.perfil.extra.get("solo_lectura"),
        Some(&serde_json::json!(true))
    );

    // Solo un ajuste especificado: el otro sigue omitido para que #2 conserve el suyo.
    let mut parcial: atenea_contrato::PerfilSync = serde_json::from_value(serde_json::json!({
        "id": "perfil-parcial",
        "nombre": "Parcial",
        "espacio": "e_proyectos",
        "carpeta": "/tmp/parcial",
        "dispositivo": "disp_1",
        "activo": false
    }))
    .unwrap();
    cliente.guardar_perfil_sync(&parcial).await.unwrap();
    let cuerpo = juguete.estado.lock().unwrap().ultimo_perfil.clone().unwrap();
    assert_eq!(cuerpo["activo"], false);
    assert!(cuerpo.get("solo_lectura").is_none(), "{cuerpo}");

    parcial.extra.remove("activo");
    parcial
        .extra
        .insert("solo_lectura".to_string(), serde_json::json!(true));
    cliente.guardar_perfil_sync(&parcial).await.unwrap();
    let cuerpo = juguete.estado.lock().unwrap().ultimo_perfil.clone().unwrap();
    assert!(cuerpo.get("activo").is_none(), "{cuerpo}");
    assert_eq!(cuerpo["solo_lectura"], true);

    // GET /sync/perfiles conserva los ajustes que manda #2.
    juguete.estado.lock().unwrap().perfiles.push(serde_json::json!({
        "dispositivo_id": "disp_1",
        "espacio_id": "e_proyectos",
        "espacio": "e_proyectos",
        "activo": false,
        "ignorar": [],
        "solo_lectura": true,
        "actualizado_en": "2026-12-17T10:00:00Z"
    }));
    let perfiles = cliente.perfiles_sync().await.unwrap();
    let con_ajustes = perfiles
        .perfiles
        .iter()
        .find(|p| p.espacio == "e_proyectos" && p.extra.get("activo") == Some(&serde_json::json!(false)))
        .unwrap();
    assert_eq!(
        con_ajustes.extra.get("solo_lectura"),
        Some(&serde_json::json!(true))
    );
}

#[tokio::test]
async fn espacios_endpoints_reales_y_manifiesto_de_pr2() {
    let juguete = Juguete::levantar().await;
    let guia = "# Guia\n".as_bytes();
    juguete.poner_archivo_espacio("e_proyectos", "proyecto/documentacion/guia.md", guia);
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let espacios = cliente.listar_espacios().await.unwrap();
    assert!(espacios.disponible);
    assert_eq!(espacios.espacios[0].id, "e_proyectos");
    assert!(espacios.espacios[0].indexar_ids);
    assert!(!espacios.espacios[0].solo_lectura);
    assert!(!espacios.espacios[1].indexar_ids);
    assert!(espacios.espacios[1].solo_lectura);

    // Forma exacta de PR #2: generadoEn, entradas, modificadoMs con decimales y huella opaca.
    let manifiesto = cliente.manifiesto_espacio("e_proyectos").await.unwrap();
    assert!(manifiesto.disponible);
    assert_eq!(
        manifiesto.manifiesto.generado.as_deref(),
        Some("2026-12-17T10:00:00Z")
    );
    let entrada = manifiesto
        .manifiesto
        .elementos
        .iter()
        .find(|e| e.ruta == "proyecto/documentacion/guia.md")
        .unwrap();
    assert_eq!(entrada.tipo, "archivo");
    assert_eq!(entrada.tamano, Some(guia.len() as u64));
    assert_eq!(entrada.mtime, Some(1734432000123));
    let huella_esperada = format!(
        "{}-{}",
        guia.len(),
        &atenea_cliente::util::sha256_hex(guia)[..16]
    );
    assert_eq!(entrada.sha256.as_deref(), Some(huella_esperada.as_str()));
    assert_eq!(
        atenea_cliente::sync::huella_remota(entrada),
        huella_esperada,
        "la huella opaca se usa tal cual"
    );

    let listado = cliente.espacio_listar("e_proyectos", "").await.unwrap();
    assert!(listado.elementos.iter().any(|e| e.tipo == "carpeta" && e.ruta == "proyecto"));
    let listado_doc = cliente
        .espacio_listar("e_proyectos", "proyecto/documentacion")
        .await
        .unwrap();
    assert_eq!(listado_doc.carpeta, "proyecto/documentacion");
    assert_eq!(listado_doc.elementos.len(), 1);
    assert_eq!(listado_doc.elementos[0].titulo, "guia.md");
    assert_eq!(listado_doc.elementos[0].tipo, "archivo");
    assert!(listado_doc.elementos[0].fecha.is_some());

    let descargado = cliente
        .espacio_descargar("e_proyectos", "proyecto/documentacion/guia.md")
        .await
        .unwrap();
    assert_eq!(descargado.datos, guia);
    assert_eq!(descargado.nombre.as_deref(), Some("guia.md"));

    let subido = cliente
        .espacio_subir("e_proyectos", "proyecto/documentacion/nuevo.txt", b"hola")
        .await
        .unwrap();
    assert_eq!(subido.ruta, "proyecto/documentacion/nuevo.txt");
    assert_eq!(subido.tamano, Some(4));
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "proyecto/documentacion/nuevo.txt"),
        Some(b"hola".to_vec())
    );

    let carpeta = cliente
        .espacio_crear_carpeta("e_proyectos", "proyecto/vacia")
        .await
        .unwrap();
    assert_eq!(carpeta, "proyecto/vacia");
    assert!(juguete
        .estado
        .lock()
        .unwrap()
        .carpetas_espacios
        .get("e_proyectos")
        .unwrap()
        .contains("proyecto/vacia"));

    let movido = cliente
        .espacio_mover(
            "e_proyectos",
            "proyecto/documentacion/nuevo.txt",
            "proyecto/documentacion/movido.txt",
        )
        .await
        .unwrap();
    assert_eq!(movido["de"], "proyecto/documentacion/nuevo.txt");
    assert_eq!(movido["a"], "proyecto/documentacion/movido.txt");
    assert!(juguete
        .archivo_espacio("e_proyectos", "proyecto/documentacion/nuevo.txt")
        .is_none());
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "proyecto/documentacion/movido.txt"),
        Some(b"hola".to_vec())
    );

    let borrado = cliente
        .espacio_borrar("e_proyectos", "proyecto/documentacion/movido.txt")
        .await
        .unwrap();
    assert_eq!(borrado["borrado"], true);
    assert!(juguete
        .archivo_espacio("e_proyectos", "proyecto/documentacion/movido.txt")
        .is_none());

    let peticiones = juguete.peticiones();
    for esperada in [
        ("GET", "/api/v1/archivos/espacios/e_proyectos/listar"),
        ("GET", "/api/v1/archivos/espacios/e_proyectos/descargar"),
        ("PUT", "/api/v1/archivos/espacios/e_proyectos/subir"),
        ("POST", "/api/v1/archivos/espacios/e_proyectos/carpeta"),
        ("POST", "/api/v1/archivos/espacios/e_proyectos/mover"),
        ("DELETE", "/api/v1/archivos/espacios/e_proyectos/borrar"),
    ] {
        assert!(
            peticiones.iter().any(|(m, r)| m == esperada.0 && r == esperada.1),
            "falta {esperada:?} en {peticiones:?}"
        );
    }
}

#[tokio::test]
async fn fallback_limpio_sin_espacios_ni_perfiles() {
    let juguete = Juguete::levantar().await;
    juguete.con_espacios(false);
    juguete.con_perfiles(false);
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let espacios = cliente.listar_espacios().await.unwrap();
    assert!(!espacios.disponible);
    assert!(espacios.espacios.is_empty());
    assert!(espacios.aviso.unwrap().contains("Bóveda"));

    let manifiesto = cliente.manifiesto_espacio("e_proyectos").await.unwrap();
    assert!(!manifiesto.disponible);
    assert!(manifiesto.manifiesto.elementos.is_empty());
    assert!(manifiesto.aviso.is_some());

    // La Bóveda sí se puede listar por el camino de archivos.
    let boveda = cliente.manifiesto_espacio("boveda").await.unwrap();
    assert!(boveda.disponible);
    assert!(boveda
        .manifiesto
        .elementos
        .iter()
        .any(|e| e.ruta == "documentos/informe.txt" && e.sha256.is_some()));

    let perfil = atenea_contrato::PerfilSync {
        id: "perfil-local".to_string(),
        nombre: "Local".to_string(),
        espacio: "e_proyectos".to_string(),
        carpeta: "/tmp".to_string(),
        ..Default::default()
    };
    let guardado = cliente.guardar_perfil_sync(&perfil).await.unwrap();
    assert!(!guardado.disponible);
    assert_eq!(guardado.perfil.nombre, "Local");
    assert!(guardado.aviso.unwrap().contains("dispositivo"));

    let perfiles = cliente.perfiles_sync().await.unwrap();
    assert!(!perfiles.disponible);
    assert!(perfiles.perfiles.is_empty());
}
