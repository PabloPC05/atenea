// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

mod comun;

use std::collections::HashMap;
use std::fs;

use atenea_contrato::PerfilSync;
use atenea_cliente::sync::{ejecutar_perfil, planificar_perfil, AccionSync, EvaluadorIgnorar};
use atenea_cliente::{CacheLocal, Cliente, ErrorCliente};
use comun::Juguete;

fn clave_de(juguete: &Juguete) -> String {
    juguete.estado.lock().unwrap().clave.clone()
}

fn perfil(id: &str, espacio: &str, carpeta: &std::path::Path, ignorar: Vec<String>) -> PerfilSync {
    PerfilSync {
        id: id.to_string(),
        nombre: id.to_string(),
        espacio: espacio.to_string(),
        carpeta: carpeta.to_string_lossy().to_string(),
        ignorar,
        ..PerfilSync::default()
    }
}

#[test]
fn evaluador_de_patrones_como_stignore() {
    let evaluador = EvaluadorIgnorar::nuevo([
        "/*/codigo/*",
        "node_modules",
        "target",
        ".venv",
        "# comentario",
        "// otro comentario",
        "*.tmp",
    ]);
    assert_eq!(evaluador.cuantos(), 5);

    // `/*/codigo/*` ignora el interior de codigo pero preserva la carpeta padre.
    assert!(evaluador.ignorar("proyecto/codigo/main.rs"));
    assert!(evaluador.ignorar("proyecto/codigo/sub/lib.rs"));
    assert!(evaluador.ignorar("PROYECTO/CODIGO/Otro.RS"));
    assert!(!evaluador.ignorar("proyecto/codigo"));
    assert!(!evaluador.ignorar("proyecto/documentacion/guia.md"));
    assert!(!evaluador.ignorar("proyecto/documentacion/codigo/x.md"));
    assert!(!evaluador.ignorar("documentacion/proyecto/codigo/x.md"));

    // Listas de artefactos: cualquier tramo y lo que cuelga.
    assert!(evaluador.ignorar("node_modules"));
    assert!(evaluador.ignorar("a/node_modules/paquete/index.js"));
    assert!(evaluador.ignorar("proyecto/target/debug/x"));
    assert!(evaluador.ignorar("proyecto/.venv/bin/python"));
    assert!(evaluador.ignorar("proyecto/borrador.tmp"));
    assert!(!evaluador.ignorar("proyecto/targeted/x"));
    assert!(!evaluador.ignorar("proyecto/notas.md"));

    // Patrones con `*` dentro de un tramo y `**` cruzando tramos.
    let otro = EvaluadorIgnorar::nuevo(["/*/documentacion/*", "**.log", "/solo-raiz.md"]);
    assert!(otro.ignorar("proyecto/documentacion/guia.md"));
    assert!(otro.ignorar("proyecto/documentacion/sub/guia.md"));
    assert!(!otro.ignorar("proyecto/documentacion"));
    assert!(!otro.ignorar("otro/proyecto/documentacion/guia.md"));
    assert!(otro.ignorar("a/b/c/error.log"));
    assert!(otro.ignorar("solo-raiz.md"));
    assert!(!otro.ignorar("carpeta/solo-raiz.md"));

    // `foo/*` ignora el contenido de cualquier carpeta foo, sin ignorar la carpeta.
    let contenido = EvaluadorIgnorar::nuevo(["foo/*"]);
    assert!(contenido.ignorar("foo/a.txt"));
    assert!(contenido.ignorar("x/foo/a.txt"));
    assert!(!contenido.ignorar("foo"));
    assert!(!contenido.ignorar("x/foo"));
}

#[tokio::test]
async fn sincronizacion_selectiva_por_espacio_con_ignorar() {
    let juguete = Juguete::levantar().await;
    juguete.poner_archivo_espacio("e_proyectos", "proyecto/codigo/main.rs", b"fn main() {}");
    juguete.poner_archivo_espacio(
        "e_proyectos",
        "proyecto/codigo/sub/lib.rs",
        b"pub fn lib() {}",
    );
    juguete.poner_archivo_espacio(
        "e_proyectos",
        "proyecto/documentacion/guia.md",
        b"# Guia remota\n",
    );
    juguete.poner_archivo_espacio("e_proyectos", "README.md", b"leeme");

    let local = tempfile::tempdir().unwrap();
    fs::create_dir_all(local.path().join("proyecto/codigo")).unwrap();
    fs::create_dir_all(local.path().join("proyecto/documentacion")).unwrap();
    fs::write(local.path().join("proyecto/codigo/local.rs"), b"fn local() {}").unwrap();
    fs::write(
        local.path().join("proyecto/documentacion/nueva.md"),
        b"# Nueva doc\n",
    )
    .unwrap();
    fs::write(local.path().join("notas.md"), b"notas locales").unwrap();

    let perfil = perfil(
        "perfil-proyectos",
        "e_proyectos",
        local.path(),
        vec!["/*/codigo/*".to_string()],
    );
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    // Plan: solo entra documentacion y lo local fuera de codigo.
    let plan = planificar_perfil(&cliente, &perfil, &HashMap::new())
        .await
        .unwrap();
    assert!(plan.disponible);
    assert_eq!(plan.conflictos, 0);
    assert!(plan.acciones.iter().all(|a| !a.ruta().starts_with("proyecto/codigo/")));
    assert!(plan.acciones.iter().any(|a| matches!(
        a,
        AccionSync::Descargar { ruta, .. } if ruta == "proyecto/documentacion/guia.md"
    )));
    assert!(plan.acciones.iter().any(|a| matches!(
        a,
        AccionSync::Descargar { ruta, .. } if ruta == "README.md"
    )));
    assert!(plan.acciones.iter().any(|a| matches!(
        a,
        AccionSync::Subir { ruta, .. } if ruta == "proyecto/documentacion/nueva.md"
    )));
    assert!(plan.acciones.iter().any(|a| matches!(
        a,
        AccionSync::Subir { ruta, .. } if ruta == "notas.md"
    )));

    // Simulación: cuenta lo que haría pero no toca disco ni servidor.
    let (_, simulada) = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), true, "portatil")
        .await
        .unwrap();
    assert!(simulada.ejecucion.simulado);
    assert_eq!(simulada.ejecucion.descargados, 2);
    assert_eq!(simulada.ejecucion.subidos, 2);
    assert!(simulada.ejecucion.errores.is_empty());
    assert!(!local.path().join("proyecto/documentacion/guia.md").exists());
    assert!(juguete.archivo_espacio("e_proyectos", "notas.md").is_none());

    // Ejecución real.
    let cache = CacheLocal::en_memoria().unwrap();
    let (_, real) = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(
        real.ejecucion.errores.is_empty(),
        "errores: {:?}",
        real.ejecucion.errores
    );
    assert_eq!(real.ejecucion.descargados, 2);
    assert_eq!(real.ejecucion.subidos, 2);
    cache.guardar_estados(&real.estados).unwrap();
    cache.olvidar_estados(&perfil.id, &real.olvidar).unwrap();

    assert_eq!(
        fs::read(local.path().join("proyecto/documentacion/guia.md")).unwrap(),
        b"# Guia remota\n"
    );
    assert_eq!(
        fs::read(local.path().join("README.md")).unwrap(),
        b"leeme"
    );
    // Lo local de codigo no se toca ni se sube; lo remoto de codigo no se baja.
    assert_eq!(
        fs::read(local.path().join("proyecto/codigo/local.rs")).unwrap(),
        b"fn local() {}"
    );
    assert!(!local.path().join("proyecto/codigo/main.rs").exists());
    assert!(juguete
        .archivo_espacio("e_proyectos", "proyecto/codigo/local.rs")
        .is_none());
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "proyecto/documentacion/nueva.md").unwrap(),
        b"# Nueva doc\n"
    );
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "notas.md").unwrap(),
        b"notas locales"
    );

    // Con el estado guardado, la segunda pasada no tiene nada que hacer.
    let estado = cache.cargar_estado(&perfil.id).unwrap();
    let plan2 = planificar_perfil(&cliente, &perfil, &estado).await.unwrap();
    assert!(plan2.acciones.is_empty(), "acciones: {:?}", plan2.acciones);
}

#[tokio::test]
async fn conflicto_guarda_copia_sin_destruir_y_respeta_ocultos() {
    let juguete = Juguete::levantar().await;
    juguete.poner_archivo_espacio("e_conflictos", "documentos/guia.md", b"remoto v1");
    juguete.poner_archivo_espacio("e_conflictos", "configuracion/config", b"config remota v1");
    juguete.poner_archivo_espacio("e_conflictos", ".git/config", b"git remoto v1");
    juguete.poner_archivo_espacio("e_conflictos", ".env", b"SECRETO=remoto");
    juguete.poner_archivo_espacio("e_conflictos", ".oculto/remoto.txt", b"oculto remoto");

    let local = tempfile::tempdir().unwrap();
    fs::create_dir_all(local.path().join(".git")).unwrap();
    fs::create_dir_all(local.path().join(".cache")).unwrap();
    fs::write(local.path().join(".git/config"), b"git local v1").unwrap();
    fs::write(local.path().join(".env"), b"LOCAL=env").unwrap();
    fs::write(local.path().join(".cache/estado"), b"cache local").unwrap();

    let perfil = perfil("perfil-conflictos", "e_conflictos", local.path(), Vec::new());
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();
    let cache = CacheLocal::en_memoria().unwrap();

    // Primera sincronización: solo baja los archivos visibles; los ocultos no se tocan.
    let (_, primero) = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(
        primero.ejecucion.errores.is_empty(),
        "errores: {:?}",
        primero.ejecucion.errores
    );
    assert_eq!(
        fs::read(local.path().join("documentos/guia.md")).unwrap(),
        b"remoto v1"
    );
    assert_eq!(
        fs::read(local.path().join("configuracion/config")).unwrap(),
        b"config remota v1"
    );
    assert_eq!(
        fs::read(local.path().join(".git/config")).unwrap(),
        b"git local v1"
    );
    assert_eq!(
        fs::read(local.path().join(".env")).unwrap(),
        b"LOCAL=env"
    );
    assert!(!local.path().join(".oculto/remoto.txt").exists());
    assert_eq!(
        juguete.archivo_espacio("e_conflictos", ".git/config"),
        Some(b"git remoto v1".to_vec())
    );
    assert_eq!(
        juguete.archivo_espacio("e_conflictos", ".env"),
        Some(b"SECRETO=remoto".to_vec())
    );
    assert!(juguete
        .archivo_espacio("e_conflictos", ".cache/estado")
        .is_none());
    cache.guardar_estados(&primero.estados).unwrap();

    // Los dos lados cambian lo visible; lo oculto sigue sin entrar en el plan.
    fs::write(local.path().join("documentos/guia.md"), b"local v2").unwrap();
    fs::write(
        local.path().join("configuracion/config"),
        b"config local v2",
    )
    .unwrap();
    fs::write(local.path().join(".git/config"), b"git local v2").unwrap();
    juguete.poner_archivo_espacio("e_conflictos", "documentos/guia.md", b"remoto v2");
    juguete.poner_archivo_espacio(
        "e_conflictos",
        "configuracion/config",
        b"config remota v2",
    );
    juguete.poner_archivo_espacio("e_conflictos", ".git/config", b"git remoto v2");

    let estado = cache.cargar_estado(&perfil.id).unwrap();
    let plan = planificar_perfil(&cliente, &perfil, &estado).await.unwrap();
    assert_eq!(plan.conflictos, 2);
    assert_eq!(plan.conflictos_en_git, 0);
    assert_eq!(plan.acciones.len(), 2);
    assert!(plan
        .acciones
        .iter()
        .all(|accion| !accion.ruta().starts_with('.')));

    // Simulación: detecta los conflictos pero no escribe nada.
    let (_, simulada) = ejecutar_perfil(&cliente, &perfil, &estado, true, "portatil")
        .await
        .unwrap();
    assert_eq!(simulada.ejecucion.conflictos.len(), 2);
    assert_eq!(
        fs::read(local.path().join("documentos/guia.md")).unwrap(),
        b"local v2"
    );

    // Ejecución real: el servidor manda en lo visible y la copia local se guarda como conflicto.
    let (_, resuelto) = ejecutar_perfil(&cliente, &perfil, &estado, false, "portatil")
        .await
        .unwrap();
    assert!(
        resuelto.ejecucion.errores.is_empty(),
        "errores: {:?}",
        resuelto.ejecucion.errores
    );
    assert_eq!(resuelto.ejecucion.conflictos.len(), 2);
    assert_eq!(
        fs::read(local.path().join("documentos/guia.md")).unwrap(),
        b"remoto v2"
    );
    assert_eq!(
        fs::read(local.path().join("configuracion/config")).unwrap(),
        b"config remota v2"
    );
    assert_eq!(
        fs::read(local.path().join(".git/config")).unwrap(),
        b"git local v2"
    );
    assert_eq!(
        juguete.archivo_espacio("e_conflictos", ".git/config"),
        Some(b"git remoto v2".to_vec())
    );
    assert_eq!(
        juguete.archivo_espacio("e_conflictos", ".env"),
        Some(b"SECRETO=remoto".to_vec())
    );
    assert!(juguete
        .archivo_espacio("e_conflictos", ".cache/estado")
        .is_none());

    let copia_guia: Vec<_> = fs::read_dir(local.path().join("documentos"))
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with("guia.sync-conflict-") && n.ends_with(".md"))
        .collect();
    assert_eq!(copia_guia.len(), 1, "copias: {copia_guia:?}");
    assert_eq!(
        fs::read(local.path().join("documentos").join(&copia_guia[0])).unwrap(),
        b"local v2"
    );

    let copia_config: Vec<_> = fs::read_dir(local.path().join("configuracion"))
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with("config.sync-conflict-"))
        .collect();
    assert_eq!(copia_config.len(), 1, "copias config: {copia_config:?}");
    assert_eq!(
        fs::read(local.path().join("configuracion").join(&copia_config[0])).unwrap(),
        b"config local v2"
    );

    // El estado deja el conflicto resuelto y no se repite en la siguiente pasada.
    cache.guardar_estados(&resuelto.estados).unwrap();
    cache.olvidar_estados(&perfil.id, &resuelto.olvidar).unwrap();
    let estado2 = cache.cargar_estado(&perfil.id).unwrap();
    let plan2 = planificar_perfil(&cliente, &perfil, &estado2).await.unwrap();
    assert_eq!(plan2.conflictos, 0);
    assert!(plan2.acciones.is_empty(), "acciones: {:?}", plan2.acciones);
}

#[tokio::test]
async fn sync_resiliente_sin_espacios_y_con_boveda() {
    let juguete = Juguete::levantar().await;
    juguete.con_espacios(false);
    let local = tempfile::tempdir().unwrap();
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    // Un espacio que el servidor no expone: plan disponible=false con aviso, sin fallar.
    let perfil_espacio = perfil("perfil-espacio", "e_proyectos", local.path(), Vec::new());
    let plan = planificar_perfil(&cliente, &perfil_espacio, &HashMap::new())
        .await
        .unwrap();
    assert!(!plan.disponible);
    assert!(plan.acciones.is_empty());
    assert!(!plan.avisos.is_empty());

    // La Bóveda se sincroniza por el listado normal de archivos.
    let perfil_boveda = perfil("perfil-boveda", "boveda", local.path(), Vec::new());
    let plan_boveda = planificar_perfil(&cliente, &perfil_boveda, &HashMap::new())
        .await
        .unwrap();
    assert!(plan_boveda.disponible);
    assert!(plan_boveda.acciones.iter().any(|a| matches!(
        a,
        AccionSync::Descargar { ruta, .. } if ruta == "documentos/informe.txt"
    )));
    let (_, res) = ejecutar_perfil(&cliente, &perfil_boveda, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(
        res.ejecucion.errores.is_empty(),
        "errores: {:?}",
        res.ejecucion.errores
    );
    assert_eq!(
        fs::read(local.path().join("documentos/informe.txt")).unwrap(),
        b"hola desde la boveda"
    );
}

#[tokio::test]
async fn carpeta_padre_ignorada_se_preserva() {
    let juguete = Juguete::levantar().await;
    let local = tempfile::tempdir().unwrap();
    fs::create_dir_all(local.path().join("proyecto/codigo")).unwrap();
    fs::write(local.path().join("proyecto/codigo/main.rs"), b"fn main() {}").unwrap();
    let perfil = perfil(
        "perfil-padre",
        "e_documentos",
        local.path(),
        vec!["/*/codigo/*".to_string()],
    );
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();
    let plan = planificar_perfil(&cliente, &perfil, &HashMap::new())
        .await
        .unwrap();
    assert!(plan.acciones.iter().any(|a| matches!(
        a,
        AccionSync::CrearCarpetaRemota { ruta } if ruta == "proyecto/codigo"
    )));
    let (_, res) = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(
        res.ejecucion.errores.is_empty(),
        "errores: {:?}",
        res.ejecucion.errores
    );
    assert!(juguete
        .estado
        .lock()
        .unwrap()
        .carpetas_espacios
        .get("e_documentos")
        .unwrap()
        .contains("proyecto/codigo"));
    assert!(juguete.archivo_espacio("e_documentos", "proyecto/codigo/main.rs").is_none());
}

#[tokio::test]
async fn perfil_inactivo_no_planifica_ni_muta_el_servidor() {
    let juguete = Juguete::levantar().await;
    juguete.poner_archivo_espacio("e_proyectos", "remoto/guia.md", b"guia remota");
    let local = tempfile::tempdir().unwrap();
    fs::write(local.path().join("nuevo.txt"), b"nuevo local").unwrap();

    let mut inactivo = perfil("perfil-inactivo", "e_proyectos", local.path(), Vec::new());
    inactivo
        .extra
        .insert("activo".to_string(), serde_json::json!(false));
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let peticiones_antes = juguete.peticiones();
    let plan = planificar_perfil(&cliente, &inactivo, &HashMap::new())
        .await
        .unwrap();
    assert!(plan.disponible);
    assert!(plan.acciones.is_empty(), "acciones: {:?}", plan.acciones);
    assert!(plan.vinculos.is_empty());
    assert!(plan.olvidar.is_empty());
    assert!(plan.avisos.iter().any(|a| a.contains("inactivo")));
    assert_eq!(
        juguete.peticiones().len(),
        peticiones_antes.len(),
        "un perfil inactivo ni siquiera consulta al servidor"
    );

    let (_, resultado) = ejecutar_perfil(&cliente, &inactivo, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert_eq!(resultado.ejecucion.descargados, 0);
    assert_eq!(resultado.ejecucion.subidos, 0);
    assert!(resultado.ejecucion.conflictos.is_empty());
    assert!(resultado.ejecucion.errores.is_empty());
    assert!(resultado.ejecucion.acciones.is_empty());
    assert!(resultado.estados.is_empty());
    assert!(resultado.olvidar.is_empty());

    assert_eq!(
        fs::read(local.path().join("nuevo.txt")).unwrap(),
        b"nuevo local"
    );
    assert!(!local.path().join("remoto/guia.md").exists());
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "remoto/guia.md"),
        Some(b"guia remota".to_vec())
    );
    assert!(juguete
        .archivo_espacio("e_proyectos", "nuevo.txt")
        .is_none());
    assert_eq!(juguete.peticiones().len(), peticiones_antes.len());
}

#[tokio::test]
async fn perfil_de_solo_lectura_descarga_pero_no_muta_el_servidor() {
    let juguete = Juguete::levantar().await;
    juguete.poner_archivo_espacio("e_proyectos", "remoto/guia.md", b"guia remota");
    let local = tempfile::tempdir().unwrap();
    fs::create_dir_all(local.path().join("carpeta_local")).unwrap();
    fs::write(local.path().join("carpeta_local/nuevo.txt"), b"contenido").unwrap();
    fs::write(local.path().join("suelto.txt"), b"suelto").unwrap();

    let mut solo_lectura = perfil("perfil-ro", "e_proyectos", local.path(), Vec::new());
    solo_lectura
        .extra
        .insert("solo_lectura".to_string(), serde_json::json!(true));
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let plan = planificar_perfil(&cliente, &solo_lectura, &HashMap::new())
        .await
        .unwrap();
    assert!(plan.disponible);
    assert!(plan.acciones.iter().any(|a| matches!(
        a,
        AccionSync::Descargar { ruta, .. } if ruta == "remoto/guia.md"
    )));
    assert!(
        plan.acciones.iter().all(|a| !matches!(
            a,
            AccionSync::Subir { .. } | AccionSync::CrearCarpetaRemota { .. }
        )),
        "acciones: {:?}",
        plan.acciones
    );
    assert!(plan.avisos.iter().any(|a| a.contains("solo lectura")));

    let (_, resultado) = ejecutar_perfil(&cliente, &solo_lectura, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(
        resultado.ejecucion.errores.is_empty(),
        "errores: {:?}",
        resultado.ejecucion.errores
    );
    assert_eq!(resultado.ejecucion.subidos, 0);
    assert_eq!(resultado.ejecucion.descargados, 1);
    assert_eq!(
        fs::read(local.path().join("remoto/guia.md")).unwrap(),
        b"guia remota"
    );
    assert_eq!(
        fs::read(local.path().join("carpeta_local/nuevo.txt")).unwrap(),
        b"contenido"
    );
    assert_eq!(
        fs::read(local.path().join("suelto.txt")).unwrap(),
        b"suelto"
    );

    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "remoto/guia.md"),
        Some(b"guia remota".to_vec())
    );
    assert!(juguete
        .archivo_espacio("e_proyectos", "carpeta_local/nuevo.txt")
        .is_none());
    assert!(juguete
        .archivo_espacio("e_proyectos", "suelto.txt")
        .is_none());
    assert!(juguete
        .peticiones()
        .iter()
        .all(|(metodo, _)| metodo == "GET"));
}

#[tokio::test]
async fn perfil_remoto_inactivo_no_sincroniza_ni_pide_manifiesto() {
    let juguete = Juguete::levantar().await;
    juguete.poner_archivo_espacio("e_proyectos", "remoto.txt", b"remoto");
    juguete.poner_perfil_remoto(serde_json::json!({
        "dispositivo_id": "disp_1",
        "espacio_id": "e_proyectos",
        "espacio": "e_proyectos",
        "activo": false,
        "ignorar": [],
        "solo_lectura": false,
    }));
    let local = tempfile::tempdir().unwrap();
    fs::write(local.path().join("nuevo.txt"), b"local-nuevo").unwrap();
    let perfil = perfil("perfil-remoto-inactivo", "e_proyectos", local.path(), Vec::new());
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let (plan, resultado) = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(plan.disponible);
    assert!(plan.acciones.is_empty(), "acciones: {:?}", plan.acciones);
    assert!(resultado.ejecucion.acciones.is_empty());
    assert!(resultado.ejecucion.avisos.iter().any(|a| a.contains("inactivo")));
    assert!(resultado.ejecucion.errores.is_empty());
    assert_eq!(
        fs::read(local.path().join("nuevo.txt")).unwrap(),
        b"local-nuevo"
    );
    assert!(!local.path().join("remoto.txt").exists());
    assert!(juguete
        .archivo_espacio("e_proyectos", "nuevo.txt")
        .is_none());
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "remoto.txt"),
        Some(b"remoto".to_vec())
    );
    let peticiones = juguete.peticiones();
    assert!(peticiones
        .iter()
        .any(|(metodo, ruta)| metodo == "GET" && ruta == "/api/v1/archivos/sync/perfiles"));
    assert!(peticiones
        .iter()
        .all(|(_, ruta)| !ruta.contains("/manifiesto")));
}

#[tokio::test]
async fn perfil_remoto_de_solo_lectura_descarga_pero_no_muta_el_servidor() {
    let juguete = Juguete::levantar().await;
    juguete.poner_archivo_espacio("e_proyectos", "remoto.txt", b"remoto");
    // Perfiles de otro dispositivo u otro espacio no deben imponerse a este perfil.
    juguete.poner_perfil_remoto(serde_json::json!({
        "dispositivo_id": "disp_2",
        "espacio_id": "e_proyectos",
        "espacio": "e_proyectos",
        "activo": true,
        "ignorar": [],
        "solo_lectura": false,
    }));
    juguete.poner_perfil_remoto(serde_json::json!({
        "dispositivo_id": "disp_1",
        "espacio_id": "e_documentos",
        "espacio": "e_documentos",
        "activo": false,
        "ignorar": [],
        "solo_lectura": false,
    }));
    juguete.poner_perfil_remoto(serde_json::json!({
        "dispositivo_id": "disp_1",
        "espacio_id": "e_proyectos",
        "espacio": "e_proyectos",
        "activo": true,
        "ignorar": [],
        "solo_lectura": true,
    }));
    let local = tempfile::tempdir().unwrap();
    fs::write(local.path().join("nuevo.txt"), b"local-nuevo").unwrap();
    let mut perfil = perfil("perfil-remoto-ro", "e_proyectos", local.path(), Vec::new());
    perfil.dispositivo = Some("disp_1".to_string());
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let (plan, resultado) = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(
        plan.acciones.iter().all(|a| !matches!(
            a,
            AccionSync::Subir { .. } | AccionSync::CrearCarpetaRemota { .. }
        )),
        "acciones: {:?}",
        plan.acciones
    );
    assert!(resultado.ejecucion.errores.is_empty());
    assert_eq!(resultado.ejecucion.descargados, 1);
    assert_eq!(resultado.ejecucion.subidos, 0);
    assert!(resultado
        .ejecucion
        .avisos
        .iter()
        .any(|a| a.contains("solo lectura")));
    assert_eq!(
        fs::read(local.path().join("remoto.txt")).unwrap(),
        b"remoto"
    );
    assert_eq!(
        fs::read(local.path().join("nuevo.txt")).unwrap(),
        b"local-nuevo"
    );
    assert!(juguete
        .archivo_espacio("e_proyectos", "nuevo.txt")
        .is_none());
}

#[tokio::test]
async fn exclusiones_locales_y_remotas_se_unen_para_no_sobrescribir_remotos() {
    let juguete = Juguete::levantar().await;
    juguete.poner_archivo_espacio("e_proyectos", "privado-importante.txt", b"ORIGINAL-SERVIDOR");
    juguete.poner_archivo_espacio("e_proyectos", "remoto/r.txt", b"ORIGINAL-REMOTO");
    juguete.poner_perfil_remoto(serde_json::json!({
        "dispositivo_id": "disp_1",
        "espacio_id": "e_proyectos",
        "espacio": "e_proyectos",
        "activo": true,
        "ignorar": ["privado-importante.txt", "remoto/*"],
        "solo_lectura": false,
    }));
    let local = tempfile::tempdir().unwrap();
    fs::write(local.path().join("privado-importante.txt"), b"LOCAL-PISA").unwrap();
    fs::write(local.path().join("local-ignorado.txt"), b"LOCAL-IGNORADO").unwrap();
    fs::write(local.path().join("nuevo.txt"), b"local-nuevo").unwrap();
    let perfil = perfil(
        "perfil-union",
        "e_proyectos",
        local.path(),
        vec!["local-ignorado.txt".to_string()],
    );
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let (_, resultado) = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(
        resultado.ejecucion.errores.is_empty(),
        "errores: {:?}",
        resultado.ejecucion.errores
    );
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "privado-importante.txt"),
        Some(b"ORIGINAL-SERVIDOR".to_vec())
    );
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "remoto/r.txt"),
        Some(b"ORIGINAL-REMOTO".to_vec())
    );
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "nuevo.txt"),
        Some(b"local-nuevo".to_vec())
    );
    assert!(juguete
        .archivo_espacio("e_proyectos", "local-ignorado.txt")
        .is_none());
    assert_eq!(
        fs::read(local.path().join("privado-importante.txt")).unwrap(),
        b"LOCAL-PISA"
    );
    assert_eq!(
        fs::read(local.path().join("local-ignorado.txt")).unwrap(),
        b"LOCAL-IGNORADO"
    );
    assert!(!local.path().join("remoto/r.txt").exists());
}

#[tokio::test]
async fn error_real_al_leer_perfil_remoto_no_realiza_escrituras() {
    let juguete = Juguete::levantar().await;
    juguete.con_error_perfiles(Some(500));
    juguete.poner_archivo_espacio("e_proyectos", "remoto.txt", b"remoto");
    let local = tempfile::tempdir().unwrap();
    fs::write(local.path().join("nuevo.txt"), b"local-nuevo").unwrap();
    let perfil = perfil("perfil-error", "e_proyectos", local.path(), Vec::new());
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let error = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), false, "portatil")
        .await
        .unwrap_err();
    assert!(
        matches!(error, ErrorCliente::Http { estado: 500, .. }),
        "error: {error:?}"
    );
    assert!(!local.path().join("remoto.txt").exists());
    assert_eq!(
        fs::read(local.path().join("nuevo.txt")).unwrap(),
        b"local-nuevo"
    );
    assert!(juguete
        .archivo_espacio("e_proyectos", "nuevo.txt")
        .is_none());
    assert!(juguete
        .peticiones()
        .iter()
        .all(|(metodo, _)| metodo == "GET"));
    assert!(juguete
        .peticiones()
        .iter()
        .any(|(metodo, ruta)| metodo == "GET" && ruta == "/api/v1/archivos/sync/perfiles"));
}

#[tokio::test]
async fn sin_soporte_de_perfiles_remotos_sincroniza_solo_con_los_locales() {
    let juguete = Juguete::levantar().await;
    juguete.con_perfiles(false);
    juguete.poner_archivo_espacio("e_proyectos", "remoto.txt", b"remoto");
    let local = tempfile::tempdir().unwrap();
    fs::write(local.path().join("nuevo.txt"), b"local-nuevo").unwrap();
    let perfil = perfil("perfil-compat", "e_proyectos", local.path(), Vec::new());
    let cliente = Cliente::nuevo(&juguete.url, Some(&clave_de(&juguete))).unwrap();

    let (_, resultado) = ejecutar_perfil(&cliente, &perfil, &HashMap::new(), false, "portatil")
        .await
        .unwrap();
    assert!(
        resultado.ejecucion.errores.is_empty(),
        "errores: {:?}",
        resultado.ejecucion.errores
    );
    assert_eq!(resultado.ejecucion.descargados, 1);
    assert_eq!(resultado.ejecucion.subidos, 1);
    assert_eq!(
        fs::read(local.path().join("remoto.txt")).unwrap(),
        b"remoto"
    );
    assert_eq!(
        juguete.archivo_espacio("e_proyectos", "nuevo.txt"),
        Some(b"local-nuevo".to_vec())
    );
}
