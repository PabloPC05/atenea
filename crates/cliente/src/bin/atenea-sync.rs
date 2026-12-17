// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! `atenea-sync`: sincronización selectiva por espacios para máquinas sin interfaz gráfica.

use clap::{Parser, Subcommand};
use serde_json::json;

use atenea_cliente::config::{
    cargar_config, guardar_clave_en, guardar_config, leer_clave, ruta_clave_de, ruta_estado_db,
    DispositivoConfig,
};
use atenea_cliente::sync::AccionSync;
use atenea_cliente::{ejecutar_perfil, CacheLocal, Cliente};

#[derive(Parser, Debug)]
#[command(
    name = "atenea-sync",
    version,
    about = "Sincronización selectiva por espacios de Atenea, sin interfaz gráfica."
)]
struct Cli {
    #[command(subcommand)]
    comando: Comando,
}

#[derive(Subcommand, Debug)]
enum Comando {
    /// Empareja este dispositivo con la puerta y guarda su clave en 0600.
    Emparejar {
        /// Dirección de la API (por ejemplo https://atenea.ejemplo.com).
        #[arg(long)]
        servidor: Option<String>,
        /// Código de 8 caracteres que da la puerta.
        #[arg(long)]
        codigo: String,
        /// Nombre con el que aparecerá este dispositivo.
        #[arg(long, default_value = "atenea-sync")]
        nombre: String,
    },
    /// Enseña la configuración, el dispositivo y si la puerta contesta.
    Estado {
        #[arg(long)]
        json: bool,
    },
    /// Planifica y ejecuta una pasada de los perfiles configurados.
    Sincronizar {
        /// Enseña lo que haría sin tocar el disco ni el servidor.
        #[arg(long)]
        simular: bool,
        /// Repite la pasada cada cierto tiempo hasta Ctrl-C.
        #[arg(long)]
        continuo: bool,
        /// Solo este perfil (por id o por nombre).
        #[arg(long)]
        perfil: Option<String>,
        /// Segundos entre pasadas en modo continuo (30 por defecto).
        #[arg(long)]
        intervalo: Option<u64>,
        #[arg(long)]
        json: bool,
    },
}

#[tokio::main]
async fn main() {
    if let Err(error) = ejecutar().await {
        eprintln!("atenea-sync: {error}");
        std::process::exit(1);
    }
}

async fn ejecutar() -> Result<(), atenea_cliente::ErrorCliente> {
    let cli = Cli::parse();
    match cli.comando {
        Comando::Emparejar {
            servidor,
            codigo,
            nombre,
        } => emparejar(servidor, codigo, nombre).await,
        Comando::Estado { json } => estado(json).await,
        Comando::Sincronizar {
            simular,
            continuo,
            perfil,
            intervalo,
            json,
        } => sincronizar(simular, continuo, perfil, intervalo, json).await,
    }
}

async fn emparejar(
    servidor: Option<String>,
    codigo: String,
    nombre: String,
) -> Result<(), atenea_cliente::ErrorCliente> {
    let mut config = cargar_config()?;
    let servidor = servidor
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| config.servidor.clone());
    if servidor.trim().is_empty() {
        return Err(atenea_cliente::ErrorCliente::Config(
            "Falta la dirección del servidor: usa `--servidor https://atenea.ejemplo.com`."
                .to_string(),
        ));
    }
    let cliente = Cliente::nuevo(&servidor, None)?;
    let credencial = cliente.emparejar(&codigo, &nombre).await?;
    let ruta_clave = ruta_clave_de(&config)?;
    guardar_clave_en(&ruta_clave, &credencial.clave)?;
    config.servidor = cliente.servidor().to_string();
    config.dispositivo = Some(DispositivoConfig {
        id: credencial.dispositivo_id.clone(),
        nombre: credencial.nombre.clone(),
        tipo: credencial.tipo.clone(),
        permisos: credencial.permisos.clone(),
        sujeto: credencial.sujeto.clone(),
        emparejado: credencial.emparejado.clone(),
    });
    let ruta_config = guardar_config(&config)?;
    println!(
        "Emparejado: {} ({}) en {}",
        credencial.nombre, credencial.dispositivo_id, config.servidor
    );
    println!("Permisos: {}", credencial.permisos);
    println!("Clave guardada en {} (0600)", ruta_clave.display());
    println!("Configuración en {}", ruta_config.display());
    Ok(())
}

async fn estado(json: bool) -> Result<(), atenea_cliente::ErrorCliente> {
    let config = cargar_config()?;
    let ruta_clave = ruta_clave_de(&config).ok();
    let mut conectado = false;
    let mut quien = None;
    let mut error_conexion = None;
    if config.esta_emparejado() {
        match leer_clave(&config).and_then(|clave| {
            Cliente::nuevo(&config.servidor, Some(&clave))
        }) {
            Ok(cliente) => match cliente.quien().await {
                Ok(q) => {
                    conectado = true;
                    quien = Some(q);
                }
                Err(error) => error_conexion = Some(error.to_string()),
            },
            Err(error) => error_conexion = Some(error.to_string()),
        }
    }
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({
                "servidor": config.servidor,
                "emparejado": config.esta_emparejado(),
                "dispositivo": config.dispositivo,
                "clave_archivo": ruta_clave,
                "perfiles": config.perfiles,
                "conectado": conectado,
                "quien": quien,
                "error": error_conexion,
            }))
            .unwrap_or_else(|_| "{}".to_string())
        );
        return Ok(());
    }
    println!("Servidor: {}", if config.servidor.is_empty() { "(sin configurar)" } else { &config.servidor });
    match &config.dispositivo {
        Some(dispositivo) => {
            println!("Dispositivo: {} ({})", dispositivo.nombre, dispositivo.id);
            println!("Permisos: {}", dispositivo.permisos);
        }
        None => println!("Dispositivo: (sin emparejar)"),
    }
    if let Some(ruta) = &ruta_clave {
        println!("Clave: {}", ruta.display());
    }
    println!("Perfiles: {}", config.perfiles.len());
    for perfil in &config.perfiles {
        println!(
            "  - {} [{}] {} -> {} (ignorar: {})",
            perfil.nombre,
            perfil.espacio,
            perfil.carpeta,
            perfil.id,
            if perfil.ignorar.is_empty() {
                "—".to_string()
            } else {
                perfil.ignorar.join(", ")
            }
        );
    }
    if config.esta_emparejado() {
        match (&quien, &error_conexion) {
            (Some(q), _) => println!(
                "Conexión: OK ({} · {})",
                q.sujeto, q.permisos
            ),
            (None, Some(error)) => println!("Conexión: falla ({error})"),
            _ => {}
        }
    }
    Ok(())
}

async fn sincronizar(
    simular: bool,
    continuo: bool,
    filtro_perfil: Option<String>,
    intervalo: Option<u64>,
    json: bool,
) -> Result<(), atenea_cliente::ErrorCliente> {
    let mut config = cargar_config()?;
    if !config.esta_emparejado() {
        return Err(atenea_cliente::ErrorCliente::Config(
            "No hay dispositivo emparejado. Ejecuta `atenea-sync emparejar --servidor … --codigo … --nombre …`."
                .to_string(),
        ));
    }
    let clave = leer_clave(&config)?;
    let cliente = Cliente::nuevo(&config.servidor, Some(&clave))?;
    let cache = CacheLocal::abrir(ruta_estado_db()?)?;

    // Si no hay perfiles en config.toml, se miran los guardados en la base local.
    if config.perfiles.is_empty() {
        config.perfiles = cache.listar_perfiles_locales()?;
    }
    let mut cambios = false;
    for perfil in &mut config.perfiles {
        if perfil.id.trim().is_empty() {
            perfil.id = format!("p_{}", &atenea_cliente::util::clave_aleatoria()[..12]);
            cambios = true;
        }
        if perfil.espacio.trim().is_empty() {
            perfil.espacio = "boveda".to_string();
            cambios = true;
        }
    }
    if cambios {
        guardar_config(&config)?;
    }

    let perfiles: Vec<_> = config
        .perfiles
        .iter()
        .filter(|p| match &filtro_perfil {
            Some(filtro) => &p.id == filtro || &p.nombre == filtro,
            None => true,
        })
        .cloned()
        .collect();
    if perfiles.is_empty() {
        if filtro_perfil.is_some() {
            return Err(atenea_cliente::ErrorCliente::Config(
                "No hay ningún perfil con ese id o nombre.".to_string(),
            ));
        }
        println!(
            "No hay perfiles de sincronización. Añádelos en config.toml (`[[perfiles]]`) o desde la app."
        );
        return Ok(());
    }
    let dispositivo = config
        .dispositivo
        .as_ref()
        .map(|d| d.nombre.clone())
        .unwrap_or_else(|| "atenea-sync".to_string());

    // Intervalo de espera en modo continuo.
    let segundos = intervalo
        .or(config.intervalo_segundos)
        .unwrap_or(30)
        .max(1);
    let mut primera = true;
    loop {
        if !primera && !continuo {
            break;
        }
        primera = false;
        let mut resumen_json = Vec::new();
        let mut hubo_error = false;
        for perfil in &perfiles {
            let estado = cache.cargar_estado(&perfil.id)?;
            match ejecutar_perfil(&cliente, perfil, &estado, simular, &dispositivo).await {
                Ok((plan, resultado)) => {
                    if !simular {
                        cache.guardar_estados(&resultado.estados)?;
                        cache.olvidar_estados(&perfil.id, &resultado.olvidar)?;
                    }
                    if json {
                        resumen_json.push(json!({
                            "perfil": perfil.id,
                            "nombre": perfil.nombre,
                            "espacio": perfil.espacio,
                            "plan": plan,
                            "resultado": resultado.ejecucion,
                        }));
                    } else {
                        imprimir_pasada(perfil, &plan, &resultado.ejecucion);
                    }
                    if !resultado.ejecucion.errores.is_empty() {
                        hubo_error = true;
                    }
                }
                Err(error) => {
                    hubo_error = true;
                    if json {
                        resumen_json.push(json!({
                            "perfil": perfil.id,
                            "nombre": perfil.nombre,
                            "error": error.to_string(),
                        }));
                    } else {
                        eprintln!("Perfil «{}»: {error}", perfil.nombre);
                    }
                }
            }
        }
        if json {
            println!(
                "{}",
                serde_json::to_string_pretty(&resumen_json).unwrap_or_else(|_| "[]".to_string())
            );
        }
        if !continuo {
            if hubo_error {
                return Err(atenea_cliente::ErrorCliente::Config(
                    "Alguna acción de sincronización ha fallado.".to_string(),
                ));
            }
            break;
        }
        if !json {
            println!("Esperando {segundos} s… (Ctrl-C para salir)");
        }
        tokio::select! {
            _ = tokio::time::sleep(std::time::Duration::from_secs(segundos)) => {}
            _ = tokio::signal::ctrl_c() => { break; }
        }
    }
    Ok(())
}

fn imprimir_pasada(
    perfil: &atenea_contrato::PerfilSync,
    plan: &atenea_cliente::PlanSync,
    ejecucion: &atenea_cliente::EjecucionSync,
) {
    println!(
        "Perfil «{}» [{}] {} -> {}",
        perfil.nombre, perfil.espacio, perfil.carpeta, perfil.id
    );
    if !plan.disponible {
        for aviso in &plan.avisos {
            println!("  aviso: {aviso}");
        }
        return;
    }
    if plan.acciones.is_empty() {
        println!("  sin cambios");
    }
    for accion in &plan.acciones {
        match accion {
            AccionSync::Descargar { ruta, motivo, .. } => {
                println!("  descargar {ruta} ({motivo})")
            }
            AccionSync::Subir { ruta, motivo, .. } => println!("  subir {ruta} ({motivo})"),
            AccionSync::Conflicto {
                ruta,
                motivo,
                en_git,
                ..
            } => println!(
                "  conflicto {ruta} ({motivo}){}",
                if *en_git { " [dentro de .git]" } else { "" }
            ),
            AccionSync::CrearCarpetaLocal { ruta } => println!("  crear carpeta local {ruta}"),
            AccionSync::CrearCarpetaRemota { ruta } => {
                println!("  crear carpeta remota {ruta}")
            }
        }
    }
    for aviso in &ejecucion.avisos {
        println!("  aviso: {aviso}");
    }
    if ejecucion.simulado {
        println!(
            "  simulado: {} descargas, {} subidas, {} conflictos",
            ejecucion.descargados,
            ejecucion.subidos,
            ejecucion.conflictos.len()
        );
    } else {
        println!(
            "  hecho: {} descargas, {} subidas, {} conflictos, {} errores",
            ejecucion.descargados,
            ejecucion.subidos,
            ejecucion.conflictos.len(),
            ejecucion.errores.len()
        );
    }
    for conflicto in &ejecucion.conflictos {
        if let Some(copia) = &conflicto.copia {
            println!("  copia de conflicto: {copia}");
        } else if ejecucion.simulado {
            println!("  se guardaría copia de conflicto de {}", conflicto.ruta);
        }
    }
    for error in &ejecucion.errores {
        eprintln!("  error: {error}");
    }
}

