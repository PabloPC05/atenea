// SPDX-FileCopyrightText: 2026 los autores de Atenea
// SPDX-License-Identifier: AGPL-3.0-only
//
// Atenea es software libre: va con la GNU AGPL-3.0, y la licencia completa está en LICENSE.

//! Núcleo local-first de Atenea: cliente HTTPS, caché SQLite, motor de sincronización selectiva
//! y configuración del binario `atenea-sync`.

pub mod cache;
pub mod cliente;
pub mod config;
pub mod error;
pub mod sync;
pub mod tipos;
pub mod util;

pub use cache::{CacheLocal, EstadoRuta};
pub use cliente::Cliente;
pub use config::{ConfiguracionSync, DispositivoConfig};
pub use error::ErrorCliente;
pub use sync::{
    escanear_local, ejecutar_perfil, ejecutar_plan, instantanea_remota, planificar,
    planificar_perfil, AccionSync, ConflictoResuelto, EjecucionSync, EntradaLocal, EvaluadorIgnorar,
    InstantaneaLocal, InstantaneaRemota, PlanSync, ResultadoAccionSync, ResultadoEjecucionSync,
    Vinculo,
};
pub use tipos::{
    Credencial, DescargaArchivo, EnviarCorreo, EstadoConexion, ResponderCorreo,
    RespuestaManifiesto, ResultadoEspacios, ResultadoPerfilGuardado, ResultadoPerfiles,
};
